import type {
  CaptureSnapshot,
  Conversation,
  ConversationHeader,
  ConversationListItem,
  Diagnostics,
  KeyBundle,
  Settings,
  VaultMeta,
  VaultStatus,
} from "./types.ts";

export const GMAIL_URL_PREFIX = "https://mail.google.com/";

export type GmailActivityKind = "mutations" | "navigation" | "visibility" | "focus" | "restore";

export interface GmailHelloMessage {
  type: "gmail.hello";
  at: number;
}

export interface GmailActivityMessage {
  type: "gmail.activity";
  kind: GmailActivityKind;
  at: number;
}

/** The user clicked the unlock reminder shown in Gmail. */
export interface GmailOpenViewerMessage {
  type: "gmail.openViewer";
  at: number;
}

export type ContentMessage = GmailHelloMessage | GmailActivityMessage | GmailOpenViewerMessage;

export interface CaptureRequestMessage {
  type: "capture.request";
  generation: number;
  requestId: string;
  /** Fingerprint of the last snapshot applied from this tab, if any. */
  knownFingerprint?: string;
}

export interface CaptureResponseMessage {
  ok: boolean;
  generation?: number;
  requestId?: string;
  /** True when the page still matches `knownFingerprint`; no snapshot is sent. */
  unchanged?: boolean;
  fingerprint?: string;
  snapshot?: CaptureSnapshot;
  error?: string;
}

export interface UiStatusMessage {
  type: "ui.status";
}
export interface UiGetVaultMetaMessage {
  type: "ui.getVaultMeta";
}
export interface UiInitVaultMessage {
  type: "ui.initVault";
  meta: VaultMeta;
  keys: KeyBundle;
}
export interface UiUnlockVaultMessage {
  type: "ui.unlockVault";
  keys: KeyBundle;
}
export interface UiLockVaultMessage {
  type: "ui.lockVault";
}
export interface UiRewrapVaultMessage {
  type: "ui.rewrapVault";
  /** Metadata and keys for the next key version. */
  meta: VaultMeta;
  keys: KeyBundle;
}
export interface UiUpdateSettingsMessage {
  type: "ui.updateSettings";
  patch: Partial<Settings>;
}
export interface UiListConversationsMessage {
  type: "ui.listConversations";
}
export interface UiGetConversationMessage {
  type: "ui.getConversation";
  key: string;
}
export interface UiSearchConversationsMessage {
  type: "ui.searchConversations";
  query: string;
}
export interface UiCaptureNowMessage {
  type: "ui.captureNow";
}
export interface UiGetDiagnosticsMessage {
  type: "ui.getDiagnostics";
}
export interface UiResetVaultMessage {
  type: "ui.resetVault";
}
export interface UiActivityMessage {
  type: "ui.activity";
}

export interface UiAddFileMessage {
  type: "ui.addFile";
  key: string;
  name: string;
  /** File bytes, base64. */
  data: string;
}
export interface UiGetFileMessage {
  type: "ui.getFile";
  key: string;
  id: string;
}
export interface UiRemoveFileMessage {
  type: "ui.removeFile";
  key: string;
  id: string;
}

export type UiMessage =
  | UiStatusMessage
  | UiGetVaultMetaMessage
  | UiInitVaultMessage
  | UiUnlockVaultMessage
  | UiLockVaultMessage
  | UiRewrapVaultMessage
  | UiUpdateSettingsMessage
  | UiListConversationsMessage
  | UiGetConversationMessage
  | UiSearchConversationsMessage
  | UiCaptureNowMessage
  | UiGetDiagnosticsMessage
  | UiResetVaultMessage
  | UiActivityMessage
  | UiAddFileMessage
  | UiGetFileMessage
  | UiRemoveFileMessage;

export type BackgroundEvent =
  | { type: "vault.locked" }
  | { type: "vault.unlocked" }
  | { type: "vault.updated" };

export type Result<T = Record<string, never>> =
  | ({ ok: true } & T)
  | { ok: false; error: string };

export type StatusResult = Result<{ status: VaultStatus }>;
export type MetaResult = Result<{ meta: VaultMeta | null }>;
export type ListResult = Result<{ headers: ConversationListItem[] }>;
export type ConversationResult = Result<{ conversation: Conversation }>;
export type SettingsResult = Result<{ settings: Settings }>;
export type DiagnosticsResult = Result<{ diagnostics: Diagnostics }>;
export type CaptureNowResult = Result<{ tabs: number; results: number }>;

const UI_TYPES = new Set([
  "ui.status",
  "ui.getVaultMeta",
  "ui.initVault",
  "ui.unlockVault",
  "ui.lockVault",
  "ui.rewrapVault",
  "ui.updateSettings",
  "ui.listConversations",
  "ui.getConversation",
  "ui.searchConversations",
  "ui.captureNow",
  "ui.getDiagnostics",
  "ui.resetVault",
  "ui.activity",
  "ui.addFile",
  "ui.getFile",
  "ui.removeFile",
]);

const CONTENT_TYPES = new Set(["gmail.hello", "gmail.activity", "gmail.openViewer"]);
const ACTIVITY_KINDS = new Set(["mutations", "navigation", "visibility", "focus", "restore"]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFingerprint(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{16}$/.test(value);
}

export function isUiMessage(value: unknown): value is UiMessage {
  return isRecord(value) && typeof value.type === "string" && UI_TYPES.has(value.type);
}

export function isContentMessage(value: unknown): value is ContentMessage {
  if (!isRecord(value) || typeof value.type !== "string" || !CONTENT_TYPES.has(value.type)) return false;
  if (typeof value.at !== "number" || !Number.isFinite(value.at)) return false;
  if (value.type === "gmail.activity") {
    return typeof value.kind === "string" && ACTIVITY_KINDS.has(value.kind);
  }
  return true;
}

export function isCaptureRequest(value: unknown): value is CaptureRequestMessage {
  return (
    isRecord(value) &&
    value.type === "capture.request" &&
    typeof value.generation === "number" &&
    Number.isInteger(value.generation) &&
    typeof value.requestId === "string" &&
    value.requestId.length > 0 &&
    value.requestId.length <= 100 &&
    (value.knownFingerprint === undefined || isFingerprint(value.knownFingerprint))
  );
}
