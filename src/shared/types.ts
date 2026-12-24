/** Domain types shared by capture, vault, background, and UI. */

export type DateSource = "datetime" | "title" | "visible" | "header" | "capture";

export interface MessageAttachment {
  name: string;
  size?: string;
  mime?: string;
}

export interface MessageRecord {
  nativeId?: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  date: string;
  dateSource: DateSource;
  text?: string;
  html?: string;
  truncated: boolean;
  attachments: MessageAttachment[];
}

export interface ListRowSnapshot {
  nativeId: string;
  fallbackId: boolean;
  subject: string;
  participants: string[];
  snippet: string;
  labels: string[];
  unread: boolean;
  starred: boolean;
  latestDate: string;
  dateSource: DateSource;
}

export interface ThreadSnapshot {
  nativeId: string;
  fallbackId: boolean;
  subject: string;
  participants: string[];
  latestDate: string;
  dateSource: DateSource;
  labels?: string[];
  unread?: boolean;
  starred?: boolean;
  messages: MessageRecord[];
  truncated: boolean;
}

export interface SelectorHealth {
  adapterVersion: number;
  listRowsMatched: number;
  listRowsFallbackIdentity: number;
  threadsMatched: number;
  messagesMatched: number;
  messageBodiesMatched: number;
  locatorFamilies: string[];
}

export interface CaptureSnapshot {
  adapterVersion: number;
  capturedAt: number;
  listRows: ListRowSnapshot[];
  openThread: ThreadSnapshot | null;
  accountHint?: string;
  selectorHealth: SelectorHealth;
}

/** A file the user added to a conversation. Its bytes are encrypted separately. */
export interface SavedFile {
  id: string;
  name: string;
  size: number;
}

export interface ConversationHeader {
  source: "dom";
  nativeId: string;
  fallbackId: boolean;
  subject: string;
  participants: string[];
  snippet: string;
  labels: string[];
  unread: boolean;
  starred: boolean;
  latestDate: string;
  dateSource: DateSource;
  capturedAt: number;
  capture: "partial" | "full";
  accountHint?: string;
  messageCount: number;
  truncated: boolean;
  adapterVersion: number;
  files?: SavedFile[];
}

export interface Conversation extends ConversationHeader {
  messages: MessageRecord[];
}

/** List/search result shape sent to trusted extension pages. */
export interface ConversationListItem extends ConversationHeader {
  key: string;
}

export interface Settings {
  nLimit: number;
  byteBudget: number;
  autoLockMinutes: number;
  captureEnabled: boolean;
  /** Largest file that can be added to a conversation, in MiB. */
  fileLimitMiB: number;
  /** Show a notice in Gmail while the vault is locked. */
  remindUnlock: boolean;
}

export interface CaptureState {
  lastCaptureAt: number | null;
  lastAttemptAt: number | null;
  lastError: string | null;
  truncations: number;
  lastHealth: SelectorHealth | null;
  lastCaptureRows: number;
  lastCaptureThreads: number;
  lastTabCount: number;
}

export interface VaultCounts {
  conversations: number;
  partial: number;
  full: number;
  bytes: number;
  truncated: number;
  messages: number;
}

export interface VaultStatus {
  initialized: boolean;
  locked: boolean;
  corrupt: boolean;
  settings: Settings;
  counts: VaultCounts;
  lastCaptureAt: number | null;
  lastAttemptAt: number | null;
  lastError: string | null;
  truncations: number;
  adapterVersion: number;
}

export interface KdfParams {
  algorithm: "argon2id";
  memoryKiB: number;
  iterations: number;
  parallelism: number;
  hashLength: 32;
  salt: string; // base64, 16 bytes
}

export interface Envelope {
  v: 1;
  alg: "AES-256-GCM";
  iv: string; // base64, 12 bytes
  ct: string; // base64, ciphertext + 16-byte tag
}

export interface KeyBundle {
  /** AES-256 data-encryption key, base64. */
  dek: string;
  /** 256-bit key used for opaque HMAC storage keys, base64. */
  indexKey: string;
}

export interface VaultMeta {
  schemaVersion: 1;
  vaultId: string;
  createdAt: number;
  keyVersion: number;
  kdf: KdfParams;
  wrappedKeys: Envelope;
  keyCheck: Envelope;
}

export interface Diagnostics {
  adapterVersion: number;
  lastHealth: SelectorHealth | null;
  lastError: string | null;
  lastCaptureAt: number | null;
  truncations: number;
  lastCaptureRows: number;
  lastCaptureThreads: number;
  corruptRecords: number;
}
