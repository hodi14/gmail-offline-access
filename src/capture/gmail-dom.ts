import { accountEmail } from "../shared/account.ts";
import {
  ADAPTER_VERSION,
  MAX_ATTACHMENTS,
  MAX_CONVERSATION_BYTES,
  MAX_HTML_BYTES,
  MAX_LABELS,
  MAX_PARTICIPANTS,
  MAX_SNAPSHOT_LIST_ROWS,
  MAX_SNAPSHOT_MESSAGES,
  MAX_SNIPPET_CHARS,
  MAX_SUBJECT_CHARS,
  MAX_TEXT_BYTES,
} from "../shared/constants.ts";
import { sanitizeHtmlAtCapture } from "../shared/html-safety.ts";
import type {
  CaptureSnapshot,
  DateSource,
  ListRowSnapshot,
  MessageAttachment,
  MessageRecord,
  SelectorHealth,
  ThreadSnapshot,
} from "../shared/types.ts";
import { truncateUtf8 } from "../vault/encoding.ts";
import { latestOf, parseGmailDate } from "./dates.ts";
import { fitMessagesToBudget } from "./limits.ts";

function cleanText(value: string | null | undefined): string {
  return (value ?? "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

function textOf(el: Element | null): string {
  return cleanText(el?.textContent);
}

function attrOf(el: Element | null, names: string[]): string {
  if (!el) return "";
  for (const name of names) {
    const value = el.getAttribute(name);
    if (value && value.trim()) return value.trim();
  }
  return "";
}

function readableText(el: Element): string {
  const inner = (el as HTMLElement).innerText;
  if (typeof inner === "string" && inner.trim()) {
    return inner.replace(/\u00a0/g, " ").replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").trim();
  }
  const clone = el.cloneNode(true) as Element;
  for (const hidden of Array.from(clone.querySelectorAll("script, style, template, noscript"))) {
    hidden.remove();
  }
  return (clone.textContent ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function capString(value: string, maxChars: number): string {
  return value.length > maxChars ? value.slice(0, maxChars) : value;
}

function dedupeStrings(values: string[], max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const value = cleanText(raw);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(capString(value, 500));
    if (out.length >= max) break;
  }
  return out;
}

function splitList(value: string): string[] {
  return value
    .split(/[,;]+/)
    .map((part) => cleanText(part))
    .filter(Boolean);
}

/** 64-bit-ish deterministic fallback identity for rows without Gmail thread IDs. */
export function fallbackIdentity(subject: string, participants: string[]): string {
  const input = `${cleanText(subject).toLowerCase()}|${participants
    .map((p) => cleanText(p).toLowerCase())
    .join(",")}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code + i;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `fb:${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

const THREAD_ID_ATTRS = ["data-legacy-thread-id", "data-thread-id", "data-thread-perm-id"];
const THREAD_ID_SELECTOR = THREAD_ID_ATTRS.map((name) => `[${name}]`).join(", ");
const BODY_SELECTOR = ".a3s, [data-message-body]";
const ROW_SELECTOR =
  'tr[data-legacy-thread-id], tr[data-thread-id], tr[data-thread-perm-id], tr.zA, [role="listitem"]';

/**
 * Gmail exposes one thread as hex ("18ab…") or as "#thread-f:<decimal>".
 * Convert to hex so a list row and its opened thread share an identity.
 */
export function normalizeThreadId(raw: string): string {
  const decimal = /^#?thread-f:(\d{1,20})$/.exec(raw);
  return decimal ? BigInt(decimal[1]).toString(16) : raw.replace(/^#/, "");
}

function threadIdFromElement(el: Element | null): string {
  return normalizeThreadId(attrOf(el, THREAD_ID_ATTRS));
}

/** Email bodies are sender-controlled: nothing inside one may act as Gmail metadata. */
function insideBody(el: Element): boolean {
  return Boolean(el.parentElement?.closest(BODY_SELECTOR));
}

function outsideBody(root: Element, selector: string): Element[] {
  return Array.from(root.querySelectorAll(selector)).filter((el) => !insideBody(el));
}

function firstOutsideBody(root: Element, selector: string): Element | null {
  return outsideBody(root, selector)[0] ?? null;
}

/** Thread ID from Gmail's own markup around the open conversation. */
function openThreadId(main: Element, heading: Element | null): string {
  const near = threadIdFromElement(heading) || threadIdFromElement(main);
  if (near) return near;
  const el = outsideBody(main, THREAD_ID_SELECTOR).find((candidate) => !candidate.closest(ROW_SELECTOR));
  return threadIdFromElement(el ?? null);
}

function threadIdFromHash(doc: Document): string | undefined {
  const hash = doc.location?.hash ?? "";
  if (!hash || hash.length > 500) return undefined;
  const path = hash.replace(/^#/, "").split(/[?&]/)[0];
  const parts = path.split("/").filter(Boolean);
  const last = parts[parts.length - 1];
  if (!last || last.length < 10 || last.length > 200) return undefined;
  if (!/^[A-Za-z0-9_-]+$/.test(last)) return undefined;
  if (!/[A-Z]/.test(last) && !/[0-9]/.test(last)) return undefined;
  if (/^(inbox|all|sent|drafts|spam|trash|starred|snoozed|important|scheduled)$/i.test(last)) {
    return undefined;
  }
  return last;
}

interface ParsedDate {
  iso: string;
  source: DateSource;
}

function extractDateFrom(
  root: Element,
  now: number,
  candidates: Array<{ selector: string; attr?: string; source: DateSource }>,
): ParsedDate | null {
  const locale = root.ownerDocument.documentElement.lang || undefined;
  for (const candidate of candidates) {
    const el = root.matches(candidate.selector) ? root : firstOutsideBody(root, candidate.selector);
    if (!el) continue;
    const raw = candidate.attr ? el.getAttribute(candidate.attr) : textOf(el);
    const parsed = parseGmailDate(raw, now, candidate.source, locale);
    if (parsed) return parsed;
  }
  return null;
}

function rowDate(row: Element, now: number): ParsedDate {
  const parsed = extractDateFrom(row, now, [
    { selector: "time[datetime]", attr: "datetime", source: "datetime" },
    { selector: "[data-date]", attr: "data-date", source: "title" },
    { selector: ".xW [title]", attr: "title", source: "title" },
    { selector: ".xW[title]", attr: "title", source: "title" },
    { selector: ".bqy[title]", attr: "title", source: "title" },
    { selector: ".xW [data-tooltip]", attr: "data-tooltip", source: "title" },
    { selector: ".xW", source: "visible" },
    { selector: ".bqy", source: "visible" },
  ]);
  return parsed ?? { iso: new Date(now).toISOString(), source: "capture" };
}

function messageDate(container: Element, now: number): ParsedDate {
  const parsed = extractDateFrom(container, now, [
    { selector: "time[datetime]", attr: "datetime", source: "datetime" },
    { selector: "[data-date]", attr: "data-date", source: "title" },
    { selector: ".g3[title]", attr: "title", source: "title" },
    { selector: ".g3 [title]", attr: "title", source: "title" },
    { selector: ".g3", source: "visible" },
  ]);
  return parsed ?? { iso: new Date(now).toISOString(), source: "capture" };
}

/**
 * Label of the signed-in account. Only Gmail's own header and tab title are
 * used: rows and messages can contain any text a sender chooses.
 */
function extractAccountHint(doc: Document): string | undefined {
  for (const el of doc.querySelectorAll('[data-account-email], [aria-label*="Google Account" i]')) {
    if (el.closest('[role="main"], .a3s, .zA, .adn')) continue;
    const value = cleanText(el.getAttribute("data-account-email") || el.getAttribute("aria-label") || "");
    if (accountEmail(value)) return capString(value, 200);
  }
  // "Inbox (3) - alice@example.com - Gmail", in every language. A subject can
  // come first and contain an address, so the last one counts.
  const titles = Array.from(doc.title.matchAll(/ - ([^\s@]+@[^\s@]+)(?= - )/g));
  const address = titles.at(-1)?.[1];
  return address ? capString(address, 200) : undefined;
}

function findListRows(main: Element): { rows: Element[]; families: string[] } {
  const chosen = new Set<Element>();
  const families = new Set<string>();

  const trRows = Array.from(
    main.querySelectorAll(
      "tr[data-legacy-thread-id], tr[data-thread-id], tr[data-thread-perm-id], tr.zA",
    ),
  );
  for (const row of trRows) {
    chosen.add(row);
    if (threadIdFromElement(row) || row.querySelector("[data-legacy-thread-id], [data-thread-id]")) {
      families.add("list-row:tr-thread-id");
    } else if (row.classList.contains("zA")) {
      families.add("list-row:tr.zA");
    }
  }

  if (chosen.size === 0) {
    for (const item of Array.from(main.querySelectorAll('[role="listitem"]'))) {
      const hasId = Boolean(
        threadIdFromElement(item) ||
          item.querySelector("[data-legacy-thread-id], [data-thread-id]"),
      );
      const hasSubject = Boolean(item.querySelector(".bog"));
      if (hasId || hasSubject) {
        chosen.add(item);
        families.add(hasId ? "list-row:listitem-thread-id" : "list-row:listitem-subject");
      }
    }
  }

  return { rows: Array.from(chosen), families: Array.from(families) };
}

function extractParticipants(row: Element): string[] {
  const emails = Array.from(row.querySelectorAll(".yX [email], .yW [email]"));
  if (emails.length > 0) {
    const values = emails.map((el) => {
      const email = attrOf(el, ["email"]);
      const name = attrOf(el, ["name"]);
      if (email) return name ? `${name} <${email}>` : email;
      return name || textOf(el);
    });
    const deduped = dedupeStrings(values, MAX_PARTICIPANTS);
    if (deduped.length > 0) return deduped;
  }
  const spans = Array.from(row.querySelectorAll(".yX span, .yW span"));
  if (spans.length > 0) {
    const deduped = dedupeStrings(
      spans.map((span) => textOf(span)),
      MAX_PARTICIPANTS,
    );
    if (deduped.length > 0) return deduped;
  }
  const author = textOf(row.querySelector(".yX")) || textOf(row.querySelector(".yW"));
  if (author) return dedupeStrings(splitList(author), MAX_PARTICIPANTS);
  return [];
}

function extractLabels(row: Element): string[] {
  const values: string[] = [];
  for (const el of Array.from(row.querySelectorAll(".at, [data-label]"))) {
    values.push(attrOf(el, ["data-label"]) || textOf(el));
  }
  return dedupeStrings(values, MAX_LABELS).map((label) => capString(label, 200));
}

function extractRow(row: Element, now: number): ListRowSnapshot | null {
  const stableId =
    threadIdFromElement(row) ||
    threadIdFromElement(row.querySelector(THREAD_ID_SELECTOR));
  const subject = capString(
    cleanText(textOf(row.querySelector(".bog")) || attrOf(row, ["data-subject"])),
    MAX_SUBJECT_CHARS,
  );
  const participants = extractParticipants(row);
  const snippet = capString(
    cleanText(textOf(row.querySelector(".y2")) || attrOf(row, ["data-snippet"])),
    MAX_SNIPPET_CHARS,
  );
  if (!subject && participants.length === 0 && !snippet && !stableId) return null;

  const date = rowDate(row, now);
  const starEl = row.querySelector(".T-KT, .starred, [data-starred]");
  let starred = false;
  if (starEl) {
    const aria = (starEl.getAttribute("aria-label") ?? "").toLowerCase();
    const data = starEl.getAttribute("data-starred");
    starred = data === "true" || (aria.includes("starred") && !aria.includes("not starred"));
  }
  const unread =
    row.classList.contains("zE") ||
    row.getAttribute("data-unread") === "true" ||
    Boolean(row.querySelector('[data-unread="true"]'));

  const fallback = !stableId;
  const nativeId = stableId || fallbackIdentity(subject, participants);
  return {
    nativeId: capString(nativeId, 500),
    fallbackId: fallback,
    subject,
    participants,
    snippet,
    labels: extractLabels(row),
    unread,
    starred,
    latestDate: date.iso,
    dateSource: date.source,
  };
}

function findMessageContainers(main: Element): { containers: Element[]; families: string[] } {
  const families: string[] = [];
  const attrEls = outsideBody(main, "[data-message-id], [data-legacy-message-id], [data-message-key]");
  if (attrEls.length > 0) {
    const expanded = attrEls.map((el) => el.closest(".adn") ?? el);
    const unique = dedupeElements(expanded);
    const filtered = unique.filter((candidate) =>
      Boolean(candidate.querySelector(BODY_SELECTOR) || candidate.matches(".a3s")),
    );
    if (filtered.length > 0) {
      families.push("messages:message-id-attr");
      return { containers: dropOuterDuplicates(filtered), families };
    }
  }

  const adn = outsideBody(main, ".adn");
  if (adn.length > 0) {
    families.push("messages:.adn");
    return { containers: dropOuterDuplicates(adn), families };
  }

  const bodies = outsideBody(main, ".a3s");
  if (bodies.length > 0) {
    families.push("messages:.a3s");
    return { containers: dropOuterDuplicates(bodies), families };
  }

  return { containers: [], families };
}

function dedupeElements(elements: Element[]): Element[] {
  const seen = new Set<Element>();
  const out: Element[] = [];
  for (const el of elements) {
    if (!seen.has(el)) {
      seen.add(el);
      out.push(el);
    }
  }
  return out;
}

/** If an outer container contains another selected container, keep the inner one. */
function dropOuterDuplicates(elements: Element[]): Element[] {
  return elements.filter(
    (candidate) => !elements.some((other) => other !== candidate && candidate.contains(other)),
  );
}

function extractFrom(container: Element): string {
  const gd = firstOutsideBody(container, ".gD");
  const explicit = attrOf(gd, ["data-from"]) || attrOf(container, ["data-from"]);
  if (explicit) return capString(cleanText(explicit), 1000);
  if (gd) {
    const email = attrOf(gd, ["email"]);
    const name = attrOf(gd, ["name"]);
    if (email) {
      const visible = cleanText(textOf(gd)) || name;
      return capString(visible && !visible.includes("@") ? `${visible} <${email}>` : name ? `${name} <${email}>` : email, 1000);
    }
    const text = textOf(gd);
    if (text) return capString(text, 1000);
    const title = attrOf(gd, ["title"]);
    if (title) return capString(title, 1000);
  }
  const emailEl = firstOutsideBody(container, "[email]");
  if (emailEl) {
    const email = attrOf(emailEl, ["email"]);
    const name = attrOf(emailEl, ["name"]);
    if (email) return capString(name ? `${name} <${email}>` : email, 1000);
  }
  return capString(cleanText(attrOf(firstOutsideBody(container, "[data-from]"), ["data-from"])), 1000);
}

function extractRecipients(container: Element, which: "data-to" | "data-cc"): string[] {
  const attrValue = attrOf(container, [which]) || attrOf(firstOutsideBody(container, `[${which}]`), [which]);
  if (attrValue) return dedupeStrings(splitList(attrValue), MAX_PARTICIPANTS);
  if (which === "data-to") {
    const g2 = firstOutsideBody(container, ".g2");
    const text = textOf(g2).replace(/^to\s+/i, "");
    if (text) return dedupeStrings(splitList(text), MAX_PARTICIPANTS);
  }
  return [];
}

function extractAttachments(container: Element): MessageAttachment[] {
  const out: MessageAttachment[] = [];
  const seen = new Set<string>();
  for (const el of outsideBody(
    container,
    "[data-attachment-name], .aQH [download], .aQH [data-tooltip]",
  )) {
    const name = cleanText(
      el.getAttribute("data-attachment-name") ||
        el.getAttribute("download") ||
        el.getAttribute("data-tooltip") ||
        textOf(el),
    );
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ name: capString(name, 500) });
    if (out.length >= MAX_ATTACHMENTS) break;
  }
  return out;
}

interface BodyContent {
  source: string;
  text: string;
  html: string;
  truncated: boolean;
}

const EMPTY_BODY: BodyContent = { source: "", text: "", html: "", truncated: false };

/** Sanitizing and layout-dependent text are costly; reuse them while a body is unchanged. */
const bodyCache = new WeakMap<Element, BodyContent>();

function readBody(el: Element, win: Window): BodyContent {
  const source = el.innerHTML;
  const cached = bodyCache.get(el);
  if (cached && cached.source === source) return cached;
  const text = truncateUtf8(readableText(el), MAX_TEXT_BYTES);
  const clean = source.trim() ? sanitizeHtmlAtCapture(source, win) : "";
  const html = truncateUtf8(clean.trim() ? clean : "", MAX_HTML_BYTES);
  const content: BodyContent = {
    source,
    text: text.text,
    html: html.text,
    truncated: text.truncated || html.truncated,
  };
  bodyCache.set(el, content);
  return content;
}

function extractOpenThread(
  doc: Document,
  main: Element,
  now: number,
  accountHint: string | undefined,
): { thread: ThreadSnapshot | null; families: string[]; messagesMatched: number; bodiesMatched: number } {
  const { containers, families } = findMessageContainers(main);
  if (containers.length === 0) {
    return { thread: null, families, messagesMatched: 0, bodiesMatched: 0 };
  }

  const heading = firstOutsideBody(main, "h2.hP, h2[data-thread-subject]");
  let subject = capString(cleanText(textOf(heading)), MAX_SUBJECT_CHARS);
  if (heading) families.push("thread-heading:h2.hP");

  let messagesMatched = 0;
  let bodiesMatched = 0;
  let anyTruncated = false;
  const messages: MessageRecord[] = [];

  for (const container of containers) {
    if (messages.length >= MAX_SNAPSHOT_MESSAGES) {
      anyTruncated = true;
      break;
    }
    const bodyEl =
      container.querySelector(".a3s") ??
      container.querySelector("[data-message-body]") ??
      (container.matches(".a3s") ? container : null);
    const from = extractFrom(container);
    if (!bodyEl && !from) continue;

    messagesMatched += 1;
    if (bodyEl) {
      bodiesMatched += 1;
      if (families.length === 0 || !families.includes("body:.a3s")) families.push("body:.a3s");
    }

    const body = bodyEl ? readBody(bodyEl, doc.defaultView as Window) : EMPTY_BODY;

    const date = messageDate(container, now);
    const msgSubject = capString(cleanText(textOf(firstOutsideBody(container, ".hP"))), MAX_SUBJECT_CHARS);
    const message: MessageRecord = {
      from,
      to: extractRecipients(container, "data-to"),
      cc: extractRecipients(container, "data-cc"),
      bcc: [],
      subject: msgSubject,
      date: date.iso,
      dateSource: date.source,
      truncated: body.truncated,
      attachments: extractAttachments(container),
    };
    const nativeId = attrOf(container, ["data-message-id", "data-legacy-message-id", "data-message-key"]);
    if (nativeId) message.nativeId = capString(nativeId, 500);
    if (body.text) message.text = body.text;
    if (body.html) message.html = body.html;
    messages.push(message);
  }

  if (messages.length === 0) {
    return { thread: null, families, messagesMatched, bodiesMatched };
  }

  if (!subject) {
    const firstWithSubject = messages.find((message) => message.subject);
    subject = firstWithSubject ? firstWithSubject.subject : "";
  }
  for (const message of messages) {
    if (!message.subject) message.subject = subject;
  }

  const participants = dedupeStrings(
    messages.map((message) => message.from).filter(Boolean),
    MAX_PARTICIPANTS,
  );

  const fitted = fitMessagesToBudget(messages, MAX_CONVERSATION_BYTES);
  if (fitted.truncated) anyTruncated = true;

  const latest = latestOf(
    fitted.messages.map((message) => ({
      iso: message.date,
      source: message.dateSource,
    })),
  );

  // The URL token differs from the ID on list rows, so it is only a fallback.
  const stableId = openThreadId(main, heading) || threadIdFromHash(doc);
  const fallback = !stableId;
  const nativeId = capString(stableId || fallbackIdentity(subject, participants), 500);
  if (stableId) families.push("thread-id:stable");

  const thread: ThreadSnapshot = {
    nativeId,
    fallbackId: fallback,
    subject,
    participants,
    latestDate: latest?.iso ?? new Date(now).toISOString(),
    dateSource: latest?.source ?? "capture",
    messages: fitted.messages,
    truncated: anyTruncated,
  };
  void accountHint;
  return { thread, families, messagesMatched, bodiesMatched };
}

/**
 * Extract a normalized snapshot of what Gmail has currently rendered.
 * Read-only: no clicks, scrolling, navigation, timers, or network access.
 */
export function extractGmailSnapshot(
  doc: Document,
  now: number = Date.now(),
): CaptureSnapshot {
  const win = doc.defaultView;
  if (!win) throw new Error("no-window");
  const main = doc.querySelector('[role="main"]') ?? doc.body;
  const account = extractAccountHint(doc);

  const families: string[] = [];
  const { rows, families: rowFamilies } = findListRows(main);
  for (const family of rowFamilies) if (!families.includes(family)) families.push(family);

  const listRows: ListRowSnapshot[] = [];
  const seenRowIds = new Set<string>();
  let fallbackRows = 0;
  for (const row of rows) {
    if (listRows.length >= MAX_SNAPSHOT_LIST_ROWS) break;
    const parsed = extractRow(row, now);
    if (!parsed) continue;
    if (seenRowIds.has(parsed.nativeId)) continue;
    seenRowIds.add(parsed.nativeId);
    if (parsed.fallbackId) fallbackRows += 1;
    listRows.push(parsed);
  }

  const threadResult = extractOpenThread(doc, main, now, account);
  for (const family of threadResult.families) {
    if (!families.includes(family)) families.push(family);
  }

  const health: SelectorHealth = {
    adapterVersion: ADAPTER_VERSION,
    listRowsMatched: listRows.length,
    listRowsFallbackIdentity: fallbackRows,
    threadsMatched: threadResult.thread ? 1 : 0,
    messagesMatched: threadResult.messagesMatched,
    messageBodiesMatched: threadResult.bodiesMatched,
    locatorFamilies: families.slice(0, 20),
  };

  const snapshot: CaptureSnapshot = {
    adapterVersion: ADAPTER_VERSION,
    capturedAt: now,
    listRows,
    openThread: threadResult.thread,
    selectorHealth: health,
  };
  if (account) snapshot.accountHint = account;
  return snapshot;
}
