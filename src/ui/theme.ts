/**
 * Light/dark appearance. "system" follows the device and is the default.
 * The choice is not mail data, so it lives in its own small database: it works
 * while the vault is locked and survives a vault reset.
 */
export type Theme = "system" | "light" | "dark";

const DB_NAME = "gmail-offline-ui";
const STORE = "preferences";
const KEY = "theme";
const CHANNEL = "gmail-offline-theme";

export function parseTheme(value: unknown): Theme {
  return value === "light" || value === "dark" ? value : "system";
}

/** What the toggle switches to: the opposite of what is on screen. */
export function oppositeTheme(theme: Theme, deviceIsDark: boolean): "light" | "dark" {
  const dark = theme === "system" ? deviceIsDark : theme === "dark";
  return dark ? "light" : "dark";
}

/** Toggling back to the device's own mode resumes following the device. */
export function nextTheme(theme: Theme, deviceIsDark: boolean): Theme {
  const next = oppositeTheme(theme, deviceIsDark);
  return next === (deviceIsDark ? "dark" : "light") ? "system" : next;
}

function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      tx.oncomplete = () => {
        db.close();
        resolve(request.result);
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

export async function loadTheme(): Promise<Theme> {
  try {
    return parseTheme(await withStore("readonly", (store) => store.get(KEY)));
  } catch {
    return "system";
  }
}

export async function saveTheme(theme: Theme): Promise<void> {
  await withStore("readwrite", (store) => store.put(theme, KEY));
}

/** Without the attribute, the stylesheets follow the device setting. */
export function applyThemeTo(root: HTMLElement, theme: Theme): void {
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
}

let current: Theme = "system";

/** Match a rendered email frame to the page around it. */
export function applyThemeToFrame(frame: HTMLIFrameElement): void {
  const root = frame.contentDocument?.documentElement;
  if (root) applyThemeTo(root, current);
}

/** Apply the saved theme and connect the page's toggle. */
export function initTheme(): void {
  const device = window.matchMedia("(prefers-color-scheme: dark)");
  const toggle = document.getElementById("theme-toggle") as HTMLButtonElement | null;
  const channel = new BroadcastChannel(CHANNEL);
  let changed = false;

  const render = (): void => {
    applyThemeTo(document.documentElement, current);
    document.querySelectorAll<HTMLIFrameElement>("iframe.email-frame").forEach(applyThemeToFrame);
    if (toggle) {
      const label = `Switch to ${oppositeTheme(current, device.matches)} mode`;
      toggle.title = label;
      toggle.setAttribute("aria-label", label);
    }
  };
  const choose = (theme: Theme): void => {
    changed = true;
    current = theme;
    render();
    channel.postMessage(theme);
    // If saving fails, the choice still applies to the open pages.
    void saveTheme(theme).catch(() => undefined);
  };

  toggle?.addEventListener("click", () => choose(nextTheme(current, device.matches)));
  device.addEventListener("change", render);
  channel.addEventListener("message", (event) => {
    changed = true;
    current = parseTheme(event.data);
    render();
  });

  render();
  void loadTheme().then((theme) => {
    if (changed) return;
    current = theme;
    render();
  });
}
