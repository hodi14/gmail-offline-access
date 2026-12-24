import { argon2id } from "hash-wasm";
import {
  ENVELOPE_VERSION,
  KDF_DEFAULTS,
  SCHEMA_VERSION,
  type KdfDefaults,
} from "../shared/constants.ts";
import type { Envelope, KdfParams, KeyBundle, VaultMeta } from "../shared/types.ts";
import {
  base64ToBytes,
  base64UrlEncode,
  bytesToBase64,
  bytesToHex,
  isPlainObject,
  isValidKdfParams,
  randomBytes,
  utf8ByteLength,
  utf8Decode,
  utf8Encode,
} from "./encoding.ts";

export class CryptoError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "CryptoError";
    this.code = code;
  }
}

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

function assertKey(raw: Uint8Array, label: string): void {
  if (!(raw instanceof Uint8Array) || raw.length !== KEY_BYTES) {
    throw new CryptoError(`invalid-${label}-key`);
  }
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/** Decoded length of a base64 string, or -1 when it is not valid base64. */
function base64Length(value: unknown): number {
  if (typeof value !== "string" || value.length % 4 !== 0) return -1;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return -1;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

export function isEnvelope(value: unknown): value is Envelope {
  if (!isPlainObject(value)) return false;
  if (value.v !== ENVELOPE_VERSION || value.alg !== "AES-256-GCM") return false;
  // Checks lengths without decoding: bodies can be megabytes, and decodeEnvelope
  // decodes them anyway.
  return base64Length(value.iv) === NONCE_BYTES && base64Length(value.ct) >= TAG_BYTES;
}

export function decodeEnvelope(envelope: unknown): { iv: Uint8Array; ct: Uint8Array } {
  if (!isEnvelope(envelope)) throw new CryptoError("bad-envelope");
  return { iv: base64ToBytes(envelope.iv), ct: base64ToBytes(envelope.ct) };
}

export async function importAesKey(raw: Uint8Array): Promise<CryptoKey> {
  assertKey(raw, "aes");
  return crypto.subtle.importKey("raw", toArrayBuffer(raw), { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function aesEncrypt(
  key: CryptoKey,
  plaintext: Uint8Array,
  aad: string,
): Promise<Envelope> {
  const iv = randomBytes(NONCE_BYTES);
  const ct = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(utf8Encode(aad)),
      tagLength: TAG_BYTES * 8,
    },
    key,
    toArrayBuffer(plaintext),
  );
  return {
    v: 1,
    alg: "AES-256-GCM",
    iv: bytesToBase64(iv),
    ct: bytesToBase64(new Uint8Array(ct)),
  };
}

export async function aesDecrypt(
  key: CryptoKey,
  envelope: unknown,
  aad: string,
): Promise<Uint8Array> {
  const { iv, ct } = decodeEnvelope(envelope);
  try {
    const plaintext = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(utf8Encode(aad)),
        tagLength: TAG_BYTES * 8,
      },
      key,
      toArrayBuffer(ct),
    );
    return new Uint8Array(plaintext);
  } catch {
    throw new CryptoError("decrypt-failed");
  }
}

/** Encrypted file bytes, kept binary because base64 would add a third to their size. */
export interface EncryptedFile {
  iv: Uint8Array;
  ct: Uint8Array;
}

export async function encryptFile(key: CryptoKey, bytes: Uint8Array, aad: string): Promise<EncryptedFile> {
  const iv = randomBytes(NONCE_BYTES);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv), additionalData: toArrayBuffer(utf8Encode(aad)), tagLength: TAG_BYTES * 8 },
    key,
    toArrayBuffer(bytes),
  );
  return { iv, ct: new Uint8Array(ct) };
}

export async function decryptFile(key: CryptoKey, file: unknown, aad: string): Promise<Uint8Array> {
  if (!isPlainObject(file) || !(file.iv instanceof Uint8Array) || !(file.ct instanceof Uint8Array)) {
    throw new CryptoError("bad-envelope");
  }
  try {
    const plaintext = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(file.iv),
        additionalData: toArrayBuffer(utf8Encode(aad)),
        tagLength: TAG_BYTES * 8,
      },
      key,
      toArrayBuffer(file.ct),
    );
    return new Uint8Array(plaintext);
  } catch {
    throw new CryptoError("decrypt-failed");
  }
}

export async function encryptBytes(
  rawKey: Uint8Array,
  plaintext: Uint8Array,
  aad: string,
): Promise<Envelope> {
  const key = await importAesKey(rawKey);
  return aesEncrypt(key, plaintext, aad);
}

export async function decryptBytes(
  rawKey: Uint8Array,
  envelope: unknown,
  aad: string,
): Promise<Uint8Array> {
  const key = await importAesKey(rawKey);
  return aesDecrypt(key, envelope, aad);
}

export async function encryptJson(
  rawKey: Uint8Array,
  value: unknown,
  aad: string,
): Promise<Envelope> {
  return encryptBytes(rawKey, utf8Encode(JSON.stringify(value)), aad);
}

export async function decryptJson<T>(
  rawKey: Uint8Array,
  envelope: unknown,
  aad: string,
): Promise<T> {
  const bytes = await decryptBytes(rawKey, envelope, aad);
  try {
    return JSON.parse(utf8Decode(bytes)) as T;
  } catch {
    throw new CryptoError("decrypt-failed");
  }
}

export function generateKdfParams(
  overrides: Partial<Pick<KdfParams, "memoryKiB" | "iterations" | "parallelism">> = {},
): KdfParams {
  const kdf: KdfParams = {
    algorithm: "argon2id",
    memoryKiB: overrides.memoryKiB ?? KDF_DEFAULTS.memoryKiB,
    iterations: overrides.iterations ?? KDF_DEFAULTS.iterations,
    parallelism: overrides.parallelism ?? KDF_DEFAULTS.parallelism,
    hashLength: 32,
    salt: bytesToBase64(randomBytes(KDF_DEFAULTS.saltBytes)),
  };
  if (!isValidKdfParams(kdf)) throw new CryptoError("invalid-kdf-params");
  return kdf;
}

/**
 * Argon2id password stretching. Runs in a trusted extension page (or tests).
 * The resulting 32-byte KEK is used only to wrap/unwrap the random vault keys.
 */
export async function deriveKek(passphrase: string, kdf: KdfParams): Promise<Uint8Array> {
  if (!isValidKdfParams(kdf)) throw new CryptoError("invalid-kdf-params");
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new CryptoError("empty-passphrase");
  }
  const salt = base64ToBytes(kdf.salt);
  const derived = await argon2id({
    password: passphrase,
    salt,
    parallelism: kdf.parallelism,
    iterations: kdf.iterations,
    memorySize: kdf.memoryKiB,
    hashLength: kdf.hashLength,
    outputType: "binary",
  });
  if (!(derived instanceof Uint8Array) || derived.length !== KEY_BYTES) {
    throw new CryptoError("kdf-failed");
  }
  return derived;
}

export interface RawKeyBundle {
  dek: Uint8Array;
  indexKey: Uint8Array;
}

export function generateRawKeyBundle(): RawKeyBundle {
  return { dek: randomBytes(KEY_BYTES), indexKey: randomBytes(KEY_BYTES) };
}

export function encodeKeyBundle(bundle: RawKeyBundle): KeyBundle {
  assertKey(bundle.dek, "dek");
  assertKey(bundle.indexKey, "index");
  return {
    dek: bytesToBase64(bundle.dek),
    indexKey: bytesToBase64(bundle.indexKey),
  };
}

export function decodeKeyBundle(bundle: unknown): RawKeyBundle {
  if (!isPlainObject(bundle) || typeof bundle.dek !== "string" || typeof bundle.indexKey !== "string") {
    throw new CryptoError("invalid-key-bundle");
  }
  let dek: Uint8Array;
  let indexKey: Uint8Array;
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

const AAD_PREFIX = "gmail-offline-access:v1";

export function keyWrapAad(vaultId: string, keyVersion: number): string {
  return `${AAD_PREFIX}:vault:${vaultId}:keys:${keyVersion}`;
}

export function keyCheckAad(vaultId: string, keyVersion: number): string {
  return `${AAD_PREFIX}:vault:${vaultId}:keycheck:${keyVersion}`;
}

export function headerAad(vaultId: string, opaqueKey: string): string {
  return `${AAD_PREFIX}:vault:${vaultId}:conv:${opaqueKey}:header`;
}

export function bodyAad(vaultId: string, opaqueKey: string): string {
  return `${AAD_PREFIX}:vault:${vaultId}:conv:${opaqueKey}:body`;
}

export function fileAad(vaultId: string, opaqueKey: string, fileId: string): string {
  return `${AAD_PREFIX}:vault:${vaultId}:conv:${opaqueKey}:file:${fileId}`;
}

export function stateAad(vaultId: string): string {
  return `${AAD_PREFIX}:vault:${vaultId}:state`;
}

export function keyCheckPlaintext(vaultId: string, keyVersion: number): string {
  return `gmail-offline-access:vault-check:v1:${vaultId}:${keyVersion}`;
}

export async function wrapKeyBundle(
  kek: Uint8Array,
  bundle: RawKeyBundle,
  vaultId: string,
  keyVersion: number,
): Promise<Envelope> {
  assertKey(kek, "kek");
  return encryptJson(kek, encodeKeyBundle(bundle), keyWrapAad(vaultId, keyVersion));
}

export async function unwrapKeyBundle(
  kek: Uint8Array,
  envelope: unknown,
  vaultId: string,
  keyVersion: number,
): Promise<RawKeyBundle> {
  const encoded = await decryptJson<unknown>(kek, envelope, keyWrapAad(vaultId, keyVersion));
  return decodeKeyBundle(encoded);
}

export async function createKeyCheck(
  dekRaw: Uint8Array,
  vaultId: string,
  keyVersion: number,
): Promise<Envelope> {
  return encryptJson(dekRaw, keyCheckPlaintext(vaultId, keyVersion), keyCheckAad(vaultId, keyVersion));
}

export async function verifyKeyCheck(
  dekRaw: Uint8Array,
  envelope: unknown,
  vaultId: string,
  keyVersion: number,
): Promise<boolean> {
  try {
    const value = await decryptJson<unknown>(dekRaw, envelope, keyCheckAad(vaultId, keyVersion));
    return value === keyCheckPlaintext(vaultId, keyVersion);
  } catch {
    return false;
  }
}

export async function opaqueStorageKey(indexKey: Uint8Array, nativeId: string): Promise<string> {
  assertKey(indexKey, "index");
  const key = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(indexKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    toArrayBuffer(utf8Encode(`${AAD_PREFIX}:conv-key:${nativeId}`)),
  );
  return base64UrlEncode(new Uint8Array(mac));
}

export interface NewVaultMaterial {
  meta: VaultMeta;
  keys: KeyBundle;
}

export async function createNewVaultMaterial(
  passphrase: string,
  options: {
    kdfOverrides?: Partial<Pick<KdfParams, "memoryKiB" | "iterations" | "parallelism">>;
    now?: number;
  } = {},
): Promise<NewVaultMaterial> {
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new CryptoError("empty-passphrase");
  }
  const vaultId = bytesToHex(randomBytes(16));
  const keyVersion = 1;
  const kdf = generateKdfParams(options.kdfOverrides);
  const kek = await deriveKek(passphrase, kdf);
  try {
    const rawBundle = generateRawKeyBundle();
    const wrappedKeys = await wrapKeyBundle(kek, rawBundle, vaultId, keyVersion);
    const keyCheck = await createKeyCheck(rawBundle.dek, vaultId, keyVersion);
    const meta: VaultMeta = {
      schemaVersion: SCHEMA_VERSION,
      vaultId,
      createdAt: options.now ?? Date.now(),
      keyVersion,
      kdf,
      wrappedKeys,
      keyCheck,
    };
    return { meta, keys: encodeKeyBundle(rawBundle) };
  } finally {
    kek.fill(0);
  }
}

/**
 * Build metadata for a passphrase change. A fresh data key is generated, so an
 * old copy of the profile plus the old passphrase cannot read later data. The
 * index key only names records and stays the same, keeping storage keys stable.
 */
export async function createRotatedVaultMaterial(
  current: VaultMeta,
  bundle: RawKeyBundle,
  newPassphrase: string,
  kdfOverrides?: Partial<Pick<KdfParams, "memoryKiB" | "iterations" | "parallelism">>,
): Promise<NewVaultMaterial> {
  const keyVersion = current.keyVersion + 1;
  const kdf = generateKdfParams(kdfOverrides);
  const kek = await deriveKek(newPassphrase, kdf);
  const next: RawKeyBundle = { dek: randomBytes(KEY_BYTES), indexKey: bundle.indexKey.slice() };
  try {
    const wrappedKeys = await wrapKeyBundle(kek, next, current.vaultId, keyVersion);
    const keyCheck = await createKeyCheck(next.dek, current.vaultId, keyVersion);
    return {
      meta: { ...current, keyVersion, kdf, wrappedKeys, keyCheck },
      keys: encodeKeyBundle(next),
    };
  } finally {
    zeroize(kek, next.dek, next.indexKey);
  }
}

export function zeroize(...arrays: Array<Uint8Array | undefined>): void {
  for (const arr of arrays) {
    if (arr) arr.fill(0);
  }
}

export function defaultKdfDefaults(): KdfDefaults {
  return { ...KDF_DEFAULTS };
}

export function kdfByteSize(kdf: KdfParams): number {
  return utf8ByteLength(JSON.stringify(kdf));
}
