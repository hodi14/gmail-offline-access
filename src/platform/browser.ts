/* Thin, promise-based wrappers around the Chromium/Firefox WebExtension APIs. */

type AnyApi = any;

export function getApi(): AnyApi {
  const globalObject = globalThis as AnyApi;
  const api = globalObject.browser ?? globalObject.chrome;
  if (!api) throw new Error("extension-api-unavailable");
  return api;
}

export function runtimeSendMessage<T = unknown>(message: unknown): Promise<T> {
  return getApi().runtime.sendMessage(message) as Promise<T>;
}

export function getExtensionOrigin(): string {
  return String(getApi().runtime.getURL(""));
}

export function getExtensionUrl(path: string): string {
  return String(getApi().runtime.getURL(path));
}

export async function getSessionValue<T = unknown>(key: string): Promise<T | undefined> {
  const api = getApi();
  if (!api.storage || !api.storage.session) return undefined;
  try {
    const result = await api.storage.session.get(key);
    return result ? (result[key] as T | undefined) : undefined;
  } catch {
    return undefined;
  }
}

export async function setSessionValue(key: string, value: unknown): Promise<void> {
  const api = getApi();
  if (!api.storage || !api.storage.session) return;
  await api.storage.session.set({ [key]: value });
}

export async function removeSessionValue(key: string): Promise<void> {
  const api = getApi();
  if (!api.storage || !api.storage.session) return;
  await api.storage.session.remove(key);
}

export async function configureSessionAccess(): Promise<void> {
  const api = getApi();
  try {
    const session = api.storage?.session;
    if (session && typeof session.setAccessLevel === "function") {
      await session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    }
  } catch {
    // Older browsers may not support setAccessLevel; storage.session is still
    // not exposed to content scripts by default in current targets.
  }
}

export async function sendTabMessage<T = unknown>(
  tabId: number,
  message: unknown,
  timeoutMs: number,
): Promise<T> {
  const api = getApi();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
  });
  try {
    return (await Promise.race([
      api.tabs.sendMessage(tabId, message, { frameId: 0 }) as Promise<T>,
      timeout,
    ])) as T;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** IDs of open Gmail tabs, or null when the browser could not answer. */
export async function queryGmailTabIds(): Promise<number[] | null> {
  const api = getApi();
  try {
    const tabs = await api.tabs.query({ url: "https://mail.google.com/*" });
    if (!Array.isArray(tabs)) return null;
    return tabs
      .map((tab: AnyApi) => tab?.id)
      .filter((id: unknown): id is number => typeof id === "number" && Number.isInteger(id));
  } catch {
    return null;
  }
}

export async function openExtensionPage(path: string): Promise<void> {
  const api = getApi();
  await api.tabs.create({ url: getExtensionUrl(path) });
}

export async function openGmail(): Promise<void> {
  const api = getApi();
  await api.tabs.create({ url: "https://mail.google.com/" });
}

export async function openOptionsPage(): Promise<void> {
  const api = getApi();
  await api.runtime.openOptionsPage();
}

export async function setBadge(text: string, color: string): Promise<void> {
  const api = getApi();
  try {
    if (api.action?.setBadgeText) await api.action.setBadgeText({ text });
    if (api.action?.setBadgeBackgroundColor) await api.action.setBadgeBackgroundColor({ color });
  } catch {
    // Badge is cosmetic.
  }
}

export function setIdleDetectionInterval(seconds: number): void {
  const api = getApi();
  try {
    api.idle.setDetectionInterval(Math.max(15, Math.floor(seconds)));
  } catch {
    // Idle API is available with the idle permission; ignore transient failures.
  }
}

export function onIdleStateChanged(listener: (state: string) => void): void {
  getApi().idle.onStateChanged.addListener(listener);
}

export function onCommand(listener: (command: string) => void): void {
  getApi().commands.onCommand.addListener(listener);
}

export function onInstalled(listener: (details: AnyApi) => void): void {
  getApi().runtime.onInstalled.addListener(listener);
}

export function onStartup(listener: () => void): void {
  getApi().runtime.onStartup.addListener(listener);
}

export function onRuntimeMessage(
  listener: (
    message: unknown,
    sender: AnyApi,
  ) => Promise<unknown> | unknown,
): void {
  const api = getApi();
  api.runtime.onMessage.addListener((message: unknown, sender: AnyApi, sendResponse: (response: unknown) => void) => {
    let result: Promise<unknown> | unknown;
    try {
      result = listener(message, sender);
    } catch (error) {
      sendResponse({ ok: false, error: errorCode(error) });
      return false;
    }
    if (result && typeof (result as Promise<unknown>).then === "function") {
      (result as Promise<unknown>).then(
        (value) => {
          if (value !== undefined) sendResponse(value);
        },
        (error) => {
          sendResponse({ ok: false, error: errorCode(error) });
        },
      );
      return true;
    }
    if (result !== undefined) {
      sendResponse(result);
    }
    return false;
  });
}

function errorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[a-z0-9-]{1,64}$/.test(code)) return code;
  }
  return "internal-error";
}

export async function permissionsContains(origins: string[]): Promise<boolean> {
  try {
    const api = getApi();
    if (!api.permissions?.contains) return true;
    return Boolean(await api.permissions.contains({ origins }));
  } catch {
    return false;
  }
}

export async function permissionsRequest(origins: string[]): Promise<boolean> {
  try {
    const api = getApi();
    if (!api.permissions?.request) return true;
    return Boolean(await api.permissions.request({ origins }));
  } catch {
    return false;
  }
}
