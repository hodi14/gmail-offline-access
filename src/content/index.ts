import {
  CAPTURE_DEBOUNCE_MS,
  CAPTURE_MAX_WAIT_MS,
  HIDDEN_CAPTURE_DELAY_MS,
} from "../shared/constants.ts";
import { snapshotFingerprint } from "../shared/fingerprint.ts";
import { isCaptureRequest, isRecord } from "../shared/protocol.ts";
import { getApi } from "../platform/browser.ts";
import { extractGmailSnapshot } from "../capture/gmail-dom.ts";
import { UnlockReminder } from "./reminder.ts";

type ActivityKind = "mutations" | "navigation" | "visibility" | "focus" | "restore";

const ACTIVITY_PRIORITY: Record<ActivityKind, number> = {
  mutations: 0,
  visibility: 1,
  focus: 1,
  navigation: 2,
  restore: 2,
};

function isGmailPage(): boolean {
  return location.protocol === "https:" && location.hostname === "mail.google.com";
}

function start(): void {
  const api = getApi();
  const globalState = globalThis as unknown as { __gmailOfflineAccessLoaded?: boolean };
  if (globalState.__gmailOfflineAccessLoaded) return;
  globalState.__gmailOfflineAccessLoaded = true;
  if (!isGmailPage()) return;

  let alive = true;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  let maxTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingKind: ActivityKind = "mutations";
  let lastImmediateAt = 0;

  const reminder = new UnlockReminder(() => void send({ type: "gmail.openViewer", at: Date.now() }));

  const stop = (): void => {
    alive = false;
    reminder.update(false);
    if (quietTimer !== undefined) clearTimeout(quietTimer);
    if (maxTimer !== undefined) clearTimeout(maxTimer);
    observer?.disconnect();
  };

  const send = async (message: unknown): Promise<void> => {
    if (!alive) return;
    try {
      const reply: unknown = await api.runtime.sendMessage(message);
      if (isRecord(reply) && typeof reply.remindUnlock === "boolean") reminder.update(reply.remindUnlock);
    } catch {
      // The runtime ID disappears once the extension is reloaded or removed.
      // Anything else (such as a worker restarting) is temporary.
      if (!api.runtime?.id) stop();
    }
  };

  const clearTimers = (): void => {
    if (quietTimer !== undefined) {
      clearTimeout(quietTimer);
      quietTimer = undefined;
    }
    if (maxTimer !== undefined) {
      clearTimeout(maxTimer);
      maxTimer = undefined;
    }
  };

  const flush = (): void => {
    clearTimers();
    const kind = pendingKind;
    pendingKind = "mutations";
    lastImmediateAt = kind === "mutations" ? lastImmediateAt : Date.now();
    void send({ type: "gmail.activity", kind, at: Date.now() });
  };

  const queue = (kind: ActivityKind): void => {
    if (!alive) return;
    if (ACTIVITY_PRIORITY[kind] > ACTIVITY_PRIORITY[pendingKind]) pendingKind = kind;
    if (kind === "mutations" && document.hidden) {
      if (maxTimer === undefined) maxTimer = setTimeout(flush, HIDDEN_CAPTURE_DELAY_MS);
      return;
    }
    if (kind === "mutations") {
      if (quietTimer !== undefined) clearTimeout(quietTimer);
      quietTimer = setTimeout(flush, CAPTURE_DEBOUNCE_MS);
      if (maxTimer === undefined) maxTimer = setTimeout(flush, CAPTURE_MAX_WAIT_MS);
      return;
    }
    const now = Date.now();
    if (now - lastImmediateAt < 400 && quietTimer !== undefined) {
      return;
    }
    flush();
  };

  let observer: MutationObserver | undefined;
  const beginObserving = (): void => {
    if (observer || !alive) return;
    const target = document.body ?? document.documentElement;
    if (!target) return;
    observer = new MutationObserver(() => queue("mutations"));
    observer.observe(target, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        "class",
        "aria-label",
        "aria-selected",
        "title",
        "data-legacy-thread-id",
        "data-thread-id",
      ],
    });
  };

  window.addEventListener("hashchange", () => queue("navigation"));
  window.addEventListener("popstate", () => queue("navigation"));
  window.addEventListener("focus", () => queue("focus"));
  window.addEventListener("pageshow", () => queue("restore"));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) queue("visibility");
  });

  // Chrome supports Promise-returning runtime.onMessage listeners only from
  // version 148; use the callback form so Chrome 116+ and Firefox both work.
  api.runtime.onMessage.addListener(
    (
      message: unknown,
      sender: { id?: string } | undefined,
      sendResponse: (response: unknown) => void,
    ) => {
      if (!isCaptureRequest(message)) return false;
      if (sender && sender.id && sender.id !== api.runtime.id) return false;
      // Captures are only requested while the vault is unlocked.
      reminder.update(false);
      try {
        const snapshot = extractGmailSnapshot(document, Date.now());
        const fingerprint = snapshotFingerprint(snapshot);
        const reply = { ok: true, generation: message.generation, requestId: message.requestId };
        sendResponse(
          fingerprint === message.knownFingerprint
            ? { ...reply, unchanged: true }
            : { ...reply, fingerprint, snapshot },
        );
      } catch {
        sendResponse({
          ok: false,
          generation: message.generation,
          requestId: message.requestId,
          error: "extract-failed",
        });
      }
      return false;
    },
  );

  beginObserving();
  if (!document.body) {
    document.addEventListener("DOMContentLoaded", beginObserving, { once: true });
  }
  void send({ type: "gmail.hello", at: Date.now() });
}

start();
