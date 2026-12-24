import { DB_NAME, DB_VERSION, RECORD_SCHEMA_VERSION } from "../shared/constants.ts";
import type { Envelope, Settings, VaultMeta } from "../shared/types.ts";
import { isEnvelope, type EncryptedFile } from "./crypto.ts";
import { utf8ByteLength } from "./encoding.ts";

/** Header-only record persisted in the `conversations` store. */
export interface StoredConversationHeader {
  key: string;
  schemaVersion: typeof RECORD_SCHEMA_VERSION;
  bytes: number;
  header: Envelope;
  hasBody: boolean;
}

/** A complete record as read back from storage. */
export interface StoredConversationRecord extends StoredConversationHeader {
  body: Envelope | null;
}

/** One record write. `body: undefined` leaves the already stored body untouched. */
export interface ConversationWrite {
  key: string;
  bytes: number;
  header: Envelope;
  hasBody: boolean;
  body: Envelope | null | undefined;
}

export interface VaultStoreCommit {
  puts: ConversationWrite[];
  deletes: string[];
  filePuts?: Array<{ id: string; file: EncryptedFile }>;
  fileDeletes?: string[];
  stateEnvelope?: Envelope;
}

/** A re-encrypted file; its key is `file:<id>`, which no conversation key can equal. */
interface StagedFile {
  key: string;
  id: string;
  file: EncryptedFile;
}

interface StagedRecord {
  key: string;
  header: StoredConversationHeader;
  body: Envelope | null;
}

export class StoreCorruptionError extends Error {
  constructor() {
    super("store-corrupt");
    this.name = "StoreCorruptionError";
  }
}

const STORES = ["meta", "preferences", "conversations", "bodies", "files", "captureState", "staging"] as const;

function isObject(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isValidStoredHeader(value: unknown): value is StoredConversationHeader {
  return (
    isObject(value) &&
    typeof value.key === "string" &&
    value.key.length > 0 &&
    value.key.length <= 500 &&
    value.schemaVersion === RECORD_SCHEMA_VERSION &&
    typeof value.bytes === "number" &&
    Number.isFinite(value.bytes) &&
    value.bytes >= 0 &&
    isEnvelope(value.header) &&
    typeof value.hasBody === "boolean"
  );
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("idb-request-failed"));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("idb-transaction-failed"));
    tx.onabort = () => reject(tx.error ?? new Error("idb-transaction-aborted"));
  });
}

/** Approximate stored size of the header record, counted toward the byte budget. */
export function measureHeaderBytes(key: string, header: Envelope): number {
  return utf8ByteLength(
    JSON.stringify({ key, schemaVersion: RECORD_SCHEMA_VERSION, bytes: 0, header, hasBody: true }),
  );
}

/** Stored size of a body envelope: base64 fields plus fixed JSON framing. */
export function measureBodyBytes(body: Envelope | null): number {
  return body ? body.iv.length + body.ct.length + 50 : 0;
}

function toPersistedHeader(record: ConversationWrite): StoredConversationHeader {
  return {
    key: record.key,
    schemaVersion: RECORD_SCHEMA_VERSION,
    bytes: record.bytes,
    header: record.header,
    hasBody: record.hasBody,
  };
}

export class VaultStore {
  private readonly db: IDBDatabase;
  private readonly name: string;
  private closed = false;

  private constructor(db: IDBDatabase, name: string) {
    this.db = db;
    this.name = name;
    db.onversionchange = () => {
      db.close();
      this.closed = true;
    };
  }

  static async open(name: string = DB_NAME, factory: IDBFactory = indexedDB): Promise<VaultStore> {
    const request = factory.open(name, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      const tx = request.transaction;
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
      if (!db.objectStoreNames.contains("preferences")) db.createObjectStore("preferences");
      if (!db.objectStoreNames.contains("conversations")) {
        db.createObjectStore("conversations", { keyPath: "key" });
      }
      const hadBodies = db.objectStoreNames.contains("bodies");
      if (!hadBodies) db.createObjectStore("bodies");
      if (!db.objectStoreNames.contains("files")) db.createObjectStore("files");
      if (!db.objectStoreNames.contains("captureState")) db.createObjectStore("captureState");
      if (!db.objectStoreNames.contains("staging")) db.createObjectStore("staging", { keyPath: "key" });

      // v1 embedded the encrypted body inside each conversation record. Move it to
      // the separate bodies store so unlock never needs to read message bodies.
      if (!hadBodies && tx) {
        const conversations = tx.objectStore("conversations");
        const cursorRequest = conversations.openCursor();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) return;
          const value = cursor.value as Record<string, unknown>;
          if (
            isObject(value) &&
            value.schemaVersion === 1 &&
            "body" in value &&
            typeof value.key === "string" &&
            isEnvelope(value.header)
          ) {
            const body = isEnvelope(value.body) ? value.body : null;
            const bytes = measureHeaderBytes(value.key, value.header) + measureBodyBytes(body);
            if (body) tx.objectStore("bodies").put(body, value.key);
            cursor.update({
              key: value.key,
              schemaVersion: RECORD_SCHEMA_VERSION,
              bytes,
              header: value.header,
              hasBody: body !== null,
            });
          }
          cursor.continue();
        };
      }
    };
    const db = await requestToPromise(request);
    return new VaultStore(db, name);
  }

  get databaseName(): string {
    return this.name;
  }

  close(): void {
    if (!this.closed) {
      this.db.close();
      this.closed = true;
    }
  }

  private ensureOpen(): void {
    if (this.closed) throw new Error("store-closed");
  }

  private store(tx: IDBTransaction, name: (typeof STORES)[number]): IDBObjectStore {
    return tx.objectStore(name);
  }

  async getMeta(): Promise<unknown> {
    this.ensureOpen();
    const tx = this.db.transaction("meta", "readonly");
    const value = await requestToPromise(this.store(tx, "meta").get("vault"));
    return value ?? null;
  }

  async putMeta(meta: VaultMeta): Promise<void> {
    this.ensureOpen();
    const tx = this.db.transaction("meta", "readwrite");
    this.store(tx, "meta").put(meta, "vault");
    await transactionDone(tx);
  }

  async getSettingsRaw(): Promise<unknown> {
    this.ensureOpen();
    const tx = this.db.transaction("preferences", "readonly");
    const value = await requestToPromise(this.store(tx, "preferences").get("settings"));
    return value ?? null;
  }

  async putSettings(settings: Settings): Promise<void> {
    this.ensureOpen();
    const tx = this.db.transaction("preferences", "readwrite");
    this.store(tx, "preferences").put(settings, "settings");
    await transactionDone(tx);
  }

  /** Create a vault, discarding any record left over from an earlier one. */
  async initialize(meta: VaultMeta, settings: Settings): Promise<void> {
    this.ensureOpen();
    const tx = this.db.transaction([...STORES], "readwrite");
    for (const name of STORES) this.store(tx, name).clear();
    this.store(tx, "meta").put(meta, "vault");
    this.store(tx, "preferences").put(settings, "settings");
    await transactionDone(tx);
  }

  async getCaptureStateEnvelope(): Promise<unknown> {
    this.ensureOpen();
    const tx = this.db.transaction("captureState", "readonly");
    const value = await requestToPromise(this.store(tx, "captureState").get("state"));
    return value ?? null;
  }

  async putCaptureStateEnvelope(envelope: Envelope): Promise<void> {
    this.ensureOpen();
    const tx = this.db.transaction("captureState", "readwrite");
    this.store(tx, "captureState").put(envelope, "state");
    await transactionDone(tx);
  }

  /** Raw header records; callers validate each record so one corrupt entry does not block unlock. */
  async getAllConversationHeaderRecords(): Promise<unknown[]> {
    this.ensureOpen();
    const tx = this.db.transaction("conversations", "readonly");
    const values = await requestToPromise(this.store(tx, "conversations").getAll());
    return values as unknown[];
  }

  /** Read one complete logical record (header + optional body). */
  async getConversation(key: string): Promise<StoredConversationRecord | null> {
    this.ensureOpen();
    const tx = this.db.transaction(["conversations", "bodies"], "readonly");
    const headerRequest = this.store(tx, "conversations").get(key) as IDBRequest<unknown>;
    const bodyRequest = this.store(tx, "bodies").get(key) as IDBRequest<unknown>;
    const [headerValue, bodyValue] = await Promise.all([
      requestToPromise(headerRequest),
      requestToPromise(bodyRequest),
    ]);
    if (headerValue === undefined) return null;
    if (!isValidStoredHeader(headerValue) || headerValue.key !== key) {
      throw new StoreCorruptionError();
    }
    let body: Envelope | null = null;
    if (headerValue.hasBody) {
      if (!isEnvelope(bodyValue)) throw new StoreCorruptionError();
      body = bodyValue;
    }
    return { ...headerValue, body };
  }

  async commit(changes: VaultStoreCommit): Promise<void> {
    this.ensureOpen();
    const storeNames: string[] = ["conversations", "bodies"];
    if (changes.stateEnvelope !== undefined) storeNames.push("captureState");
    if (changes.filePuts?.length || changes.fileDeletes?.length) storeNames.push("files");
    const tx = this.db.transaction(storeNames, "readwrite");
    const conversations = this.store(tx, "conversations");
    const bodies = this.store(tx, "bodies");
    for (const key of changes.deletes) {
      conversations.delete(key);
      bodies.delete(key);
    }
    for (const record of changes.puts) {
      conversations.put(toPersistedHeader(record));
      if (record.body) bodies.put(record.body, record.key);
      else if (record.body === null) bodies.delete(record.key);
    }
    for (const id of changes.fileDeletes ?? []) this.store(tx, "files").delete(id);
    for (const { id, file } of changes.filePuts ?? []) this.store(tx, "files").put(file, id);
    if (changes.stateEnvelope !== undefined) {
      this.store(tx, "captureState").put(changes.stateEnvelope, "state");
    }
    await transactionDone(tx);
  }

  async getFile(id: string): Promise<unknown> {
    this.ensureOpen();
    const tx = this.db.transaction("files", "readonly");
    return (await requestToPromise(this.store(tx, "files").get(id))) ?? null;
  }

  async stageFile(id: string, file: EncryptedFile): Promise<void> {
    this.ensureOpen();
    const staged: StagedFile = { key: `file:${id}`, id, file };
    const tx = this.db.transaction("staging", "readwrite");
    this.store(tx, "staging").put(staged);
    await transactionDone(tx);
  }

  async clearStaging(): Promise<void> {
    this.ensureOpen();
    const tx = this.db.transaction("staging", "readwrite");
    this.store(tx, "staging").clear();
    await transactionDone(tx);
  }

  /** Park one re-encrypted record without touching the live copy. */
  async stageRecord(record: ConversationWrite & { body: Envelope | null }): Promise<void> {
    this.ensureOpen();
    const staged: StagedRecord = { key: record.key, header: toPersistedHeader(record), body: record.body };
    const tx = this.db.transaction("staging", "readwrite");
    this.store(tx, "staging").put(staged);
    await transactionDone(tx);
  }

  /**
   * Swap in every staged record together with the metadata and capture state
   * that belong to the new key. One transaction: either all of it or none.
   * A cursor keeps at most one body in memory at a time.
   */
  async commitStaged(meta: VaultMeta, stateEnvelope: Envelope): Promise<void> {
    this.ensureOpen();
    const tx = this.db.transaction(
      ["meta", "conversations", "bodies", "files", "captureState", "staging"],
      "readwrite",
    );
    const done = transactionDone(tx);
    const conversations = this.store(tx, "conversations");
    const bodies = this.store(tx, "bodies");
    const staging = this.store(tx, "staging");
    const files = this.store(tx, "files");
    conversations.clear();
    bodies.clear();
    files.clear();
    this.store(tx, "meta").put(meta, "vault");
    this.store(tx, "captureState").put(stateEnvelope, "state");
    const request = staging.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        staging.clear();
        return;
      }
      const staged = cursor.value as StagedRecord | StagedFile;
      if ("file" in staged) {
        files.put(staged.file, staged.id);
      } else {
        conversations.put(staged.header);
        if (staged.body) bodies.put(staged.body, staged.key);
      }
      cursor.continue();
    };
    await done;
  }

  /** Clear every store in one transaction. */
  async clearAll(): Promise<void> {
    this.ensureOpen();
    const tx = this.db.transaction([...STORES], "readwrite");
    for (const name of STORES) this.store(tx, name).clear();
    await transactionDone(tx);
  }
}

export async function openVaultStore(
  name: string = DB_NAME,
  factory: IDBFactory = indexedDB,
): Promise<VaultStore> {
  return VaultStore.open(name, factory);
}
