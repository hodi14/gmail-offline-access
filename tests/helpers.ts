import { IDBFactory } from "fake-indexeddb";
import {
  ADAPTER_VERSION,
  DEFAULT_BYTE_BUDGET,
  DEFAULT_N,
  DB_NAME,
} from "../src/shared/constants.ts";
import type {
  CaptureSnapshot,
  KdfParams,
  ListRowSnapshot,
  MessageRecord,
  SelectorHealth,
  Settings,
  ThreadSnapshot,
} from "../src/shared/types.ts";
import { createNewVaultMaterial, type NewVaultMaterial } from "../src/vault/crypto.ts";
import { VaultStore, type VaultStore as VaultStoreType } from "../src/vault/store.ts";
import { Vault, type VaultOptions } from "../src/vault/vault.ts";

export const FAST_KDF_OVERRIDES: Partial<Pick<KdfParams, "memoryKiB" | "iterations" | "parallelism">> = {
  memoryKiB: 8 * 1024,
  iterations: 1,
  parallelism: 1,
};

export const TEST_PASSPHRASE = "correct horse battery staple";

export async function makeMaterial(passphrase = TEST_PASSPHRASE): Promise<NewVaultMaterial> {
  return createNewVaultMaterial(passphrase, { kdfOverrides: FAST_KDF_OVERRIDES, now: 1_700_000_000_000 });
}

export interface TestVault {
  vault: Vault;
  store: VaultStoreType;
  factory: IDBFactory;
  dbName: string;
  material: NewVaultMaterial;
}

export async function makeTestVault(
  options: VaultOptions = {},
  reuse?: { factory: IDBFactory; dbName: string },
): Promise<TestVault> {
  const factory = reuse?.factory ?? new IDBFactory();
  const dbName = reuse?.dbName ?? DB_NAME;
  const store = await VaultStore.open(dbName, factory);
  const vault = new Vault(store, options);
  const material = await makeMaterial();
  await vault.create(material.meta, material.keys);
  return { vault, store, factory, dbName, material };
}

export async function openExistingVault(
  dbName: string,
  factory: IDBFactory,
  options: VaultOptions = {},
): Promise<{ vault: Vault; store: VaultStoreType }> {
  const store = await VaultStore.open(dbName, factory);
  const vault = new Vault(store, options);
  await vault.load();
  return { vault, store };
}

export function testSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    nLimit: DEFAULT_N,
    byteBudget: DEFAULT_BYTE_BUDGET,
    autoLockMinutes: 15,
    captureEnabled: true,
    fileLimitMiB: 10,
    remindUnlock: true,
    ...overrides,
  };
}

export function row(overrides: Partial<ListRowSnapshot> = {}): ListRowSnapshot {
  return {
    nativeId: "thread-default-1",
    fallbackId: false,
    subject: "Default subject",
    participants: ["Alice <alice@example.com>"],
    snippet: "Default snippet",
    labels: ["INBOX"],
    unread: false,
    starred: false,
    latestDate: "2026-12-20T10:00:00.000Z",
    dateSource: "datetime",
    ...overrides,
  };
}

export function message(overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    from: "Alice <alice@example.com>",
    to: ["Bob <bob@example.com>"],
    cc: [],
    bcc: [],
    subject: "Default subject",
    date: "2026-12-20T10:00:00.000Z",
    dateSource: "datetime",
    text: "Hello Bob,\nThis is the message body.",
    html: "<p>Hello <b>Bob</b>,</p><p>This is the message body.</p>",
    truncated: false,
    attachments: [],
    ...overrides,
  };
}

export function thread(overrides: Partial<ThreadSnapshot> = {}): ThreadSnapshot {
  return {
    nativeId: "thread-default-1",
    fallbackId: false,
    subject: "Default subject",
    participants: ["Alice <alice@example.com>", "Bob <bob@example.com>"],
    latestDate: "2026-12-20T10:00:00.000Z",
    dateSource: "datetime",
    messages: [message()],
    truncated: false,
    ...overrides,
  };
}

export function health(overrides: Partial<SelectorHealth> = {}): SelectorHealth {
  return {
    adapterVersion: ADAPTER_VERSION,
    listRowsMatched: 0,
    listRowsFallbackIdentity: 0,
    threadsMatched: 0,
    messagesMatched: 0,
    messageBodiesMatched: 0,
    locatorFamilies: [],
    ...overrides,
  };
}

export function snapshot(
  listRows: ListRowSnapshot[],
  openThread: ThreadSnapshot | null = null,
  options: { capturedAt?: number; accountHint?: string; selectorHealth?: Partial<SelectorHealth> } = {},
): CaptureSnapshot {
  const result: CaptureSnapshot = {
    adapterVersion: ADAPTER_VERSION,
    capturedAt: options.capturedAt ?? 1_700_000_000_000,
    listRows,
    openThread,
    selectorHealth: health({
      listRowsMatched: listRows.length,
      threadsMatched: openThread ? 1 : 0,
      messagesMatched: openThread?.messages.length ?? 0,
      ...options.selectorHealth,
    }),
  };
  if (options.accountHint !== undefined) result.accountHint = options.accountHint;
  return result;
}

/** Read raw values from every object store, bypassing the Vault API. */
export async function dumpRawDatabase(
  factory: IDBFactory,
  dbName: string = DB_NAME,
): Promise<Record<string, unknown[]>> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(dbName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const names = Array.from(db.objectStoreNames);
    const out: Record<string, unknown[]> = {};
    for (const name of names) {
      const tx = db.transaction(name, "readonly");
      const store = tx.objectStore(name);
      const keysReq = store.getAllKeys();
      const valuesReq = store.getAll();
      const [keys, values] = await Promise.all([
        new Promise<IDBValidKey[]>((resolve, reject) => {
          keysReq.onsuccess = () => resolve(keysReq.result);
          keysReq.onerror = () => reject(keysReq.error);
        }),
        new Promise<unknown[]>((resolve, reject) => {
          valuesReq.onsuccess = () => resolve(valuesReq.result);
          valuesReq.onerror = () => reject(valuesReq.error);
        }),
      ]);
      out[name] = values;
      out[`${name}:keys`] = keys;
    }
    return out;
  } finally {
    db.close();
  }
}
