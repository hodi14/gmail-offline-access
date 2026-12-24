import test from "node:test";
import assert from "node:assert/strict";
import {
  CryptoError,
  aesDecrypt,
  aesEncrypt,
  createKeyCheck,
  createNewVaultMaterial,
  createRotatedVaultMaterial,
  decodeEnvelope,
  decodeKeyBundle,
  deriveKek,
  encodeKeyBundle,
  encryptBytes,
  generateKdfParams,
  importAesKey,
  isEnvelope,
  keyCheckPlaintext,
  opaqueStorageKey,
  unwrapKeyBundle,
  verifyKeyCheck,
  wrapKeyBundle,
  zeroize,
  type RawKeyBundle,
} from "../src/vault/crypto.ts";
import {
  base64ToBytes,
  bytesToBase64,
  randomBytes,
  utf8ByteLength,
  utf8Decode,
  utf8Encode,
} from "../src/vault/encoding.ts";
import { FAST_KDF_OVERRIDES, TEST_PASSPHRASE } from "./helpers.ts";

test("generateKdfParams uses Argon2id 64 MiB / 3 passes / parallelism 1 and a 16-byte salt", () => {
  const kdf = generateKdfParams();
  assert.equal(kdf.algorithm, "argon2id");
  assert.equal(kdf.memoryKiB, 65536);
  assert.equal(kdf.iterations, 3);
  assert.equal(kdf.parallelism, 1);
  assert.equal(kdf.hashLength, 32);
  assert.equal(base64ToBytes(kdf.salt).length, 16);
  assert.notEqual(generateKdfParams().salt, kdf.salt);
});

test("AES-256-GCM round-trips, binds AAD, rejects tampering, and uses fresh nonces", async () => {
  const rawKey = randomBytes(32);
  const plaintext = utf8Encode("confidential message body");
  const first = await encryptBytes(rawKey, plaintext, "aad-one");
  const second = await encryptBytes(rawKey, plaintext, "aad-one");

  assert.notEqual(first.iv, second.iv);
  assert.notEqual(first.ct, second.ct);
  assert.equal(base64ToBytes(first.iv).length, 12);
  assert.equal(base64ToBytes(first.ct).length, plaintext.length + 16);
  assert.equal(decodeEnvelope(first).iv.length, 12);
  assert.equal(decodeEnvelope(first).ct.length, plaintext.length + 16);

  const key = await importAesKey(rawKey);
  const decrypted = await aesDecrypt(key, first, "aad-one");
  assert.equal(utf8Decode(decrypted), "confidential message body");
  await assert.rejects(() => aesDecrypt(key, first, "aad-two"), CryptoError);
  await assert.rejects(() => aesDecrypt(key, second, "aad-two"), CryptoError);

  const tamperedCtBytes = base64ToBytes(first.ct);
  tamperedCtBytes[0] ^= 0x01;
  await assert.rejects(
    () => aesDecrypt(key, { ...first, ct: bytesToBase64(tamperedCtBytes) }, "aad-one"),
    CryptoError,
  );

  const tamperedIvBytes = base64ToBytes(first.iv);
  tamperedIvBytes[11] ^= 0x80;
  await assert.rejects(
    () => aesDecrypt(key, { ...first, iv: bytesToBase64(tamperedIvBytes) }, "aad-one"),
    CryptoError,
  );

  const wrongKey = await importAesKey(randomBytes(32));
  await assert.rejects(() => aesDecrypt(wrongKey, first, "aad-one"), CryptoError);
});

test("envelope validation rejects malformed structures", () => {
  assert.equal(isEnvelope(null), false);
  assert.equal(isEnvelope({}), false);
  assert.equal(isEnvelope({ v: 2, alg: "AES-256-GCM", iv: "AAAA", ct: "AAAA" }), false);
  assert.equal(isEnvelope({ v: 1, alg: "AES-128-GCM", iv: bytesToBase64(randomBytes(12)), ct: bytesToBase64(randomBytes(32)) }), false);
  assert.equal(isEnvelope({ v: 1, alg: "AES-256-GCM", iv: bytesToBase64(randomBytes(11)), ct: bytesToBase64(randomBytes(32)) }), false);
  assert.equal(isEnvelope({ v: 1, alg: "AES-256-GCM", iv: bytesToBase64(randomBytes(12)), ct: bytesToBase64(randomBytes(15)) }), false);
  assert.equal(isEnvelope({ v: 1, alg: "AES-256-GCM", iv: bytesToBase64(randomBytes(12)), ct: "not base64!" }), false);
  assert.throws(() => decodeEnvelope({}), CryptoError);
});

test("Argon2id KEK derivation is deterministic, salt-bound, and passphrase-bound", async () => {
  const kdf = generateKdfParams(FAST_KDF_OVERRIDES);
  const first = await deriveKek(TEST_PASSPHRASE, kdf);
  const second = await deriveKek(TEST_PASSPHRASE, kdf);
  assert.equal(first.length, 32);
  assert.deepEqual(first, second);

  const otherSalt = await deriveKek(TEST_PASSPHRASE, { ...kdf, salt: generateKdfParams().salt });
  assert.notDeepEqual(first, otherSalt);

  const otherPassphrase = await deriveKek("another passphrase entirely", kdf);
  assert.notDeepEqual(first, otherPassphrase);

  await assert.rejects(() => deriveKek("", kdf), CryptoError);
  await assert.rejects(() => deriveKek(TEST_PASSPHRASE, { ...kdf, memoryKiB: 1024 }), CryptoError);
});

test("key bundle wrap/unwrap and key check fail closed with the wrong passphrase", async () => {
  const kdf = generateKdfParams(FAST_KDF_OVERRIDES);
  const kek = await deriveKek(TEST_PASSPHRASE, kdf);
  const wrongKek = await deriveKek("wrong passphrase", kdf);
  const rawBundle: RawKeyBundle = { dek: randomBytes(32), indexKey: randomBytes(32) };
  const vaultId = "0123456789abcdef0123456789abcdef";

  const wrapped = await wrapKeyBundle(kek, rawBundle, vaultId, 1);
  const unwrapped = await unwrapKeyBundle(kek, wrapped, vaultId, 1);
  assert.deepEqual(unwrapped.dek, rawBundle.dek);
  assert.deepEqual(unwrapped.indexKey, rawBundle.indexKey);

  await assert.rejects(() => unwrapKeyBundle(wrongKek, wrapped, vaultId, 1), CryptoError);
  await assert.rejects(() => unwrapKeyBundle(kek, wrapped, vaultId, 2), CryptoError);
  await assert.rejects(() => unwrapKeyBundle(kek, wrapped, "another-vault-id", 1), CryptoError);
  await assert.rejects(() => unwrapKeyBundle(kek, { ...wrapped, ct: wrapped.ct.slice(0, -4) }, vaultId, 1), CryptoError);

  const check = await createKeyCheck(rawBundle.dek, vaultId, 1);
  assert.equal(await verifyKeyCheck(rawBundle.dek, check, vaultId, 1), true);
  assert.equal(await verifyKeyCheck(rawBundle.dek, check, vaultId, 2), false);
  assert.equal(await verifyKeyCheck(randomBytes(32), check, vaultId, 1), false);
  assert.equal(await verifyKeyCheck(rawBundle.dek, { ...check, v: 9 }, vaultId, 1), false);

  const plaintext = await aesDecrypt(
    await importAesKey(rawBundle.dek),
    check,
    `gmail-offline-access:v1:vault:${vaultId}:keycheck:1`,
  );
  assert.equal(utf8Decode(plaintext), JSON.stringify(keyCheckPlaintext(vaultId, 1)));
});

test("key bundle encoding validates 32-byte keys and base64 form", () => {
  const raw: RawKeyBundle = { dek: randomBytes(32), indexKey: randomBytes(32) };
  const encoded = encodeKeyBundle(raw);
  assert.equal(base64ToBytes(encoded.dek).length, 32);
  const decoded = decodeKeyBundle(encoded);
  assert.deepEqual(decoded.dek, raw.dek);
  assert.deepEqual(decoded.indexKey, raw.indexKey);

  assert.throws(() => decodeKeyBundle({ dek: "AAAA", indexKey: encoded.indexKey }), CryptoError);
  assert.throws(() => decodeKeyBundle({ dek: encoded.dek }), CryptoError);
  assert.throws(() => decodeKeyBundle(null), CryptoError);
  assert.throws(() => encodeKeyBundle({ dek: new Uint8Array(16), indexKey: raw.indexKey }), CryptoError);
});

test("createNewVaultMaterial produces a self-consistent vault under overridden KDF params", async () => {
  const material = await createNewVaultMaterial(TEST_PASSPHRASE, {
    kdfOverrides: FAST_KDF_OVERRIDES,
    now: 1_700_000_000_000,
  });
  assert.equal(material.meta.schemaVersion, 1);
  assert.match(material.meta.vaultId, /^[a-f0-9]{32}$/);
  assert.equal(material.meta.createdAt, 1_700_000_000_000);
  assert.equal(material.meta.keyVersion, 1);
  assert.equal(material.meta.kdf.memoryKiB, 8192);
  assert.equal(material.meta.kdf.iterations, 1);
  assert.equal(material.meta.kdf.parallelism, 1);
  assert.equal(material.meta.kdf.algorithm, "argon2id");
  assert.equal(base64ToBytes(material.meta.kdf.salt).length, 16);
  assert.equal(isEnvelope(material.meta.wrappedKeys), true);
  assert.equal(isEnvelope(material.meta.keyCheck), true);

  const keys = decodeKeyBundle(material.keys);
  assert.equal(keys.dek.length, 32);
  assert.equal(keys.indexKey.length, 32);
  assert.deepEqual(keys.dek, decodeKeyBundle(material.keys).dek);

  const kek = await deriveKek(TEST_PASSPHRASE, material.meta.kdf);
  const unwrapped = await unwrapKeyBundle(kek, material.meta.wrappedKeys, material.meta.vaultId, 1);
  assert.deepEqual(encodeKeyBundle(unwrapped), material.keys);
  assert.equal(await verifyKeyCheck(unwrapped.dek, material.meta.keyCheck, material.meta.vaultId, 1), true);

  const wrongKek = await deriveKek("not the passphrase", material.meta.kdf);
  await assert.rejects(
    () => unwrapKeyBundle(wrongKek, material.meta.wrappedKeys, material.meta.vaultId, 1),
    CryptoError,
  );
});

test("createRotatedVaultMaterial issues a new data key under a fresh salt and passphrase", async () => {
  const material = await createNewVaultMaterial(TEST_PASSPHRASE, { kdfOverrides: FAST_KDF_OVERRIDES });
  const raw = decodeKeyBundle(material.keys);
  const next = await createRotatedVaultMaterial(material.meta, raw, "a brand new passphrase", FAST_KDF_OVERRIDES);
  assert.notEqual(next.meta.kdf.salt, material.meta.kdf.salt);
  assert.equal(next.meta.keyVersion, 2);
  assert.equal(next.meta.vaultId, material.meta.vaultId);
  assert.notEqual(next.keys.dek, material.keys.dek);
  assert.equal(next.keys.indexKey, material.keys.indexKey);
  assert.deepEqual(encodeKeyBundle(raw), material.keys, "input keys are left intact");

  const newKek = await deriveKek("a brand new passphrase", next.meta.kdf);
  const unwrapped = await unwrapKeyBundle(newKek, next.meta.wrappedKeys, next.meta.vaultId, 2);
  assert.deepEqual(encodeKeyBundle(unwrapped), next.keys);
  assert.equal(await verifyKeyCheck(unwrapped.dek, next.meta.keyCheck, next.meta.vaultId, 2), true);
  const oldKek = await deriveKek(TEST_PASSPHRASE, next.meta.kdf);
  await assert.rejects(() => unwrapKeyBundle(oldKek, next.meta.wrappedKeys, next.meta.vaultId, 2));
});

test("opaqueStorageKey is deterministic HMAC output that never reveals the native ID", async () => {
  const indexKey = randomBytes(32);
  const first = await opaqueStorageKey(indexKey, "18abcthreadid");
  const second = await opaqueStorageKey(indexKey, "18abcthreadid");
  const otherNative = await opaqueStorageKey(indexKey, "18abcthreadie");
  const otherKey = await opaqueStorageKey(randomBytes(32), "18abcthreadid");

  assert.equal(first, second);
  assert.notEqual(first, otherNative);
  assert.notEqual(first, otherKey);
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(first.includes("18abcthreadid"), false);
  assert.equal(first.includes("thread"), false);
});

test("zeroize clears every provided buffer", () => {
  const a = new Uint8Array([1, 2, 3]);
  const b = new Uint8Array([4, 5]);
  zeroize(a, b, undefined);
  assert.deepEqual(Array.from(a), [0, 0, 0]);
  assert.deepEqual(Array.from(b), [0, 0]);
});

test("base64/UTF-8 encoding helpers reject invalid base64", () => {
  assert.equal(utf8ByteLength("héllo"), 6);
  assert.throws(() => base64ToBytes("abc"));
  assert.throws(() => base64ToBytes("a==="));
  assert.throws(() => base64ToBytes("!!!!"));
  assert.equal(bytesToBase64(utf8Encode("hello")), "aGVsbG8=");
});
