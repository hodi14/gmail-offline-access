import { getApi } from "../platform/browser.ts";
import type { BackgroundEvent, UiMessage } from "../shared/protocol.ts";
import { isRecord } from "../shared/protocol.ts";

export type UiResult<T = Record<string, never>> =
  | ({ ok: true } & T)
  | { ok: false; error: string };

/** Send a privileged request to the background coordinator. */
export async function sendUi<T = Record<string, never>>(
  message: UiMessage,
): Promise<UiResult<T>> {
  try {
    const api = getApi();
    const response = await api.runtime.sendMessage(message);
    if (!isRecord(response)) return { ok: false, error: "internal-error" };
    if (response.ok === true) return response as UiResult<T> & { ok: true };
    const error = typeof response.error === "string" ? response.error : "internal-error";
    return { ok: false, error };
  } catch {
    return { ok: false, error: "internal-error" };
  }
}

export function onBackgroundEvent(listener: (event: BackgroundEvent) => void): void {
  try {
    const api = getApi();
    api.runtime.onMessage.addListener((message: unknown) => {
      if (
        isRecord(message) &&
        (message.type === "vault.locked" ||
          message.type === "vault.unlocked" ||
          message.type === "vault.updated")
      ) {
        listener({ type: message.type });
      }
    });
  } catch {
    // Extension context invalidated (e.g. reload during development).
  }
}

const ACTIVITY_REPORT_INTERVAL_MS = 30000;

/** Tell the background the user is active here, so auto-lock waits. */
export function reportActivity(): void {
  let last = 0;
  const report = (): void => {
    const now = Date.now();
    if (now - last < ACTIVITY_REPORT_INTERVAL_MS) return;
    last = now;
    void sendUi({ type: "ui.activity" });
  };
  for (const type of ["pointerdown", "keydown", "wheel"]) {
    document.addEventListener(type, report, { capture: true, passive: true });
  }
}
