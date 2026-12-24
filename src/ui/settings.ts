import type { VaultMeta, VaultStatus } from "../shared/types.ts";
import { passphraseProblem, rewrapVault } from "./auth.ts";
import { onBackgroundEvent, reportActivity, sendUi } from "./client.ts";
import { byId, clear, describeError, formatBytes, setMessage } from "./dom.ts";
import { hidePassphrases, initPassphraseToggles } from "./passphrase-toggle.ts";
import { initTheme } from "./theme.ts";

initTheme();
initPassphraseToggles();

/** Hidden until a vault is known to exist. */
const settingsRoot = byId("settings-root");
const globalMessage = byId("settings-message");

const lockedNote = byId("locked-note");
const limitsFields = byId("limits-fields");
const nLimitInput = byId<HTMLInputElement>("n-limit");
const byteBudgetInput = byId<HTMLInputElement>("byte-budget-mib");
const autoLockInput = byId<HTMLInputElement>("auto-lock-minutes");
const captureEnabledInput = byId<HTMLInputElement>("capture-enabled");
const fileLimitInput = byId<HTMLInputElement>("file-limit-mib");
const remindUnlockInput = byId<HTMLInputElement>("remind-unlock");
const saveSettingsBtn = byId<HTMLButtonElement>("save-settings");
const limitsMessage = byId("limits-message");

const storageEstimate = byId("storage-estimate");
const persistStatus = byId("persist-status");
const persistBtn = byId<HTMLButtonElement>("persist-storage");

const passphraseLockedNote = byId("passphrase-locked-note");
const passphraseFields = byId("passphrase-fields");
const currentPassphrase = byId<HTMLInputElement>("current-passphrase");
const newPassphrase = byId<HTMLInputElement>("new-passphrase");
const confirmPassphrase = byId<HTMLInputElement>("confirm-passphrase");
const changePassphraseBtn = byId<HTMLButtonElement>("change-passphrase");
const passphraseMessage = byId("passphrase-message");

const diagnosticsOutput = byId("diagnostics-output");
const refreshDiagnosticsBtn = byId<HTMLButtonElement>("refresh-diagnostics");

const resetConfirm = byId<HTMLInputElement>("reset-confirm");
const resetBtn = byId<HTMLButtonElement>("reset-vault");
const resetMessage = byId("reset-message");

let currentStatus: VaultStatus | null = null;
let currentMeta: VaultMeta | null = null;

function applySettingsToForm(status: VaultStatus): void {
  const settings = status.settings;
  nLimitInput.value = String(settings.nLimit);
  byteBudgetInput.value = String(Math.round(settings.byteBudget / (1024 * 1024)));
  autoLockInput.value = String(settings.autoLockMinutes);
  captureEnabledInput.checked = settings.captureEnabled;
  fileLimitInput.value = String(settings.fileLimitMiB);
  remindUnlockInput.checked = settings.remindUnlock;
}

function renderStatus(status: VaultStatus): void {
  currentStatus = status;
  lockedNote.hidden = !status.locked;
  limitsFields.hidden = status.locked;
  if (status.locked) {
    lockedNote.textContent = status.corrupt
      ? "The vault is damaged and cannot be opened. Reset it below to start over."
      : "The vault is locked. Unlock it in the viewer to change these settings. Resetting the vault is available below even while locked.";
  } else {
    applySettingsToForm(status);
  }
  passphraseFields.hidden = status.locked;
  passphraseLockedNote.hidden = !status.locked;
  resetBtn.disabled = resetConfirm.value !== "RESET";
}

/** Returns false when there is no vault: setup replaces this page. */
async function refreshStatus(): Promise<boolean> {
  const result = await sendUi<{ status: VaultStatus }>({ type: "ui.status" });
  if (!result.ok) {
    setMessage(globalMessage, describeError(result.error), "error");
    settingsRoot.hidden = false;
    return true;
  }
  if (!result.status.initialized) {
    settingsRoot.hidden = true;
    // replace() keeps the Back button from returning here.
    window.location.replace("onboarding.html");
    return false;
  }
  renderStatus(result.status);
  settingsRoot.hidden = false;
  const meta = await sendUi<{ meta: VaultMeta | null }>({ type: "ui.getVaultMeta" });
  currentMeta = meta.ok ? meta.meta : null;
  return true;
}

async function refreshStorage(): Promise<void> {
  try {
    if (navigator.storage && typeof navigator.storage.estimate === "function") {
      const estimate = await navigator.storage.estimate();
      const usage = typeof estimate.usage === "number" ? formatBytes(estimate.usage) : "unknown";
      const quota = typeof estimate.quota === "number" ? formatBytes(estimate.quota) : "unknown";
      storageEstimate.textContent = `Origin usage: ${usage} of ${quota} available quota (shared with other extension data).`;
    } else {
      storageEstimate.textContent = "Storage estimate is unavailable in this browser.";
    }
    if (navigator.storage && typeof navigator.storage.persisted === "function") {
      const persisted = await navigator.storage.persisted();
      persistStatus.textContent = persisted
        ? "Persistent storage: granted. The browser will not evict this origin automatically."
        : "Persistent storage: not granted. Storage may be evicted under disk pressure.";
    } else {
      persistStatus.textContent = "Persistent storage API is unavailable.";
    }
  } catch {
    storageEstimate.textContent = "Storage estimate is unavailable.";
    persistStatus.textContent = "Persistent storage status is unavailable.";
  }
}

async function refreshDiagnostics(): Promise<void> {
  const [statusResult, diagResult] = await Promise.all([
    sendUi<{ status: VaultStatus }>({ type: "ui.status" }),
    sendUi<{ diagnostics: Record<string, unknown> }>({ type: "ui.getDiagnostics" }),
  ]);
  const payload: Record<string, unknown> = {};
  if (statusResult.ok) {
    payload.counts = statusResult.status.counts;
    payload.settings = statusResult.status.settings;
    payload.initialized = statusResult.status.initialized;
    payload.locked = statusResult.status.locked;
  } else {
    payload.statusError = statusResult.error;
  }
  if (diagResult.ok) {
    payload.diagnostics = diagResult.diagnostics;
  } else {
    payload.diagnosticsError = diagResult.error;
  }
  diagnosticsOutput.textContent = JSON.stringify(payload, null, 2);
}

saveSettingsBtn.addEventListener("click", () => {
  if (!currentStatus?.initialized || currentStatus.locked) return;
  const nLimit = Number(nLimitInput.value);
  const budgetMiB = Number(byteBudgetInput.value);
  const autoLockMinutes = Number(autoLockInput.value);
  if (!Number.isInteger(nLimit) || nLimit < 1 || nLimit > 2000) {
    setMessage(limitsMessage, "Conversation limit must be a whole number between 1 and 2,000.", "error");
    return;
  }
  if (!Number.isInteger(budgetMiB) || budgetMiB < 50 || budgetMiB > 5120) {
    setMessage(limitsMessage, "Byte budget must be a whole number between 50 and 5,120 MiB.", "error");
    return;
  }
  if (!Number.isInteger(autoLockMinutes) || autoLockMinutes < 1 || autoLockMinutes > 240) {
    setMessage(limitsMessage, "Auto-lock must be a whole number between 1 and 240 minutes.", "error");
    return;
  }
  const fileLimitMiB = Number(fileLimitInput.value);
  if (!Number.isInteger(fileLimitMiB) || fileLimitMiB < 1 || fileLimitMiB > 25) {
    setMessage(limitsMessage, describeError("bad-file-limit"), "error");
    return;
  }
  saveSettingsBtn.disabled = true;
  void sendUi<{ settings: VaultStatus["settings"] }>({
    type: "ui.updateSettings",
    patch: {
      nLimit,
      byteBudget: budgetMiB * 1024 * 1024,
      autoLockMinutes,
      captureEnabled: captureEnabledInput.checked,
      fileLimitMiB,
      remindUnlock: remindUnlockInput.checked,
    },
  }).then(async (result) => {
    saveSettingsBtn.disabled = false;
    if (!result.ok) {
      setMessage(limitsMessage, describeError(result.error), "error");
      return;
    }
    setMessage(limitsMessage, "Limits saved. Older conversations were evicted if needed.", "ok");
    await refreshStatus();
    await refreshDiagnostics();
  });
});

persistBtn.addEventListener("click", () => {
  void (async () => {
    try {
      if (navigator.storage && typeof navigator.storage.persist === "function") {
        const granted = await navigator.storage.persist();
        setMessage(
          globalMessage,
          granted ? "Persistent storage granted." : "Persistent storage was not granted.",
          granted ? "ok" : "muted",
        );
      } else {
        setMessage(globalMessage, "Persistent storage is unavailable in this browser.", "muted");
      }
    } catch {
      setMessage(globalMessage, "Could not request persistent storage.", "error");
    }
    await refreshStorage();
  })();
});

changePassphraseBtn.addEventListener("click", () => {
  if (!currentMeta || !currentStatus?.initialized || currentStatus.locked) return;
  const current = currentPassphrase.value;
  const next = newPassphrase.value;
  const confirm = confirmPassphrase.value;
  if (!current) {
    setMessage(passphraseMessage, "Enter the current passphrase.", "error");
    return;
  }
  const problem = passphraseProblem(next);
  if (problem) {
    setMessage(passphraseMessage, problem, "error");
    return;
  }
  if (next !== confirm) {
    setMessage(passphraseMessage, "New passphrases do not match.", "error");
    return;
  }
  changePassphraseBtn.disabled = true;
  clear(passphraseMessage);
  setMessage(passphraseMessage, "Verifying and re-encrypting the vault with a new key. Keep this page open…", "muted");
  void rewrapVault(currentMeta, current, next).then((result) => {
    changePassphraseBtn.disabled = false;
    if (!result.ok) {
      setMessage(passphraseMessage, describeError(result.error), "error");
      return;
    }
    currentPassphrase.value = "";
    newPassphrase.value = "";
    confirmPassphrase.value = "";
    hidePassphrases();
    setMessage(passphraseMessage, "Passphrase changed. The vault was re-encrypted with a new key.", "ok");
    void refreshStatus();
  });
});

refreshDiagnosticsBtn.addEventListener("click", () => {
  void refreshDiagnostics();
});

resetConfirm.addEventListener("input", () => {
  resetBtn.disabled = !currentStatus?.initialized || resetConfirm.value !== "RESET";
});

resetBtn.addEventListener("click", () => {
  if (resetConfirm.value !== "RESET" || !currentStatus?.initialized) return;
  resetBtn.disabled = true;
  void sendUi({ type: "ui.resetVault" }).then(async (result) => {
    if (!result.ok) {
      setMessage(resetMessage, describeError(result.error), "error");
      resetBtn.disabled = false;
      return;
    }
    // Setup takes over now that there is no vault.
    await refreshStatus();
  });
});

reportActivity();
onBackgroundEvent(() => {
  void refreshStatus().then((exists) => {
    if (exists) void refreshDiagnostics();
  });
});

void (async () => {
  if (!(await refreshStatus())) return;
  await refreshStorage();
  await refreshDiagnostics();
})();
