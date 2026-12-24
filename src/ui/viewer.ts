import { getExtensionUrl, openOptionsPage } from "../platform/browser.ts";
import { describeExternalUrl, renderSafeEmailHtml } from "../shared/html-safety.ts";
import type {
  Conversation,
  ConversationListItem,
  MessageRecord,
  VaultMeta,
  VaultStatus,
} from "../shared/types.ts";
import { accountEmail } from "../shared/account.ts";
import { gmailThreadUrl } from "../shared/gmail-url.ts";
import { AccountMenu, filterByAccount } from "./account-menu.ts";
import { unlockVault } from "./auth.ts";
import { onBackgroundEvent, reportActivity, sendUi } from "./client.ts";
import {
  append,
  button,
  byId,
  clear,
  describeError,
  formatBytes,
  formatRelativeDate,
  formatTimestamp,
  make,
  setMessage,
} from "./dom.ts";
import { renderFiles } from "./files.ts";
import { hidePassphrases, initPassphraseToggles } from "./passphrase-toggle.ts";
import { applyThemeToFrame, initTheme } from "./theme.ts";

initTheme();
initPassphraseToggles();

const statusPill = byId("viewer-status-pill");
const viewerMessage = byId("viewer-message");
const captureBtn = byId<HTMLButtonElement>("capture-now");
const lockBtn = byId<HTMLButtonElement>("lock-vault");
const settingsBtn = byId<HTMLButtonElement>("open-settings");

const notInitializedPanel = byId("not-initialized-panel");
const goSetupBtn = byId<HTMLButtonElement>("go-setup");

const lockedPanel = byId("locked-panel");
const unlockInput = byId<HTMLInputElement>("unlock-passphrase");
const unlockBtn = byId<HTMLButtonElement>("unlock-button");
const unlockMessage = byId("unlock-message");

const viewerPanel = byId("viewer-panel");
const searchInput = byId<HTMLInputElement>("search-input");
const listSummary = byId("list-summary");
const partialFilter = byId<HTMLButtonElement>("partial-filter");
const partialHint = byId("partial-hint");
const conversationList = byId<HTMLUListElement>("conversation-list");
const detailEmpty = byId("detail-empty");
const detailContent = byId("detail-content");

const linkBar = byId("link-bar");
const linkUrlEl = byId("link-url");
const linkHostEl = byId("link-host");
const linkWarningEl = byId("link-warning");
const linkOpenBtn = byId<HTMLButtonElement>("link-open");
const linkCancelBtn = byId<HTMLButtonElement>("link-cancel");

/** Rows drawn at once; more are added on request. */
const LIST_PAGE_SIZE = 150;
/** Wakes a suspended worker so an expired session also clears this page. */
const LOCK_CHECK_INTERVAL_MS = 60000;

const accountMenu = new AccountMenu(() => {
  visibleRows = LIST_PAGE_SIZE;
  void refreshList();
});

type Panel = "viewer" | "locked" | "not-init";

let currentStatus: VaultStatus | null = null;
let headers: ConversationListItem[] = [];
let selectedKey: string | null = null;
let selectedConversation: Conversation | null = null;
let currentLinkUrl = "";
/** Show only conversations whose messages were never saved. */
let partialOnly = false;
let renderedList = "";
let visibleRows = LIST_PAGE_SIZE;
let listSeq = 0;
let detailSeq = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;

function showPanel(panel: Panel): void {
  notInitializedPanel.hidden = panel !== "not-init";
  lockedPanel.hidden = panel !== "locked";
  viewerPanel.hidden = panel !== "viewer";
  captureBtn.disabled = panel !== "viewer";
  lockBtn.disabled = panel !== "viewer";
}

function setPill(text: string, kind: "ok" | "warn" | "muted"): void {
  statusPill.textContent = text;
  statusPill.className = `pill ${kind}`;
}

function updatePill(): void {
  if (!currentStatus || !currentStatus.initialized) {
    setPill("Not set up", "muted");
    return;
  }
  if (currentStatus.locked) {
    setPill("Locked", "warn");
    return;
  }
  const counts = currentStatus.counts;
  setPill(
    `Unlocked · ${counts.conversations} conversation${counts.conversations === 1 ? "" : "s"} · ${formatBytes(counts.bytes)}`,
    "ok",
  );
}

function resetDetailPlaceholder(): void {
  clear(detailEmpty);
  append(
    detailEmpty,
    make("h2", { text: "Select a conversation" }),
    make("p", {
      text: "Partial records contain only what was visible in the conversation list. Open a thread in Gmail while the vault is unlocked and capture again to store its rendered messages.",
    }),
  );
}

function updatePartialFilter(count: number, active: boolean): void {
  partialOnly = active;
  partialFilter.hidden = count === 0 && !active;
  partialFilter.textContent = `Not fully saved (${count})`;
  partialFilter.setAttribute("aria-pressed", String(active));
  partialHint.hidden = !active;
}

partialFilter.addEventListener("click", () => {
  partialOnly = !partialOnly;
  visibleRows = LIST_PAGE_SIZE;
  void refreshList();
});

function clearSensitiveView(): void {
  listSeq += 1;
  detailSeq += 1;
  selectedKey = null;
  selectedConversation = null;
  headers = [];
  renderedList = "";
  visibleRows = LIST_PAGE_SIZE;
  accountMenu.reset();
  updatePartialFilter(0, false);
  hideLinkBar();
  clear(conversationList);
  listSummary.textContent = "";
  searchInput.value = "";
  clear(detailContent);
  detailContent.hidden = true;
  resetDetailPlaceholder();
  detailEmpty.hidden = false;
}

function showLockedView(clearInput: boolean): void {
  // Lock events arrive without a status; unlock() relies on this being current.
  if (currentStatus) currentStatus = { ...currentStatus, locked: true };
  clearSensitiveView();
  clear(viewerMessage);
  showPanel("locked");
  updatePill();
  if (clearInput) {
    unlockInput.value = "";
    hidePassphrases();
  }
}

function hideLinkBar(): void {
  currentLinkUrl = "";
  linkBar.hidden = true;
  linkUrlEl.textContent = "";
  linkHostEl.textContent = "";
  linkWarningEl.textContent = "";
}

function showLinkBar(url: string): void {
  const link = describeExternalUrl(url);
  if (!link) return;
  currentLinkUrl = link.href;
  linkHostEl.textContent = link.destination;
  linkUrlEl.textContent = link.href;
  linkWarningEl.textContent = link.warning ?? "";
  linkWarningEl.hidden = link.warning === null;
  linkBar.hidden = false;
}

linkOpenBtn.addEventListener("click", () => {
  const url = currentLinkUrl;
  hideLinkBar();
  if (url) window.open(url, "_blank", "noopener,noreferrer");
});

linkCancelBtn.addEventListener("click", () => {
  hideLinkBar();
});

function badge(label: string, kind: string): HTMLSpanElement {
  return make("span", { className: `badge ${kind}`, text: label });
}

function markSelected(): void {
  for (const el of Array.from(conversationList.querySelectorAll<HTMLElement>(".conversation-item"))) {
    const selected = el.dataset.key === selectedKey;
    el.classList.toggle("selected", selected);
    if (selected) el.setAttribute("aria-current", "true");
    else el.removeAttribute("aria-current");
  }
}

function renderList(): void {
  const query = searchInput.value.trim();
  // Captures refresh this list often; redraw only when something visible changed.
  const signature = JSON.stringify([query, visibleRows, partialOnly, accountMenu.selected, accountMenu.hasSeveral, headers]);
  if (signature === renderedList) {
    markSelected();
    return;
  }
  renderedList = signature;
  const focusedKey = (document.activeElement as HTMLElement | null)?.dataset?.key;
  clear(conversationList);
  if (headers.length === 0 && partialOnly) {
    listSummary.textContent = "Nothing left to save here.";
    append(conversationList, make("li", { className: "list-empty", text: "Every conversation in this list is fully saved." }));
    return;
  }
  if (headers.length === 0) {
    listSummary.textContent = query
      ? `No captured conversations match “${query}”.`
      : "No conversations captured yet. Open Gmail while unlocked.";
    append(
      conversationList,
      make("li", {
        className: "list-empty",
        text: query
          ? "Try a different search term."
          : "Open https://mail.google.com/ in another tab. Gmail refreshes captured automatically once it has rendered conversations.",
      }),
    );
    return;
  }
  listSummary.textContent = query
    ? `${headers.length} match${headers.length === 1 ? "" : "es"} for “${query}”`
    : `${headers.length} conversation${headers.length === 1 ? "" : "s"} · newest first`;

  for (const item of headers.slice(0, visibleRows)) {
    const li = document.createElement("li");
    const itemBtn = make("button", {
      className: "conversation-item",
      attrs: { type: "button", "data-key": item.key },
    });

    const top = make("div", { className: "conv-top" });
    const subject = make("span", {
      className: `conv-subject${item.unread ? " unread" : ""}`,
      text: item.subject || "(no subject)",
    });
    const badges = make("span", { className: "conv-badges" });
    if (item.starred) badges.appendChild(make("span", { className: "star", text: "★", title: "Starred" }));
    if (item.unread) badges.appendChild(make("span", { className: "unread-mark", text: "●", title: "Unread" }));
    badges.appendChild(
      item.capture === "full" ? badge("FULL", "full") : badge("PARTIAL", "partial"),
    );
    if (item.truncated) badges.appendChild(badge("TRUNCATED", "warn"));
    append(top, subject, badges);

    const people = make("div", {
      className: "conv-people",
      text: item.participants.length > 0 ? item.participants.join(", ") : "Unknown participants",
    });
    const bottom = make("div", { className: "conv-bottom" });
    append(
      bottom,
      make("span", { className: "conv-snippet", text: item.snippet || "No snippet captured." }),
      make("span", { className: "conv-date", text: formatRelativeDate(item.latestDate) }),
    );

    append(itemBtn, top, people, bottom);
    if (accountMenu.selected === null && accountMenu.hasSeveral) {
      const account = accountEmail(item.accountHint) ?? "Unknown account";
      itemBtn.appendChild(make("div", { className: "conv-account", text: account }));
    }
    if (item.labels.length > 0) {
      const labels = make("div", { className: "conv-labels" });
      for (const label of item.labels.slice(0, 6)) {
        labels.appendChild(make("span", { className: "label-chip", text: label }));
      }
      itemBtn.appendChild(labels);
    }
    itemBtn.addEventListener("click", () => {
      void loadDetail(item.key);
    });
    li.appendChild(itemBtn);
    conversationList.appendChild(li);
    if (item.key === focusedKey) itemBtn.focus({ preventScroll: true });
  }
  if (headers.length > visibleRows) {
    const more = make("li");
    const moreBtn = button(`Show more (${headers.length - visibleRows} left)`, undefined, { small: true });
    moreBtn.addEventListener("click", () => {
      visibleRows += LIST_PAGE_SIZE;
      renderList();
    });
    more.appendChild(moreBtn);
    conversationList.appendChild(more);
  }
  markSelected();
}

async function refreshList(): Promise<void> {
  if (!currentStatus || currentStatus.locked || !currentStatus.initialized) return;
  const seq = ++listSeq;
  const query = searchInput.value.trim();
  const result = query
    ? await sendUi<{ headers: ConversationListItem[] }>({ type: "ui.searchConversations", query })
    : await sendUi<{ headers: ConversationListItem[] }>({ type: "ui.listConversations" });
  if (seq !== listSeq) return;
  if (!result.ok) {
    if (result.error === "not-unlocked") {
      showLockedView(true);
      return;
    }
    setMessage(viewerMessage, describeError(result.error), "error");
    return;
  }
  if (!query) accountMenu.update(result.headers);
  headers = filterByAccount(result.headers, accountMenu.selected);
  const partial = headers.filter((item) => item.capture === "partial");
  updatePartialFilter(partial.length, partialOnly);
  if (partialOnly) headers = partial;
  if (selectedKey && !headers.some((item) => item.key === selectedKey)) {
    selectedKey = null;
    selectedConversation = null;
    detailSeq += 1;
    clear(detailContent);
    detailContent.hidden = true;
    resetDetailPlaceholder();
    detailEmpty.hidden = false;
  } else if (selectedConversation?.capture === "partial") {
    const updated = headers.find((item) => item.key === selectedKey);
    if (updated?.capture === "full") {
      // A later capture opened and stored the thread: load its messages.
      void loadDetail(selectedKey as string);
    }
  }
  renderList();
}

function metaRow(label: string, value: string): HTMLElement {
  const row = make("div", { className: "meta-row" });
  append(row, make("dt", { text: label }), make("dd", { text: value }));
  return row;
}

function dateLabel(iso: string, source: string): string {
  if (source === "capture") return `${formatRelativeDate(iso)} (not shown by Gmail; capture time used)`;
  return formatRelativeDate(iso);
}

function renderMessageHtml(
  message: MessageRecord,
  html: string,
  wrap: HTMLElement,
  toggleBtn: HTMLButtonElement,
): void {
  const showing = !wrap.hidden;
  if (showing) {
    clear(wrap);
    wrap.hidden = true;
    toggleBtn.textContent = "Show formatted (sanitized)";
    return;
  }
  clear(wrap);
  const iframe = document.createElement("iframe");
  iframe.className = "email-frame";
  iframe.title = "Sanitized email content";
  // No allow-scripts, forms, popups, or top navigation.
  iframe.setAttribute("sandbox", "allow-same-origin");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  wrap.appendChild(iframe);
  try {
    renderSafeEmailHtml(iframe, html, {
      cssUrl: getExtensionUrl("ui/email.css"),
      onExternalLink: showLinkBar,
    });
    applyThemeToFrame(iframe);
  } catch {
    clear(wrap);
    append(wrap, make("p", { className: "hint", text: "Formatted content could not be rendered." }));
  }
  wrap.hidden = false;
  toggleBtn.textContent = "Hide formatted";
}

function renderMessage(message: MessageRecord, index: number, conversationSubject: string): HTMLElement {
  const card = make("section", { className: "message-card", attrs: { "aria-label": `Message ${index + 1}` } });

  const header = make("header", { className: "message-header" });
  const fromLine = make("div", { className: "message-line" });
  append(
    fromLine,
    make("span", { className: "message-label", text: "From" }),
    make("span", { className: "message-from", text: message.from || "Unknown sender" }),
  );
  const dateLine = make("div", { className: "message-date", text: dateLabel(message.date, message.dateSource) });
  append(header, fromLine, dateLine);
  card.appendChild(header);

  const details = make("div", { className: "message-details" });
  append(
    details,
    make("div", { className: "message-line" }),
  );
  const toLine = details.lastElementChild as HTMLElement;
  append(toLine, make("span", { className: "message-label", text: "To" }), make("span", { text: message.to.join(", ") || "—" }));
  if (message.cc.length > 0) {
    const ccLine = make("div", { className: "message-line" });
    append(ccLine, make("span", { className: "message-label", text: "Cc" }), make("span", { text: message.cc.join(", ") }));
    details.appendChild(ccLine);
  }
  if (message.bcc.length > 0) {
    const bccLine = make("div", { className: "message-line" });
    append(bccLine, make("span", { className: "message-label", text: "Bcc" }), make("span", { text: message.bcc.join(", ") }));
    details.appendChild(bccLine);
  }
  if (message.subject && message.subject !== conversationSubject) {
    const subjectLine = make("div", { className: "message-line" });
    append(
      subjectLine,
      make("span", { className: "message-label", text: "Subject" }),
      make("span", { text: message.subject }),
    );
    details.appendChild(subjectLine);
  }
  card.appendChild(details);

  if (message.truncated) {
    card.appendChild(
      make("p", {
        className: "callout warning",
        text: "This message was truncated to fit snapshot or storage limits.",
      }),
    );
  }

  if (message.attachments.length > 0) {
    const attachments = make("div", { className: "attachments" });
    attachments.appendChild(make("span", { className: "message-label", text: "Attachments" }));
    const list = make("ul", { className: "attachment-list" });
    for (const attachment of message.attachments) {
      const extra = [attachment.size, attachment.mime].filter(Boolean).join(", ");
      list.appendChild(
        make("li", {
          text: `${attachment.name}${extra ? ` (${extra})` : ""} — not saved. Download it in Gmail, then add it under Files.`,
        }),
      );
    }
    append(attachments, list);
    card.appendChild(attachments);
  }

  if (typeof message.html === "string" && message.html.length > 0) {
    const controls = make("div", { className: "format-controls" });
    const toggleBtn = button("Show formatted (sanitized)", undefined, { small: true });
    const wrap = make("div", { className: "message-html" });
    wrap.hidden = true;
    controls.appendChild(toggleBtn);
    controls.appendChild(
      make("span", {
        className: "hint",
        text: "Formatting is sanitized again at display and rendered without scripts. Remote images stay placeholders.",
      }),
    );
    toggleBtn.addEventListener("click", () => {
      renderMessageHtml(message, message.html as string, wrap, toggleBtn);
    });
    append(card, controls, wrap);
  }

  if (typeof message.text === "string" && message.text.length > 0) {
    card.appendChild(make("div", { className: "message-body-label", text: "Plain text" }));
    card.appendChild(make("div", { className: "message-text", text: message.text }));
  } else if (typeof message.html !== "string" || message.html.length === 0) {
    card.appendChild(make("p", { className: "hint", text: "No message content was captured for this message." }));
  } else {
    card.appendChild(make("p", { className: "hint", text: "No plain-text version was captured. Use the formatted view above." }));
  }

  return card;
}

function renderDetail(conversation: Conversation): void {
  hideLinkBar();
  clear(detailContent);

  const header = make("header", { className: "detail-header" });
  const titleRow = make("div", { className: "detail-title-row" });
  const title = make("h2", { className: "detail-subject", text: conversation.subject || "(no subject)" });
  const badges = make("div", { className: "detail-badges" });
  badges.appendChild(
    conversation.capture === "full" ? badge("FULL CAPTURE", "full") : badge("PARTIAL · LIST ROW ONLY", "partial"),
  );
  if (conversation.capture === "full") {
    badges.appendChild(
      badge(
        `${conversation.messageCount} MESSAGE${conversation.messageCount === 1 ? "" : "S"}`,
        "neutral",
      ),
    );
  }
  if (conversation.truncated) badges.appendChild(badge("TRUNCATED", "warn"));
  if (conversation.unread) badges.appendChild(badge("UNREAD", "neutral"));
  if (conversation.starred) badges.appendChild(badge("STARRED", "neutral"));
  if (conversation.fallbackId) {
    badges.appendChild(badge("HEURISTIC ID", "neutral"));
  }
  append(titleRow, title, badges);
  header.appendChild(titleRow);

  const meta = make("dl", { className: "meta-grid" });
  meta.appendChild(
    metaRow("Participants", conversation.participants.length > 0 ? conversation.participants.join(", ") : "Unknown"),
  );
  meta.appendChild(metaRow("Latest date", dateLabel(conversation.latestDate, conversation.dateSource)));
  meta.appendChild(
    metaRow("Captured", `${formatTimestamp(conversation.capturedAt)} · scheme v${conversation.adapterVersion}`),
  );
  meta.appendChild(metaRow("Labels", conversation.labels.join(", ") || "None shown"));
  if (conversation.accountHint) meta.appendChild(metaRow("Account", accountEmail(conversation.accountHint) ?? conversation.accountHint));
  header.appendChild(meta);
  const gmailUrl = gmailThreadUrl(conversation, accountEmail(conversation.accountHint));
  if (gmailUrl) {
    const open = button("Open in Gmail", undefined, { small: true, primary: conversation.capture === "partial" });
    open.classList.add("open-in-gmail");
    open.title = "Opening an unread email in Gmail marks it as read";
    open.addEventListener("click", () => window.open(gmailUrl, "_blank", "noopener,noreferrer"));
    header.appendChild(open);
  }
  detailContent.appendChild(header);
  const key = selectedKey;
  if (key) {
    detailContent.appendChild(
      renderFiles(key, conversation.files ?? [], () => {
        if (selectedKey === key) void loadDetail(key);
      }),
    );
  }

  if (conversation.capture === "partial" || conversation.messages.length === 0) {
    const callout = make("div", { className: "callout partial-callout" });
    append(
      callout,
      make("strong", { text: "Partial capture: conversation-list entry only." }),
      make("p", {
        text: "Only the row Gmail rendered in the conversation list was stored: subject, participants, snippet, labels, flags, and date. No opened-thread messages were captured for this record. Open the thread in Gmail while the vault is unlocked, then capture again.",
      }),
    );
    if (conversation.snippet) {
      const quote = make("blockquote", { className: "snippet-quote", text: conversation.snippet });
      callout.appendChild(quote);
    }
    detailContent.appendChild(callout);
  } else {
    const list = make("div", { className: "message-list" });
    conversation.messages.forEach((message, index) => {
      list.appendChild(renderMessage(message, index, conversation.subject));
    });
    detailContent.appendChild(list);
  }
}

async function loadDetail(key: string): Promise<void> {
  if (!currentStatus || currentStatus.locked) return;
  selectedKey = key;
  markSelected();
  const seq = ++detailSeq;
  const result = await sendUi<{ conversation: Conversation }>({ type: "ui.getConversation", key });
  if (seq !== detailSeq || selectedKey !== key) return;
  if (!result.ok) {
    if (result.error === "not-unlocked") {
      showLockedView(true);
      return;
    }
    selectedConversation = null;
    clear(detailContent);
    detailContent.hidden = true;
    clear(detailEmpty);
    append(
      detailEmpty,
      make("h2", { text: "Could not open conversation" }),
      make("p", { text: describeError(result.error) }),
    );
    detailEmpty.hidden = false;
    setMessage(viewerMessage, describeError(result.error), "error");
    return;
  }
  selectedConversation = result.conversation;
  detailEmpty.hidden = true;
  detailContent.hidden = false;
  renderDetail(result.conversation);
  detailContent.scrollTop = 0;
}

async function fetchStatus(): Promise<VaultStatus | null> {
  const result = await sendUi<{ status: VaultStatus }>({ type: "ui.status" });
  if (!result.ok) {
    setMessage(viewerMessage, describeError(result.error), "error");
    return null;
  }
  currentStatus = result.status;
  updatePill();
  return result.status;
}

async function syncAll(): Promise<void> {
  const status = await fetchStatus();
  if (!status) return;
  if (!status.initialized) {
    showPanel("not-init");
    setPill("Not set up", "muted");
    return;
  }
  if (status.locked) {
    showLockedView(true);
    return;
  }
  showPanel("viewer");
  await refreshList();
  if (selectedKey) {
    await loadDetail(selectedKey);
  }
}

async function refreshUnlocked(): Promise<void> {
  const status = await fetchStatus();
  if (!status) return;
  if (!status.initialized) {
    clearSensitiveView();
    showPanel("not-init");
    return;
  }
  if (status.locked) {
    showLockedView(true);
    return;
  }
  if (viewerPanel.hidden) {
    await syncAll();
    return;
  }
  await refreshList();
}

async function unlock(): Promise<void> {
  if (!currentStatus?.initialized || !currentStatus.locked) return;
  // Always fetch: another page may have changed the passphrase meanwhile.
  const metaResult = await sendUi<{ meta: VaultMeta | null }>({ type: "ui.getVaultMeta" });
  const meta = metaResult.ok ? metaResult.meta : null;
  if (!meta) {
    setMessage(
      unlockMessage,
      currentStatus?.corrupt
        ? "The vault is damaged and cannot be opened. Reset it in Settings to start over."
        : "Vault metadata is unavailable. Reload this page.",
      "error",
    );
    return;
  }
  const passphrase = unlockInput.value;
  if (passphrase.length === 0) {
    setMessage(unlockMessage, "Enter your passphrase.", "error");
    return;
  }
  unlockBtn.disabled = true;
  setMessage(unlockMessage, "Deriving key and unlocking…", "muted");
  const result = await unlockVault(passphrase, meta);
  unlockBtn.disabled = false;
  if (!result.ok) {
    setMessage(unlockMessage, describeError(result.error), "error");
    unlockInput.select();
    return;
  }
  unlockInput.value = "";
  hidePassphrases();
  clear(unlockMessage);
  setMessage(viewerMessage, "Vault unlocked. Showing encrypted records decrypted in memory only.", "ok");
  await fetchStatus();
  showPanel("viewer");
  await refreshList();
}

unlockBtn.addEventListener("click", () => {
  void unlock();
});
unlockInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    void unlock();
  }
});

lockBtn.addEventListener("click", () => {
  void sendUi({ type: "ui.lockVault" }).then((result) => {
    if (!result.ok) {
      setMessage(viewerMessage, describeError(result.error), "error");
      return;
    }
    showLockedView(true);
  });
});

captureBtn.addEventListener("click", () => {
  captureBtn.disabled = true;
  setMessage(viewerMessage, "Requesting a capture from open Gmail tabs…", "muted");
  void sendUi<{ tabs: number; results: number }>({ type: "ui.captureNow" }).then(async (result) => {
    captureBtn.disabled = false;
    if (!result.ok) {
      if (result.error === "not-unlocked") {
        showLockedView(true);
        return;
      }
      setMessage(viewerMessage, describeError(result.error), "error");
      return;
    }
    setMessage(
      viewerMessage,
      result.tabs === 0
        ? "No Gmail tabs are open. Open https://mail.google.com/ and let Gmail render, then capture again."
        : `Capture requested from ${result.tabs} Gmail tab${result.tabs === 1 ? "" : "s"} · ${result.results} succeeded.`,
      result.tabs === 0 ? "muted" : "ok",
    );
    await refreshUnlocked();
  });
});

settingsBtn.addEventListener("click", () => {
  void openOptionsPage().catch(() => setMessage(viewerMessage, "Could not open settings.", "error"));
});

goSetupBtn.addEventListener("click", () => {
  window.location.href = "onboarding.html";
});

searchInput.addEventListener("input", () => {
  if (searchTimer !== undefined) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    searchTimer = undefined;
    visibleRows = LIST_PAGE_SIZE;
    void refreshList();
  }, 180);
});

onBackgroundEvent((event) => {
  if (event.type === "vault.locked") {
    if (viewerPanel.hidden && lockedPanel.hidden) return;
    showLockedView(true);
    setMessage(unlockMessage, "Vault locked. Keys were cleared from memory.", "muted");
    return;
  }
  if (event.type === "vault.updated" || event.type === "vault.unlocked") {
    if (!viewerPanel.hidden || (!lockedPanel.hidden && event.type === "vault.unlocked")) {
      void refreshUnlocked();
    }
  }
});

reportActivity();
setInterval(() => {
  if (viewerPanel.hidden) return;
  void fetchStatus().then((status) => {
    if (status?.locked) showLockedView(true);
  });
}, LOCK_CHECK_INTERVAL_MS);

void syncAll();
