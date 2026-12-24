"use strict";
(() => {
  // src/platform/browser.ts
  function getApi() {
    const globalObject = globalThis;
    const api = globalObject.browser ?? globalObject.chrome;
    if (!api) throw new Error("extension-api-unavailable");
    return api;
  }
  function getExtensionUrl(path) {
    return String(getApi().runtime.getURL(path));
  }
  async function openOptionsPage() {
    const api = getApi();
    await api.runtime.openOptionsPage();
  }

  // src/shared/protocol.ts
  function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  // src/ui/client.ts
  async function sendUi(message) {
    try {
      const api = getApi();
      const response = await api.runtime.sendMessage(message);
      if (!isRecord(response)) return { ok: false, error: "internal-error" };
      if (response.ok === true) return response;
      const error = typeof response.error === "string" ? response.error : "internal-error";
      return { ok: false, error };
    } catch {
      return { ok: false, error: "internal-error" };
    }
  }
  function onBackgroundEvent(listener) {
    try {
      const api = getApi();
      api.runtime.onMessage.addListener((message) => {
        if (isRecord(message) && (message.type === "vault.locked" || message.type === "vault.unlocked" || message.type === "vault.updated")) {
          listener({ type: message.type });
        }
      });
    } catch {
    }
  }
  var ACTIVITY_REPORT_INTERVAL_MS = 3e4;
  function reportActivity() {
    let last = 0;
    const report = () => {
      const now = Date.now();
      if (now - last < ACTIVITY_REPORT_INTERVAL_MS) return;
      last = now;
      void sendUi({ type: "ui.activity" });
    };
    for (const type of ["pointerdown", "keydown", "wheel"]) {
      document.addEventListener(type, report, { capture: true, passive: true });
    }
  }

  // src/ui/dom.ts
  function byId(id) {
    const el = document.getElementById(id);
    if (!el) throw new Error(`missing-element:${id}`);
    return el;
  }
  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }
  function make(tag, options = {}) {
    const el = document.createElement(tag);
    if (options.className) el.className = options.className;
    if (options.text !== void 0) el.textContent = options.text;
    if (options.title) el.title = options.title;
    if (options.attrs) {
      for (const [name, value] of Object.entries(options.attrs)) el.setAttribute(name, value);
    }
    return el;
  }
  function append(parent, ...children) {
    for (const child of children) {
      parent.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
  }
  function formatBytes(bytes) {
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
  function formatTimestamp(value) {
    if (value === null || value === void 0) return "never";
    const ms = typeof value === "number" ? value : Date.parse(value);
    if (!Number.isFinite(ms)) return "unknown";
    try {
      return new Date(ms).toLocaleString();
    } catch {
      return new Date(ms).toISOString();
    }
  }
  var ERROR_MESSAGES = {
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
    "extract-failed": "Could not read the Gmail page."
  };
  function describeError(code) {
    if (!code) return ERROR_MESSAGES["internal-error"];
    return ERROR_MESSAGES[code] ?? `Error: ${code}`;
  }
  function setMessage(el, text, kind = "muted") {
    if (!el) return;
    el.textContent = text;
    el.className = `message ${kind}`;
  }

  // src/ui/theme.ts
  var DB_NAME = "gmail-offline-ui";
  var STORE = "preferences";
  var KEY = "theme";
  var CHANNEL = "gmail-offline-theme";
  function parseTheme(value) {
    return value === "light" || value === "dark" ? value : "system";
  }
  function oppositeTheme(theme, deviceIsDark) {
    const dark = theme === "system" ? deviceIsDark : theme === "dark";
    return dark ? "light" : "dark";
  }
  function nextTheme(theme, deviceIsDark) {
    const next = oppositeTheme(theme, deviceIsDark);
    return next === (deviceIsDark ? "dark" : "light") ? "system" : next;
  }
  function withStore(mode, run) {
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
  async function loadTheme() {
    try {
      return parseTheme(await withStore("readonly", (store) => store.get(KEY)));
    } catch {
      return "system";
    }
  }
  async function saveTheme(theme) {
    await withStore("readwrite", (store) => store.put(theme, KEY));
  }
  function applyThemeTo(root, theme) {
    if (theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
  }
  var current = "system";
  function applyThemeToFrame(frame) {
    const root = frame.contentDocument?.documentElement;
    if (root) applyThemeTo(root, current);
  }
  function initTheme() {
    const device = window.matchMedia("(prefers-color-scheme: dark)");
    const toggle = document.getElementById("theme-toggle");
    const channel = new BroadcastChannel(CHANNEL);
    let changed = false;
    const render2 = () => {
      applyThemeTo(document.documentElement, current);
      document.querySelectorAll("iframe.email-frame").forEach(applyThemeToFrame);
      if (toggle) {
        const label = `Switch to ${oppositeTheme(current, device.matches)} mode`;
        toggle.title = label;
        toggle.setAttribute("aria-label", label);
      }
    };
    const choose = (theme) => {
      changed = true;
      current = theme;
      render2();
      channel.postMessage(theme);
      void saveTheme(theme).catch(() => void 0);
    };
    toggle?.addEventListener("click", () => choose(nextTheme(current, device.matches)));
    device.addEventListener("change", render2);
    channel.addEventListener("message", (event) => {
      changed = true;
      current = parseTheme(event.data);
      render2();
    });
    render2();
    void loadTheme().then((theme) => {
      if (changed) return;
      current = theme;
      render2();
    });
  }

  // src/ui/popup.ts
  initTheme();
  var statusEl = byId("popup-status");
  var countsEl = byId("popup-counts");
  var messageEl = byId("popup-message");
  var openViewerBtn = byId("open-viewer");
  var captureBtn = byId("capture-now");
  var lockBtn = byId("lock-vault");
  var settingsBtn = byId("open-settings");
  var currentStatus = null;
  function addCount(label, value) {
    const cell = make("div", { className: "count-cell" });
    append(cell, make("span", { className: "count-label", text: label }), make("span", { className: "count-value", text: value }));
    countsEl.appendChild(cell);
  }
  function render(status) {
    currentStatus = status;
    clear(countsEl);
    if (!status.initialized) {
      statusEl.textContent = "No vault yet";
      messageEl.textContent = "Finish setup to choose a passphrase and start capturing.";
      captureBtn.disabled = true;
      lockBtn.disabled = true;
      return;
    }
    if (status.locked) {
      statusEl.textContent = status.corrupt ? "Damaged" : "Locked";
      if (status.corrupt) messageEl.textContent = "The vault cannot be opened. Reset it in Settings to start over.";
      lockBtn.disabled = true;
      captureBtn.disabled = true;
      addCount("Conversations", "\u2014");
      addCount("Stored size", "\u2014");
      addCount("Last capture", "\u2014");
      return;
    }
    statusEl.textContent = "Unlocked";
    lockBtn.disabled = false;
    captureBtn.disabled = !status.settings.captureEnabled;
    addCount("Conversations", String(status.counts.conversations));
    addCount("Partial / Full", `${status.counts.partial} / ${status.counts.full}`);
    addCount("Stored size", formatBytes(status.counts.bytes));
    addCount("Last capture", formatTimestamp(status.lastCaptureAt));
    if (!status.settings.captureEnabled) {
      messageEl.textContent = "Capture is turned off in settings.";
    } else if (status.lastError) {
      messageEl.textContent = `Last capture issue: ${status.lastError}`;
    }
  }
  async function refresh() {
    const result = await sendUi({ type: "ui.status" });
    if (!result.ok) {
      statusEl.textContent = "Unavailable";
      messageEl.textContent = describeError(result.error);
      return;
    }
    render(result.status);
  }
  openViewerBtn.addEventListener("click", () => {
    void getApi().tabs.create({ url: getExtensionUrl("ui/viewer.html") }).catch(() => setMessage(messageEl, "Could not open the viewer tab.", "error"));
  });
  settingsBtn.addEventListener("click", () => {
    void openOptionsPage().catch(() => setMessage(messageEl, "Could not open settings.", "error"));
  });
  captureBtn.addEventListener("click", () => {
    if (!currentStatus?.initialized || currentStatus.locked) return;
    captureBtn.disabled = true;
    setMessage(messageEl, "Requesting a capture from open Gmail tabs\u2026", "muted");
    void sendUi({ type: "ui.captureNow" }).then(async (result) => {
      captureBtn.disabled = false;
      if (!result.ok) {
        setMessage(messageEl, describeError(result.error), "error");
        return;
      }
      if (result.tabs === 0) {
        setMessage(messageEl, "No Gmail tabs are open. Open https://mail.google.com/ and try again.", "muted");
      } else {
        setMessage(
          messageEl,
          `Capture requested from ${result.tabs} Gmail tab${result.tabs === 1 ? "" : "s"} \xB7 ${result.results} updated.`,
          "ok"
        );
      }
      await refresh();
    });
  });
  lockBtn.addEventListener("click", () => {
    void sendUi({ type: "ui.lockVault" }).then(async (result) => {
      if (!result.ok) {
        setMessage(messageEl, describeError(result.error), "error");
        return;
      }
      setMessage(messageEl, "Vault locked. Keys were cleared.", "ok");
      await refresh();
    });
  });
  onBackgroundEvent(() => {
    void refresh();
  });
  reportActivity();
  void refresh();
})();
