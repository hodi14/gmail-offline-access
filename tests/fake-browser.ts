import { IDBFactory } from "fake-indexeddb";

export const EXT_ID = "abcdefghijklmnopabcdefghijklmnop";
export const EXT_ORIGIN = `chrome-extension://${EXT_ID}/`;
export const GMAIL_URL = "https://mail.google.com/mail/u/0/";
export const SESSION_KEY = "session";

export const UI_SENDER = { id: EXT_ID, url: `${EXT_ORIGIN}ui/viewer.html` };
export const CONTENT_SENDER = { id: EXT_ID, url: GMAIL_URL, tab: { id: 7 }, frameId: 0 };

class FakeEvent {
  readonly listeners: Array<(...args: any[]) => any> = [];

  addListener(listener: (...args: any[]) => any): void {
    this.listeners.push(listener);
  }

  invokeWithResponse(...args: any[]): Array<{ returned: unknown; responses: unknown[] }> {
    return this.listeners.map((listener) => {
      const responses: unknown[] = [];
      const sendResponse = (value: unknown) => {
        responses.push(value);
      };
      let returned: unknown;
      try {
        returned = listener(...args, sendResponse);
      } catch (error) {
        returned = error;
      }
      return { returned, responses };
    });
  }
}

export class FakeChromeEnv {
  readonly factory = new IDBFactory();
  readonly session = new Map<string, unknown>();
  readonly broadcasts: unknown[] = [];
  readonly tabMessages: Array<{ tabId: number; message: any }> = [];
  readonly createdTabs: any[] = [];
  readonly runtimeOnMessage = new FakeEvent();
  readonly onInstalled = new FakeEvent();
  readonly onStartup = new FakeEvent();
  readonly idleOnStateChanged = new FakeEvent();
  readonly commandOnCommand = new FakeEvent();
  readonly chrome: any;

  sessionAccessLevel: string | null = null;
  idleInterval: number | null = null;
  badgeText = "";
  badgeColor = "";
  tabQueryResult: Array<{ id: number }> = [];
  tabResponder: ((tabId: number, message: any) => unknown | Promise<unknown>) | null = null;

  constructor() {
    const action = {
      setBadgeText: async ({ text }: { text: string }) => {
        this.badgeText = text;
      },
      setBadgeBackgroundColor: async ({ color }: { color: string }) => {
        this.badgeColor = color;
      },
    };
    this.chrome = {
      runtime: {
        id: EXT_ID,
        getURL: (path = "") => `${EXT_ORIGIN}${path}`,
        onMessage: this.runtimeOnMessage,
        onInstalled: this.onInstalled,
        onStartup: this.onStartup,
        sendMessage: async (message: unknown) => {
          this.broadcasts.push(message);
          return undefined;
        },
        openOptionsPage: async () => undefined,
      },
      storage: {
        session: {
          get: async (key: string) => {
            if (!this.session.has(key)) return {};
            return { [key]: this.session.get(key) };
          },
          set: async (items: Record<string, unknown>) => {
            for (const [key, value] of Object.entries(items)) this.session.set(key, value);
          },
          remove: async (key: string) => {
            this.session.delete(key);
          },
          setAccessLevel: async ({ accessLevel }: { accessLevel: string }) => {
            this.sessionAccessLevel = accessLevel;
          },
        },
      },
      idle: {
        onStateChanged: this.idleOnStateChanged,
        setDetectionInterval: (seconds: number) => {
          this.idleInterval = seconds;
        },
      },
      commands: {
        onCommand: this.commandOnCommand,
      },
      action,
      tabs: {
        query: async () => this.tabQueryResult.map((tab) => ({ ...tab })),
        sendMessage: async (tabId: number, message: any) => {
          this.tabMessages.push({ tabId, message });
          if (!this.tabResponder) throw new Error("no-tab-responder");
          return this.tabResponder(tabId, message);
        },
        create: async (props: Record<string, unknown>) => {
          this.createdTabs.push(props);
          return { id: 100 + this.createdTabs.length, ...props };
        },
      },
      permissions: {
        contains: async () => true,
        request: async () => true,
      },
    };
  }

  install(): void {
    const g = globalThis as unknown as Record<string, unknown>;
    Object.defineProperty(g, "chrome", { value: this.chrome, configurable: true, writable: true });
    Object.defineProperty(g, "browser", { value: undefined, configurable: true, writable: true });
    Object.defineProperty(g, "indexedDB", { value: this.factory, configurable: true, writable: true });
  }
}
