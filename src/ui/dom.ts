/** Small DOM helpers. All untrusted content is inserted with textContent. */

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing-element:${id}`);
  return el as T;
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export interface MakeOptions {
  className?: string;
  text?: string;
  attrs?: Record<string, string>;
  title?: string;
}

export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: MakeOptions = {},
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (options.className) el.className = options.className;
  if (options.text !== undefined) el.textContent = options.text;
  if (options.title) el.title = options.title;
  if (options.attrs) {
    for (const [name, value] of Object.entries(options.attrs)) el.setAttribute(name, value);
  }
  return el;
}

export function append(parent: Node, ...children: Array<Node | string>): void {
  for (const child of children) {
    parent.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
}

export function button(
  label: string,
  id?: string,
  options: { primary?: boolean; danger?: boolean; small?: boolean; type?: "button" | "submit" } = {},
): HTMLButtonElement {
  const classes = ["btn"];
  if (options.primary) classes.push("primary");
  if (options.danger) classes.push("danger");
  if (options.small) classes.push("small");
  const btn = make("button", { className: classes.join(" "), text: label });
  btn.type = options.type ?? "button";
  if (id) btn.id = id;
  return btn;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

export function formatTimestamp(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return "never";
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return "unknown";
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return new Date(ms).toISOString();
  }
}

export function formatRelativeDate(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    return new Date(ms).toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return new Date(ms).toISOString();
  }
}

const ERROR_MESSAGES: Record<string, string> = {
  "already-initialized": "A vault already exists. Unlock it in the viewer instead.",
  "not-initialized": "No vault has been created yet. Finish setup first.",
  "not-unlocked": "The vault is locked. Unlock it to continue.",
  "unlock-failed": "Could not unlock. Check the passphrase and try again.",
  "invalid-keys": "The key material was rejected.",
  "empty-passphrase": "Enter a passphrase.",
  "invalid-kdf-params": "Invalid key-derivation parameters.",
  "bad-n-limit": "Conversation limit must be a whole number between 1 and 2,000.",
  "bad-byte-budget": "Byte budget must be between 50 MiB and 5 GiB.",
  "bad-autolock": "Auto-lock must be a whole number of minutes between 1 and 240.",
  "bad-file-limit": "The file limit must be a whole number between 1 and 25 MiB.",
  "file-too-large": "This file is larger than the limit in Settings.",
  "too-many-files": "This conversation already has the maximum number of files.",
  "vault-full": "Not enough room. Raise the byte budget in Settings or remove some files.",
  "unknown-setting": "Unknown setting.",
  "vault-corrupt": "Stored data failed its integrity check and cannot be shown.",
  "weak-passphrase": "This passphrase is too short or easy to guess.",
  "bad-rewrap": "The passphrase was changed elsewhere. Reload this page and try again.",
  "storage-failed": "Browser storage rejected the operation.",
  "capture-disabled": "Capture is turned off in settings.",
  "capture-timeout": "Gmail did not respond in time.",
  "budget-unfit": "The record could not fit within the byte budget.",
  "not-found": "Conversation not found.",
  "bad-request": "Invalid request.",
  "forbidden": "Request rejected.",
  "internal-error": "Unexpected internal error.",
  "extract-failed": "Could not read the Gmail page.",
};

export function describeError(code: string | undefined): string {
  if (!code) return ERROR_MESSAGES["internal-error"];
  return ERROR_MESSAGES[code] ?? `Error: ${code}`;
}

export function setMessage(el: Element | null, text: string, kind: "error" | "ok" | "muted" = "muted"): void {
  if (!el) return;
  el.textContent = text;
  el.className = `message ${kind}`;
}
