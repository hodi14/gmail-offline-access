import {
  ADAPTER_VERSION,
  MAX_CONVERSATION_BYTES,
  MAX_FILES_PER_CONVERSATION,
  MAX_LABELS,
  MAX_N,
  MAX_PARTICIPANTS,
  MAX_SEARCH_CACHE_CHARS,
  MAX_SNAPSHOT_MESSAGES,
  MAX_SUBJECT_CHARS,
} from "../shared/constants.ts";
import { fitMessagesToBudget } from "../capture/limits.ts";
import { accountEmail, mayShareAccount, mergeAccountLabel } from "../shared/account.ts";
import { threadFingerprint } from "../shared/fingerprint.ts";
import type {
  CaptureSnapshot,
  CaptureState,
  Conversation,
  ConversationHeader,
  ConversationListItem,
  Diagnostics,
  Envelope,
  KeyBundle,
  ListRowSnapshot,
  MessageRecord,
  SavedFile,
  Settings,
  ThreadSnapshot,
  VaultCounts,
  VaultMeta,
  VaultStatus,
} from "../shared/types.ts";
import {
  ValidationError,
  defaultSettings,
  mergeSettings,
  validateKeyBundle,
  validateSettings,
  validateVaultMeta,
} from "../shared/validate.ts";
import {
  aesEncrypt,
  aesDecrypt,
  decodeKeyBundle,
  decryptFile,
  encryptFile,
  fileAad,
  headerAad,
  importAesKey,
  bodyAad,
  opaqueStorageKey,
  stateAad,
  verifyKeyCheck,
  type RawKeyBundle,
} from "./crypto.ts";
import { bytesToHex, isPlainObject, randomBytes, truncateUtf8, utf8Decode, utf8Encode } from "./encoding.ts";
import {
  StoreCorruptionError,
  isValidStoredHeader,
  measureBodyBytes,
  measureHeaderBytes,
  type ConversationWrite,
  type StoredConversationRecord,
  type VaultStoreCommit,
  type VaultStore,
} from "./store.ts";

export class VaultError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "VaultError";
    this.code = code;
  }
}

export interface CaptureResult {
  appliedRows: number;
  appliedThread: boolean;
  changedRecords: number;
  evicted: number;
  totalConversations: number;
  totalBytes: number;
}

export interface VaultOptions {
  now?: () => number;
  /** Test-only limits override. Never exposed through extension messaging. */
  limitsOverride?: Partial<Pick<Settings, "nLimit" | "byteBudget">>;
}

interface CachedHeader {
  key: string;
  header: ConversationHeader;
  /** Stored size of header, body, and added files. */
  bytes: number;
  bodyBytes: number;
  hasBody: boolean;
  /** Fingerprint of the last thread applied, so an unchanged thread is skipped. */
  threadPrint: string | null;
}

interface WorkEntry extends CachedHeader {
  isNew: boolean;
  dirty: boolean;
  touched: boolean;
  /** New message list to store; null keeps the stored body. */
  messages: MessageRecord[] | null;
  headerEnvelope: Envelope | null;
  /** undefined keeps the stored body, null removes it. */
  bodyEnvelope: Envelope | null | undefined;
}

interface DecryptedState {
  headers: Map<string, CachedHeader>;
  captureState: CaptureState;
  corruptRecords: number;
}

const DEFAULT_CAPTURE_STATE: CaptureState = {
  lastCaptureAt: null,
  lastAttemptAt: null,
  lastError: null,
  truncations: 0,
  lastHealth: null,
  lastCaptureRows: 0,
  lastCaptureThreads: 0,
  lastTabCount: 0,
};

function emptyCounts(): VaultCounts {
  return { conversations: 0, partial: 0, full: 0, bytes: 0, truncated: 0, messages: 0 };
}

function emptyCaptureState(): CaptureState {
  return { ...DEFAULT_CAPTURE_STATE };
}

function cloneHeader(header: ConversationHeader): ConversationHeader {
  const copy: ConversationHeader = {
    source: "dom",
    nativeId: header.nativeId,
    fallbackId: header.fallbackId,
    subject: header.subject,
    participants: [...header.participants],
    snippet: header.snippet,
    labels: [...header.labels],
    unread: header.unread,
    starred: header.starred,
    latestDate: header.latestDate,
    dateSource: header.dateSource,
    capturedAt: header.capturedAt,
    capture: header.capture,
    messageCount: header.messageCount,
    truncated: header.truncated,
    adapterVersion: header.adapterVersion,
  };
  if (header.accountHint !== undefined) copy.accountHint = header.accountHint;
  if (header.files) copy.files = header.files.map((file) => ({ ...file }));
  return copy;
}

function buildHeader(fields: Omit<ConversationHeader, "source">): ConversationHeader {
  const header: ConversationHeader = {
    source: "dom",
    nativeId: fields.nativeId,
    fallbackId: fields.fallbackId,
    subject: fields.subject,
    participants: [...fields.participants],
    snippet: fields.snippet,
    labels: [...fields.labels],
    unread: fields.unread,
    starred: fields.starred,
    latestDate: fields.latestDate,
    dateSource: fields.dateSource,
    capturedAt: fields.capturedAt,
    capture: fields.capture,
    messageCount: fields.messageCount,
    truncated: fields.truncated,
    adapterVersion: fields.adapterVersion,
  };
  if (fields.accountHint !== undefined) header.accountHint = fields.accountHint;
  if (fields.files) header.files = fields.files;
  return header;
}

function stringArraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Compare every content field except capturedAt. */
function headerContentEqual(a: ConversationHeader, b: ConversationHeader): boolean {
  return (
    a.source === b.source &&
    a.nativeId === b.nativeId &&
    a.fallbackId === b.fallbackId &&
    a.subject === b.subject &&
    stringArraysEqual(a.participants, b.participants) &&
    a.snippet === b.snippet &&
    stringArraysEqual(a.labels, b.labels) &&
    a.unread === b.unread &&
    a.starred === b.starred &&
    a.latestDate === b.latestDate &&
    a.dateSource === b.dateSource &&
    a.capture === b.capture &&
    a.accountHint === b.accountHint &&
    a.messageCount === b.messageCount &&
    a.truncated === b.truncated &&
    a.adapterVersion === b.adapterVersion
  );
}

function isSavedFile(value: unknown): value is SavedFile {
  return (
    isPlainObject(value) &&
    typeof value.id === "string" &&
    /^[a-f0-9]{32}$/.test(value.id) &&
    typeof value.name === "string" &&
    typeof value.size === "number" &&
    Number.isInteger(value.size) &&
    value.size >= 0
  );
}

/** Stored size of a conversation's files: ciphertext plus nonce and tag. */
function fileBytes(header: ConversationHeader): number {
  return (header.files ?? []).reduce((sum, file) => sum + file.size + 28, 0);
}

function fileIds(entries: Array<{ header: ConversationHeader }>): string[] {
  return entries.flatMap(({ header }) => (header.files ?? []).map((file) => file.id));
}

function assertHeader(value: unknown): ConversationHeader {
  if (!isPlainObject(value)) throw new VaultError("vault-corrupt");
  const allowedSources = new Set(["datetime", "title", "visible", "header", "capture"]);
  const ok =
    value.source === "dom" &&
    typeof value.nativeId === "string" &&
    value.nativeId.length > 0 &&
    value.nativeId.length <= 500 &&
    typeof value.fallbackId === "boolean" &&
    typeof value.subject === "string" &&
    Array.isArray(value.participants) &&
    value.participants.every((p) => typeof p === "string") &&
    typeof value.snippet === "string" &&
    Array.isArray(value.labels) &&
    value.labels.every((l) => typeof l === "string") &&
    typeof value.unread === "boolean" &&
    typeof value.starred === "boolean" &&
    typeof value.latestDate === "string" &&
    Number.isFinite(Date.parse(value.latestDate)) &&
    typeof value.dateSource === "string" &&
    allowedSources.has(value.dateSource) &&
    typeof value.capturedAt === "number" &&
    Number.isFinite(value.capturedAt) &&
    (value.capture === "partial" || value.capture === "full") &&
    (value.accountHint === undefined || typeof value.accountHint === "string") &&
    (value.files === undefined || (Array.isArray(value.files) && value.files.every(isSavedFile))) &&
    typeof value.messageCount === "number" &&
    Number.isInteger(value.messageCount) &&
    value.messageCount >= 0 &&
    typeof value.truncated === "boolean" &&
    typeof value.adapterVersion === "number";
  if (!ok) throw new VaultError("vault-corrupt");
  return cloneHeader(value as unknown as ConversationHeader);
}

function assertCaptureState(value: unknown): CaptureState {
  if (!isPlainObject(value)) throw new VaultError("vault-corrupt");
  const nullableNumber = (v: unknown) => v === null || (typeof v === "number" && Number.isFinite(v));
  const ok =
    nullableNumber(value.lastCaptureAt) &&
    nullableNumber(value.lastAttemptAt) &&
    (value.lastError === null || (typeof value.lastError === "string" && value.lastError.length <= 64)) &&
    typeof value.truncations === "number" &&
    Number.isInteger(value.truncations) &&
    value.truncations >= 0 &&
    typeof value.lastCaptureRows === "number" &&
    Number.isInteger(value.lastCaptureRows) &&
    value.lastCaptureRows >= 0 &&
    typeof value.lastCaptureThreads === "number" &&
    Number.isInteger(value.lastCaptureThreads) &&
    value.lastCaptureThreads >= 0 &&
    typeof value.lastTabCount === "number" &&
    Number.isInteger(value.lastTabCount) &&
    value.lastTabCount >= 0 &&
    (value.lastHealth === null || isPlainObject(value.lastHealth));
  if (!ok) throw new VaultError("vault-corrupt");
  return { ...(value as unknown as CaptureState) };
}

function normalizeSubject(subject: string): string {
  let value = subject.trim().toLowerCase();
  let previous = "";
  while (value !== previous) {
    previous = value;
    value = value.replace(/^(?:re|fwd?|aw|wg)\s*:\s*/i, "").trim();
  }
  return value.replace(/\s+/g, " ");
}

function participantToken(value: string): string {
  const lower = value.trim().toLowerCase();
  const email = /<([^>]+)>/.exec(lower);
  return (email ? email[1] : lower).trim();
}

/** Address and display name of a participant; "me" matches everyone, so it is left out. */
function participantTokens(values: string[]): Set<string> {
  const out = new Set<string>();
  for (const value of values) {
    const name = value.trim().toLowerCase().replace(/<[^>]*>/g, "").trim();
    for (const token of [participantToken(value), name]) {
      if (token.length >= 3) out.add(token);
    }
  }
  return out;
}

function participantsOverlap(a: string[], b: string[]): boolean {
  const left = participantTokens(a);
  for (const token of participantTokens(b)) if (left.has(token)) return true;
  return false;
}

function unionParticipants(existing: string[], incoming: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of [...existing, ...incoming]) {
    const token = participantToken(value);
    if (!token || seen.has(token)) continue;
    seen.add(token);
    out.push(value);
    if (out.length >= MAX_PARTICIPANTS) break;
  }
  return out;
}

/**
 * Combine an existing date with a freshly captured one. A "capture" fallback
 * date is only a placeholder: it must never overwrite a reliable date, and a
 * repeated capture fallback keeps the original placeholder so unchanged
 * snapshots do not rewrite the record on every capture.
 */
function pickLatestDate(
  aIso: string,
  aSource: ConversationHeader["dateSource"],
  bIso: string,
  bSource: ConversationHeader["dateSource"],
): { iso: string; source: ConversationHeader["dateSource"] } {
  if (bSource === "capture") return { iso: aIso, source: aSource };
  if (aSource === "capture") return { iso: bIso, source: bSource };
  const a = Date.parse(aIso);
  const b = Date.parse(bIso);
  if (b > a) return { iso: bIso, source: bSource };
  return { iso: aIso, source: aSource };
}

function hasContent(message: MessageRecord): boolean {
  return Boolean(message.text || message.html);
}

function messagesMatch(a: MessageRecord, b: MessageRecord): boolean {
  if (a.nativeId && b.nativeId) return a.nativeId === b.nativeId;
  const norm = (value: string) => value.trim().toLowerCase();
  if (norm(a.from) !== norm(b.from) || norm(a.subject) !== norm(b.subject)) return false;
  // A capture-time placeholder says nothing about when the message was sent.
  if (a.dateSource === "capture" || b.dateSource === "capture") return a.text === b.text;
  return a.date === b.date;
}

function mergeMessage(existing: MessageRecord, incoming: MessageRecord): MessageRecord {
  // Gmail renders collapsed messages without a body. Never trade content for that.
  if (hasContent(existing) && !hasContent(incoming)) return existing;
  const next: MessageRecord = { ...incoming };
  if (incoming.truncated && !existing.truncated && hasContent(existing)) {
    next.text = existing.text;
    next.html = existing.html;
    next.truncated = false;
  }
  if (incoming.dateSource === "capture") {
    next.date = existing.date;
    next.dateSource = existing.dateSource;
  }
  if (existing.nativeId && !incoming.nativeId) next.nativeId = existing.nativeId;
  return next;
}

/**
 * Merge rendered messages into the stored ones. Messages that Gmail no longer
 * renders are kept, so reopening a collapsed thread cannot erase them.
 */
function mergeMessages(
  existing: MessageRecord[],
  incoming: MessageRecord[],
): { messages: MessageRecord[]; truncated: boolean } {
  const remaining = [...incoming];
  const merged = existing.map((old) => {
    const index = remaining.findIndex((candidate) => messagesMatch(old, candidate));
    return index < 0 ? old : mergeMessage(old, remaining.splice(index, 1)[0]);
  });
  merged.push(...remaining);
  // Stable sort: an older message expanded later still lands in its place.
  if (merged.every((message) => message.dateSource !== "capture")) {
    merged.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  }
  const kept = merged.slice(-MAX_SNAPSHOT_MESSAGES);
  const fitted = fitMessagesToBudget(kept, MAX_CONVERSATION_BYTES);
  return {
    messages: fitted.messages,
    truncated: fitted.truncated || kept.length < merged.length,
  };
}

function searchText(messages: unknown[]): string {
  const parts: string[] = [];
  for (const message of messages) {
    if (!isPlainObject(message)) continue;
    const str = (value: unknown) => (typeof value === "string" ? value : "");
    parts.push(
      str(message.from),
      Array.isArray(message.to) ? message.to.join(" ") : "",
      str(message.subject),
      str(message.text),
      str(message.html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " "),
    );
  }
  return parts.join("\n").toLowerCase();
}

function deriveSnippet(messages: MessageRecord[]): string {
  for (const message of messages) {
    const source = message.text ?? message.html ?? "";
    if (!source) continue;
    const plain = source.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    if (plain) return truncateUtf8(plain, 240).text;
  }
  return "";
}

function rowToHeader(
  existing: ConversationHeader | null,
  hasBody: boolean,
  row: ListRowSnapshot,
  now: number,
  accountHint: string | undefined,
): ConversationHeader {
  if (!existing) {
    return buildHeader({
      nativeId: row.nativeId,
      fallbackId: row.fallbackId,
      subject: row.subject,
      participants: [...row.participants],
      snippet: row.snippet,
      labels: [...row.labels],
      unread: row.unread,
      starred: row.starred,
      latestDate: row.latestDate,
      dateSource: row.dateSource,
      capturedAt: now,
      capture: "partial",
      messageCount: 0,
      truncated: false,
      adapterVersion: ADAPTER_VERSION,
      ...(accountHint !== undefined ? { accountHint } : {}),
    });
  }
  const latest = pickLatestDate(existing.latestDate, existing.dateSource, row.latestDate, row.dateSource);
  const hint = mergeAccountLabel(existing.accountHint, accountHint);
  return buildHeader({
    nativeId: existing.nativeId,
    fallbackId: existing.fallbackId,
    subject: row.subject || existing.subject,
    // List rows often show only a subset of a thread's participants; never let
    // a row recapture drop participants that an opened thread already revealed.
    participants:
      existing.participants.length > 0
        ? unionParticipants(existing.participants, row.participants)
        : row.participants.slice(0, MAX_PARTICIPANTS),
    snippet: row.snippet || existing.snippet,
    labels: [...row.labels].slice(0, MAX_LABELS),
    unread: row.unread,
    starred: row.starred,
    latestDate: latest.iso,
    dateSource: latest.source,
    capturedAt: existing.capturedAt,
    capture: hasBody ? "full" : "partial",
    messageCount: existing.messageCount,
    truncated: existing.truncated,
    adapterVersion: ADAPTER_VERSION,
    ...(hint !== undefined ? { accountHint: hint } : {}),
    ...(existing?.files ? { files: existing.files } : {}),
  });
}

function threadToHeader(
  existing: ConversationHeader | null,
  existingHasBody: boolean,
  thread: ThreadSnapshot,
  mergedMessages: MessageRecord[] | null,
  now: number,
  accountHint: string | undefined,
): ConversationHeader {
  const hasBody = existingHasBody || thread.messages.length > 0 || (mergedMessages?.length ?? 0) > 0;
  const subject = thread.subject || existing?.subject || "";
  const participants = existing
    ? unionParticipants(existing.participants, thread.participants)
    : [...thread.participants].slice(0, MAX_PARTICIPANTS);
  const labels = thread.labels
    ? [...thread.labels].slice(0, MAX_LABELS)
    : existing
      ? [...existing.labels]
      : [];
  const latest = existing
    ? pickLatestDate(existing.latestDate, existing.dateSource, thread.latestDate, thread.dateSource)
    : { iso: thread.latestDate, source: thread.dateSource };
  let nativeId = thread.nativeId;
  let fallbackId = thread.fallbackId;
  if (existing) {
    if (thread.fallbackId) {
      nativeId = existing.nativeId;
      fallbackId = existing.fallbackId;
    } else {
      nativeId = thread.nativeId;
      fallbackId = false;
    }
  }
  const hint = mergeAccountLabel(existing?.accountHint, accountHint);
  const messages = mergedMessages;
  const messageCount = hasBody
    ? messages !== null
      ? messages.length
      : existing?.messageCount ?? 0
    : 0;
  const messageTruncated = messages !== null && messages.some((message) => message.truncated);
  const snippet =
    existing?.snippet ||
    (messages ? deriveSnippet(messages) : "") ||
    deriveSnippet(thread.messages);
  return buildHeader({
    nativeId,
    fallbackId,
    subject,
    participants,
    snippet,
    labels,
    unread: thread.unread ?? existing?.unread ?? false,
    starred: thread.starred ?? existing?.starred ?? false,
    latestDate: latest.iso,
    dateSource: latest.source,
    capturedAt: existing ? existing.capturedAt : now,
    capture: hasBody ? "full" : "partial",
    messageCount,
    truncated: hasBody
      ? thread.truncated || messageTruncated
      : existing?.truncated ?? false,
    adapterVersion: ADAPTER_VERSION,
    ...(hint !== undefined ? { accountHint: hint } : {}),
    ...(existing?.files ? { files: existing.files } : {}),
  });
}

/** Gmail thread IDs are only unique within one account. */
function identity(account: string | null, nativeId: string): string {
  return account === null ? nativeId : `${account}\n${nativeId}`;
}

function headerIdentity(header: ConversationHeader): string {
  return identity(accountEmail(header.accountHint), header.nativeId);
}

function compareListHeaders(a: ConversationHeader, b: ConversationHeader): number {
  const ta = Date.parse(a.latestDate);
  const tb = Date.parse(b.latestDate);
  if (ta !== tb) return tb - ta;
  return a.nativeId < b.nativeId ? -1 : a.nativeId > b.nativeId ? 1 : 0;
}

function evictionOrder(a: WorkEntry, b: WorkEntry): number {
  // Files were added by hand and cannot be captured again: those go last.
  const keepA = Boolean(a.header.files?.length);
  if (keepA !== Boolean(b.header.files?.length)) return keepA ? 1 : -1;
  const ta = Date.parse(a.header.latestDate);
  const tb = Date.parse(b.header.latestDate);
  if (ta !== tb) return ta - tb;
  if (a.touched !== b.touched) return a.touched ? 1 : -1;
  if (a.header.nativeId !== b.header.nativeId) return a.header.nativeId < b.header.nativeId ? -1 : 1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

export class Vault {
  private readonly store: VaultStore;
  private readonly options: VaultOptions;

  private meta: VaultMeta | null = null;
  /** Metadata exists but cannot be used; only a reset can recover. */
  private metaCorrupt = false;
  private settings: Settings = defaultSettings();
  private loaded = false;

  private unlocked = false;
  private rawKeys: RawKeyBundle | null = null;
  private dekKey: CryptoKey | null = null;
  private headerCache = new Map<string, CachedHeader>();
  private keyByNativeId = new Map<string, string>();
  private captureState: CaptureState = emptyCaptureState();
  private corruptRecords = 0;
  private searchCache = new Map<string, string>();
  private searchCacheChars = 0;

  /**
   * Changes on every lock. Work that awaited anything must compare it before
   * writing to storage or memory, because lock() takes effect immediately.
   */
  private epoch = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(store: VaultStore, options: VaultOptions = {}) {
    this.store = store;
    this.options = options;
  }

  private now(): number {
    return this.options.now ? this.options.now() : Date.now();
  }

  private effectiveLimits(): { nLimit: number; byteBudget: number } {
    const overrides = this.options.limitsOverride ?? {};
    return {
      nLimit: Math.min(MAX_N * 10, Math.max(1, overrides.nLimit ?? this.settings.nLimit)),
      byteBudget: Math.max(1, overrides.byteBudget ?? this.settings.byteBudget),
    };
  }

  /** Run state-changing operations one at a time. lock() deliberately skips this. */
  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    const run = this.queue.then(action);
    this.queue = run.catch(() => undefined);
    return run;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    const rawMeta = await this.store.getMeta();
    this.meta = null;
    this.metaCorrupt = false;
    if (rawMeta !== null) {
      try {
        this.meta = validateVaultMeta(rawMeta);
      } catch {
        // Not thrown: reset must stay reachable.
        this.metaCorrupt = true;
      }
    }
    const rawSettings = await this.store.getSettingsRaw();
    this.settings = defaultSettings();
    if (rawSettings !== null) {
      try {
        this.settings = validateSettings(rawSettings);
      } catch {
        // Keep the defaults.
      }
    }
    this.loaded = true;
  }

  isInitialized(): boolean {
    return this.meta !== null || this.metaCorrupt;
  }

  isUnlocked(): boolean {
    return this.unlocked;
  }

  getMeta(): VaultMeta | null {
    return this.meta ? richClone(this.meta) : null;
  }

  getSettings(): Settings {
    return { ...this.settings };
  }

  getCaptureState(): CaptureState {
    return richClone(this.captureState);
  }

  /** Current session, or a "not-unlocked" error. */
  private requireSession(): { meta: VaultMeta; rawKeys: RawKeyBundle; dekKey: CryptoKey; epoch: number } {
    if (!this.unlocked || !this.rawKeys || !this.dekKey || !this.meta) {
      throw new VaultError("not-unlocked");
    }
    return { meta: this.meta, rawKeys: this.rawKeys, dekKey: this.dekKey, epoch: this.epoch };
  }

  private assertEpoch(epoch: number): void {
    if (epoch !== this.epoch) throw new VaultError("not-unlocked");
  }

  private async encryptJson(dekKey: CryptoKey, value: unknown, aad: string): Promise<Envelope> {
    return aesEncrypt(dekKey, utf8Encode(JSON.stringify(value)), aad);
  }

  private async decryptJson(dekKey: CryptoKey, envelope: unknown, aad: string): Promise<unknown> {
    try {
      return JSON.parse(utf8Decode(await aesDecrypt(dekKey, envelope, aad)));
    } catch {
      throw new VaultError("vault-corrupt");
    }
  }

  private async readRecord(key: string): Promise<StoredConversationRecord | null> {
    try {
      return await this.store.getConversation(key);
    } catch (error) {
      throw new VaultError(error instanceof StoreCorruptionError ? "vault-corrupt" : "storage-failed");
    }
  }

  /** Decrypt a body. Throws "vault-corrupt" for this record only; the vault stays open. */
  private async readMessages(dekKey: CryptoKey, vaultId: string, key: string): Promise<MessageRecord[] | null> {
    const record = await this.readRecord(key);
    if (!record) return null;
    if (!record.body) return [];
    const body = await this.decryptJson(dekKey, record.body, bodyAad(vaultId, key));
    if (!isPlainObject(body) || !Array.isArray(body.messages)) throw new VaultError("vault-corrupt");
    return body.messages as MessageRecord[];
  }

  private dropSearchText(key: string): void {
    const cached = this.searchCache.get(key);
    if (cached === undefined) return;
    this.searchCacheChars -= cached.length;
    this.searchCache.delete(key);
  }

  private clearSessionState(): void {
    this.epoch += 1;
    this.rawKeys?.dek.fill(0);
    this.rawKeys?.indexKey.fill(0);
    this.rawKeys = null;
    this.dekKey = null;
    this.headerCache = new Map();
    this.keyByNativeId = new Map();
    this.searchCache = new Map();
    this.searchCacheChars = 0;
    this.captureState = emptyCaptureState();
    this.corruptRecords = 0;
    this.unlocked = false;
  }

  /** Decrypt headers and publish the session, unless a lock arrives meanwhile. */
  private async activateSession(meta: VaultMeta, rawKeys: RawKeyBundle): Promise<void> {
    this.clearSessionState();
    const epoch = this.epoch;
    try {
      const dekKey = await importAesKey(rawKeys.dek);
      const state = await this.loadDecryptedState(meta, dekKey);
      this.assertEpoch(epoch);
      this.rawKeys = rawKeys;
      this.dekKey = dekKey;
      this.headerCache = state.headers;
      for (const [key, entry] of state.headers) this.keyByNativeId.set(headerIdentity(entry.header), key);
      this.captureState = state.captureState;
      this.corruptRecords = state.corruptRecords;
      this.unlocked = true;
    } catch (error) {
      rawKeys.dek.fill(0);
      rawKeys.indexKey.fill(0);
      if (error instanceof VaultError) throw error;
      throw new VaultError("storage-failed");
    }
  }

  /**
   * Reads headers only; bodies stay on disk until opened or searched. Records
   * that fail their integrity check are skipped and counted, never shown.
   */
  private async loadDecryptedState(meta: VaultMeta, dekKey: CryptoKey): Promise<DecryptedState> {
    const headers = new Map<string, CachedHeader>();
    let corruptRecords = 0;
    for (const record of await this.store.getAllConversationHeaderRecords()) {
      try {
        if (!isValidStoredHeader(record)) throw new VaultError("vault-corrupt");
        const aad = headerAad(meta.vaultId, record.key);
        const header = assertHeader(await this.decryptJson(dekKey, record.header, aad));
        const headerBytes = measureHeaderBytes(record.key, record.header);
        headers.set(record.key, {
          key: record.key,
          header,
          bytes: Math.max(record.bytes, headerBytes),
          bodyBytes: Math.max(0, record.bytes - headerBytes - fileBytes(header)),
          hasBody: record.hasBody,
          threadPrint: null,
        });
      } catch {
        corruptRecords += 1;
      }
    }

    let captureState = emptyCaptureState();
    const rawState = await this.store.getCaptureStateEnvelope();
    if (rawState !== null) {
      try {
        captureState = assertCaptureState(await this.decryptJson(dekKey, rawState, stateAad(meta.vaultId)));
      } catch {
        // Diagnostics only; start over rather than refusing to unlock.
        corruptRecords += 1;
      }
    }
    return { headers, captureState, corruptRecords };
  }

  create(metaInput: unknown, keysInput: unknown): Promise<void> {
    return this.exclusive(async () => {
      await this.load();
      if (this.isInitialized()) throw new VaultError("already-initialized");
      const { meta, rawKeys } = await this.checkKeyMaterial(metaInput, keysInput);
      const settings = defaultSettings();
      try {
        await this.store.initialize(meta, settings);
      } catch {
        throw new VaultError("storage-failed");
      }
      this.meta = meta;
      this.settings = settings;
      await this.activateSession(meta, rawKeys);
    });
  }

  private async checkKeyMaterial(
    metaInput: unknown,
    keysInput: unknown,
  ): Promise<{ meta: VaultMeta; rawKeys: RawKeyBundle }> {
    let meta: VaultMeta;
    try {
      meta = validateVaultMeta(metaInput);
      validateKeyBundle(keysInput);
    } catch (error) {
      if (error instanceof ValidationError) throw new VaultError(error.code);
      throw error;
    }
    const rawKeys = decodeKeyBundle(keysInput);
    if (!(await verifyKeyCheck(rawKeys.dek, meta.keyCheck, meta.vaultId, meta.keyVersion))) {
      rawKeys.dek.fill(0);
      rawKeys.indexKey.fill(0);
      throw new VaultError("invalid-keys");
    }
    return { meta, rawKeys };
  }

  unlock(keysInput: unknown): Promise<void> {
    return this.exclusive(async () => {
      await this.load();
      if (this.metaCorrupt) throw new VaultError("vault-corrupt");
      if (!this.meta) throw new VaultError("not-initialized");
      const meta = this.meta;
      const epoch = this.epoch;
      let rawKeys: RawKeyBundle;
      try {
        rawKeys = decodeKeyBundle(keysInput);
      } catch {
        throw new VaultError("invalid-keys");
      }
      const verified = await verifyKeyCheck(rawKeys.dek, meta.keyCheck, meta.vaultId, meta.keyVersion);
      if (!verified || epoch !== this.epoch) {
        rawKeys.dek.fill(0);
        rawKeys.indexKey.fill(0);
        throw new VaultError(verified ? "not-unlocked" : "unlock-failed");
      }
      await this.activateSession(meta, rawKeys);
    });
  }

  /** Takes effect at once, even while another operation is running. */
  lock(): void {
    this.clearSessionState();
  }

  /**
   * Switch to the next key version, re-encrypting every record. Records are
   * staged one by one and swapped in by a single transaction, so an
   * interruption leaves the old key and data fully usable.
   */
  rotateKeys(metaInput: unknown, keysInput: unknown): Promise<void> {
    return this.exclusive(async () => {
      await this.load();
      const session = this.requireSession();
      const { meta: next, rawKeys } = await this.checkKeyMaterial(metaInput, keysInput);
      const { meta, dekKey, epoch } = session;
      let installed = false;
      try {
        if (
          next.vaultId !== meta.vaultId ||
          next.createdAt !== meta.createdAt ||
          next.keyVersion !== meta.keyVersion + 1 ||
          !rawKeys.indexKey.every((byte, i) => byte === session.rawKeys.indexKey[i])
        ) {
          throw new VaultError("bad-rewrap");
        }
        const nextDek = await importAesKey(rawKeys.dek);
        await this.store.clearStaging();
        const headers = new Map<string, CachedHeader>();
        for (const entry of this.headerCache.values()) {
          this.assertEpoch(epoch);
          const { key } = entry;
          let messages: MessageRecord[] | null = null;
          if (entry.hasBody) {
            try {
              messages = await this.readMessages(dekKey, meta.vaultId, key);
            } catch (error) {
              if (error instanceof VaultError && error.code === "storage-failed") throw error;
              // An unreadable body cannot be carried over; keep the header.
            }
          }
          const header: ConversationHeader = messages
            ? { ...entry.header }
            : { ...entry.header, capture: "partial", messageCount: 0 };
          if (header.files) {
            const kept: SavedFile[] = [];
            for (const file of header.files) {
              this.assertEpoch(epoch);
              const aad = fileAad(meta.vaultId, key, file.id);
              const stored = await this.store.getFile(file.id);
              const bytes = await decryptFile(dekKey, stored, aad).catch(() => null);
              if (!bytes) continue; // Unreadable, so it cannot be carried over.
              await this.store.stageFile(file.id, await encryptFile(nextDek, bytes, aad));
              kept.push(file);
            }
            if (kept.length > 0) header.files = kept;
            else delete header.files;
          }
          const headerEnvelope = await this.encryptJson(nextDek, header, headerAad(meta.vaultId, key));
          const body = messages
            ? await this.encryptJson(nextDek, { messages }, bodyAad(meta.vaultId, key))
            : null;
          const bodyBytes = measureBodyBytes(body);
          const bytes = measureHeaderBytes(key, headerEnvelope) + bodyBytes + fileBytes(header);
          await this.store.stageRecord({ key, bytes, header: headerEnvelope, hasBody: body !== null, body });
          headers.set(key, { ...entry, header, bytes, bodyBytes, hasBody: body !== null });
        }
        this.assertEpoch(epoch);
        const state = await this.encryptJson(nextDek, this.captureState, stateAad(meta.vaultId));
        this.assertEpoch(epoch);
        await this.store.commitStaged(next, state);
        // Metadata is not secret and must match storage even if a lock just happened.
        this.meta = next;
        this.assertEpoch(epoch);
        this.rawKeys?.dek.fill(0);
        this.rawKeys?.indexKey.fill(0);
        this.rawKeys = rawKeys;
        this.dekKey = nextDek;
        this.headerCache = headers;
        this.corruptRecords = 0;
        installed = true;
      } catch (error) {
        await this.store.clearStaging().catch(() => undefined);
        if (error instanceof VaultError) throw error;
        throw new VaultError("storage-failed");
      } finally {
        if (!installed) {
          rawKeys.dek.fill(0);
          rawKeys.indexKey.fill(0);
        }
      }
    });
  }

  updateSettings(patch: unknown): Promise<Settings> {
    return this.exclusive(async () => {
      await this.load();
      const { epoch } = this.requireSession();
      let next: Settings;
      try {
        next = mergeSettings(this.settings, patch);
      } catch (error) {
        if (error instanceof ValidationError) throw new VaultError(error.code);
        throw error;
      }
      try {
        await this.store.putSettings(next);
      } catch {
        throw new VaultError("storage-failed");
      }
      this.settings = next;
      this.assertEpoch(epoch);
      await this.enforceLimits(epoch);
      return this.getSettings();
    });
  }

  private async enforceLimits(epoch: number): Promise<void> {
    const entries = new Map<string, WorkEntry>();
    for (const [key, cached] of this.headerCache) entries.set(key, toWorkEntry(cached));
    const victims = evict(entries, this.effectiveLimits());
    const evicted = victims.map((entry) => entry.key);
    if (evicted.length === 0) return;
    try {
      await this.store.commit({ puts: [], deletes: evicted, fileDeletes: fileIds(victims) });
    } catch {
      throw new VaultError("storage-failed");
    }
    this.assertEpoch(epoch);
    for (const key of evicted) {
      this.headerCache.delete(key);
      this.dropSearchText(key);
    }
    for (const [nativeId, key] of this.keyByNativeId) {
      if (!this.headerCache.has(key)) this.keyByNativeId.delete(nativeId);
    }
  }

  reset(): Promise<void> {
    // Lock now; the wipe then waits for any write already in progress.
    this.lock();
    return this.exclusive(async () => {
      this.lock();
      try {
        await this.store.clearAll();
      } catch {
        throw new VaultError("storage-failed");
      }
      this.meta = null;
      this.metaCorrupt = false;
      this.settings = defaultSettings();
      this.loaded = true;
    });
  }

  listConversationItems(): ConversationListItem[] {
    this.requireSession();
    return Array.from(this.headerCache.values())
      .map((entry) => ({ key: entry.key, ...cloneHeader(entry.header) }))
      .sort(compareListHeaders);
  }

  listConversations(): ConversationHeader[] {
    return this.listConversationItems().map(({ key: _key, ...header }) => header as ConversationHeader);
  }

  async getConversation(key: string): Promise<Conversation> {
    const { meta, dekKey, epoch } = this.requireSession();
    const cached = this.headerCache.get(key);
    if (!cached) throw new VaultError("not-found");
    const messages = await this.readMessages(dekKey, meta.vaultId, key);
    this.assertEpoch(epoch);
    // Evicted between the lookup and the read.
    if (!messages) throw new VaultError("not-found");
    return { ...cloneHeader(cached.header), messages };
  }

  /** Encrypt a file the user chose and attach it to a conversation. */
  addFile(key: string, name: string, bytes: Uint8Array): Promise<void> {
    return this.exclusive(async () => {
      const { meta, dekKey, epoch } = this.requireSession();
      const entry = this.headerCache.get(key);
      if (!entry) throw new VaultError("not-found");
      const files = entry.header.files ?? [];
      if (bytes.length > this.settings.fileLimitMiB * 1024 * 1024) throw new VaultError("file-too-large");
      if (files.length >= MAX_FILES_PER_CONVERSATION) throw new VaultError("too-many-files");
      let total = bytes.length;
      for (const cached of this.headerCache.values()) total += cached.bytes;
      // Refuse rather than silently evicting mail to make room.
      if (total > this.effectiveLimits().byteBudget) throw new VaultError("vault-full");
      const id = bytesToHex(randomBytes(16));
      const file = await encryptFile(dekKey, bytes, fileAad(meta.vaultId, key, id));
      const header = { ...entry.header, files: [...files, { id, name, size: bytes.length }] };
      await this.commitHeader(entry, header, meta, dekKey, epoch, { filePuts: [{ id, file }] });
    });
  }

  removeFile(key: string, id: string): Promise<void> {
    return this.exclusive(async () => {
      const { meta, dekKey, epoch } = this.requireSession();
      const entry = this.headerCache.get(key);
      if (!entry?.header.files?.some((file) => file.id === id)) throw new VaultError("not-found");
      const header = { ...entry.header, files: entry.header.files.filter((file) => file.id !== id) };
      if (header.files.length === 0) delete (header as ConversationHeader).files;
      await this.commitHeader(entry, header, meta, dekKey, epoch, { fileDeletes: [id] });
    });
  }

  async readFile(key: string, id: string): Promise<{ name: string; bytes: Uint8Array }> {
    const { meta, dekKey, epoch } = this.requireSession();
    const file = this.headerCache.get(key)?.header.files?.find((candidate) => candidate.id === id);
    if (!file) throw new VaultError("not-found");
    const stored = await this.store.getFile(id).catch(() => {
      throw new VaultError("storage-failed");
    });
    const bytes = await decryptFile(dekKey, stored, fileAad(meta.vaultId, key, id)).catch(() => {
      throw new VaultError("vault-corrupt");
    });
    this.assertEpoch(epoch);
    return { name: file.name, bytes };
  }

  /** Store a changed header together with its file changes; the body is untouched. */
  private async commitHeader(
    entry: CachedHeader,
    header: ConversationHeader,
    meta: VaultMeta,
    dekKey: CryptoKey,
    epoch: number,
    files: Pick<VaultStoreCommit, "filePuts" | "fileDeletes">,
  ): Promise<void> {
    const { key, hasBody, bodyBytes } = entry;
    const envelope = await this.encryptJson(dekKey, header, headerAad(meta.vaultId, key));
    const bytes = measureHeaderBytes(key, envelope) + bodyBytes + fileBytes(header);
    this.assertEpoch(epoch);
    try {
      await this.store.commit({
        puts: [{ key, bytes, header: envelope, hasBody, body: undefined }],
        deletes: [],
        ...files,
      });
    } catch {
      throw new VaultError("storage-failed");
    }
    this.assertEpoch(epoch);
    this.headerCache.set(key, { ...entry, header, bytes });
  }

  /**
   * `isCancelled` is polled between records so a newer query can stop this one.
   * Decrypted text is cached (bounded, cleared on lock) to keep typing fast.
   */
  async searchConversationItems(
    query: string,
    isCancelled: () => boolean = () => false,
  ): Promise<ConversationListItem[]> {
    const { meta, dekKey, epoch } = this.requireSession();
    const needle = query.trim().toLowerCase();
    if (!needle) return this.listConversationItems();
    const matches: ConversationListItem[] = [];
    for (const entry of Array.from(this.headerCache.values())) {
      const { header, key } = entry;
      const haystack = [header.subject, header.snippet, ...header.participants, ...header.labels];
      for (const file of header.files ?? []) haystack.push(file.name);
      let found = haystack.join("\n").toLowerCase().includes(needle);
      if (!found && entry.hasBody && needle.length >= 2) {
        let text = this.searchCache.get(key);
        if (text === undefined) {
          if (isCancelled()) throw new VaultError("superseded");
          let messages: MessageRecord[] | null;
          try {
            messages = await this.readMessages(dekKey, meta.vaultId, key);
          } catch (error) {
            this.assertEpoch(epoch);
            if (error instanceof VaultError && error.code === "vault-corrupt") continue;
            throw error;
          }
          this.assertEpoch(epoch);
          text = searchText(messages ?? []);
          // Skip caching if a capture replaced this entry during the read.
          if (
            this.headerCache.get(key) === entry &&
            !this.searchCache.has(key) &&
            this.searchCacheChars + text.length <= MAX_SEARCH_CACHE_CHARS
          ) {
            this.searchCache.set(key, text);
            this.searchCacheChars += text.length;
          }
        }
        found = text.includes(needle);
      }
      if (found) matches.push({ key, ...cloneHeader(header) });
    }
    return matches.sort(compareListHeaders);
  }

  async searchConversations(query: string): Promise<ConversationHeader[]> {
    const items = await this.searchConversationItems(query);
    return items.map(({ key: _key, ...header }) => header as ConversationHeader);
  }

  /** Find the entry for a Gmail ID, or null when it has to be created. */
  private async resolveEntry(
    item: { nativeId: string; fallbackId: boolean; subject: string; participants: string[] },
    working: Map<string, WorkEntry>,
    alias: Map<string, string>,
    indexKey: Uint8Array,
    account: string | null,
  ): Promise<{ key: string; entry: WorkEntry | null }> {
    // A record saved before its account was known is adopted by the first match.
    for (const id of new Set([identity(account, item.nativeId), item.nativeId])) {
      const entry = working.get(alias.get(id) ?? "");
      if (entry && mayShareAccount(accountEmail(entry.header.accountHint), account)) {
        return { key: entry.key, entry };
      }
    }
    if (account === null) {
      for (const entry of working.values()) {
        if (entry.header.nativeId === item.nativeId) return { key: entry.key, entry };
      }
    }

    const targetSubject = normalizeSubject(item.subject);
    if (targetSubject) {
      const candidates: WorkEntry[] = [];
      for (const entry of working.values()) {
        const header = entry.header;
        if (!(item.fallbackId || header.fallbackId)) continue;
        if (!mayShareAccount(accountEmail(header.accountHint), account)) continue;
        if (normalizeSubject(header.subject) !== targetSubject) continue;
        if (!participantsOverlap(header.participants, item.participants)) continue;
        candidates.push(entry);
      }
      if (candidates.length === 1) return { key: candidates[0].key, entry: candidates[0] };
    }

    const key = await opaqueStorageKey(indexKey, identity(account, item.nativeId));
    return { key, entry: working.get(key) ?? null };
  }

  private async applyRow(
    working: Map<string, WorkEntry>,
    alias: Map<string, string>,
    indexKey: Uint8Array,
    row: ListRowSnapshot,
    now: number,
    accountHint: string | undefined,
  ): Promise<void> {
    const account = accountEmail(accountHint);
    const { key, entry } = await this.resolveEntry(row, working, alias, indexKey, account);
    alias.set(identity(account, row.nativeId), key);
    if (!entry) {
      working.set(key, newWorkEntry(key, rowToHeader(null, false, row, now, accountHint)));
      return;
    }
    entry.touched = true;
    const candidate = rowToHeader(entry.header, entry.hasBody, row, now, accountHint);
    if (headerContentEqual(entry.header, candidate)) return;
    entry.header = { ...candidate, capturedAt: now };
    entry.dirty = true;
  }

  private async applyThread(
    working: Map<string, WorkEntry>,
    alias: Map<string, string>,
    session: { meta: VaultMeta; dekKey: CryptoKey; rawKeys: RawKeyBundle },
    thread: ThreadSnapshot,
    now: number,
    accountHint: string | undefined,
  ): Promise<void> {
    const account = accountEmail(accountHint);
    const { key, entry } = await this.resolveEntry(thread, working, alias, session.rawKeys.indexKey, account);
    alias.set(identity(account, thread.nativeId), key);
    const print = threadFingerprint(thread);
    if (
      entry &&
      entry.threadPrint === print &&
      mergeAccountLabel(entry.header.accountHint, accountHint) === entry.header.accountHint
    ) {
      entry.touched = true;
      return;
    }

    let existing: MessageRecord[] = [];
    if (entry?.hasBody) {
      try {
        existing = (await this.readMessages(session.dekKey, session.meta.vaultId, key)) ?? [];
      } catch (error) {
        if (!(error instanceof VaultError) || error.code !== "vault-corrupt") throw error;
        // Unreadable body: the freshly rendered thread replaces it.
      }
    }
    const merged = thread.messages.length > 0 ? mergeMessages(existing, thread.messages) : null;
    const candidate = threadToHeader(
      entry?.header ?? null,
      entry?.hasBody ?? false,
      { ...thread, truncated: thread.truncated || (merged?.truncated ?? false) },
      merged?.messages ?? null,
      now,
      accountHint,
    );
    const target = entry ?? newWorkEntry(key, candidate);
    if (!entry) working.set(key, target);
    target.touched = true;
    target.threadPrint = print;
    if (entry && !headerContentEqual(entry.header, candidate)) {
      entry.header = { ...candidate, capturedAt: now };
      entry.dirty = true;
    }
    if (merged && JSON.stringify(existing) !== JSON.stringify(merged.messages)) {
      target.messages = merged.messages;
      target.hasBody = true;
      target.dirty = true;
    }
  }

  /** Encrypt what changed in an entry and update its size. */
  private async seal(entry: WorkEntry, meta: VaultMeta, dekKey: CryptoKey): Promise<void> {
    entry.headerEnvelope = await this.encryptJson(dekKey, entry.header, headerAad(meta.vaultId, entry.key));
    if (entry.messages) {
      entry.bodyEnvelope = await this.encryptJson(
        dekKey,
        { messages: entry.messages },
        bodyAad(meta.vaultId, entry.key),
      );
    }
    if (entry.bodyEnvelope !== undefined) {
      entry.bodyBytes = measureBodyBytes(entry.bodyEnvelope);
      entry.hasBody = entry.bodyEnvelope !== null;
    }
    entry.bytes = measureHeaderBytes(entry.key, entry.headerEnvelope) + entry.bodyBytes + fileBytes(entry.header);
  }

  private async sealWithinBudget(
    entry: WorkEntry,
    budget: number,
    meta: VaultMeta,
    dekKey: CryptoKey,
  ): Promise<void> {
    const fits = async (): Promise<boolean> => {
      await this.seal(entry, meta, dekKey);
      // Files are handled by eviction; dropping message text would not free them.
      return entry.bytes - fileBytes(entry.header) <= budget;
    };
    if (await fits()) return;

    const header: ConversationHeader = { ...entry.header, truncated: true };
    entry.header = header;
    for (const field of ["html", "text"] as const) {
      if (!entry.messages) break;
      entry.messages = entry.messages.map((message) => {
        if (message[field] === undefined) return message;
        const { [field]: _dropped, ...rest } = message;
        return { ...rest, truncated: true };
      });
      if (await fits()) return;
    }

    // Drop the body and store a partial header-only record.
    entry.messages = null;
    entry.bodyEnvelope = null;
    header.capture = "partial";
    header.messageCount = 0;
    if (await fits()) return;

    // Last resort for very small test budgets: shrink header text fields.
    for (const factor of [0.5, 0.25, 0.1, 0]) {
      header.subject = truncateUtf8(header.subject, Math.floor(MAX_SUBJECT_CHARS * factor)).text;
      header.snippet = truncateUtf8(header.snippet, Math.floor(2000 * factor)).text;
      header.participants = header.participants.slice(0, Math.max(1, Math.floor(5 * factor)));
      header.labels = [];
      delete header.accountHint;
      if (await fits()) return;
    }
    throw new VaultError("budget-unfit");
  }

  capture(snapshot: CaptureSnapshot): Promise<CaptureResult> {
    return this.exclusive(async () => {
      await this.load();
      const session = this.requireSession();
      const { meta, dekKey, rawKeys, epoch } = session;
      const now = this.now();
      const working = new Map<string, WorkEntry>();
      for (const [key, cached] of this.headerCache) working.set(key, toWorkEntry(cached));
      const alias = new Map(this.keyByNativeId);

      // Checked before each step: lock() zeroes the key bytes used below.
      for (const row of snapshot.listRows) {
        this.assertEpoch(epoch);
        await this.applyRow(working, alias, rawKeys.indexKey, row, now, snapshot.accountHint);
      }
      if (snapshot.openThread) {
        this.assertEpoch(epoch);
        await this.applyThread(working, alias, session, snapshot.openThread, now, snapshot.accountHint);
      }

      const limits = this.effectiveLimits();
      for (const entry of working.values()) {
        if (!entry.dirty) continue;
        this.assertEpoch(epoch);
        await this.sealWithinBudget(entry, limits.byteBudget, meta, dekKey);
      }
      const evicted = evict(working, limits);
      const deletes = evicted.filter((entry) => !entry.isNew).map((entry) => entry.key);

      const puts: ConversationWrite[] = [];
      for (const entry of working.values()) {
        if (!entry.dirty || !entry.headerEnvelope) continue;
        puts.push({
          key: entry.key,
          bytes: entry.bytes,
          header: entry.headerEnvelope,
          hasBody: entry.hasBody,
          body: entry.bodyEnvelope,
        });
      }

      const nextState: CaptureState = {
        ...this.captureState,
        lastCaptureAt: now,
        lastAttemptAt: now,
        lastError: null,
        truncations: this.captureState.truncations + (snapshot.openThread?.truncated ? 1 : 0),
        lastHealth: richClone(snapshot.selectorHealth),
        lastCaptureRows: snapshot.listRows.length,
        lastCaptureThreads: snapshot.openThread ? 1 : 0,
      };
      const stateEnvelope = await this.encryptJson(dekKey, nextState, stateAad(meta.vaultId));
      this.assertEpoch(epoch);
      try {
        await this.store.commit({ puts, deletes, stateEnvelope, fileDeletes: fileIds(evicted) });
      } catch {
        throw new VaultError("storage-failed");
      }
      // A lock during the write must not bring decrypted headers back into memory.
      this.assertEpoch(epoch);

      const headers = new Map<string, CachedHeader>();
      let totalBytes = 0;
      for (const [key, entry] of working) {
        totalBytes += entry.bytes;
        alias.set(headerIdentity(entry.header), key);
        if (entry.messages || entry.bodyEnvelope === null) this.dropSearchText(key);
        headers.set(key, {
          key,
          header: entry.header,
          bytes: entry.bytes,
          bodyBytes: entry.bodyBytes,
          hasBody: entry.hasBody,
          threadPrint: entry.threadPrint,
        });
      }
      for (const key of deletes) this.dropSearchText(key);
      for (const [nativeId, key] of alias) if (!headers.has(key)) alias.delete(nativeId);
      this.headerCache = headers;
      this.keyByNativeId = alias;
      this.captureState = nextState;

      return {
        appliedRows: snapshot.listRows.length,
        appliedThread: snapshot.openThread !== null,
        changedRecords: puts.length,
        evicted: evicted.length,
        totalConversations: headers.size,
        totalBytes,
      };
    });
  }

  /** The page matches the last applied snapshot. In memory only: nothing is worth a write. */
  noteUnchangedCapture(): void {
    if (!this.unlocked) return;
    const now = this.now();
    this.captureState = { ...this.captureState, lastCaptureAt: now, lastAttemptAt: now, lastError: null };
  }

  noteCaptureError(codeInput: string): Promise<void> {
    return this.exclusive(async () => {
      await this.load();
      if (!this.unlocked) return;
      const { meta, dekKey, epoch } = this.requireSession();
      const code = /^[a-z0-9-]{1,64}$/.test(codeInput) ? codeInput : "capture-error";
      const repeated = this.captureState.lastError === code;
      this.captureState = { ...this.captureState, lastAttemptAt: this.now(), lastError: code };
      if (repeated) return;
      try {
        const envelope = await this.encryptJson(dekKey, this.captureState, stateAad(meta.vaultId));
        this.assertEpoch(epoch);
        await this.store.putCaptureStateEnvelope(envelope);
      } catch {
        // State persistence failure is non-fatal for a capture error; keep memory updated.
      }
    });
  }

  getStatus(): VaultStatus {
    const counts = emptyCounts();
    for (const entry of this.headerCache.values()) {
      counts.conversations += 1;
      counts.bytes += entry.bytes;
      counts.messages += entry.header.messageCount;
      if (entry.header.capture === "full") counts.full += 1;
      else counts.partial += 1;
      if (entry.header.truncated) counts.truncated += 1;
    }
    // Locking resets the capture state, so nothing here leaks while locked.
    return {
      initialized: this.isInitialized(),
      locked: !this.unlocked,
      corrupt: this.metaCorrupt,
      settings: this.getSettings(),
      counts,
      lastCaptureAt: this.captureState.lastCaptureAt,
      lastAttemptAt: this.captureState.lastAttemptAt,
      lastError: this.captureState.lastError,
      truncations: this.captureState.truncations,
      adapterVersion: ADAPTER_VERSION,
    };
  }

  getDiagnostics(): Diagnostics {
    const state = this.captureState;
    return {
      adapterVersion: ADAPTER_VERSION,
      lastHealth: state.lastHealth ? richClone(state.lastHealth) : null,
      lastError: state.lastError,
      lastCaptureAt: state.lastCaptureAt,
      truncations: state.truncations,
      lastCaptureRows: state.lastCaptureRows,
      lastCaptureThreads: state.lastCaptureThreads,
      corruptRecords: this.corruptRecords,
    };
  }
}

function toWorkEntry(cached: CachedHeader): WorkEntry {
  return {
    ...cached,
    isNew: false,
    dirty: false,
    touched: false,
    messages: null,
    headerEnvelope: null,
    bodyEnvelope: undefined,
  };
}

function newWorkEntry(key: string, header: ConversationHeader): WorkEntry {
  return {
    key,
    header,
    bytes: 0,
    bodyBytes: 0,
    hasBody: false,
    threadPrint: null,
    isNew: true,
    dirty: true,
    touched: true,
    messages: null,
    headerEnvelope: null,
    bodyEnvelope: undefined,
  };
}

/** Remove the oldest entries until both limits hold; returns what was removed. */
function evict(entries: Map<string, WorkEntry>, limits: { nLimit: number; byteBudget: number }): WorkEntry[] {
  let totalBytes = 0;
  for (const entry of entries.values()) totalBytes += entry.bytes;
  if (entries.size <= limits.nLimit && totalBytes <= limits.byteBudget) return [];
  const removed: WorkEntry[] = [];
  for (const victim of Array.from(entries.values()).sort(evictionOrder)) {
    if (entries.size <= limits.nLimit && totalBytes <= limits.byteBudget) break;
    entries.delete(victim.key);
    totalBytes -= victim.bytes;
    removed.push(victim);
  }
  return removed;
}

function richClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
