import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_AUTOLOCK_MINUTES,
  DEFAULT_BYTE_BUDGET,
  DEFAULT_N,
  MAX_BYTE_BUDGET,
  MAX_N,
  MIN_BYTE_BUDGET,
  MIN_N,
} from "../src/shared/constants.ts";
import {
  ValidationError,
  defaultSettings,
  mergeSettings,
  validateKeyBundle,
  validateSettings,
  validateSnapshot,
  validateVaultMeta,
} from "../src/shared/validate.ts";
import {
  isCaptureRequest,
  isContentMessage,
  isUiMessage,
} from "../src/shared/protocol.ts";
import { generateKdfParams } from "../src/vault/crypto.ts";
import { bytesToBase64, isValidKdfParams, randomBytes } from "../src/vault/encoding.ts";
import { makeMaterial, message, row, snapshot, thread } from "./helpers.ts";

test("defaultSettings matches documented defaults", () => {
  assert.deepEqual(defaultSettings(), {
    nLimit: DEFAULT_N,
    byteBudget: DEFAULT_BYTE_BUDGET,
    autoLockMinutes: DEFAULT_AUTOLOCK_MINUTES,
    captureEnabled: true,
    fileLimitMiB: 10,
    remindUnlock: true,
  });
  assert.equal(DEFAULT_N, 200);
  assert.equal(MIN_N, 1);
  assert.equal(MAX_N, 2000);
  assert.equal(DEFAULT_BYTE_BUDGET, 250 * 1024 * 1024);
  assert.equal(MIN_BYTE_BUDGET, 50 * 1024 * 1024);
  assert.equal(MAX_BYTE_BUDGET, 5 * 1024 * 1024 * 1024);
  assert.equal(DEFAULT_AUTOLOCK_MINUTES, 15);
});

test("validateSettings accepts boundaries and rejects out-of-range/invalid values", () => {
  const low = validateSettings({ nLimit: 1, byteBudget: MIN_BYTE_BUDGET, autoLockMinutes: 1, captureEnabled: false });
  assert.deepEqual(low, { ...defaultSettings(), nLimit: 1, byteBudget: MIN_BYTE_BUDGET, autoLockMinutes: 1, captureEnabled: false });
  const high = validateSettings({ nLimit: 2000, byteBudget: MAX_BYTE_BUDGET, autoLockMinutes: 240, captureEnabled: true });
  assert.equal(high.nLimit, 2000);

  const invalid: unknown[] = [
    null,
    {},
    { ...defaultSettings(), nLimit: 0 },
    { ...defaultSettings(), nLimit: 2001 },
    { ...defaultSettings(), nLimit: 1.5 },
    { ...defaultSettings(), nLimit: "200" },
    { ...defaultSettings(), byteBudget: MIN_BYTE_BUDGET - 1 },
    { ...defaultSettings(), byteBudget: MAX_BYTE_BUDGET + 1 },
    { ...defaultSettings(), byteBudget: Number.NaN },
    { ...defaultSettings(), autoLockMinutes: 0 },
    { ...defaultSettings(), autoLockMinutes: 241 },
    { ...defaultSettings(), captureEnabled: "yes" },
  ];
  for (const value of invalid) {
    assert.throws(() => validateSettings(value), ValidationError);
  }
});

test("mergeSettings applies only known keys", () => {
  const current = defaultSettings();
  const next = mergeSettings(current, { nLimit: 50, captureEnabled: false });
  assert.equal(next.nLimit, 50);
  assert.equal(next.captureEnabled, false);
  assert.equal(next.byteBudget, current.byteBudget);
  assert.throws(() => mergeSettings(current, { nLimit: 0 }), ValidationError);
  assert.throws(() => mergeSettings(current, { evil: true }), ValidationError);
  assert.throws(() => mergeSettings(current, null), ValidationError);
});

test("isValidKdfParams enforces Argon2id bounds and a 16-byte salt", () => {
  const kdf = generateKdfParams();
  assert.equal(isValidKdfParams(kdf), true);
  assert.equal(isValidKdfParams({ ...kdf, algorithm: "scrypt" }), false);
  assert.equal(isValidKdfParams({ ...kdf, memoryKiB: 1024 }), false);
  assert.equal(isValidKdfParams({ ...kdf, memoryKiB: 1024 * 1024 }), false);
  assert.equal(isValidKdfParams({ ...kdf, iterations: 0 }), false);
  assert.equal(isValidKdfParams({ ...kdf, iterations: 21 }), false);
  assert.equal(isValidKdfParams({ ...kdf, parallelism: 0 }), false);
  assert.equal(isValidKdfParams({ ...kdf, parallelism: 5 }), false);
  assert.equal(isValidKdfParams({ ...kdf, hashLength: 16 }), false);
  assert.equal(isValidKdfParams({ ...kdf, salt: bytesToBase64(randomBytes(15)) }), false);
  assert.equal(isValidKdfParams({ ...kdf, salt: bytesToBase64(randomBytes(32)) }), false);
  assert.equal(isValidKdfParams({ ...kdf, salt: "not-base64!" }), false);
  assert.equal(isValidKdfParams(null), false);
});

test("validateVaultMeta accepts generated material and rejects tampered metadata", async () => {
  const material = await makeMaterial();
  const meta = validateVaultMeta(material.meta);
  assert.equal(meta.vaultId, material.meta.vaultId);
  assert.notEqual(meta, material.meta);

  assert.throws(() => validateVaultMeta({ ...material.meta, schemaVersion: 2 }), ValidationError);
  assert.throws(() => validateVaultMeta({ ...material.meta, vaultId: "short" }), ValidationError);
  assert.throws(() => validateVaultMeta({ ...material.meta, createdAt: "yesterday" }), ValidationError);
  assert.throws(() => validateVaultMeta({ ...material.meta, keyVersion: 0 }), ValidationError);
  assert.throws(() => validateVaultMeta({ ...material.meta, kdf: { ...material.meta.kdf, memoryKiB: 1 } }), ValidationError);
  assert.throws(() => validateVaultMeta({ ...material.meta, wrappedKeys: { v: 1 } }), ValidationError);
  assert.throws(() => validateVaultMeta({ ...material.meta, keyCheck: null }), ValidationError);
  assert.throws(() => validateVaultMeta(null), ValidationError);

  validateKeyBundle(material.keys);
  assert.throws(() => validateKeyBundle({ dek: material.keys.dek, indexKey: "AAAA" }), ValidationError);
  assert.throws(() => validateKeyBundle(null), ValidationError);
});

test("validateSnapshot accepts a valid snapshot and normalizes dates", async () => {
  const now = Date.parse("2026-12-23T12:00:00.000Z");
  const raw = snapshot(
    [row({ latestDate: "2026-12-20T10:00:00Z" })],
    thread({ latestDate: "2026-12-21T11:00:00Z" }),
    { capturedAt: now, accountHint: "alice@example.com" },
  );
  const parsed = validateSnapshot(raw, now);
  assert.equal(parsed.listRows[0].latestDate, "2026-12-20T10:00:00.000Z");
  assert.equal(parsed.openThread?.latestDate, "2026-12-21T11:00:00.000Z");
  assert.equal(parsed.accountHint, "alice@example.com");
  assert.equal(parsed.openThread?.messages.length, 1);
});

test("validateSnapshot rejects stale, oversized, malformed, and unknown data", () => {
  const now = Date.parse("2026-12-23T12:00:00.000Z");
  const base = () => snapshot([row()], null, { capturedAt: now });

  assert.throws(() => validateSnapshot(null, now), ValidationError);
  assert.throws(() => validateSnapshot({ ...base(), adapterVersion: 99 }, now), ValidationError);
  assert.throws(() => validateSnapshot({ ...base(), capturedAt: now - 11 * 60 * 1000 }, now), ValidationError);
  assert.throws(() => validateSnapshot({ ...base(), capturedAt: now + 11 * 60 * 1000 }, now), ValidationError);
  assert.throws(() => validateSnapshot({ ...base(), listRows: "none" }, now), ValidationError);
  assert.throws(
    () => validateSnapshot({ ...base(), listRows: Array.from({ length: 1001 }, (_, i) => row({ nativeId: `id-${i}` })) }, now),
    ValidationError,
  );
  assert.throws(() => validateSnapshot({ ...base(), listRows: [{ ...row(), nativeId: "" }] }, now), ValidationError);
  assert.throws(() => validateSnapshot({ ...base(), listRows: [{ ...row(), subject: "x".repeat(1001) }] }, now), ValidationError);
  assert.throws(() => validateSnapshot({ ...base(), listRows: [{ ...row(), snippet: "x".repeat(2001) }] }, now), ValidationError);
  assert.throws(() => validateSnapshot({ ...base(), listRows: [{ ...row(), latestDate: "not-a-date" }] }, now), ValidationError);
  assert.throws(() => validateSnapshot({ ...base(), listRows: [{ ...row(), dateSource: "guess" }] }, now), ValidationError);
  assert.throws(() => validateSnapshot({ ...base(), listRows: [{ ...row(), labels: Array.from({ length: 51 }, () => "L") }] }, now), ValidationError);
  assert.throws(() => validateSnapshot({ ...base(), openThread: { ...thread(), messages: "no" } }, now), ValidationError);
  assert.throws(
    () => validateSnapshot({ ...base(), openThread: thread({ messages: Array.from({ length: 501 }, () => message()) }) }, now),
    ValidationError,
  );
  assert.throws(
    () => validateSnapshot({ ...base(), openThread: thread({ messages: [message({ text: "x".repeat(2 * 1024 * 1024 + 1) })] }) }, now),
    ValidationError,
  );
  assert.throws(
    () => validateSnapshot({ ...base(), openThread: thread({ messages: [message({ html: "x".repeat(2 * 1024 * 1024 + 1) })] }) }, now),
    ValidationError,
  );
  const hugeMessages = Array.from({ length: 5 }, () =>
    message({ text: "x".repeat(1_800_000), html: undefined }),
  );
  assert.throws(() => validateSnapshot({ ...base(), openThread: thread({ messages: hugeMessages }) }, now), ValidationError);
});

test("protocol guards accept only known messages and bounded capture requests", () => {
  assert.equal(isUiMessage({ type: "ui.status" }), true);
  assert.equal(isUiMessage({ type: "ui.listConversations" }), true);
  assert.equal(isUiMessage({ type: "ui.unknown" }), false);
  assert.equal(isUiMessage(null), false);
  assert.equal(isUiMessage("ui.status"), false);

  assert.equal(isContentMessage({ type: "gmail.hello", at: 123 }), true);
  assert.equal(isContentMessage({ type: "gmail.activity", kind: "mutations", at: 123 }), true);
  assert.equal(isContentMessage({ type: "gmail.activity", kind: "evil", at: 123 }), false);
  assert.equal(isContentMessage({ type: "gmail.activity", kind: "focus", at: Number.NaN }), false);
  assert.equal(isContentMessage({ type: "ui.status", at: 123 }), false);
  assert.equal(isContentMessage({ type: "gmail.hello" }), false);

  assert.equal(isCaptureRequest({ type: "capture.request", generation: 1, requestId: "abc" }), true);
  assert.equal(isCaptureRequest({ type: "capture.request", generation: 1.5, requestId: "abc" }), false);
  assert.equal(isCaptureRequest({ type: "capture.request", generation: 1, requestId: "" }), false);
  assert.equal(isCaptureRequest({ type: "capture.request", generation: 1, requestId: "x".repeat(101) }), false);
  assert.equal(isCaptureRequest({ type: "ui.status" }), false);
});
