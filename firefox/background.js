"use strict";
(() => {
  // src/shared/constants.ts
  var ADAPTER_VERSION = 1;
  var SCHEMA_VERSION = 1;
  var RECORD_SCHEMA_VERSION = 2;
  var ENVELOPE_VERSION = 1;
  var DEFAULT_N = 200;
  var MIN_N = 1;
  var MAX_N = 2e3;
  var DEFAULT_BYTE_BUDGET = 250 * 1024 * 1024;
  var MIN_BYTE_BUDGET = 50 * 1024 * 1024;
  var MAX_BYTE_BUDGET = 5 * 1024 * 1024 * 1024;
  var DEFAULT_AUTOLOCK_MINUTES = 15;
  var MIN_AUTOLOCK_MINUTES = 1;
  var MAX_AUTOLOCK_MINUTES = 240;
  var DEFAULT_FILE_LIMIT_MIB = 10;
  var MAX_FILE_LIMIT_MIB = 25;
  var MAX_FILES_PER_CONVERSATION = 50;
  var MAX_TEXT_BYTES = 2 * 1024 * 1024;
  var MAX_HTML_BYTES = 2 * 1024 * 1024;
  var MAX_CONVERSATION_BYTES = 8 * 1024 * 1024;
  var MAX_SNAPSHOT_LIST_ROWS = 1e3;
  var MAX_SNAPSHOT_MESSAGES = 500;
  var MAX_SUBJECT_CHARS = 1e3;
  var MAX_SNIPPET_CHARS = 2e3;
  var MAX_PARTICIPANTS = 50;
  var MAX_LABELS = 50;
  var MAX_ATTACHMENTS = 50;
  var CAPTURE_MIN_INTERVAL_MS = 4e3;
  var CAPTURE_TIMEOUT_MS = 15e3;
  var MAX_SEARCH_CACHE_CHARS = 32 * 1024 * 1024;
  var SESSION_STORAGE_KEY = "session";
  var ACTIVITY_STORAGE_KEY = "lastActivityAt";
  var DB_NAME = "gmail-offline-vault";
  var DB_VERSION = 3;
  var KDF_MIN_MEMORY_KIB = 8 * 1024;
  var KDF_MAX_MEMORY_KIB = 512 * 1024;
  var KDF_MIN_ITERATIONS = 1;
  var KDF_MAX_ITERATIONS = 20;
  var KDF_MAX_PARALLELISM = 4;

  // src/shared/protocol.ts
  var GMAIL_URL_PREFIX = "https://mail.google.com/";
  var UI_TYPES = /* @__PURE__ */ new Set([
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
    "ui.removeFile"
  ]);
  var CONTENT_TYPES = /* @__PURE__ */ new Set(["gmail.hello", "gmail.activity", "gmail.openViewer"]);
  var ACTIVITY_KINDS = /* @__PURE__ */ new Set(["mutations", "navigation", "visibility", "focus", "restore"]);
  function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }
  function isFingerprint(value) {
    return typeof value === "string" && /^[a-f0-9]{16}$/.test(value);
  }
  function isUiMessage(value) {
    return isRecord(value) && typeof value.type === "string" && UI_TYPES.has(value.type);
  }
  function isContentMessage(value) {
    if (!isRecord(value) || typeof value.type !== "string" || !CONTENT_TYPES.has(value.type)) return false;
    if (typeof value.at !== "number" || !Number.isFinite(value.at)) return false;
    if (value.type === "gmail.activity") {
      return typeof value.kind === "string" && ACTIVITY_KINDS.has(value.kind);
    }
    return true;
  }

  // src/shared/file-name.ts
  function cleanFileName(name) {
    const base = name.split(/[\\/]/).pop() ?? "";
    const clean = base.replace(/[\p{Cc}\p{Cf}<>:"|?*]/gu, "").replace(/^[\s.]+|[\s.]+$/g, "");
    return Array.from(clean).slice(-200).join("") || "file";
  }

  // src/vault/encoding.ts
  function bytesToBase64(bytes) {
    let binary = "";
    const chunk = 32768;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }
  function base64ToBytes(value) {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
      throw new Error("invalid-base64");
    }
    const binary = atob(value);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }
  function base64UrlEncode(bytes) {
    return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function utf8Encode(text) {
    return new TextEncoder().encode(text);
  }
  function utf8Decode(bytes) {
    return new TextDecoder().decode(bytes);
  }
  function utf8ByteLength(text) {
    return new TextEncoder().encode(text).length;
  }
  function randomBytes(length) {
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    return bytes;
  }
  function bytesToHex(bytes) {
    let out = "";
    for (const b of bytes) out += b.toString(16).padStart(2, "0");
    return out;
  }
  function truncateUtf8(text, maxBytes) {
    if (maxBytes <= 0) return { text: "", truncated: text.length > 0 };
    if (text.length * 3 <= maxBytes) return { text, truncated: false };
    const { read } = new TextEncoder().encodeInto(text, new Uint8Array(maxBytes));
    return read >= text.length ? { text, truncated: false } : { text: text.slice(0, read), truncated: true };
  }
  function isPlainObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }
  function isValidKdfParams(value) {
    if (!isPlainObject(value)) return false;
    if (value.algorithm !== "argon2id") return false;
    if (typeof value.memoryKiB !== "number" || !Number.isInteger(value.memoryKiB)) return false;
    if (value.memoryKiB < KDF_MIN_MEMORY_KIB || value.memoryKiB > KDF_MAX_MEMORY_KIB) return false;
    if (typeof value.iterations !== "number" || !Number.isInteger(value.iterations)) return false;
    if (value.iterations < KDF_MIN_ITERATIONS || value.iterations > KDF_MAX_ITERATIONS) return false;
    if (typeof value.parallelism !== "number" || !Number.isInteger(value.parallelism)) return false;
    if (value.parallelism < 1 || value.parallelism > KDF_MAX_PARALLELISM) return false;
    if (value.hashLength !== 32) return false;
    if (typeof value.salt !== "string") return false;
    try {
      if (base64ToBytes(value.salt).length !== 16) return false;
    } catch {
      return false;
    }
    return true;
  }

  // src/vault/crypto.ts
  var CryptoError = class extends Error {
    code;
    constructor(code) {
      super(code);
      this.name = "CryptoError";
      this.code = code;
    }
  };
  var KEY_BYTES = 32;
  var NONCE_BYTES = 12;
  var TAG_BYTES = 16;
  function assertKey(raw, label) {
    if (!(raw instanceof Uint8Array) || raw.length !== KEY_BYTES) {
      throw new CryptoError(`invalid-${label}-key`);
    }
  }
  function toArrayBuffer(bytes) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
  }
  function base64Length(value) {
    if (typeof value !== "string" || value.length % 4 !== 0) return -1;
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return -1;
    const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
    return value.length / 4 * 3 - padding;
  }
  function isEnvelope(value) {
    if (!isPlainObject(value)) return false;
    if (value.v !== ENVELOPE_VERSION || value.alg !== "AES-256-GCM") return false;
    return base64Length(value.iv) === NONCE_BYTES && base64Length(value.ct) >= TAG_BYTES;
  }
  function decodeEnvelope(envelope) {
    if (!isEnvelope(envelope)) throw new CryptoError("bad-envelope");
    return { iv: base64ToBytes(envelope.iv), ct: base64ToBytes(envelope.ct) };
  }
  async function importAesKey(raw) {
    assertKey(raw, "aes");
    return crypto.subtle.importKey("raw", toArrayBuffer(raw), { name: "AES-GCM" }, false, [
      "encrypt",
      "decrypt"
    ]);
  }
  async function aesEncrypt(key, plaintext, aad) {
    const iv = randomBytes(NONCE_BYTES);
    const ct = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(utf8Encode(aad)),
        tagLength: TAG_BYTES * 8
      },
      key,
      toArrayBuffer(plaintext)
    );
    return {
      v: 1,
      alg: "AES-256-GCM",
      iv: bytesToBase64(iv),
      ct: bytesToBase64(new Uint8Array(ct))
    };
  }
  async function aesDecrypt(key, envelope, aad) {
    const { iv, ct } = decodeEnvelope(envelope);
    try {
      const plaintext = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: toArrayBuffer(iv),
          additionalData: toArrayBuffer(utf8Encode(aad)),
          tagLength: TAG_BYTES * 8
        },
        key,
        toArrayBuffer(ct)
      );
      return new Uint8Array(plaintext);
    } catch {
      throw new CryptoError("decrypt-failed");
    }
  }
  async function encryptFile(key, bytes, aad) {
    const iv = randomBytes(NONCE_BYTES);
    const ct = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv), additionalData: toArrayBuffer(utf8Encode(aad)), tagLength: TAG_BYTES * 8 },
      key,
      toArrayBuffer(bytes)
    );
    return { iv, ct: new Uint8Array(ct) };
  }
  async function decryptFile(key, file, aad) {
    if (!isPlainObject(file) || !(file.iv instanceof Uint8Array) || !(file.ct instanceof Uint8Array)) {
      throw new CryptoError("bad-envelope");
    }
    try {
      const plaintext = await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: toArrayBuffer(file.iv),
          additionalData: toArrayBuffer(utf8Encode(aad)),
          tagLength: TAG_BYTES * 8
        },
        key,
        toArrayBuffer(file.ct)
      );
      return new Uint8Array(plaintext);
    } catch {
      throw new CryptoError("decrypt-failed");
    }
  }
  async function decryptBytes(rawKey, envelope, aad) {
    const key = await importAesKey(rawKey);
    return aesDecrypt(key, envelope, aad);
  }
  async function decryptJson(rawKey, envelope, aad) {
    const bytes = await decryptBytes(rawKey, envelope, aad);
    try {
      return JSON.parse(utf8Decode(bytes));
    } catch {
      throw new CryptoError("decrypt-failed");
    }
  }
  function decodeKeyBundle(bundle) {
    if (!isPlainObject(bundle) || typeof bundle.dek !== "string" || typeof bundle.indexKey !== "string") {
      throw new CryptoError("invalid-key-bundle");
    }
    let dek;
    let indexKey;
    try {
      dek = base64ToBytes(bundle.dek);
      indexKey = base64ToBytes(bundle.indexKey);
    } catch {
      throw new CryptoError("invalid-key-bundle");
    }
    if (dek.length !== KEY_BYTES || indexKey.length !== KEY_BYTES) {
      throw new CryptoError("invalid-key-bundle");
    }
    return { dek, indexKey };
  }
  var AAD_PREFIX = "gmail-offline-access:v1";
  function keyCheckAad(vaultId, keyVersion) {
    return `${AAD_PREFIX}:vault:${vaultId}:keycheck:${keyVersion}`;
  }
  function headerAad(vaultId, opaqueKey) {
    return `${AAD_PREFIX}:vault:${vaultId}:conv:${opaqueKey}:header`;
  }
  function bodyAad(vaultId, opaqueKey) {
    return `${AAD_PREFIX}:vault:${vaultId}:conv:${opaqueKey}:body`;
  }
  function fileAad(vaultId, opaqueKey, fileId) {
    return `${AAD_PREFIX}:vault:${vaultId}:conv:${opaqueKey}:file:${fileId}`;
  }
  function stateAad(vaultId) {
    return `${AAD_PREFIX}:vault:${vaultId}:state`;
  }
  function keyCheckPlaintext(vaultId, keyVersion) {
    return `gmail-offline-access:vault-check:v1:${vaultId}:${keyVersion}`;
  }
  async function verifyKeyCheck(dekRaw, envelope, vaultId, keyVersion) {
    try {
      const value = await decryptJson(dekRaw, envelope, keyCheckAad(vaultId, keyVersion));
      return value === keyCheckPlaintext(vaultId, keyVersion);
    } catch {
      return false;
    }
  }
  async function opaqueStorageKey(indexKey, nativeId) {
    assertKey(indexKey, "index");
    const key = await crypto.subtle.importKey(
      "raw",
      toArrayBuffer(indexKey),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const mac = await crypto.subtle.sign(
      "HMAC",
      key,
      toArrayBuffer(utf8Encode(`${AAD_PREFIX}:conv-key:${nativeId}`))
    );
    return base64UrlEncode(new Uint8Array(mac));
  }

  // src/shared/validate.ts
  var ValidationError = class extends Error {
    code;
    constructor(code) {
      super(code);
      this.name = "ValidationError";
      this.code = code;
    }
  };
  var DATE_SOURCES = /* @__PURE__ */ new Set([
    "datetime",
    "title",
    "visible",
    "header",
    "capture"
  ]);
  function isNonNegInt(value) {
    return typeof value === "number" && Number.isInteger(value) && value >= 0;
  }
  function requireString(value, maxChars, code) {
    if (typeof value !== "string" || value.length > maxChars) throw new ValidationError(code);
    return value;
  }
  function requireNonEmptyString(value, maxChars, code) {
    if (typeof value !== "string" || value.length === 0 || value.length > maxChars) {
      throw new ValidationError(code);
    }
    return value;
  }
  function optionalNonEmptyString(value, maxChars, code) {
    if (value === void 0) return void 0;
    return requireNonEmptyString(value, maxChars, code);
  }
  function optionalString(value, maxChars, code) {
    if (value === void 0) return void 0;
    return requireString(value, maxChars, code);
  }
  function requireStringArray(value, maxItems, maxChars, code) {
    if (!Array.isArray(value) || value.length > maxItems) throw new ValidationError(code);
    return value.map((item) => requireString(item, maxChars, code));
  }
  function requireIsoDate(value, code) {
    if (typeof value !== "string" || value.length === 0 || value.length > 64) throw new ValidationError(code);
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) throw new ValidationError(code);
    return new Date(ms).toISOString();
  }
  function requireDateSource(value, code) {
    if (typeof value !== "string" || !DATE_SOURCES.has(value)) throw new ValidationError(code);
    return value;
  }
  function requireBoolean(value, code) {
    if (typeof value !== "boolean") throw new ValidationError(code);
    return value;
  }
  function defaultSettings() {
    return {
      nLimit: DEFAULT_N,
      byteBudget: DEFAULT_BYTE_BUDGET,
      autoLockMinutes: DEFAULT_AUTOLOCK_MINUTES,
      captureEnabled: true,
      fileLimitMiB: DEFAULT_FILE_LIMIT_MIB,
      remindUnlock: true
    };
  }
  function validateSettings(value) {
    if (!isPlainObject(value)) throw new ValidationError("bad-settings");
    const { nLimit, byteBudget, autoLockMinutes, captureEnabled } = value;
    const { fileLimitMiB = DEFAULT_FILE_LIMIT_MIB, remindUnlock = true } = value;
    if (typeof nLimit !== "number" || !Number.isInteger(nLimit) || nLimit < MIN_N || nLimit > MAX_N) {
      throw new ValidationError("bad-n-limit");
    }
    if (typeof byteBudget !== "number" || !Number.isInteger(byteBudget) || byteBudget < MIN_BYTE_BUDGET || byteBudget > MAX_BYTE_BUDGET) {
      throw new ValidationError("bad-byte-budget");
    }
    if (typeof autoLockMinutes !== "number" || !Number.isInteger(autoLockMinutes) || autoLockMinutes < MIN_AUTOLOCK_MINUTES || autoLockMinutes > MAX_AUTOLOCK_MINUTES) {
      throw new ValidationError("bad-autolock");
    }
    if (typeof captureEnabled !== "boolean") throw new ValidationError("bad-capture-enabled");
    if (typeof fileLimitMiB !== "number" || !Number.isInteger(fileLimitMiB) || fileLimitMiB < 1 || fileLimitMiB > MAX_FILE_LIMIT_MIB) {
      throw new ValidationError("bad-file-limit");
    }
    if (typeof remindUnlock !== "boolean") throw new ValidationError("bad-remind-unlock");
    return { nLimit, byteBudget, autoLockMinutes, captureEnabled, fileLimitMiB, remindUnlock };
  }
  function mergeSettings(current, patch) {
    if (!isPlainObject(patch)) throw new ValidationError("bad-settings-patch");
    const allowed = /* @__PURE__ */ new Set(["nLimit", "byteBudget", "autoLockMinutes", "captureEnabled", "fileLimitMiB", "remindUnlock"]);
    const merged = { ...current };
    for (const key of Object.keys(patch)) {
      if (!allowed.has(key)) throw new ValidationError("unknown-setting");
      merged[key] = patch[key];
    }
    return validateSettings(merged);
  }
  function validateVaultMeta(value) {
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
      kdf: value.kdf,
      wrappedKeys: value.wrappedKeys,
      keyCheck: value.keyCheck
    };
  }
  function validateKeyBundle(value) {
    try {
      decodeKeyBundle(value);
    } catch {
      throw new ValidationError("bad-key-bundle");
    }
  }
  function validateAttachment(value) {
    if (!isPlainObject(value)) throw new ValidationError("bad-attachment");
    const out = {
      name: requireString(value.name, 500, "bad-attachment")
    };
    const size = optionalString(value.size, 100, "bad-attachment");
    const mime = optionalString(value.mime, 100, "bad-attachment");
    if (size !== void 0) out.size = size;
    if (mime !== void 0) out.mime = mime;
    return out;
  }
  function validateMessage(value) {
    if (!isPlainObject(value)) throw new ValidationError("bad-message");
    const nativeId = optionalNonEmptyString(value.nativeId, 500, "bad-message");
    const from = requireString(value.from, 1e3, "bad-message");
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
    if (text !== void 0 && utf8ByteLength(text) > MAX_TEXT_BYTES) throw new ValidationError("message-text-too-large");
    if (html !== void 0 && utf8ByteLength(html) > MAX_HTML_BYTES) throw new ValidationError("message-html-too-large");
    const out = {
      from,
      to,
      cc,
      bcc,
      subject,
      date,
      dateSource,
      truncated,
      attachments: value.attachments.map(validateAttachment)
    };
    if (nativeId !== void 0) out.nativeId = nativeId;
    if (text !== void 0) out.text = text;
    if (html !== void 0) out.html = html;
    return out;
  }
  function validateListRow(value) {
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
      dateSource: requireDateSource(value.dateSource, "bad-list-row-date")
    };
  }
  function validateThread(value) {
    if (!isPlainObject(value)) throw new ValidationError("bad-thread");
    if (!Array.isArray(value.messages) || value.messages.length > MAX_SNAPSHOT_MESSAGES) {
      throw new ValidationError("bad-thread-messages");
    }
    const out = {
      nativeId: requireNonEmptyString(value.nativeId, 500, "bad-thread"),
      fallbackId: requireBoolean(value.fallbackId, "bad-thread"),
      subject: requireString(value.subject, MAX_SUBJECT_CHARS, "bad-thread"),
      participants: requireStringArray(value.participants, MAX_PARTICIPANTS, 500, "bad-thread"),
      latestDate: requireIsoDate(value.latestDate, "bad-thread-date"),
      dateSource: requireDateSource(value.dateSource, "bad-thread-date"),
      messages: value.messages.map(validateMessage),
      truncated: requireBoolean(value.truncated, "bad-thread")
    };
    if (value.labels !== void 0) {
      out.labels = requireStringArray(value.labels, MAX_LABELS, 200, "bad-thread");
    }
    if (value.unread !== void 0) out.unread = requireBoolean(value.unread, "bad-thread");
    if (value.starred !== void 0) out.starred = requireBoolean(value.starred, "bad-thread");
    let payloadBytes = 0;
    for (const message of out.messages) {
      payloadBytes += utf8ByteLength(JSON.stringify(message));
      if (payloadBytes > MAX_CONVERSATION_BYTES) throw new ValidationError("thread-too-large");
    }
    return out;
  }
  function validateHealth(value) {
    if (!isPlainObject(value)) throw new ValidationError("bad-health");
    const countKeys = [
      "listRowsMatched",
      "listRowsFallbackIdentity",
      "threadsMatched",
      "messagesMatched",
      "messageBodiesMatched"
    ];
    const out = {
      adapterVersion: 0,
      listRowsMatched: 0,
      listRowsFallbackIdentity: 0,
      threadsMatched: 0,
      messagesMatched: 0,
      messageBodiesMatched: 0,
      locatorFamilies: []
    };
    if (typeof value.adapterVersion !== "number" || !Number.isInteger(value.adapterVersion)) {
      throw new ValidationError("bad-health");
    }
    out.adapterVersion = value.adapterVersion;
    for (const key of countKeys) {
      if (!isNonNegInt(value[key])) throw new ValidationError("bad-health");
      out[key] = value[key];
    }
    out.locatorFamilies = requireStringArray(value.locatorFamilies, 20, 80, "bad-health");
    return out;
  }
  function validateSnapshot(value, now = Date.now()) {
    if (!isPlainObject(value)) throw new ValidationError("bad-snapshot");
    if (value.adapterVersion !== ADAPTER_VERSION) throw new ValidationError("bad-adapter-version");
    if (!isNonNegInt(value.capturedAt) || Math.abs(value.capturedAt - now) > 10 * 60 * 1e3) {
      throw new ValidationError("bad-captured-at");
    }
    if (!Array.isArray(value.listRows) || value.listRows.length > MAX_SNAPSHOT_LIST_ROWS) {
      throw new ValidationError("bad-list-rows");
    }
    const listRows = value.listRows.map(validateListRow);
    const openThread = value.openThread === null ? null : validateThread(value.openThread);
    const accountHint = optionalString(value.accountHint, 200, "bad-account-hint");
    const out = {
      adapterVersion: ADAPTER_VERSION,
      capturedAt: value.capturedAt,
      listRows,
      openThread,
      selectorHealth: validateHealth(value.selectorHealth)
    };
    if (accountHint !== void 0) out.accountHint = accountHint;
    return out;
  }

  // src/platform/browser.ts
  function getApi() {
    const globalObject = globalThis;
    const api = globalObject.browser ?? globalObject.chrome;
    if (!api) throw new Error("extension-api-unavailable");
    return api;
  }
  function runtimeSendMessage(message) {
    return getApi().runtime.sendMessage(message);
  }
  function getExtensionOrigin() {
    return String(getApi().runtime.getURL(""));
  }
  function getExtensionUrl(path) {
    return String(getApi().runtime.getURL(path));
  }
  async function getSessionValue(key) {
    const api = getApi();
    if (!api.storage || !api.storage.session) return void 0;
    try {
      const result = await api.storage.session.get(key);
      return result ? result[key] : void 0;
    } catch {
      return void 0;
    }
  }
  async function setSessionValue(key, value) {
    const api = getApi();
    if (!api.storage || !api.storage.session) return;
    await api.storage.session.set({ [key]: value });
  }
  async function removeSessionValue(key) {
    const api = getApi();
    if (!api.storage || !api.storage.session) return;
    await api.storage.session.remove(key);
  }
  async function configureSessionAccess() {
    const api = getApi();
    try {
      const session = api.storage?.session;
      if (session && typeof session.setAccessLevel === "function") {
        await session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
      }
    } catch {
    }
  }
  async function sendTabMessage(tabId, message, timeoutMs) {
    const api = getApi();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    });
    try {
      return await Promise.race([
        api.tabs.sendMessage(tabId, message, { frameId: 0 }),
        timeout
      ]);
    } finally {
      if (timer !== void 0) clearTimeout(timer);
    }
  }
  async function queryGmailTabIds() {
    const api = getApi();
    try {
      const tabs = await api.tabs.query({ url: "https://mail.google.com/*" });
      if (!Array.isArray(tabs)) return null;
      return tabs.map((tab) => tab?.id).filter((id) => typeof id === "number" && Number.isInteger(id));
    } catch {
      return null;
    }
  }
  async function openExtensionPage(path) {
    const api = getApi();
    await api.tabs.create({ url: getExtensionUrl(path) });
  }
  async function setBadge(text, color) {
    const api = getApi();
    try {
      if (api.action?.setBadgeText) await api.action.setBadgeText({ text });
      if (api.action?.setBadgeBackgroundColor) await api.action.setBadgeBackgroundColor({ color });
    } catch {
    }
  }
  function setIdleDetectionInterval(seconds) {
    const api = getApi();
    try {
      api.idle.setDetectionInterval(Math.max(15, Math.floor(seconds)));
    } catch {
    }
  }
  function onIdleStateChanged(listener) {
    getApi().idle.onStateChanged.addListener(listener);
  }
  function onCommand(listener) {
    getApi().commands.onCommand.addListener(listener);
  }
  function onInstalled(listener) {
    getApi().runtime.onInstalled.addListener(listener);
  }
  function onStartup(listener) {
    getApi().runtime.onStartup.addListener(listener);
  }
  function onRuntimeMessage(listener) {
    const api = getApi();
    api.runtime.onMessage.addListener((message, sender, sendResponse) => {
      let result;
      try {
        result = listener(message, sender);
      } catch (error) {
        sendResponse({ ok: false, error: errorCode(error) });
        return false;
      }
      if (result && typeof result.then === "function") {
        result.then(
          (value) => {
            if (value !== void 0) sendResponse(value);
          },
          (error) => {
            sendResponse({ ok: false, error: errorCode(error) });
          }
        );
        return true;
      }
      if (result !== void 0) {
        sendResponse(result);
      }
      return false;
    });
  }
  function errorCode(error) {
    if (error && typeof error === "object" && "code" in error) {
      const code = error.code;
      if (typeof code === "string" && /^[a-z0-9-]{1,64}$/.test(code)) return code;
    }
    return "internal-error";
  }

  // src/vault/store.ts
  var StoreCorruptionError = class extends Error {
    constructor() {
      super("store-corrupt");
      this.name = "StoreCorruptionError";
    }
  };
  var STORES = ["meta", "preferences", "conversations", "bodies", "files", "captureState", "staging"];
  function isObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }
  function isValidStoredHeader(value) {
    return isObject(value) && typeof value.key === "string" && value.key.length > 0 && value.key.length <= 500 && value.schemaVersion === RECORD_SCHEMA_VERSION && typeof value.bytes === "number" && Number.isFinite(value.bytes) && value.bytes >= 0 && isEnvelope(value.header) && typeof value.hasBody === "boolean";
  }
  function requestToPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("idb-request-failed"));
    });
  }
  function transactionDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("idb-transaction-failed"));
      tx.onabort = () => reject(tx.error ?? new Error("idb-transaction-aborted"));
    });
  }
  function measureHeaderBytes(key, header) {
    return utf8ByteLength(
      JSON.stringify({ key, schemaVersion: RECORD_SCHEMA_VERSION, bytes: 0, header, hasBody: true })
    );
  }
  function measureBodyBytes(body) {
    return body ? body.iv.length + body.ct.length + 50 : 0;
  }
  function toPersistedHeader(record) {
    return {
      key: record.key,
      schemaVersion: RECORD_SCHEMA_VERSION,
      bytes: record.bytes,
      header: record.header,
      hasBody: record.hasBody
    };
  }
  var VaultStore = class _VaultStore {
    db;
    name;
    closed = false;
    constructor(db, name) {
      this.db = db;
      this.name = name;
      db.onversionchange = () => {
        db.close();
        this.closed = true;
      };
    }
    static async open(name = DB_NAME, factory = indexedDB) {
      const request = factory.open(name, DB_VERSION);
      request.onupgradeneeded = () => {
        const db2 = request.result;
        const tx = request.transaction;
        if (!db2.objectStoreNames.contains("meta")) db2.createObjectStore("meta");
        if (!db2.objectStoreNames.contains("preferences")) db2.createObjectStore("preferences");
        if (!db2.objectStoreNames.contains("conversations")) {
          db2.createObjectStore("conversations", { keyPath: "key" });
        }
        const hadBodies = db2.objectStoreNames.contains("bodies");
        if (!hadBodies) db2.createObjectStore("bodies");
        if (!db2.objectStoreNames.contains("files")) db2.createObjectStore("files");
        if (!db2.objectStoreNames.contains("captureState")) db2.createObjectStore("captureState");
        if (!db2.objectStoreNames.contains("staging")) db2.createObjectStore("staging", { keyPath: "key" });
        if (!hadBodies && tx) {
          const conversations = tx.objectStore("conversations");
          const cursorRequest = conversations.openCursor();
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            const value = cursor.value;
            if (isObject(value) && value.schemaVersion === 1 && "body" in value && typeof value.key === "string" && isEnvelope(value.header)) {
              const body = isEnvelope(value.body) ? value.body : null;
              const bytes = measureHeaderBytes(value.key, value.header) + measureBodyBytes(body);
              if (body) tx.objectStore("bodies").put(body, value.key);
              cursor.update({
                key: value.key,
                schemaVersion: RECORD_SCHEMA_VERSION,
                bytes,
                header: value.header,
                hasBody: body !== null
              });
            }
            cursor.continue();
          };
        }
      };
      const db = await requestToPromise(request);
      return new _VaultStore(db, name);
    }
    get databaseName() {
      return this.name;
    }
    close() {
      if (!this.closed) {
        this.db.close();
        this.closed = true;
      }
    }
    ensureOpen() {
      if (this.closed) throw new Error("store-closed");
    }
    store(tx, name) {
      return tx.objectStore(name);
    }
    async getMeta() {
      this.ensureOpen();
      const tx = this.db.transaction("meta", "readonly");
      const value = await requestToPromise(this.store(tx, "meta").get("vault"));
      return value ?? null;
    }
    async putMeta(meta) {
      this.ensureOpen();
      const tx = this.db.transaction("meta", "readwrite");
      this.store(tx, "meta").put(meta, "vault");
      await transactionDone(tx);
    }
    async getSettingsRaw() {
      this.ensureOpen();
      const tx = this.db.transaction("preferences", "readonly");
      const value = await requestToPromise(this.store(tx, "preferences").get("settings"));
      return value ?? null;
    }
    async putSettings(settings) {
      this.ensureOpen();
      const tx = this.db.transaction("preferences", "readwrite");
      this.store(tx, "preferences").put(settings, "settings");
      await transactionDone(tx);
    }
    /** Create a vault, discarding any record left over from an earlier one. */
    async initialize(meta, settings) {
      this.ensureOpen();
      const tx = this.db.transaction([...STORES], "readwrite");
      for (const name of STORES) this.store(tx, name).clear();
      this.store(tx, "meta").put(meta, "vault");
      this.store(tx, "preferences").put(settings, "settings");
      await transactionDone(tx);
    }
    async getCaptureStateEnvelope() {
      this.ensureOpen();
      const tx = this.db.transaction("captureState", "readonly");
      const value = await requestToPromise(this.store(tx, "captureState").get("state"));
      return value ?? null;
    }
    async putCaptureStateEnvelope(envelope) {
      this.ensureOpen();
      const tx = this.db.transaction("captureState", "readwrite");
      this.store(tx, "captureState").put(envelope, "state");
      await transactionDone(tx);
    }
    /** Raw header records; callers validate each record so one corrupt entry does not block unlock. */
    async getAllConversationHeaderRecords() {
      this.ensureOpen();
      const tx = this.db.transaction("conversations", "readonly");
      const values = await requestToPromise(this.store(tx, "conversations").getAll());
      return values;
    }
    /** Read one complete logical record (header + optional body). */
    async getConversation(key) {
      this.ensureOpen();
      const tx = this.db.transaction(["conversations", "bodies"], "readonly");
      const headerRequest = this.store(tx, "conversations").get(key);
      const bodyRequest = this.store(tx, "bodies").get(key);
      const [headerValue, bodyValue] = await Promise.all([
        requestToPromise(headerRequest),
        requestToPromise(bodyRequest)
      ]);
      if (headerValue === void 0) return null;
      if (!isValidStoredHeader(headerValue) || headerValue.key !== key) {
        throw new StoreCorruptionError();
      }
      let body = null;
      if (headerValue.hasBody) {
        if (!isEnvelope(bodyValue)) throw new StoreCorruptionError();
        body = bodyValue;
      }
      return { ...headerValue, body };
    }
    async commit(changes) {
      this.ensureOpen();
      const storeNames = ["conversations", "bodies"];
      if (changes.stateEnvelope !== void 0) storeNames.push("captureState");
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
      if (changes.stateEnvelope !== void 0) {
        this.store(tx, "captureState").put(changes.stateEnvelope, "state");
      }
      await transactionDone(tx);
    }
    async getFile(id) {
      this.ensureOpen();
      const tx = this.db.transaction("files", "readonly");
      return await requestToPromise(this.store(tx, "files").get(id)) ?? null;
    }
    async stageFile(id, file) {
      this.ensureOpen();
      const staged = { key: `file:${id}`, id, file };
      const tx = this.db.transaction("staging", "readwrite");
      this.store(tx, "staging").put(staged);
      await transactionDone(tx);
    }
    async clearStaging() {
      this.ensureOpen();
      const tx = this.db.transaction("staging", "readwrite");
      this.store(tx, "staging").clear();
      await transactionDone(tx);
    }
    /** Park one re-encrypted record without touching the live copy. */
    async stageRecord(record) {
      this.ensureOpen();
      const staged = { key: record.key, header: toPersistedHeader(record), body: record.body };
      const tx = this.db.transaction("staging", "readwrite");
      this.store(tx, "staging").put(staged);
      await transactionDone(tx);
    }
    /**
     * Swap in every staged record together with the metadata and capture state
     * that belong to the new key. One transaction: either all of it or none.
     * A cursor keeps at most one body in memory at a time.
     */
    async commitStaged(meta, stateEnvelope) {
      this.ensureOpen();
      const tx = this.db.transaction(
        ["meta", "conversations", "bodies", "files", "captureState", "staging"],
        "readwrite"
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
        const staged = cursor.value;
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
    async clearAll() {
      this.ensureOpen();
      const tx = this.db.transaction([...STORES], "readwrite");
      for (const name of STORES) this.store(tx, name).clear();
      await transactionDone(tx);
    }
  };
  async function openVaultStore(name = DB_NAME, factory = indexedDB) {
    return VaultStore.open(name, factory);
  }

  // src/capture/limits.ts
  function byteSize(messages) {
    let total = 0;
    for (const message of messages) total += utf8ByteLength(JSON.stringify(message));
    return total;
  }
  function fitMessagesToBudget(input, maxBytes) {
    const messages = input.map(cloneMessage);
    let total = byteSize(messages);
    if (total <= maxBytes) return { messages, truncated: false };
    let truncated = true;
    for (const message of messages) {
      if (message.html !== void 0 && message.text !== void 0) {
        delete message.html;
        message.truncated = true;
      }
    }
    total = byteSize(messages);
    let progressed = true;
    while (total > maxBytes && progressed) {
      progressed = false;
      for (let i = messages.length - 1; i >= 0 && total > maxBytes; i--) {
        const message = messages[i];
        const field = message.text !== void 0 ? "text" : message.html !== void 0 ? "html" : null;
        if (!field) continue;
        const value = message[field];
        if (value.length === 0) continue;
        const overshoot = total - maxBytes;
        const currentBytes = utf8ByteLength(value);
        const target = Math.max(0, currentBytes - overshoot - 64);
        if (target <= 0) {
          delete message[field];
        } else {
          message[field] = truncateUtf8(value, target).text;
        }
        message.truncated = true;
        total = byteSize(messages);
        progressed = true;
      }
    }
    while (total > maxBytes && messages.length > 0) {
      messages.pop();
      truncated = true;
      total = byteSize(messages);
    }
    return { messages, truncated };
  }
  function cloneMessage(message) {
    return {
      ...message,
      to: [...message.to],
      cc: [...message.cc],
      bcc: [...message.bcc],
      attachments: message.attachments.map((attachment) => ({ ...attachment }))
    };
  }

  // src/shared/account.ts
  function accountEmail(label) {
    const found = label?.match(/[^\s@()<>,;:"]+@[^\s@()<>,;:"]+/g);
    return found ? found[found.length - 1].toLowerCase() : null;
  }
  function accountName(label) {
    return /[:：]\s*([^:：]+?)\s*\([^()]*@[^()]*\)\s*$/.exec(label ?? "")?.[1] ?? "";
  }
  function mayShareAccount(a, b) {
    return a === null || b === null || a === b;
  }
  function mergeAccountLabel(existing, incoming) {
    if (!existing || !incoming) return incoming ?? existing;
    if (accountEmail(incoming) === null) return existing;
    const same = accountEmail(existing) === accountEmail(incoming);
    return same && !accountName(incoming) ? existing : incoming;
  }

  // src/shared/fingerprint.ts
  function hashString(value) {
    let h1 = 2166136261;
    let h2 = 2654435769;
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 16777619);
      h2 = Math.imul(h2 ^ code + i, 2246822507);
    }
    const hex = (n) => (n >>> 0).toString(16).padStart(8, "0");
    return hex(h1) + hex(h2);
  }
  function stable(key, value) {
    if (key === "capturedAt" || key === "selectorHealth") return void 0;
    if ((key === "latestDate" || key === "date") && this.dateSource === "capture") {
      return void 0;
    }
    return value;
  }
  function threadFingerprint(thread) {
    return hashString(JSON.stringify(thread, stable));
  }

  // src/vault/vault.ts
  var VaultError = class extends Error {
    code;
    constructor(code) {
      super(code);
      this.name = "VaultError";
      this.code = code;
    }
  };
  var DEFAULT_CAPTURE_STATE = {
    lastCaptureAt: null,
    lastAttemptAt: null,
    lastError: null,
    truncations: 0,
    lastHealth: null,
    lastCaptureRows: 0,
    lastCaptureThreads: 0,
    lastTabCount: 0
  };
  function emptyCounts() {
    return { conversations: 0, partial: 0, full: 0, bytes: 0, truncated: 0, messages: 0 };
  }
  function emptyCaptureState() {
    return { ...DEFAULT_CAPTURE_STATE };
  }
  function cloneHeader(header) {
    const copy = {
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
      adapterVersion: header.adapterVersion
    };
    if (header.accountHint !== void 0) copy.accountHint = header.accountHint;
    if (header.files) copy.files = header.files.map((file) => ({ ...file }));
    return copy;
  }
  function buildHeader(fields) {
    const header = {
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
      adapterVersion: fields.adapterVersion
    };
    if (fields.accountHint !== void 0) header.accountHint = fields.accountHint;
    if (fields.files) header.files = fields.files;
    return header;
  }
  function stringArraysEqual(a, b) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function headerContentEqual(a, b) {
    return a.source === b.source && a.nativeId === b.nativeId && a.fallbackId === b.fallbackId && a.subject === b.subject && stringArraysEqual(a.participants, b.participants) && a.snippet === b.snippet && stringArraysEqual(a.labels, b.labels) && a.unread === b.unread && a.starred === b.starred && a.latestDate === b.latestDate && a.dateSource === b.dateSource && a.capture === b.capture && a.accountHint === b.accountHint && a.messageCount === b.messageCount && a.truncated === b.truncated && a.adapterVersion === b.adapterVersion;
  }
  function isSavedFile(value) {
    return isPlainObject(value) && typeof value.id === "string" && /^[a-f0-9]{32}$/.test(value.id) && typeof value.name === "string" && typeof value.size === "number" && Number.isInteger(value.size) && value.size >= 0;
  }
  function fileBytes(header) {
    return (header.files ?? []).reduce((sum, file) => sum + file.size + 28, 0);
  }
  function fileIds(entries) {
    return entries.flatMap(({ header }) => (header.files ?? []).map((file) => file.id));
  }
  function assertHeader(value) {
    if (!isPlainObject(value)) throw new VaultError("vault-corrupt");
    const allowedSources = /* @__PURE__ */ new Set(["datetime", "title", "visible", "header", "capture"]);
    const ok = value.source === "dom" && typeof value.nativeId === "string" && value.nativeId.length > 0 && value.nativeId.length <= 500 && typeof value.fallbackId === "boolean" && typeof value.subject === "string" && Array.isArray(value.participants) && value.participants.every((p) => typeof p === "string") && typeof value.snippet === "string" && Array.isArray(value.labels) && value.labels.every((l) => typeof l === "string") && typeof value.unread === "boolean" && typeof value.starred === "boolean" && typeof value.latestDate === "string" && Number.isFinite(Date.parse(value.latestDate)) && typeof value.dateSource === "string" && allowedSources.has(value.dateSource) && typeof value.capturedAt === "number" && Number.isFinite(value.capturedAt) && (value.capture === "partial" || value.capture === "full") && (value.accountHint === void 0 || typeof value.accountHint === "string") && (value.files === void 0 || Array.isArray(value.files) && value.files.every(isSavedFile)) && typeof value.messageCount === "number" && Number.isInteger(value.messageCount) && value.messageCount >= 0 && typeof value.truncated === "boolean" && typeof value.adapterVersion === "number";
    if (!ok) throw new VaultError("vault-corrupt");
    return cloneHeader(value);
  }
  function assertCaptureState(value) {
    if (!isPlainObject(value)) throw new VaultError("vault-corrupt");
    const nullableNumber = (v) => v === null || typeof v === "number" && Number.isFinite(v);
    const ok = nullableNumber(value.lastCaptureAt) && nullableNumber(value.lastAttemptAt) && (value.lastError === null || typeof value.lastError === "string" && value.lastError.length <= 64) && typeof value.truncations === "number" && Number.isInteger(value.truncations) && value.truncations >= 0 && typeof value.lastCaptureRows === "number" && Number.isInteger(value.lastCaptureRows) && value.lastCaptureRows >= 0 && typeof value.lastCaptureThreads === "number" && Number.isInteger(value.lastCaptureThreads) && value.lastCaptureThreads >= 0 && typeof value.lastTabCount === "number" && Number.isInteger(value.lastTabCount) && value.lastTabCount >= 0 && (value.lastHealth === null || isPlainObject(value.lastHealth));
    if (!ok) throw new VaultError("vault-corrupt");
    return { ...value };
  }
  function normalizeSubject(subject) {
    let value = subject.trim().toLowerCase();
    let previous = "";
    while (value !== previous) {
      previous = value;
      value = value.replace(/^(?:re|fwd?|aw|wg)\s*:\s*/i, "").trim();
    }
    return value.replace(/\s+/g, " ");
  }
  function participantToken(value) {
    const lower = value.trim().toLowerCase();
    const email = /<([^>]+)>/.exec(lower);
    return (email ? email[1] : lower).trim();
  }
  function participantTokens(values) {
    const out = /* @__PURE__ */ new Set();
    for (const value of values) {
      const name = value.trim().toLowerCase().replace(/<[^>]*>/g, "").trim();
      for (const token of [participantToken(value), name]) {
        if (token.length >= 3) out.add(token);
      }
    }
    return out;
  }
  function participantsOverlap(a, b) {
    const left = participantTokens(a);
    for (const token of participantTokens(b)) if (left.has(token)) return true;
    return false;
  }
  function unionParticipants(existing, incoming) {
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const value of [...existing, ...incoming]) {
      const token = participantToken(value);
      if (!token || seen.has(token)) continue;
      seen.add(token);
      out.push(value);
      if (out.length >= MAX_PARTICIPANTS) break;
    }
    return out;
  }
  function pickLatestDate(aIso, aSource, bIso, bSource) {
    if (bSource === "capture") return { iso: aIso, source: aSource };
    if (aSource === "capture") return { iso: bIso, source: bSource };
    const a = Date.parse(aIso);
    const b = Date.parse(bIso);
    if (b > a) return { iso: bIso, source: bSource };
    return { iso: aIso, source: aSource };
  }
  function hasContent(message) {
    return Boolean(message.text || message.html);
  }
  function messagesMatch(a, b) {
    if (a.nativeId && b.nativeId) return a.nativeId === b.nativeId;
    const norm = (value) => value.trim().toLowerCase();
    if (norm(a.from) !== norm(b.from) || norm(a.subject) !== norm(b.subject)) return false;
    if (a.dateSource === "capture" || b.dateSource === "capture") return a.text === b.text;
    return a.date === b.date;
  }
  function mergeMessage(existing, incoming) {
    if (hasContent(existing) && !hasContent(incoming)) return existing;
    const next = { ...incoming };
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
  function mergeMessages(existing, incoming) {
    const remaining = [...incoming];
    const merged = existing.map((old) => {
      const index = remaining.findIndex((candidate) => messagesMatch(old, candidate));
      return index < 0 ? old : mergeMessage(old, remaining.splice(index, 1)[0]);
    });
    merged.push(...remaining);
    if (merged.every((message) => message.dateSource !== "capture")) {
      merged.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    }
    const kept = merged.slice(-MAX_SNAPSHOT_MESSAGES);
    const fitted = fitMessagesToBudget(kept, MAX_CONVERSATION_BYTES);
    return {
      messages: fitted.messages,
      truncated: fitted.truncated || kept.length < merged.length
    };
  }
  function searchText(messages) {
    const parts = [];
    for (const message of messages) {
      if (!isPlainObject(message)) continue;
      const str = (value) => typeof value === "string" ? value : "";
      parts.push(
        str(message.from),
        Array.isArray(message.to) ? message.to.join(" ") : "",
        str(message.subject),
        str(message.text),
        str(message.html).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ")
      );
    }
    return parts.join("\n").toLowerCase();
  }
  function deriveSnippet(messages) {
    for (const message of messages) {
      const source = message.text ?? message.html ?? "";
      if (!source) continue;
      const plain = source.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      if (plain) return truncateUtf8(plain, 240).text;
    }
    return "";
  }
  function rowToHeader(existing, hasBody, row, now, accountHint) {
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
        ...accountHint !== void 0 ? { accountHint } : {}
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
      participants: existing.participants.length > 0 ? unionParticipants(existing.participants, row.participants) : row.participants.slice(0, MAX_PARTICIPANTS),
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
      ...hint !== void 0 ? { accountHint: hint } : {},
      ...existing?.files ? { files: existing.files } : {}
    });
  }
  function threadToHeader(existing, existingHasBody, thread, mergedMessages, now, accountHint) {
    const hasBody = existingHasBody || thread.messages.length > 0 || (mergedMessages?.length ?? 0) > 0;
    const subject = thread.subject || existing?.subject || "";
    const participants = existing ? unionParticipants(existing.participants, thread.participants) : [...thread.participants].slice(0, MAX_PARTICIPANTS);
    const labels = thread.labels ? [...thread.labels].slice(0, MAX_LABELS) : existing ? [...existing.labels] : [];
    const latest = existing ? pickLatestDate(existing.latestDate, existing.dateSource, thread.latestDate, thread.dateSource) : { iso: thread.latestDate, source: thread.dateSource };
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
    const messageCount = hasBody ? messages !== null ? messages.length : existing?.messageCount ?? 0 : 0;
    const messageTruncated = messages !== null && messages.some((message) => message.truncated);
    const snippet = existing?.snippet || (messages ? deriveSnippet(messages) : "") || deriveSnippet(thread.messages);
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
      truncated: hasBody ? thread.truncated || messageTruncated : existing?.truncated ?? false,
      adapterVersion: ADAPTER_VERSION,
      ...hint !== void 0 ? { accountHint: hint } : {},
      ...existing?.files ? { files: existing.files } : {}
    });
  }
  function identity(account, nativeId) {
    return account === null ? nativeId : `${account}
${nativeId}`;
  }
  function headerIdentity(header) {
    return identity(accountEmail(header.accountHint), header.nativeId);
  }
  function compareListHeaders(a, b) {
    const ta = Date.parse(a.latestDate);
    const tb = Date.parse(b.latestDate);
    if (ta !== tb) return tb - ta;
    return a.nativeId < b.nativeId ? -1 : a.nativeId > b.nativeId ? 1 : 0;
  }
  function evictionOrder(a, b) {
    const keepA = Boolean(a.header.files?.length);
    if (keepA !== Boolean(b.header.files?.length)) return keepA ? 1 : -1;
    const ta = Date.parse(a.header.latestDate);
    const tb = Date.parse(b.header.latestDate);
    if (ta !== tb) return ta - tb;
    if (a.touched !== b.touched) return a.touched ? 1 : -1;
    if (a.header.nativeId !== b.header.nativeId) return a.header.nativeId < b.header.nativeId ? -1 : 1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  }
  var Vault = class {
    store;
    options;
    meta = null;
    /** Metadata exists but cannot be used; only a reset can recover. */
    metaCorrupt = false;
    settings = defaultSettings();
    loaded = false;
    unlocked = false;
    rawKeys = null;
    dekKey = null;
    headerCache = /* @__PURE__ */ new Map();
    keyByNativeId = /* @__PURE__ */ new Map();
    captureState = emptyCaptureState();
    corruptRecords = 0;
    searchCache = /* @__PURE__ */ new Map();
    searchCacheChars = 0;
    /**
     * Changes on every lock. Work that awaited anything must compare it before
     * writing to storage or memory, because lock() takes effect immediately.
     */
    epoch = 0;
    queue = Promise.resolve();
    constructor(store, options = {}) {
      this.store = store;
      this.options = options;
    }
    now() {
      return this.options.now ? this.options.now() : Date.now();
    }
    effectiveLimits() {
      const overrides = this.options.limitsOverride ?? {};
      return {
        nLimit: Math.min(MAX_N * 10, Math.max(1, overrides.nLimit ?? this.settings.nLimit)),
        byteBudget: Math.max(1, overrides.byteBudget ?? this.settings.byteBudget)
      };
    }
    /** Run state-changing operations one at a time. lock() deliberately skips this. */
    exclusive(action) {
      const run = this.queue.then(action);
      this.queue = run.catch(() => void 0);
      return run;
    }
    async load() {
      if (this.loaded) return;
      const rawMeta = await this.store.getMeta();
      this.meta = null;
      this.metaCorrupt = false;
      if (rawMeta !== null) {
        try {
          this.meta = validateVaultMeta(rawMeta);
        } catch {
          this.metaCorrupt = true;
        }
      }
      const rawSettings = await this.store.getSettingsRaw();
      this.settings = defaultSettings();
      if (rawSettings !== null) {
        try {
          this.settings = validateSettings(rawSettings);
        } catch {
        }
      }
      this.loaded = true;
    }
    isInitialized() {
      return this.meta !== null || this.metaCorrupt;
    }
    isUnlocked() {
      return this.unlocked;
    }
    getMeta() {
      return this.meta ? richClone(this.meta) : null;
    }
    getSettings() {
      return { ...this.settings };
    }
    getCaptureState() {
      return richClone(this.captureState);
    }
    /** Current session, or a "not-unlocked" error. */
    requireSession() {
      if (!this.unlocked || !this.rawKeys || !this.dekKey || !this.meta) {
        throw new VaultError("not-unlocked");
      }
      return { meta: this.meta, rawKeys: this.rawKeys, dekKey: this.dekKey, epoch: this.epoch };
    }
    assertEpoch(epoch) {
      if (epoch !== this.epoch) throw new VaultError("not-unlocked");
    }
    async encryptJson(dekKey, value, aad) {
      return aesEncrypt(dekKey, utf8Encode(JSON.stringify(value)), aad);
    }
    async decryptJson(dekKey, envelope, aad) {
      try {
        return JSON.parse(utf8Decode(await aesDecrypt(dekKey, envelope, aad)));
      } catch {
        throw new VaultError("vault-corrupt");
      }
    }
    async readRecord(key) {
      try {
        return await this.store.getConversation(key);
      } catch (error) {
        throw new VaultError(error instanceof StoreCorruptionError ? "vault-corrupt" : "storage-failed");
      }
    }
    /** Decrypt a body. Throws "vault-corrupt" for this record only; the vault stays open. */
    async readMessages(dekKey, vaultId, key) {
      const record = await this.readRecord(key);
      if (!record) return null;
      if (!record.body) return [];
      const body = await this.decryptJson(dekKey, record.body, bodyAad(vaultId, key));
      if (!isPlainObject(body) || !Array.isArray(body.messages)) throw new VaultError("vault-corrupt");
      return body.messages;
    }
    dropSearchText(key) {
      const cached = this.searchCache.get(key);
      if (cached === void 0) return;
      this.searchCacheChars -= cached.length;
      this.searchCache.delete(key);
    }
    clearSessionState() {
      this.epoch += 1;
      this.rawKeys?.dek.fill(0);
      this.rawKeys?.indexKey.fill(0);
      this.rawKeys = null;
      this.dekKey = null;
      this.headerCache = /* @__PURE__ */ new Map();
      this.keyByNativeId = /* @__PURE__ */ new Map();
      this.searchCache = /* @__PURE__ */ new Map();
      this.searchCacheChars = 0;
      this.captureState = emptyCaptureState();
      this.corruptRecords = 0;
      this.unlocked = false;
    }
    /** Decrypt headers and publish the session, unless a lock arrives meanwhile. */
    async activateSession(meta, rawKeys) {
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
    async loadDecryptedState(meta, dekKey) {
      const headers = /* @__PURE__ */ new Map();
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
            threadPrint: null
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
          corruptRecords += 1;
        }
      }
      return { headers, captureState, corruptRecords };
    }
    create(metaInput, keysInput) {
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
    async checkKeyMaterial(metaInput, keysInput) {
      let meta;
      try {
        meta = validateVaultMeta(metaInput);
        validateKeyBundle(keysInput);
      } catch (error) {
        if (error instanceof ValidationError) throw new VaultError(error.code);
        throw error;
      }
      const rawKeys = decodeKeyBundle(keysInput);
      if (!await verifyKeyCheck(rawKeys.dek, meta.keyCheck, meta.vaultId, meta.keyVersion)) {
        rawKeys.dek.fill(0);
        rawKeys.indexKey.fill(0);
        throw new VaultError("invalid-keys");
      }
      return { meta, rawKeys };
    }
    unlock(keysInput) {
      return this.exclusive(async () => {
        await this.load();
        if (this.metaCorrupt) throw new VaultError("vault-corrupt");
        if (!this.meta) throw new VaultError("not-initialized");
        const meta = this.meta;
        const epoch = this.epoch;
        let rawKeys;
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
    lock() {
      this.clearSessionState();
    }
    /**
     * Switch to the next key version, re-encrypting every record. Records are
     * staged one by one and swapped in by a single transaction, so an
     * interruption leaves the old key and data fully usable.
     */
    rotateKeys(metaInput, keysInput) {
      return this.exclusive(async () => {
        await this.load();
        const session = this.requireSession();
        const { meta: next, rawKeys } = await this.checkKeyMaterial(metaInput, keysInput);
        const { meta, dekKey, epoch } = session;
        let installed = false;
        try {
          if (next.vaultId !== meta.vaultId || next.createdAt !== meta.createdAt || next.keyVersion !== meta.keyVersion + 1 || !rawKeys.indexKey.every((byte, i) => byte === session.rawKeys.indexKey[i])) {
            throw new VaultError("bad-rewrap");
          }
          const nextDek = await importAesKey(rawKeys.dek);
          await this.store.clearStaging();
          const headers = /* @__PURE__ */ new Map();
          for (const entry of this.headerCache.values()) {
            this.assertEpoch(epoch);
            const { key } = entry;
            let messages = null;
            if (entry.hasBody) {
              try {
                messages = await this.readMessages(dekKey, meta.vaultId, key);
              } catch (error) {
                if (error instanceof VaultError && error.code === "storage-failed") throw error;
              }
            }
            const header = messages ? { ...entry.header } : { ...entry.header, capture: "partial", messageCount: 0 };
            if (header.files) {
              const kept = [];
              for (const file of header.files) {
                this.assertEpoch(epoch);
                const aad = fileAad(meta.vaultId, key, file.id);
                const stored = await this.store.getFile(file.id);
                const bytes2 = await decryptFile(dekKey, stored, aad).catch(() => null);
                if (!bytes2) continue;
                await this.store.stageFile(file.id, await encryptFile(nextDek, bytes2, aad));
                kept.push(file);
              }
              if (kept.length > 0) header.files = kept;
              else delete header.files;
            }
            const headerEnvelope = await this.encryptJson(nextDek, header, headerAad(meta.vaultId, key));
            const body = messages ? await this.encryptJson(nextDek, { messages }, bodyAad(meta.vaultId, key)) : null;
            const bodyBytes = measureBodyBytes(body);
            const bytes = measureHeaderBytes(key, headerEnvelope) + bodyBytes + fileBytes(header);
            await this.store.stageRecord({ key, bytes, header: headerEnvelope, hasBody: body !== null, body });
            headers.set(key, { ...entry, header, bytes, bodyBytes, hasBody: body !== null });
          }
          this.assertEpoch(epoch);
          const state = await this.encryptJson(nextDek, this.captureState, stateAad(meta.vaultId));
          this.assertEpoch(epoch);
          await this.store.commitStaged(next, state);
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
          await this.store.clearStaging().catch(() => void 0);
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
    updateSettings(patch) {
      return this.exclusive(async () => {
        await this.load();
        const { epoch } = this.requireSession();
        let next;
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
    async enforceLimits(epoch) {
      const entries = /* @__PURE__ */ new Map();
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
    reset() {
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
    listConversationItems() {
      this.requireSession();
      return Array.from(this.headerCache.values()).map((entry) => ({ key: entry.key, ...cloneHeader(entry.header) })).sort(compareListHeaders);
    }
    listConversations() {
      return this.listConversationItems().map(({ key: _key, ...header }) => header);
    }
    async getConversation(key) {
      const { meta, dekKey, epoch } = this.requireSession();
      const cached = this.headerCache.get(key);
      if (!cached) throw new VaultError("not-found");
      const messages = await this.readMessages(dekKey, meta.vaultId, key);
      this.assertEpoch(epoch);
      if (!messages) throw new VaultError("not-found");
      return { ...cloneHeader(cached.header), messages };
    }
    /** Encrypt a file the user chose and attach it to a conversation. */
    addFile(key, name, bytes) {
      return this.exclusive(async () => {
        const { meta, dekKey, epoch } = this.requireSession();
        const entry = this.headerCache.get(key);
        if (!entry) throw new VaultError("not-found");
        const files = entry.header.files ?? [];
        if (bytes.length > this.settings.fileLimitMiB * 1024 * 1024) throw new VaultError("file-too-large");
        if (files.length >= MAX_FILES_PER_CONVERSATION) throw new VaultError("too-many-files");
        let total = bytes.length;
        for (const cached of this.headerCache.values()) total += cached.bytes;
        if (total > this.effectiveLimits().byteBudget) throw new VaultError("vault-full");
        const id = bytesToHex(randomBytes(16));
        const file = await encryptFile(dekKey, bytes, fileAad(meta.vaultId, key, id));
        const header = { ...entry.header, files: [...files, { id, name, size: bytes.length }] };
        await this.commitHeader(entry, header, meta, dekKey, epoch, { filePuts: [{ id, file }] });
      });
    }
    removeFile(key, id) {
      return this.exclusive(async () => {
        const { meta, dekKey, epoch } = this.requireSession();
        const entry = this.headerCache.get(key);
        if (!entry?.header.files?.some((file) => file.id === id)) throw new VaultError("not-found");
        const header = { ...entry.header, files: entry.header.files.filter((file) => file.id !== id) };
        if (header.files.length === 0) delete header.files;
        await this.commitHeader(entry, header, meta, dekKey, epoch, { fileDeletes: [id] });
      });
    }
    async readFile(key, id) {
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
    async commitHeader(entry, header, meta, dekKey, epoch, files) {
      const { key, hasBody, bodyBytes } = entry;
      const envelope = await this.encryptJson(dekKey, header, headerAad(meta.vaultId, key));
      const bytes = measureHeaderBytes(key, envelope) + bodyBytes + fileBytes(header);
      this.assertEpoch(epoch);
      try {
        await this.store.commit({
          puts: [{ key, bytes, header: envelope, hasBody, body: void 0 }],
          deletes: [],
          ...files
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
    async searchConversationItems(query, isCancelled = () => false) {
      const { meta, dekKey, epoch } = this.requireSession();
      const needle = query.trim().toLowerCase();
      if (!needle) return this.listConversationItems();
      const matches = [];
      for (const entry of Array.from(this.headerCache.values())) {
        const { header, key } = entry;
        const haystack = [header.subject, header.snippet, ...header.participants, ...header.labels];
        for (const file of header.files ?? []) haystack.push(file.name);
        let found = haystack.join("\n").toLowerCase().includes(needle);
        if (!found && entry.hasBody && needle.length >= 2) {
          let text = this.searchCache.get(key);
          if (text === void 0) {
            if (isCancelled()) throw new VaultError("superseded");
            let messages;
            try {
              messages = await this.readMessages(dekKey, meta.vaultId, key);
            } catch (error) {
              this.assertEpoch(epoch);
              if (error instanceof VaultError && error.code === "vault-corrupt") continue;
              throw error;
            }
            this.assertEpoch(epoch);
            text = searchText(messages ?? []);
            if (this.headerCache.get(key) === entry && !this.searchCache.has(key) && this.searchCacheChars + text.length <= MAX_SEARCH_CACHE_CHARS) {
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
    async searchConversations(query) {
      const items = await this.searchConversationItems(query);
      return items.map(({ key: _key, ...header }) => header);
    }
    /** Find the entry for a Gmail ID, or null when it has to be created. */
    async resolveEntry(item, working, alias, indexKey, account) {
      for (const id of /* @__PURE__ */ new Set([identity(account, item.nativeId), item.nativeId])) {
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
        const candidates = [];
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
    async applyRow(working, alias, indexKey, row, now, accountHint) {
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
    async applyThread(working, alias, session, thread, now, accountHint) {
      const account = accountEmail(accountHint);
      const { key, entry } = await this.resolveEntry(thread, working, alias, session.rawKeys.indexKey, account);
      alias.set(identity(account, thread.nativeId), key);
      const print = threadFingerprint(thread);
      if (entry && entry.threadPrint === print && mergeAccountLabel(entry.header.accountHint, accountHint) === entry.header.accountHint) {
        entry.touched = true;
        return;
      }
      let existing = [];
      if (entry?.hasBody) {
        try {
          existing = await this.readMessages(session.dekKey, session.meta.vaultId, key) ?? [];
        } catch (error) {
          if (!(error instanceof VaultError) || error.code !== "vault-corrupt") throw error;
        }
      }
      const merged = thread.messages.length > 0 ? mergeMessages(existing, thread.messages) : null;
      const candidate = threadToHeader(
        entry?.header ?? null,
        entry?.hasBody ?? false,
        { ...thread, truncated: thread.truncated || (merged?.truncated ?? false) },
        merged?.messages ?? null,
        now,
        accountHint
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
    async seal(entry, meta, dekKey) {
      entry.headerEnvelope = await this.encryptJson(dekKey, entry.header, headerAad(meta.vaultId, entry.key));
      if (entry.messages) {
        entry.bodyEnvelope = await this.encryptJson(
          dekKey,
          { messages: entry.messages },
          bodyAad(meta.vaultId, entry.key)
        );
      }
      if (entry.bodyEnvelope !== void 0) {
        entry.bodyBytes = measureBodyBytes(entry.bodyEnvelope);
        entry.hasBody = entry.bodyEnvelope !== null;
      }
      entry.bytes = measureHeaderBytes(entry.key, entry.headerEnvelope) + entry.bodyBytes + fileBytes(entry.header);
    }
    async sealWithinBudget(entry, budget, meta, dekKey) {
      const fits = async () => {
        await this.seal(entry, meta, dekKey);
        return entry.bytes - fileBytes(entry.header) <= budget;
      };
      if (await fits()) return;
      const header = { ...entry.header, truncated: true };
      entry.header = header;
      for (const field of ["html", "text"]) {
        if (!entry.messages) break;
        entry.messages = entry.messages.map((message) => {
          if (message[field] === void 0) return message;
          const { [field]: _dropped, ...rest } = message;
          return { ...rest, truncated: true };
        });
        if (await fits()) return;
      }
      entry.messages = null;
      entry.bodyEnvelope = null;
      header.capture = "partial";
      header.messageCount = 0;
      if (await fits()) return;
      for (const factor of [0.5, 0.25, 0.1, 0]) {
        header.subject = truncateUtf8(header.subject, Math.floor(MAX_SUBJECT_CHARS * factor)).text;
        header.snippet = truncateUtf8(header.snippet, Math.floor(2e3 * factor)).text;
        header.participants = header.participants.slice(0, Math.max(1, Math.floor(5 * factor)));
        header.labels = [];
        delete header.accountHint;
        if (await fits()) return;
      }
      throw new VaultError("budget-unfit");
    }
    capture(snapshot) {
      return this.exclusive(async () => {
        await this.load();
        const session = this.requireSession();
        const { meta, dekKey, rawKeys, epoch } = session;
        const now = this.now();
        const working = /* @__PURE__ */ new Map();
        for (const [key, cached] of this.headerCache) working.set(key, toWorkEntry(cached));
        const alias = new Map(this.keyByNativeId);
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
        const puts = [];
        for (const entry of working.values()) {
          if (!entry.dirty || !entry.headerEnvelope) continue;
          puts.push({
            key: entry.key,
            bytes: entry.bytes,
            header: entry.headerEnvelope,
            hasBody: entry.hasBody,
            body: entry.bodyEnvelope
          });
        }
        const nextState = {
          ...this.captureState,
          lastCaptureAt: now,
          lastAttemptAt: now,
          lastError: null,
          truncations: this.captureState.truncations + (snapshot.openThread?.truncated ? 1 : 0),
          lastHealth: richClone(snapshot.selectorHealth),
          lastCaptureRows: snapshot.listRows.length,
          lastCaptureThreads: snapshot.openThread ? 1 : 0
        };
        const stateEnvelope = await this.encryptJson(dekKey, nextState, stateAad(meta.vaultId));
        this.assertEpoch(epoch);
        try {
          await this.store.commit({ puts, deletes, stateEnvelope, fileDeletes: fileIds(evicted) });
        } catch {
          throw new VaultError("storage-failed");
        }
        this.assertEpoch(epoch);
        const headers = /* @__PURE__ */ new Map();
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
            threadPrint: entry.threadPrint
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
          totalBytes
        };
      });
    }
    /** The page matches the last applied snapshot. In memory only: nothing is worth a write. */
    noteUnchangedCapture() {
      if (!this.unlocked) return;
      const now = this.now();
      this.captureState = { ...this.captureState, lastCaptureAt: now, lastAttemptAt: now, lastError: null };
    }
    noteCaptureError(codeInput) {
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
        }
      });
    }
    getStatus() {
      const counts = emptyCounts();
      for (const entry of this.headerCache.values()) {
        counts.conversations += 1;
        counts.bytes += entry.bytes;
        counts.messages += entry.header.messageCount;
        if (entry.header.capture === "full") counts.full += 1;
        else counts.partial += 1;
        if (entry.header.truncated) counts.truncated += 1;
      }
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
        adapterVersion: ADAPTER_VERSION
      };
    }
    getDiagnostics() {
      const state = this.captureState;
      return {
        adapterVersion: ADAPTER_VERSION,
        lastHealth: state.lastHealth ? richClone(state.lastHealth) : null,
        lastError: state.lastError,
        lastCaptureAt: state.lastCaptureAt,
        truncations: state.truncations,
        lastCaptureRows: state.lastCaptureRows,
        lastCaptureThreads: state.lastCaptureThreads,
        corruptRecords: this.corruptRecords
      };
    }
  };
  function toWorkEntry(cached) {
    return {
      ...cached,
      isNew: false,
      dirty: false,
      touched: false,
      messages: null,
      headerEnvelope: null,
      bodyEnvelope: void 0
    };
  }
  function newWorkEntry(key, header) {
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
      bodyEnvelope: void 0
    };
  }
  function evict(entries, limits) {
    let totalBytes = 0;
    for (const entry of entries.values()) totalBytes += entry.bytes;
    if (entries.size <= limits.nLimit && totalBytes <= limits.byteBudget) return [];
    const removed = [];
    for (const victim of Array.from(entries.values()).sort(evictionOrder)) {
      if (entries.size <= limits.nLimit && totalBytes <= limits.byteBudget) break;
      entries.delete(victim.key);
      totalBytes -= victim.bytes;
      removed.push(victim);
    }
    return removed;
  }
  function richClone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  // src/background/coordinator.ts
  var USER_ACTIVITY = /* @__PURE__ */ new Set(["navigation", "visibility", "focus", "restore"]);
  var ACTIVITY_SAVE_INTERVAL_MS = 15e3;
  function errorCode2(error) {
    if (error && typeof error === "object" && "code" in error) {
      const code = error.code;
      if (typeof code === "string" && /^[a-z0-9-]{1,64}$/.test(code)) return code;
    }
    return "internal-error";
  }
  function fail(error) {
    return { ok: false, error };
  }
  function makeRequestId() {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    let out = "";
    for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
    return out;
  }
  var Coordinator = class {
    store = null;
    vault = null;
    initPromise = null;
    trackedTabs = /* @__PURE__ */ new Map();
    inFlight = /* @__PURE__ */ new Map();
    dirtyTabs = /* @__PURE__ */ new Set();
    delayedTabs = /* @__PURE__ */ new Set();
    lastRequestAt = /* @__PURE__ */ new Map();
    captureGeneration = 0;
    /** Last snapshot applied per tab; cleared whenever it might no longer be stored. */
    fingerprints = /* @__PURE__ */ new Map();
    lastActivityAt = 0;
    activitySavedAt = 0;
    expiryTimer;
    searches = /* @__PURE__ */ new Map();
    registerListeners() {
      onRuntimeMessage((message, sender) => this.handleMessage(message, sender));
      onIdleStateChanged((state) => {
        if (state === "idle" || state === "locked") {
          void this.lockVault().catch(() => void 0);
        }
      });
      onCommand((command) => {
        void this.handleCommand(command);
      });
      onInstalled((details) => {
        void this.ensureInit().then(() => {
          if (details?.reason === "install") return openExtensionPage("ui/onboarding.html");
          return void 0;
        }).catch(() => void 0);
      });
      onStartup(() => {
        void this.ensureInit().catch(() => void 0);
      });
    }
    ensureInit() {
      if (!this.initPromise) {
        this.initPromise = this.initialize().catch((error) => {
          this.initPromise = null;
          throw error;
        });
      }
      return this.initPromise;
    }
    async initialize() {
      await configureSessionAccess();
      this.store = await openVaultStore();
      this.vault = new Vault(this.store);
      await this.vault.load();
      await this.applyIdleInterval();
      if (this.vault.isInitialized()) {
        const session = await getSessionValue(SESSION_STORAGE_KEY);
        const meta = this.vault.getMeta();
        const usable = session && meta && session.vaultId === meta.vaultId && session.keyVersion === meta.keyVersion && isRecord(session.keys);
        if (usable) {
          this.lastActivityAt = await getSessionValue(ACTIVITY_STORAGE_KEY) ?? 0;
          try {
            if (this.isExpired()) throw new VaultError("not-unlocked");
            await this.vault.unlock(session.keys);
            this.armExpiryTimer();
          } catch {
            await this.clearSession();
            this.vault.lock();
          }
        } else if (session !== void 0) {
          await this.clearSession();
        }
      } else {
        await this.clearSession();
      }
      await this.updateBadge();
    }
    async applyIdleInterval() {
      if (!this.vault) return;
      const settings = this.vault.getSettings();
      setIdleDetectionInterval(settings.autoLockMinutes * 60);
    }
    async updateBadge() {
      const vault = this.vault;
      if (!vault || !vault.isInitialized()) {
        await setBadge("", "#6b7280");
        return;
      }
      if (!vault.isUnlocked()) {
        await setBadge("LOCK", "#b91c1c");
        return;
      }
      const count = vault.getStatus().counts.conversations;
      await setBadge(String(count), "#1f6f43");
    }
    async broadcast(event) {
      try {
        await runtimeSendMessage(event);
      } catch {
      }
    }
    async storeSession(keys) {
      const meta = this.vault?.getMeta();
      if (!meta || !this.vault?.isUnlocked()) return;
      this.lastActivityAt = Date.now();
      this.activitySavedAt = this.lastActivityAt;
      const value = { vaultId: meta.vaultId, keyVersion: meta.keyVersion, keys };
      await Promise.all([
        setSessionValue(ACTIVITY_STORAGE_KEY, this.lastActivityAt),
        setSessionValue(SESSION_STORAGE_KEY, value)
      ]).catch(() => void 0);
      this.armExpiryTimer();
    }
    /** Remove session keys. Returns whether there were any. */
    async clearSession() {
      const existed = await getSessionValue(SESSION_STORAGE_KEY) !== void 0;
      try {
        await removeSessionValue(SESSION_STORAGE_KEY);
      } catch {
        await setSessionValue(SESSION_STORAGE_KEY, null).catch(() => void 0);
      }
      await removeSessionValue(ACTIVITY_STORAGE_KEY).catch(() => void 0);
      return existed;
    }
    autoLockMs() {
      return (this.vault?.getSettings().autoLockMinutes ?? 0) * 60 * 1e3;
    }
    isExpired() {
      return Date.now() - this.lastActivityAt >= this.autoLockMs();
    }
    /** Record that the user is using Gmail or the extension, postponing auto-lock. */
    noteActivity() {
      if (!this.vault?.isUnlocked()) return;
      const now = Date.now();
      this.lastActivityAt = now;
      if (now - this.activitySavedAt < ACTIVITY_SAVE_INTERVAL_MS) return;
      this.activitySavedAt = now;
      void setSessionValue(ACTIVITY_STORAGE_KEY, now).catch(() => void 0);
    }
    /**
     * Covers a running worker. A suspended worker loses this timer, so expiry is
     * also checked when it starts and before every message is handled.
     */
    armExpiryTimer() {
      clearTimeout(this.expiryTimer);
      if (!this.vault?.isUnlocked()) return;
      const remaining = Math.max(0, this.lastActivityAt + this.autoLockMs() - Date.now());
      this.expiryTimer = setTimeout(() => {
        if (this.isExpired()) void this.lockVault().catch(() => void 0);
        else this.armExpiryTimer();
      }, remaining + 50);
      this.expiryTimer.unref?.();
    }
    isUiSender(sender) {
      try {
        const api = getApi();
        if (!sender || sender.id !== api.runtime.id) return false;
        if (typeof sender.url !== "string") return false;
        const origin = getExtensionOrigin();
        return sender.url.startsWith(origin) && !sender.url.startsWith(GMAIL_URL_PREFIX);
      } catch {
        return false;
      }
    }
    isContentSender(sender) {
      try {
        const api = getApi();
        if (!sender || sender.id !== api.runtime.id) return false;
        if (typeof sender.url !== "string" || !sender.url.startsWith(GMAIL_URL_PREFIX)) return false;
        if (!sender.tab || typeof sender.tab.id !== "number") return false;
        if (sender.frameId !== void 0 && sender.frameId !== 0) return false;
        return true;
      } catch {
        return false;
      }
    }
    async handleMessage(message, sender) {
      await this.ensureInit();
      const vault = this.vault;
      if (!vault) return fail("not-ready");
      if (vault.isUnlocked() && this.isExpired()) await this.lockVault();
      if (this.isContentSender(sender)) {
        if (!isContentMessage(message)) return fail("forbidden");
        return this.handleContentMessage(message, sender.tab.id);
      }
      if (this.isUiSender(sender)) {
        if (!isUiMessage(message)) return fail("forbidden");
        try {
          const client = String(sender.tab?.id ?? sender.url);
          return await this.handleUiMessage(message, vault, client);
        } catch (error) {
          return fail(errorCode2(error));
        }
      }
      return fail("forbidden");
    }
    async handleContentMessage(message, tabId) {
      const vault = this.vault;
      if (!vault) return fail("not-ready");
      const now = Date.now();
      if (Number.isFinite(message.at) && Math.abs(message.at - now) > 10 * 60 * 1e3) {
        return { ok: true };
      }
      this.trackedTabs.set(tabId, now);
      if (message.type === "gmail.openViewer") {
        await openExtensionPage("ui/viewer.html");
        return { ok: true };
      }
      if (message.type === "gmail.activity" && USER_ACTIVITY.has(message.kind)) this.noteActivity();
      const settings = vault.getSettings();
      if (!vault.isUnlocked() || !settings.captureEnabled) {
        const remind = vault.isInitialized() && !vault.isUnlocked() && settings.captureEnabled && settings.remindUnlock;
        return { ok: true, remindUnlock: remind };
      }
      if (message.type === "gmail.hello") {
        this.scheduleCapture(tabId, 250);
      } else {
        this.scheduleCapture(tabId);
      }
      return { ok: true };
    }
    scheduleCapture(tabId, delayMs = 0) {
      const vault = this.vault;
      if (!vault || !vault.isUnlocked() || !vault.getSettings().captureEnabled) return;
      if (this.inFlight.has(tabId)) {
        this.dirtyTabs.add(tabId);
        return;
      }
      const now = Date.now();
      const last = this.lastRequestAt.get(tabId) ?? 0;
      const wait = Math.max(delayMs, CAPTURE_MIN_INTERVAL_MS - (now - last), 0);
      if (wait > 0) {
        if (this.delayedTabs.has(tabId)) return;
        this.delayedTabs.add(tabId);
        setTimeout(() => {
          this.delayedTabs.delete(tabId);
          this.scheduleCapture(tabId);
        }, wait);
        return;
      }
      void this.requestCapture(tabId);
    }
    requestCapture(tabId) {
      const vault = this.vault;
      if (!vault || !vault.isUnlocked() || !vault.getSettings().captureEnabled) {
        return Promise.resolve(false);
      }
      const existing = this.inFlight.get(tabId);
      if (existing) {
        this.dirtyTabs.add(tabId);
        return existing;
      }
      const generation = this.captureGeneration;
      let task;
      task = (async () => {
        try {
          return await this.captureTab(tabId, generation);
        } finally {
          if (this.inFlight.get(tabId) === task) {
            this.inFlight.delete(tabId);
            if (this.dirtyTabs.has(tabId)) {
              this.dirtyTabs.delete(tabId);
              if (this.vault?.isUnlocked() && generation === this.captureGeneration) {
                this.scheduleCapture(tabId);
              }
            }
          }
        }
      })();
      this.inFlight.set(tabId, task);
      return task;
    }
    async safeNoteCaptureError(code) {
      try {
        await this.vault?.noteCaptureError(code);
      } catch {
      }
    }
    async captureTab(tabId, generation) {
      const vault = this.vault;
      if (!vault || !vault.isUnlocked() || !vault.getSettings().captureEnabled) return false;
      if (generation !== this.captureGeneration) return false;
      const requestId = makeRequestId();
      this.lastRequestAt.set(tabId, Date.now());
      try {
        const response = await sendTabMessage(
          tabId,
          {
            type: "capture.request",
            generation,
            requestId,
            knownFingerprint: this.fingerprints.get(tabId)
          },
          CAPTURE_TIMEOUT_MS
        );
        if (!vault.isUnlocked() || generation !== this.captureGeneration) return false;
        if (!vault.getSettings().captureEnabled) return false;
        if (!isRecord(response) || response.ok !== true || response.generation !== generation || response.requestId !== requestId) {
          await this.safeNoteCaptureError("capture-bad-response");
          return false;
        }
        if (response.unchanged === true && this.fingerprints.has(tabId)) {
          vault.noteUnchangedCapture();
          return true;
        }
        let snapshot;
        try {
          snapshot = validateSnapshot(response.snapshot, Date.now());
        } catch {
          await this.safeNoteCaptureError("capture-invalid");
          return false;
        }
        const result = await vault.capture(snapshot);
        if (generation === this.captureGeneration && isFingerprint(response.fingerprint)) {
          this.fingerprints.set(tabId, response.fingerprint);
        }
        await this.updateBadge();
        if (result.changedRecords > 0 || result.evicted > 0) {
          await this.broadcast({ type: "vault.updated" });
        }
        return true;
      } catch (error) {
        this.fingerprints.delete(tabId);
        if (vault.isUnlocked() && generation === this.captureGeneration) {
          const code = error instanceof VaultError ? error.code : error instanceof Error && error.message === "timeout" ? "capture-timeout" : "capture-failed";
          await this.safeNoteCaptureError(code);
        }
        return false;
      }
    }
    /** Open Gmail tabs. State kept for tabs that are gone is dropped. */
    async gmailTabs() {
      const open = await queryGmailTabIds();
      if (!open) return [...this.trackedTabs.keys()];
      for (const map of [this.trackedTabs, this.lastRequestAt, this.fingerprints]) {
        for (const id of map.keys()) if (!open.includes(id)) map.delete(id);
      }
      return open;
    }
    async refreshTabs() {
      const vault = this.vault;
      if (!vault || !vault.isUnlocked() || !vault.getSettings().captureEnabled) return;
      const generation = this.captureGeneration;
      for (const id of await this.gmailTabs()) {
        if (!vault.isUnlocked() || generation !== this.captureGeneration) break;
        if (!vault.getSettings().captureEnabled) break;
        const existing = this.inFlight.get(id);
        if (existing) {
          this.dirtyTabs.add(id);
          continue;
        }
        await this.requestCapture(id);
      }
    }
    async captureNow() {
      const vault = this.vault;
      if (!vault || !vault.isUnlocked()) throw new VaultError("not-unlocked");
      if (!vault.getSettings().captureEnabled) throw new VaultError("capture-disabled");
      const generation = this.captureGeneration;
      const ids = await this.gmailTabs();
      let results = 0;
      for (const id of ids) {
        if (!vault.isUnlocked() || generation !== this.captureGeneration) break;
        const existing = this.inFlight.get(id);
        if (existing) await existing.catch(() => void 0);
        if (!vault.isUnlocked() || generation !== this.captureGeneration) break;
        const ok = await this.requestCapture(id);
        if (ok) results += 1;
      }
      return { tabs: ids.length, results };
    }
    async handleUiMessage(message, vault, client) {
      switch (message.type) {
        case "ui.status":
          return { ok: true, status: vault.getStatus() };
        case "ui.getVaultMeta":
          return { ok: true, meta: vault.getMeta() };
        case "ui.initVault": {
          if (vault.isInitialized()) return fail("already-initialized");
          await vault.create(message.meta, message.keys);
          await this.storeSession(message.keys);
          await this.applyIdleInterval();
          await this.updateBadge();
          await this.broadcast({ type: "vault.unlocked" });
          void this.refreshTabs().catch(() => void 0);
          return { ok: true };
        }
        case "ui.unlockVault": {
          if (!vault.isInitialized()) return fail("not-initialized");
          await vault.unlock(message.keys);
          await this.storeSession(message.keys);
          await this.applyIdleInterval();
          await this.updateBadge();
          await this.broadcast({ type: "vault.unlocked" });
          void this.refreshTabs().catch(() => void 0);
          return { ok: true };
        }
        case "ui.lockVault":
          await this.lockVault();
          return { ok: true };
        case "ui.rewrapVault": {
          if (!vault.isUnlocked()) return fail("not-unlocked");
          await vault.rotateKeys(message.meta, message.keys);
          await this.storeSession(message.keys);
          return { ok: true };
        }
        case "ui.updateSettings": {
          if (!vault.isUnlocked()) return fail("not-unlocked");
          const patch = isRecord(message.patch) ? message.patch : {};
          const settings = await vault.updateSettings(patch);
          await this.applyIdleInterval();
          this.armExpiryTimer();
          this.fingerprints.clear();
          if (!settings.captureEnabled) {
            this.captureGeneration += 1;
            this.dirtyTabs.clear();
          } else {
            void this.refreshTabs().catch(() => void 0);
          }
          return { ok: true, settings };
        }
        case "ui.listConversations": {
          if (!vault.isUnlocked()) return fail("not-unlocked");
          return { ok: true, headers: vault.listConversationItems() };
        }
        case "ui.getConversation": {
          if (!vault.isUnlocked()) return fail("not-unlocked");
          if (typeof message.key !== "string" || message.key.length === 0 || message.key.length > 500) {
            return fail("bad-request");
          }
          const conversation = await vault.getConversation(message.key);
          return { ok: true, conversation };
        }
        case "ui.searchConversations": {
          if (!vault.isUnlocked()) return fail("not-unlocked");
          if (typeof message.query !== "string" || message.query.length > 500) {
            return fail("bad-request");
          }
          const seq = (this.searches.get(client) ?? 0) + 1;
          this.searches.set(client, seq);
          const headers = await vault.searchConversationItems(
            message.query,
            () => this.searches.get(client) !== seq
          );
          return { ok: true, headers };
        }
        case "ui.captureNow": {
          if (!vault.isUnlocked()) return fail("not-unlocked");
          const result = await this.captureNow();
          return { ok: true, tabs: result.tabs, results: result.results };
        }
        case "ui.getDiagnostics":
          return { ok: true, diagnostics: vault.getDiagnostics() };
        case "ui.activity":
          this.noteActivity();
          return { ok: true };
        case "ui.addFile": {
          if (!vault.isUnlocked()) return fail("not-unlocked");
          const { key, name, data } = message;
          if (typeof key !== "string" || typeof name !== "string" || typeof data !== "string") return fail("bad-request");
          if (data.length > (MAX_FILE_LIMIT_MIB * 1024 * 1024 + 2) / 3 * 4 + 4) return fail("file-too-large");
          let bytes;
          try {
            bytes = base64ToBytes(data);
          } catch {
            return fail("bad-request");
          }
          await vault.addFile(key, cleanFileName(name), bytes);
          await this.broadcast({ type: "vault.updated" });
          return { ok: true };
        }
        case "ui.getFile": {
          if (!vault.isUnlocked()) return fail("not-unlocked");
          const file = await vault.readFile(String(message.key), String(message.id));
          return { ok: true, name: file.name, data: bytesToBase64(file.bytes) };
        }
        case "ui.removeFile": {
          if (!vault.isUnlocked()) return fail("not-unlocked");
          await vault.removeFile(String(message.key), String(message.id));
          await this.broadcast({ type: "vault.updated" });
          return { ok: true };
        }
        case "ui.resetVault": {
          await this.lockVault({ broadcast: false });
          await vault.reset();
          await this.applyIdleInterval();
          await this.updateBadge();
          await this.broadcast({ type: "vault.locked" });
          return { ok: true };
        }
      }
    }
    /**
     * Keys go first, in memory and in session storage, before anything that can
     * fail. Only then is a worker that is still starting up waited for.
     */
    async lockVault(options = {}) {
      let wasUnlocked = this.vault?.isUnlocked() ?? false;
      this.captureGeneration += 1;
      this.dirtyTabs.clear();
      this.lastRequestAt.clear();
      this.inFlight.clear();
      this.fingerprints.clear();
      this.searches.clear();
      clearTimeout(this.expiryTimer);
      this.vault?.lock();
      if (await this.clearSession()) wasUnlocked = true;
      await this.ensureInit().catch(() => void 0);
      if (this.vault?.isUnlocked()) {
        wasUnlocked = true;
        this.vault.lock();
        await this.clearSession();
      }
      await this.updateBadge();
      if (wasUnlocked && options.broadcast !== false) {
        await this.broadcast({ type: "vault.locked" });
      }
    }
    async handleCommand(command) {
      try {
        if (command === "open-viewer") await openExtensionPage("ui/viewer.html");
        if (command === "lock-vault") await this.lockVault();
      } catch {
      }
    }
  };

  // src/background/index.ts
  var coordinator = new Coordinator();
  coordinator.registerListeners();
  void coordinator.ensureInit().catch(() => void 0);
})();
