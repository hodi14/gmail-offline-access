/** Shared constants. Keep limits in one place so the adapter, validator, vault, and UI agree. */

export const ADAPTER_VERSION = 1;
export const SCHEMA_VERSION = 1;
/** Conversation record layout: 2 keeps bodies in their own object store. */
export const RECORD_SCHEMA_VERSION = 2;
export const ENVELOPE_VERSION = 1;

export const DEFAULT_N = 200;
export const MIN_N = 1;
export const MAX_N = 2000;

export const DEFAULT_BYTE_BUDGET = 250 * 1024 * 1024;
export const MIN_BYTE_BUDGET = 50 * 1024 * 1024;
export const MAX_BYTE_BUDGET = 5 * 1024 * 1024 * 1024;

export const DEFAULT_AUTOLOCK_MINUTES = 15;
export const MIN_AUTOLOCK_MINUTES = 1;
export const MAX_AUTOLOCK_MINUTES = 240;

/** Files the user adds; the maximum keeps extension messages below browser limits. */
export const DEFAULT_FILE_LIMIT_MIB = 10;
export const MAX_FILE_LIMIT_MIB = 25;
export const MAX_FILES_PER_CONVERSATION = 50;

/** Per-message representation caps, in UTF-8 bytes. */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;
export const MAX_HTML_BYTES = 2 * 1024 * 1024;
/** Cap for one normalized conversation's message payload. */
export const MAX_CONVERSATION_BYTES = 8 * 1024 * 1024;

/** Defensive bounds applied to snapshots arriving at the background router. */
export const MAX_SNAPSHOT_LIST_ROWS = 1000;
export const MAX_SNAPSHOT_MESSAGES = 500;
export const MAX_SUBJECT_CHARS = 1000;
export const MAX_SNIPPET_CHARS = 2000;
export const MAX_PARTICIPANTS = 50;
export const MAX_LABELS = 50;
export const MAX_ATTACHMENTS = 50;

/** Content-script activity debouncing and background capture throttling. */
export const CAPTURE_DEBOUNCE_MS = 1800;
export const CAPTURE_MAX_WAIT_MS = 5000;
export const CAPTURE_MIN_INTERVAL_MS = 4000;
export const CAPTURE_TIMEOUT_MS = 15000;

/** Hidden Gmail tabs are checked much less often. */
export const HIDDEN_CAPTURE_DELAY_MS = 30000;

/** Decrypted search text kept in memory while unlocked, in UTF-16 code units. */
export const MAX_SEARCH_CACHE_CHARS = 32 * 1024 * 1024;

export const MIN_PASSPHRASE_LENGTH = 12;
export const MAX_PASSPHRASE_LENGTH = 1024;

export const SESSION_STORAGE_KEY = "session";
export const ACTIVITY_STORAGE_KEY = "lastActivityAt";

export const DB_NAME = "gmail-offline-vault";
export const DB_VERSION = 3;

export interface KdfDefaults {
  algorithm: "argon2id";
  memoryKiB: number;
  iterations: number;
  parallelism: number;
  hashLength: 32;
  saltBytes: number;
}

/**
 * Target KDF parameters. Argon2id with 64 MiB and 3 passes is the default for
 * new vaults; tests use lower values only through explicit test helpers.
 */
export const KDF_DEFAULTS: KdfDefaults = {
  algorithm: "argon2id",
  memoryKiB: 65536,
  iterations: 3,
  parallelism: 1,
  hashLength: 32,
  saltBytes: 16,
};

export const KDF_MIN_MEMORY_KIB = 8 * 1024;
export const KDF_MAX_MEMORY_KIB = 512 * 1024;
export const KDF_MIN_ITERATIONS = 1;
export const KDF_MAX_ITERATIONS = 20;
export const KDF_MAX_PARALLELISM = 4;
