import {
  ACTIVITY_STORAGE_KEY,
  CAPTURE_MIN_INTERVAL_MS,
  CAPTURE_TIMEOUT_MS,
  MAX_FILE_LIMIT_MIB,
  SESSION_STORAGE_KEY,
} from "../shared/constants.ts";
import {
  GMAIL_URL_PREFIX,
  isContentMessage,
  isFingerprint,
  isRecord,
  isUiMessage,
  type BackgroundEvent,
  type ContentMessage,
  type UiMessage,
} from "../shared/protocol.ts";
import type { CaptureSnapshot, KeyBundle } from "../shared/types.ts";
import { cleanFileName } from "../shared/file-name.ts";
import { validateSnapshot } from "../shared/validate.ts";
import {
  configureSessionAccess,
  getApi,
  getExtensionOrigin,
  getSessionValue,
  onCommand,
  onIdleStateChanged,
  onInstalled,
  onRuntimeMessage,
  onStartup,
  openExtensionPage,
  queryGmailTabIds,
  removeSessionValue,
  runtimeSendMessage,
  sendTabMessage,
  setBadge,
  setIdleDetectionInterval,
  setSessionValue,
} from "../platform/browser.ts";
import { base64ToBytes, bytesToBase64 } from "../vault/encoding.ts";
import { openVaultStore, type VaultStore } from "../vault/store.ts";
import { Vault, VaultError } from "../vault/vault.ts";

/** Gmail events that show the user is present, unlike mail arriving on its own. */
const USER_ACTIVITY: ReadonlySet<string> = new Set(["navigation", "visibility", "focus", "restore"]);
const ACTIVITY_SAVE_INTERVAL_MS = 15000;

interface StoredSession {
  vaultId: string;
  keyVersion: number;
  keys: KeyBundle;
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[a-z0-9-]{1,64}$/.test(code)) return code;
  }
  return "internal-error";
}

function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

function makeRequestId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

export class Coordinator {
  private store: VaultStore | null = null;
  private vault: Vault | null = null;
  private initPromise: Promise<void> | null = null;

  private trackedTabs = new Map<number, number>();
  private inFlight = new Map<number, Promise<boolean>>();
  private dirtyTabs = new Set<number>();
  private delayedTabs = new Set<number>();
  private lastRequestAt = new Map<number, number>();
  private captureGeneration = 0;
  /** Last snapshot applied per tab; cleared whenever it might no longer be stored. */
  private fingerprints = new Map<number, string>();

  private lastActivityAt = 0;
  private activitySavedAt = 0;
  private expiryTimer: ReturnType<typeof setTimeout> | undefined;
  private searches = new Map<string, number>();

  registerListeners(): void {
    onRuntimeMessage((message, sender) => this.handleMessage(message, sender));
    onIdleStateChanged((state) => {
      if (state === "idle" || state === "locked") {
        void this.lockVault().catch(() => undefined);
      }
    });
    onCommand((command) => {
      void this.handleCommand(command);
    });
    onInstalled((details) => {
      void this.ensureInit()
        .then(() => {
          if (details?.reason === "install") return openExtensionPage("ui/onboarding.html");
          return undefined;
        })
        .catch(() => undefined);
    });
    onStartup(() => {
      void this.ensureInit().catch(() => undefined);
    });
  }

  ensureInit(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.initialize().catch((error) => {
        this.initPromise = null;
        throw error;
      });
    }
    return this.initPromise;
  }

  private async initialize(): Promise<void> {
    await configureSessionAccess();
    this.store = await openVaultStore();
    this.vault = new Vault(this.store);
    await this.vault.load();
    await this.applyIdleInterval();

    if (this.vault.isInitialized()) {
      const session = await getSessionValue<StoredSession>(SESSION_STORAGE_KEY);
      const meta = this.vault.getMeta();
      const usable =
        session &&
        meta &&
        session.vaultId === meta.vaultId &&
        session.keyVersion === meta.keyVersion &&
        isRecord(session.keys);
      if (usable) {
        // Without an activity time the session's age is unknown: treat it as expired.
        this.lastActivityAt = (await getSessionValue<number>(ACTIVITY_STORAGE_KEY)) ?? 0;
        try {
          if (this.isExpired()) throw new VaultError("not-unlocked");
          await this.vault.unlock(session.keys);
          this.armExpiryTimer();
        } catch {
          await this.clearSession();
          this.vault.lock();
        }
      } else if (session !== undefined) {
        // Session material that does not match the stored vault can never be
        // used; clear it instead of leaving stale key material in memory.
        await this.clearSession();
      }
    } else {
      await this.clearSession();
    }
    await this.updateBadge();
  }

  private async applyIdleInterval(): Promise<void> {
    if (!this.vault) return;
    const settings = this.vault.getSettings();
    setIdleDetectionInterval(settings.autoLockMinutes * 60);
  }

  private async updateBadge(): Promise<void> {
    const vault = this.vault;
    if (!vault || !vault.isInitialized()) {
      await setBadge("", "#6b7280");
      return;
    }
    if (!vault.isUnlocked()) {
      await setBadge("LOCK", "#b91c1c");
      return;
    }
    const count = vault.getStatus().counts.conversations;
    await setBadge(String(count), "#1f6f43");
  }

  private async broadcast(event: BackgroundEvent): Promise<void> {
    try {
      await runtimeSendMessage(event);
    } catch {
      // No extension page is listening; this is normal.
    }
  }

  private async storeSession(keys: KeyBundle): Promise<void> {
    const meta = this.vault?.getMeta();
    // A lock may have arrived while the vault was opening; do not undo it.
    if (!meta || !this.vault?.isUnlocked()) return;
    this.lastActivityAt = Date.now();
    this.activitySavedAt = this.lastActivityAt;
    const value: StoredSession = { vaultId: meta.vaultId, keyVersion: meta.keyVersion, keys };
    await Promise.all([
      setSessionValue(ACTIVITY_STORAGE_KEY, this.lastActivityAt),
      setSessionValue(SESSION_STORAGE_KEY, value),
    ]).catch(() => undefined);
    this.armExpiryTimer();
  }

  /** Remove session keys. Returns whether there were any. */
  private async clearSession(): Promise<boolean> {
    const existed = (await getSessionValue(SESSION_STORAGE_KEY)) !== undefined;
    try {
      await removeSessionValue(SESSION_STORAGE_KEY);
    } catch {
      // Overwrite instead: the keys must not survive a failed removal.
      await setSessionValue(SESSION_STORAGE_KEY, null).catch(() => undefined);
    }
    await removeSessionValue(ACTIVITY_STORAGE_KEY).catch(() => undefined);
    return existed;
  }

  private autoLockMs(): number {
    return (this.vault?.getSettings().autoLockMinutes ?? 0) * 60 * 1000;
  }

  private isExpired(): boolean {
    return Date.now() - this.lastActivityAt >= this.autoLockMs();
  }

  /** Record that the user is using Gmail or the extension, postponing auto-lock. */
  private noteActivity(): void {
    if (!this.vault?.isUnlocked()) return;
    const now = Date.now();
    this.lastActivityAt = now;
    if (now - this.activitySavedAt < ACTIVITY_SAVE_INTERVAL_MS) return;
    this.activitySavedAt = now;
    void setSessionValue(ACTIVITY_STORAGE_KEY, now).catch(() => undefined);
  }

  /**
   * Covers a running worker. A suspended worker loses this timer, so expiry is
   * also checked when it starts and before every message is handled.
   */
  private armExpiryTimer(): void {
    clearTimeout(this.expiryTimer);
    if (!this.vault?.isUnlocked()) return;
    const remaining = Math.max(0, this.lastActivityAt + this.autoLockMs() - Date.now());
    this.expiryTimer = setTimeout(() => {
      if (this.isExpired()) void this.lockVault().catch(() => undefined);
      else this.armExpiryTimer();
    }, remaining + 50);
    // Node (tests) would otherwise stay alive for the whole interval.
    (this.expiryTimer as { unref?: () => void }).unref?.();
  }

  private isUiSender(sender: any): boolean {
    try {
      const api = getApi();
      if (!sender || sender.id !== api.runtime.id) return false;
      if (typeof sender.url !== "string") return false;
      const origin = getExtensionOrigin();
      return sender.url.startsWith(origin) && !sender.url.startsWith(GMAIL_URL_PREFIX);
    } catch {
      return false;
    }
  }

  private isContentSender(sender: any): boolean {
    try {
      const api = getApi();
      if (!sender || sender.id !== api.runtime.id) return false;
      if (typeof sender.url !== "string" || !sender.url.startsWith(GMAIL_URL_PREFIX)) return false;
      if (!sender.tab || typeof sender.tab.id !== "number") return false;
      if (sender.frameId !== undefined && sender.frameId !== 0) return false;
      return true;
    } catch {
      return false;
    }
  }

  async handleMessage(message: unknown, sender: any): Promise<unknown> {
    await this.ensureInit();
    const vault = this.vault;
    if (!vault) return fail("not-ready");
    if (vault.isUnlocked() && this.isExpired()) await this.lockVault();

    if (this.isContentSender(sender)) {
      if (!isContentMessage(message)) return fail("forbidden");
      return this.handleContentMessage(message, sender.tab.id);
    }
    if (this.isUiSender(sender)) {
      if (!isUiMessage(message)) return fail("forbidden");
      try {
        const client = String(sender.tab?.id ?? sender.url);
        return await this.handleUiMessage(message, vault, client);
      } catch (error) {
        return fail(errorCode(error));
      }
    }
    return fail("forbidden");
  }

  private async handleContentMessage(message: ContentMessage, tabId: number): Promise<unknown> {
    const vault = this.vault;
    if (!vault) return fail("not-ready");
    const now = Date.now();
    if (Number.isFinite(message.at) && Math.abs(message.at - now) > 10 * 60 * 1000) {
      return { ok: true };
    }
    this.trackedTabs.set(tabId, now);
    if (message.type === "gmail.openViewer") {
      await openExtensionPage("ui/viewer.html");
      return { ok: true };
    }
    if (message.type === "gmail.activity" && USER_ACTIVITY.has(message.kind)) this.noteActivity();
    const settings = vault.getSettings();
    if (!vault.isUnlocked() || !settings.captureEnabled) {
      const remind = vault.isInitialized() && !vault.isUnlocked() && settings.captureEnabled && settings.remindUnlock;
      return { ok: true, remindUnlock: remind };
    }
    if (message.type === "gmail.hello") {
      this.scheduleCapture(tabId, 250);
    } else {
      this.scheduleCapture(tabId);
    }
    return { ok: true };
  }

  private scheduleCapture(tabId: number, delayMs = 0): void {
    const vault = this.vault;
    if (!vault || !vault.isUnlocked() || !vault.getSettings().captureEnabled) return;
    if (this.inFlight.has(tabId)) {
      this.dirtyTabs.add(tabId);
      return;
    }
    const now = Date.now();
    const last = this.lastRequestAt.get(tabId) ?? 0;
    const wait = Math.max(delayMs, CAPTURE_MIN_INTERVAL_MS - (now - last), 0);
    if (wait > 0) {
      if (this.delayedTabs.has(tabId)) return;
      this.delayedTabs.add(tabId);
      setTimeout(() => {
        this.delayedTabs.delete(tabId);
        this.scheduleCapture(tabId);
      }, wait);
      return;
    }
    void this.requestCapture(tabId);
  }

  private requestCapture(tabId: number): Promise<boolean> {
    const vault = this.vault;
    if (!vault || !vault.isUnlocked() || !vault.getSettings().captureEnabled) {
      return Promise.resolve(false);
    }
    const existing = this.inFlight.get(tabId);
    if (existing) {
      this.dirtyTabs.add(tabId);
      return existing;
    }
    const generation = this.captureGeneration;
    let task!: Promise<boolean>;
    task = (async () => {
      try {
        return await this.captureTab(tabId, generation);
      } finally {
        if (this.inFlight.get(tabId) === task) {
          this.inFlight.delete(tabId);
          if (this.dirtyTabs.has(tabId)) {
            this.dirtyTabs.delete(tabId);
            if (this.vault?.isUnlocked() && generation === this.captureGeneration) {
              this.scheduleCapture(tabId);
            }
          }
        }
      }
    })();
    this.inFlight.set(tabId, task);
    return task;
  }

  private async safeNoteCaptureError(code: string): Promise<void> {
    try {
      await this.vault?.noteCaptureError(code);
    } catch {
      // Best-effort status update only.
    }
  }

  private async captureTab(tabId: number, generation: number): Promise<boolean> {
    const vault = this.vault;
    if (!vault || !vault.isUnlocked() || !vault.getSettings().captureEnabled) return false;
    if (generation !== this.captureGeneration) return false;
    const requestId = makeRequestId();
    this.lastRequestAt.set(tabId, Date.now());
    try {
      const response = await sendTabMessage<unknown>(
        tabId,
        {
          type: "capture.request",
          generation,
          requestId,
          knownFingerprint: this.fingerprints.get(tabId),
        },
        CAPTURE_TIMEOUT_MS,
      );
      if (!vault.isUnlocked() || generation !== this.captureGeneration) return false;
      if (!vault.getSettings().captureEnabled) return false;
      if (
        !isRecord(response) ||
        response.ok !== true ||
        response.generation !== generation ||
        response.requestId !== requestId
      ) {
        await this.safeNoteCaptureError("capture-bad-response");
        return false;
      }
      if (response.unchanged === true && this.fingerprints.has(tabId)) {
        vault.noteUnchangedCapture();
        return true;
      }
      let snapshot: CaptureSnapshot;
      try {
        snapshot = validateSnapshot(response.snapshot, Date.now());
      } catch {
        await this.safeNoteCaptureError("capture-invalid");
        return false;
      }
      const result = await vault.capture(snapshot);
      if (generation === this.captureGeneration && isFingerprint(response.fingerprint)) {
        this.fingerprints.set(tabId, response.fingerprint);
      }
      await this.updateBadge();
      if (result.changedRecords > 0 || result.evicted > 0) {
        await this.broadcast({ type: "vault.updated" });
      }
      return true;
    } catch (error) {
      this.fingerprints.delete(tabId);
      if (vault.isUnlocked() && generation === this.captureGeneration) {
        const code =
          error instanceof VaultError
            ? error.code
            : error instanceof Error && error.message === "timeout"
              ? "capture-timeout"
              : "capture-failed";
        await this.safeNoteCaptureError(code);
      }
      return false;
    }
  }

  /** Open Gmail tabs. State kept for tabs that are gone is dropped. */
  private async gmailTabs(): Promise<number[]> {
    const open = await queryGmailTabIds();
    if (!open) return [...this.trackedTabs.keys()];
    for (const map of [this.trackedTabs, this.lastRequestAt, this.fingerprints]) {
      for (const id of map.keys()) if (!open.includes(id)) map.delete(id);
    }
    return open;
  }

  private async refreshTabs(): Promise<void> {
    const vault = this.vault;
    if (!vault || !vault.isUnlocked() || !vault.getSettings().captureEnabled) return;
    const generation = this.captureGeneration;
    for (const id of await this.gmailTabs()) {
      if (!vault.isUnlocked() || generation !== this.captureGeneration) break;
      if (!vault.getSettings().captureEnabled) break;
      const existing = this.inFlight.get(id);
      if (existing) {
        this.dirtyTabs.add(id);
        continue;
      }
      await this.requestCapture(id);
    }
  }

  private async captureNow(): Promise<{ tabs: number; results: number }> {
    const vault = this.vault;
    if (!vault || !vault.isUnlocked()) throw new VaultError("not-unlocked");
    if (!vault.getSettings().captureEnabled) throw new VaultError("capture-disabled");
    const generation = this.captureGeneration;
    const ids = await this.gmailTabs();
    let results = 0;
    for (const id of ids) {
      if (!vault.isUnlocked() || generation !== this.captureGeneration) break;
      const existing = this.inFlight.get(id);
      if (existing) await existing.catch(() => undefined);
      if (!vault.isUnlocked() || generation !== this.captureGeneration) break;
      const ok = await this.requestCapture(id);
      if (ok) results += 1;
    }
    return { tabs: ids.length, results };
  }

  private async handleUiMessage(message: UiMessage, vault: Vault, client: string): Promise<unknown> {
    switch (message.type) {
      case "ui.status":
        return { ok: true, status: vault.getStatus() };

      case "ui.getVaultMeta":
        return { ok: true, meta: vault.getMeta() };

      case "ui.initVault": {
        if (vault.isInitialized()) return fail("already-initialized");
        await vault.create(message.meta, message.keys);
        await this.storeSession(message.keys);
        await this.applyIdleInterval();
        await this.updateBadge();
        await this.broadcast({ type: "vault.unlocked" });
        void this.refreshTabs().catch(() => undefined);
        return { ok: true };
      }

      case "ui.unlockVault": {
        if (!vault.isInitialized()) return fail("not-initialized");
        await vault.unlock(message.keys);
        await this.storeSession(message.keys);
        await this.applyIdleInterval();
        await this.updateBadge();
        await this.broadcast({ type: "vault.unlocked" });
        void this.refreshTabs().catch(() => undefined);
        return { ok: true };
      }

      case "ui.lockVault":
        await this.lockVault();
        return { ok: true };

      case "ui.rewrapVault": {
        if (!vault.isUnlocked()) return fail("not-unlocked");
        await vault.rotateKeys(message.meta, message.keys);
        await this.storeSession(message.keys);
        return { ok: true };
      }

      case "ui.updateSettings": {
        if (!vault.isUnlocked()) return fail("not-unlocked");
        const patch = isRecord(message.patch) ? message.patch : {};
        const settings = await vault.updateSettings(patch);
        await this.applyIdleInterval();
        this.armExpiryTimer();
        // New limits may have evicted records the tabs still show.
        this.fingerprints.clear();
        if (!settings.captureEnabled) {
          this.captureGeneration += 1;
          this.dirtyTabs.clear();
        } else {
          void this.refreshTabs().catch(() => undefined);
        }
        return { ok: true, settings };
      }

      case "ui.listConversations": {
        if (!vault.isUnlocked()) return fail("not-unlocked");
        return { ok: true, headers: vault.listConversationItems() };
      }

      case "ui.getConversation": {
        if (!vault.isUnlocked()) return fail("not-unlocked");
        if (typeof message.key !== "string" || message.key.length === 0 || message.key.length > 500) {
          return fail("bad-request");
        }
        const conversation = await vault.getConversation(message.key);
        return { ok: true, conversation };
      }

      case "ui.searchConversations": {
        if (!vault.isUnlocked()) return fail("not-unlocked");
        if (typeof message.query !== "string" || message.query.length > 500) {
          return fail("bad-request");
        }
        const seq = (this.searches.get(client) ?? 0) + 1;
        this.searches.set(client, seq);
        const headers = await vault.searchConversationItems(
          message.query,
          () => this.searches.get(client) !== seq,
        );
        return { ok: true, headers };
      }

      case "ui.captureNow": {
        if (!vault.isUnlocked()) return fail("not-unlocked");
        const result = await this.captureNow();
        return { ok: true, tabs: result.tabs, results: result.results };
      }

      case "ui.getDiagnostics":
        return { ok: true, diagnostics: vault.getDiagnostics() };

      case "ui.activity":
        this.noteActivity();
        return { ok: true };

      case "ui.addFile": {
        if (!vault.isUnlocked()) return fail("not-unlocked");
        const { key, name, data } = message;
        if (typeof key !== "string" || typeof name !== "string" || typeof data !== "string") return fail("bad-request");
        if (data.length > ((MAX_FILE_LIMIT_MIB * 1024 * 1024 + 2) / 3) * 4 + 4) return fail("file-too-large");
        let bytes: Uint8Array;
        try {
          bytes = base64ToBytes(data);
        } catch {
          return fail("bad-request");
        }
        await vault.addFile(key, cleanFileName(name), bytes);
        await this.broadcast({ type: "vault.updated" });
        return { ok: true };
      }

      case "ui.getFile": {
        if (!vault.isUnlocked()) return fail("not-unlocked");
        const file = await vault.readFile(String(message.key), String(message.id));
        return { ok: true, name: file.name, data: bytesToBase64(file.bytes) };
      }

      case "ui.removeFile": {
        if (!vault.isUnlocked()) return fail("not-unlocked");
        await vault.removeFile(String(message.key), String(message.id));
        await this.broadcast({ type: "vault.updated" });
        return { ok: true };
      }

      case "ui.resetVault": {
        await this.lockVault({ broadcast: false });
        await vault.reset();
        await this.applyIdleInterval();
        await this.updateBadge();
        await this.broadcast({ type: "vault.locked" });
        return { ok: true };
      }
    }
  }

  /**
   * Keys go first, in memory and in session storage, before anything that can
   * fail. Only then is a worker that is still starting up waited for.
   */
  async lockVault(options: { broadcast?: boolean } = {}): Promise<void> {
    let wasUnlocked = this.vault?.isUnlocked() ?? false;
    this.captureGeneration += 1;
    this.dirtyTabs.clear();
    this.lastRequestAt.clear();
    this.inFlight.clear();
    this.fingerprints.clear();
    this.searches.clear();
    clearTimeout(this.expiryTimer);
    this.vault?.lock();
    if (await this.clearSession()) wasUnlocked = true;

    await this.ensureInit().catch(() => undefined);
    if (this.vault?.isUnlocked()) {
      // Startup had already read the session before it was cleared.
      wasUnlocked = true;
      this.vault.lock();
      await this.clearSession();
    }
    await this.updateBadge();
    if (wasUnlocked && options.broadcast !== false) {
      await this.broadcast({ type: "vault.locked" });
    }
  }

  private async handleCommand(command: string): Promise<void> {
    try {
      if (command === "open-viewer") await openExtensionPage("ui/viewer.html");
      if (command === "lock-vault") await this.lockVault();
    } catch {
      // Commands must never throw unhandled errors into the browser.
    }
  }
}
