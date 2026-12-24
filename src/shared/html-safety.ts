import createDOMPurify from "dompurify";

/**
 * Email HTML is hostile input. It is stripped once at capture (reducing what is
 * stored) and sanitized again immediately before display in a trusted extension
 * page, then rendered in a sandboxed iframe with scripts disabled.
 */

export const EMAIL_ALLOWED_TAGS = [
  "p",
  "br",
  "div",
  "span",
  "blockquote",
  "pre",
  "code",
  "ul",
  "ol",
  "li",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "hr",
  "a",
  "small",
  "sub",
  "sup",
  "del",
  "ins",
  "center",
];

// "data-link" and "rel" are written by sanitizeEmailHtml so a second display
// pass is idempotent; data-link values are re-validated against SAFE_LINK_SCHEME.
export const EMAIL_ALLOWED_ATTR = [
  "href",
  "title",
  "colspan",
  "rowspan",
  "dir",
  "lang",
  "align",
  "data-link",
  "rel",
];

export const EMAIL_FORBID_TAGS = [
  "script",
  "style",
  "link",
  "meta",
  "base",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "option",
  "optgroup",
  "img",
  "picture",
  "source",
  "video",
  "audio",
  "track",
  "canvas",
  "svg",
  "math",
  "template",
  "noscript",
  "portal",
  "dialog",
  "marquee",
  "bgsound",
];

export const EMAIL_FORBID_ATTR = [
  "style",
  "src",
  "srcset",
  "action",
  "formaction",
  "background",
  "ping",
  "poster",
  "xlink:href",
  "xmlns",
  "id",
  "class",
  "name",
  "target",
  "onerror",
  "onload",
  "onclick",
];

export const SAFE_LINK_SCHEME = /^(?:https?:|mailto:|tel:)/i;

export interface PurifyLike {
  sanitize(dirty: string, config: Record<string, unknown>): string;
}

type PurifyFactory = (win: Window) => PurifyLike;
const purifierCache = new WeakMap<object, PurifyLike>();

function getPurifier(win: Window): PurifyLike {
  const key = win as unknown as object;
  let purifier = purifierCache.get(key);
  if (!purifier) {
    const factory = createDOMPurify as unknown as PurifyFactory;
    purifier = factory(win);
    purifierCache.set(key, purifier);
  }
  return purifier;
}

export function emailPurifyConfig(): Record<string, unknown> {
  return {
    ALLOWED_TAGS: EMAIL_ALLOWED_TAGS,
    ALLOWED_ATTR: EMAIL_ALLOWED_ATTR,
    FORBID_TAGS: EMAIL_FORBID_TAGS,
    FORBID_ATTR: EMAIL_FORBID_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    // Note: DOMPurify applies ALLOWED_URI_REGEXP to every attribute and would
    // strip benign attributes such as colspan. DOMPurify's default protocol
    // stripping removes script/data URLs, and link destinations are checked
    // explicitly against SAFE_LINK_SCHEME below before becoming data-link.
    KEEP_CONTENT: true,
  };
}

const PLACEHOLDER_SELECTOR = "img,picture,video,audio,object,embed,canvas,svg,iframe,frame";

function replaceMediaWithPlaceholders(container: ParentNode, doc: Document): void {
  const nodes = Array.from(container.querySelectorAll(PLACEHOLDER_SELECTOR));
  for (const node of nodes) {
    const tag = node.tagName.toLowerCase();
    const placeholder = doc.createElement("span");
    placeholder.textContent = tag === "img" || tag === "picture" ? "[image]" : "[embedded content]";
    node.replaceWith(placeholder);
  }
}

/** Capture-time reduction. Not the security boundary; display sanitizes again. */
export function sanitizeHtmlAtCapture(html: string, win: Window = window): string {
  const doc = win.document;
  const template = doc.createElement("template");
  template.innerHTML = html;
  replaceMediaWithPlaceholders(template.content, doc);
  return getPurifier(win).sanitize(template.innerHTML, emailPurifyConfig());
}

/**
 * Display-time sanitizer. Removes href attributes and records only explicitly
 * safe destinations in data-link so clicking never navigates the frame.
 */
export function sanitizeEmailHtml(html: string, win: Window = window): string {
  const doc = win.document;
  const clean = getPurifier(win).sanitize(html, emailPurifyConfig());
  const template = doc.createElement("template");
  template.innerHTML = clean;
  for (const anchor of Array.from(template.content.querySelectorAll("a"))) {
    const href = (anchor.getAttribute("href") ?? "").trim();
    const existing = (anchor.getAttribute("data-link") ?? "").trim();
    anchor.removeAttribute("href");
    anchor.removeAttribute("target");
    anchor.removeAttribute("data-link");
    anchor.removeAttribute("rel");
    const destination = href || existing;
    if (destination.length > 0 && destination.length <= 4096 && SAFE_LINK_SCHEME.test(destination)) {
      anchor.setAttribute("data-link", destination);
      anchor.setAttribute("rel", "noopener noreferrer");
    }
  }
  return template.innerHTML;
}

export function isSafeExternalUrl(url: string): boolean {
  return describeExternalUrl(url) !== null;
}

export interface ExternalLink {
  /** Canonical URL: what is shown is exactly what is opened. */
  href: string;
  /** Where the link really goes; the part users should judge. */
  destination: string;
  warning: string | null;
}

/**
 * Normalize a link for the confirmation prompt. The URL parser percent-encodes
 * text-direction characters and turns lookalike hosts into punycode.
 */
export function describeExternalUrl(url: string): ExternalLink | null {
  if (url.length === 0 || url.length > 4096 || !SAFE_LINK_SCHEME.test(url)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!SAFE_LINK_SCHEME.test(parsed.protocol)) return null;
  if (!/^https?:$/.test(parsed.protocol)) {
    return { href: parsed.href, destination: parsed.protocol === "tel:" ? "Phone call" : "New email", warning: null };
  }
  let warning: string | null = null;
  if (parsed.username || parsed.password) {
    warning = "The text before “@” is not the website. This is a common phishing trick.";
    parsed.username = "";
    parsed.password = "";
  } else if (/(?:^|\.)xn--/.test(parsed.hostname)) {
    warning = "This address uses international characters that can imitate another website.";
  } else if (parsed.protocol === "http:") {
    warning = "This link is not encrypted (http).";
  }
  return { href: parsed.href, destination: parsed.host, warning };
}

/**
 * Render sanitized HTML in a sandboxed iframe. The iframe must be in the DOM
 * with sandbox="allow-same-origin" (no allow-scripts, allow-forms, allow-popups,
 * or allow-top-navigation). Links are inert; the parent intercepts clicks and
 * asks the user before opening an external destination.
 */
export function renderSafeEmailHtml(
  iframe: HTMLIFrameElement,
  rawHtml: string,
  options: { cssUrl?: string; onExternalLink: (url: string) => void; win?: Window },
): void {
  const parentWin = options.win ?? window;
  const clean = sanitizeEmailHtml(rawHtml, parentWin);
  const doc = iframe.contentDocument;
  if (!doc) throw new Error("frame-unavailable");
  const cssLink =
    options.cssUrl &&
    /^(?:chrome-extension|moz-extension):\/\//.test(options.cssUrl)
      ? `<link rel="stylesheet" href="${options.cssUrl.replace(/"/g, "&quot;")}">`
      : "";
  doc.open();
  doc.write(
    `<!doctype html><html><head><meta charset="utf-8">${cssLink}</head><body>${clean}</body></html>`,
  );
  doc.close();
  doc.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const anchor = target && typeof target.closest === "function" ? target.closest("a[data-link]") : null;
    if (!anchor) return;
    event.preventDefault();
    const url = anchor.getAttribute("data-link") ?? "";
    if (isSafeExternalUrl(url)) options.onExternalLink(url);
  });
}
