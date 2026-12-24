import {
  getApi,
  openExtensionPage,
  openGmail,
  openOptionsPage,
} from "../platform/browser.ts";
import { GMAIL_URL_PREFIX } from "../shared/protocol.ts";
import type { VaultStatus } from "../shared/types.ts";
import { createVault, readPassphraseInputs } from "./auth.ts";
import { sendUi } from "./client.ts";
import { byId, describeError, setMessage } from "./dom.ts";
import { hidePassphrases, initPassphraseToggles } from "./passphrase-toggle.ts";
import { initTheme } from "./theme.ts";

initTheme();
initPassphraseToggles();

const permissionPanel = byId("permission-panel");
const permissionMessage = byId("permission-message");
const grantAccessBtn = byId<HTMLButtonElement>("grant-access");

const setupPanel = byId("setup-panel");
const newPassphrase = byId<HTMLInputElement>("new-passphrase");
const confirmPassphrase = byId<HTMLInputElement>("confirm-passphrase");
const createBtn = byId<HTMLButtonElement>("create-vault");
const setupMessage = byId("setup-message");

const existingPanel = byId("existing-panel");
const goViewerBtn = byId<HTMLButtonElement>("go-viewer");
const goSettingsBtn = byId<HTMLButtonElement>("go-settings");

const donePanel = byId("done-panel");
const openGmailBtn = byId<HTMLButtonElement>("open-gmail");
const openViewerBtn = byId<HTMLButtonElement>("open-viewer");
const openSettingsBtn = byId<HTMLButtonElement>("open-settings");
const doneMessage = byId("done-message");

const GMAIL_ORIGINS = [`${GMAIL_URL_PREFIX}*`];

async function permissionsGranted(): Promise<boolean> {
  try {
    const api = getApi();
    if (!api.permissions?.contains) return true;
    return Boolean(await api.permissions.contains({ origins: GMAIL_ORIGINS }));
  } catch {
    return false;
  }
}

async function refreshPermission(): Promise<boolean> {
  const granted = await permissionsGranted();
  permissionPanel.hidden = granted;
  return granted;
}

async function refreshLockedState(): Promise<void> {
  const result = await sendUi<{ status: VaultStatus }>({ type: "ui.status" });
  if (!result.ok) {
    setMessage(setupMessage, describeError(result.error), "error");
    return;
  }
  if (result.status.initialized) {
    setupPanel.hidden = true;
    donePanel.hidden = true;
    existingPanel.hidden = false;
  } else {
    existingPanel.hidden = true;
    donePanel.hidden = true;
    setupPanel.hidden = false;
  }
}

async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (navigator.storage && typeof navigator.storage.persist === "function") {
      return await navigator.storage.persist();
    }
  } catch {
    // Persistence is best effort.
  }
  return false;
}

grantAccessBtn.addEventListener("click", () => {
  setMessage(permissionMessage, "Waiting for permission…", "muted");
  void (async () => {
    try {
      const api = getApi();
      const granted = api.permissions?.request
        ? Boolean(await api.permissions.request({ origins: GMAIL_ORIGINS }))
        : true;
      if (granted) {
        setMessage(permissionMessage, "Access granted. Reload any open Gmail tabs.", "ok");
      } else {
        setMessage(permissionMessage, "Access was not granted. Click Allow Gmail to try again.", "error");
      }
    } catch {
      setMessage(permissionMessage, "The browser declined the permission request.", "error");
    }
    await refreshPermission();
  })();
});

createBtn.addEventListener("click", () => {
  const parsed = readPassphraseInputs(window, "new-passphrase", "confirm-passphrase");
  if ("error" in parsed) {
    setMessage(setupMessage, parsed.error, "error");
    return;
  }
  createBtn.disabled = true;
  setMessage(setupMessage, "Deriving key with Argon2id and creating encrypted vault…", "muted");
  // Call persist() while the click still counts as a user gesture.
  const persistPromise = requestPersistentStorage();
  void (async () => {
    const persisted = await persistPromise;
    const result = await createVault(parsed.passphrase);
    createBtn.disabled = false;
    if (!result.ok) {
      setMessage(setupMessage, describeError(result.error), "error");
      return;
    }
    newPassphrase.value = "";
    confirmPassphrase.value = "";
    hidePassphrases();
    setupPanel.hidden = true;
    existingPanel.hidden = true;
    donePanel.hidden = false;
    setMessage(
      doneMessage,
      persisted
        ? "Vault created with persistent storage. Open Gmail to start capturing."
        : "Vault created. Open Gmail to start capturing.",
      "ok",
    );
  })();
});

goViewerBtn.addEventListener("click", () => {
  void openExtensionPage("ui/viewer.html");
});
goSettingsBtn.addEventListener("click", () => {
  void openOptionsPage();
});

openGmailBtn.addEventListener("click", () => {
  void openGmail();
});
openViewerBtn.addEventListener("click", () => {
  void openExtensionPage("ui/viewer.html");
});
openSettingsBtn.addEventListener("click", () => {
  void openOptionsPage();
});
void (async () => {
  await refreshPermission();
  await refreshLockedState();
})();
