import { getApi, getExtensionUrl, openOptionsPage } from "../platform/browser.ts";
import type { VaultStatus } from "../shared/types.ts";
import { onBackgroundEvent, reportActivity, sendUi } from "./client.ts";
import { append, byId, clear, describeError, formatBytes, formatTimestamp, make, setMessage } from "./dom.ts";
import { initTheme } from "./theme.ts";

initTheme();

const statusEl = byId("popup-status");
const countsEl = byId("popup-counts");
const messageEl = byId("popup-message");
const openViewerBtn = byId<HTMLButtonElement>("open-viewer");
const captureBtn = byId<HTMLButtonElement>("capture-now");
const lockBtn = byId<HTMLButtonElement>("lock-vault");
const settingsBtn = byId<HTMLButtonElement>("open-settings");

let currentStatus: VaultStatus | null = null;

function addCount(label: string, value: string): void {
  const cell = make("div", { className: "count-cell" });
  append(cell, make("span", { className: "count-label", text: label }), make("span", { className: "count-value", text: value }));
  countsEl.appendChild(cell);
}

function render(status: VaultStatus): void {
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
    addCount("Conversations", "—");
    addCount("Stored size", "—");
    addCount("Last capture", "—");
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

async function refresh(): Promise<void> {
  const result = await sendUi<{ status: VaultStatus }>({ type: "ui.status" });
  if (!result.ok) {
    statusEl.textContent = "Unavailable";
    messageEl.textContent = describeError(result.error);
    return;
  }
  render(result.status);
}

openViewerBtn.addEventListener("click", () => {
  void getApi()
    .tabs.create({ url: getExtensionUrl("ui/viewer.html") })
    .catch(() => setMessage(messageEl, "Could not open the viewer tab.", "error"));
});

settingsBtn.addEventListener("click", () => {
  void openOptionsPage().catch(() => setMessage(messageEl, "Could not open settings.", "error"));
});

captureBtn.addEventListener("click", () => {
  if (!currentStatus?.initialized || currentStatus.locked) return;
  captureBtn.disabled = true;
  setMessage(messageEl, "Requesting a capture from open Gmail tabs…", "muted");
  void sendUi<{ tabs: number; results: number }>({ type: "ui.captureNow" }).then(async (result) => {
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
        `Capture requested from ${result.tabs} Gmail tab${result.tabs === 1 ? "" : "s"} · ${result.results} updated.`,
        "ok",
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
