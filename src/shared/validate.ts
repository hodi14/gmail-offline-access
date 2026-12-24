import {
  ADAPTER_VERSION,
  DEFAULT_BYTE_BUDGET,
  DEFAULT_FILE_LIMIT_MIB,
  DEFAULT_N,
  DEFAULT_AUTOLOCK_MINUTES,
  MAX_ATTACHMENTS,
  MAX_AUTOLOCK_MINUTES,
  MAX_BYTE_BUDGET,
  MAX_CONVERSATION_BYTES,
  MAX_FILE_LIMIT_MIB,
  MAX_HTML_BYTES,
  MAX_LABELS,
  MAX_N,
  MAX_PARTICIPANTS,
  MAX_SNAPSHOT_LIST_ROWS,
  MAX_SNAPSHOT_MESSAGES,
  MAX_SNIPPET_CHARS,
  MAX_SUBJECT_CHARS,
  MAX_TEXT_BYTES,
  MIN_AUTOLOCK_MINUTES,
  MIN_BYTE_BUDGET,
  MIN_N,
  SCHEMA_VERSION,
} from "./constants.ts";
import type {
  CaptureSnapshot,
  DateSource,
  ListRowSnapshot,
  MessageAttachment,
  MessageRecord,
  SelectorHealth,
  Settings,
  ThreadSnapshot,
  VaultMeta,
} from "./types.ts";
import { isPlainObject, isValidKdfParams, utf8ByteLength } from "../vault/encoding.ts";
import { CryptoError, decodeKeyBundle, decodeEnvelope } from "../vault/crypto.ts";

export class ValidationError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "ValidationError";
    this.code = code;
  }
}

const DATE_SOURCES: ReadonlySet<string> = new Set<DateSource>([
  "datetime",
  "title",
  "visible",
  "header",
  "capture",
]);

function isNonNegInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function requireString(value: unknown, maxChars: number, code: string): string {
  if (typeof value !== "string" || value.length > maxChars) throw new ValidationError(code);
  return value;
}

function requireNonEmptyString(value: unknown, maxChars: number, code: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maxChars) {
    throw new ValidationError(code);
  }
  return value;
}

function optionalNonEmptyString(value: unknown, maxChars: number, code: string): string | undefined {
  if (value === undefined) return undefined;
  return requireNonEmptyString(value, maxChars, code);
}

function optionalString(value: unknown, maxChars: number, code: string): string | undefined {
  if (value === undefined) return undefined;
  return requireString(value, maxChars, code);
}

function requireStringArray(value: unknown, maxItems: number, maxChars: number, code: string): string[] {
  if (!Array.isArray(value) || value.length > maxItems) throw new ValidationError(code);
  return value.map((item) => requireString(item, maxChars, code));
}

function requireIsoDate(value: unknown, code: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) throw new ValidationError(code);
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new ValidationError(code);
  return new Date(ms).toISOString();
}

function requireDateSource(value: unknown, code: string): DateSource {
  if (typeof value !== "string" || !DATE_SOURCES.has(value)) throw new ValidationError(code);
  return value as DateSource;
}

function requireBoolean(value: unknown, code: string): boolean {
  if (typeof value !== "boolean") throw new ValidationError(code);
  return value;
}

export function defaultSettings(): Settings {
  return {
    nLimit: DEFAULT_N,
    byteBudget: DEFAULT_BYTE_BUDGET,
    autoLockMinutes: DEFAULT_AUTOLOCK_MINUTES,
    captureEnabled: true,
    fileLimitMiB: DEFAULT_FILE_LIMIT_MIB,
    remindUnlock: true,
  };
}

export function validateSettings(value: unknown): Settings {
  if (!isPlainObject(value)) throw new ValidationError("bad-settings");
  const { nLimit, byteBudget, autoLockMinutes, captureEnabled } = value;
  // Absent in settings saved by earlier versions.
  const { fileLimitMiB = DEFAULT_FILE_LIMIT_MIB, remindUnlock = true } = value;
  if (typeof nLimit !== "number" || !Number.isInteger(nLimit) || nLimit < MIN_N || nLimit > MAX_N) {
    throw new ValidationError("bad-n-limit");
  }
  if (
    typeof byteBudget !== "number" ||
    !Number.isInteger(byteBudget) ||
    byteBudget < MIN_BYTE_BUDGET ||
    byteBudget > MAX_BYTE_BUDGET
  ) {
    throw new ValidationError("bad-byte-budget");
  }
  if (
    typeof autoLockMinutes !== "number" ||
    !Number.isInteger(autoLockMinutes) ||
    autoLockMinutes < MIN_AUTOLOCK_MINUTES ||
    autoLockMinutes > MAX_AUTOLOCK_MINUTES
  ) {
    throw new ValidationError("bad-autolock");
  }
  if (typeof captureEnabled !== "boolean") throw new ValidationError("bad-capture-enabled");
  if (
    typeof fileLimitMiB !== "number" ||
    !Number.isInteger(fileLimitMiB) ||
    fileLimitMiB < 1 ||
    fileLimitMiB > MAX_FILE_LIMIT_MIB
  ) {
    throw new ValidationError("bad-file-limit");
  }
  if (typeof remindUnlock !== "boolean") throw new ValidationError("bad-remind-unlock");
  return { nLimit, byteBudget, autoLockMinutes, captureEnabled, fileLimitMiB, remindUnlock };
}

export function mergeSettings(current: Settings, patch: unknown): Settings {
  if (!isPlainObject(patch)) throw new ValidationError("bad-settings-patch");
  const allowed = new Set(["nLimit", "byteBudget", "autoLockMinutes", "captureEnabled", "fileLimitMiB", "remindUnlock"]);
  const merged: Record<string, unknown> = { ...current };
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) throw new ValidationError("unknown-setting");
    merged[key] = patch[key];
  }
  return validateSettings(merged);
}

export function validateVaultMeta(value: unknown): VaultMeta {
  if (!isPlainObject(value)) throw new ValidationError("bad-meta");
  if (value.schemaVersion !== SCHEMA_VERSION) throw new ValidationError("bad-meta-version");
  if (typeof value.vaultId !== "string" || !/^[a-f0-9]{16,64}$/.test(value.vaultId)) {
    throw new ValidationError("bad-vault-id");
  }
  if (typeof value.createdAt !== "number" || !Number.isFinite(value.createdAt)) {
    throw new ValidationError("bad-created-at");
  }
  if (typeof value.keyVersion !== "number" || !Number.isInteger(value.keyVersion) || value.keyVersion < 1) {
    throw new ValidationError("bad-key-version");
  }
  if (!isValidKdfParams(value.kdf)) throw new ValidationError("bad-kdf");
  try {
    decodeEnvelope(value.wrappedKeys);
    decodeEnvelope(value.keyCheck);
  } catch (error) {
    if (error instanceof CryptoError) throw new ValidationError("bad-envelope");
    throw error;
  }
  return {
    schemaVersion: 1,
    vaultId: value.vaultId,
    createdAt: value.createdAt,
    keyVersion: value.keyVersion,
    kdf: value.kdf as VaultMeta["kdf"],
    wrappedKeys: value.wrappedKeys as VaultMeta["wrappedKeys"],
    keyCheck: value.keyCheck as VaultMeta["keyCheck"],
  };
}

export function validateKeyBundle(value: unknown): void {
  try {
    decodeKeyBundle(value);
  } catch {
    throw new ValidationError("bad-key-bundle");
  }
}

function validateAttachment(value: unknown): MessageAttachment {
  if (!isPlainObject(value)) throw new ValidationError("bad-attachment");
  const out: MessageAttachment = {
    name: requireString(value.name, 500, "bad-attachment"),
  };
  const size = optionalString(value.size, 100, "bad-attachment");
  const mime = optionalString(value.mime, 100, "bad-attachment");
  if (size !== undefined) out.size = size;
  if (mime !== undefined) out.mime = mime;
  return out;
}

function validateMessage(value: unknown): MessageRecord {
  if (!isPlainObject(value)) throw new ValidationError("bad-message");
  const nativeId = optionalNonEmptyString(value.nativeId, 500, "bad-message");
  const from = requireString(value.from, 1000, "bad-message");
  const to = requireStringArray(value.to, MAX_PARTICIPANTS, 500, "bad-message");
  const cc = requireStringArray(value.cc, MAX_PARTICIPANTS, 500, "bad-message");
  const bcc = requireStringArray(value.bcc, MAX_PARTICIPANTS, 500, "bad-message");
  const subject = requireString(value.subject, MAX_SUBJECT_CHARS, "bad-message");
  const date = requireIsoDate(value.date, "bad-message-date");
  const dateSource = requireDateSource(value.dateSource, "bad-message-date");
  const truncated = requireBoolean(value.truncated, "bad-message");
  if (!Array.isArray(value.attachments) || value.attachments.length > MAX_ATTACHMENTS) {
    throw new ValidationError("bad-attachments");
  }
  const text = optionalString(value.text, Number.MAX_SAFE_INTEGER, "bad-message-text");
  const html = optionalString(value.html, Number.MAX_SAFE_INTEGER, "bad-message-html");
  if (text !== undefined && utf8ByteLength(text) > MAX_TEXT_BYTES) throw new ValidationError("message-text-too-large");
  if (html !== undefined && utf8ByteLength(html) > MAX_HTML_BYTES) throw new ValidationError("message-html-too-large");
  const out: MessageRecord = {
    from,
    to,
    cc,
    bcc,
    subject,
    date,
    dateSource,
    truncated,
    attachments: value.attachments.map(validateAttachment),
  };
  if (nativeId !== undefined) out.nativeId = nativeId;
  if (text !== undefined) out.text = text;
  if (html !== undefined) out.html = html;
  return out;
}

function validateListRow(value: unknown): ListRowSnapshot {
  if (!isPlainObject(value)) throw new ValidationError("bad-list-row");
  return {
    nativeId: requireNonEmptyString(value.nativeId, 500, "bad-list-row"),
    fallbackId: requireBoolean(value.fallbackId, "bad-list-row"),
    subject: requireString(value.subject, MAX_SUBJECT_CHARS, "bad-list-row"),
    participants: requireStringArray(value.participants, MAX_PARTICIPANTS, 500, "bad-list-row"),
    snippet: requireString(value.snippet, MAX_SNIPPET_CHARS, "bad-list-row"),
    labels: requireStringArray(value.labels, MAX_LABELS, 200, "bad-list-row"),
    unread: requireBoolean(value.unread, "bad-list-row"),
    starred: requireBoolean(value.starred, "bad-list-row"),
    latestDate: requireIsoDate(value.latestDate, "bad-list-row-date"),
    dateSource: requireDateSource(value.dateSource, "bad-list-row-date"),
  };
}

function validateThread(value: unknown): ThreadSnapshot {
  if (!isPlainObject(value)) throw new ValidationError("bad-thread");
  if (!Array.isArray(value.messages) || value.messages.length > MAX_SNAPSHOT_MESSAGES) {
    throw new ValidationError("bad-thread-messages");
  }
  const out: ThreadSnapshot = {
    nativeId: requireNonEmptyString(value.nativeId, 500, "bad-thread"),
    fallbackId: requireBoolean(value.fallbackId, "bad-thread"),
    subject: requireString(value.subject, MAX_SUBJECT_CHARS, "bad-thread"),
    participants: requireStringArray(value.participants, MAX_PARTICIPANTS, 500, "bad-thread"),
    latestDate: requireIsoDate(value.latestDate, "bad-thread-date"),
    dateSource: requireDateSource(value.dateSource, "bad-thread-date"),
    messages: value.messages.map(validateMessage),
    truncated: requireBoolean(value.truncated, "bad-thread"),
  };
  if (value.labels !== undefined) {
    out.labels = requireStringArray(value.labels, MAX_LABELS, 200, "bad-thread");
  }
  if (value.unread !== undefined) out.unread = requireBoolean(value.unread, "bad-thread");
  if (value.starred !== undefined) out.starred = requireBoolean(value.starred, "bad-thread");

  let payloadBytes = 0;
  for (const message of out.messages) {
    payloadBytes += utf8ByteLength(JSON.stringify(message));
    if (payloadBytes > MAX_CONVERSATION_BYTES) throw new ValidationError("thread-too-large");
  }
  return out;
}

function validateHealth(value: unknown): SelectorHealth {
  if (!isPlainObject(value)) throw new ValidationError("bad-health");
  const countKeys = [
    "listRowsMatched",
    "listRowsFallbackIdentity",
    "threadsMatched",
    "messagesMatched",
    "messageBodiesMatched",
  ] as const;
  const out: SelectorHealth = {
    adapterVersion: 0,
    listRowsMatched: 0,
    listRowsFallbackIdentity: 0,
    threadsMatched: 0,
    messagesMatched: 0,
    messageBodiesMatched: 0,
    locatorFamilies: [],
  };
  if (typeof value.adapterVersion !== "number" || !Number.isInteger(value.adapterVersion)) {
    throw new ValidationError("bad-health");
  }
  out.adapterVersion = value.adapterVersion;
  for (const key of countKeys) {
    if (!isNonNegInt(value[key])) throw new ValidationError("bad-health");
    out[key] = value[key] as number;
  }
  out.locatorFamilies = requireStringArray(value.locatorFamilies, 20, 80, "bad-health");
  return out;
}

/** Validate an untrusted snapshot arriving from the content script. */
export function validateSnapshot(value: unknown, now = Date.now()): CaptureSnapshot {
  if (!isPlainObject(value)) throw new ValidationError("bad-snapshot");
  if (value.adapterVersion !== ADAPTER_VERSION) throw new ValidationError("bad-adapter-version");
  if (!isNonNegInt(value.capturedAt) || Math.abs(value.capturedAt - now) > 10 * 60 * 1000) {
    throw new ValidationError("bad-captured-at");
  }
  if (!Array.isArray(value.listRows) || value.listRows.length > MAX_SNAPSHOT_LIST_ROWS) {
    throw new ValidationError("bad-list-rows");
  }
  const listRows = value.listRows.map(validateListRow);
  const openThread = value.openThread === null ? null : validateThread(value.openThread);
  const accountHint = optionalString(value.accountHint, 200, "bad-account-hint");
  const out: CaptureSnapshot = {
    adapterVersion: ADAPTER_VERSION,
    capturedAt: value.capturedAt,
    listRows,
    openThread,
    selectorHealth: validateHealth(value.selectorHealth),
  };
  if (accountHint !== undefined) out.accountHint = accountHint;
  return out;
}
