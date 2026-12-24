import {
  KDF_MAX_ITERATIONS,
  KDF_MAX_MEMORY_KIB,
  KDF_MAX_PARALLELISM,
  KDF_MIN_ITERATIONS,
  KDF_MIN_MEMORY_KIB,
} from "../shared/constants.ts";

/** Base64 helpers that work in extension pages, workers, and Node. */

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) {
    throw new Error("invalid-base64");
  }
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function utf8Encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function utf8Decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

/** Truncate a string to at most maxBytes UTF-8 bytes without splitting code points. */
export function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (maxBytes <= 0) return { text: "", truncated: text.length > 0 };
  // A UTF-16 code unit never needs more than three UTF-8 bytes.
  if (text.length * 3 <= maxBytes) return { text, truncated: false };
  const { read } = new TextEncoder().encodeInto(text, new Uint8Array(maxBytes));
  return read >= text.length ? { text, truncated: false } : { text: text.slice(0, read), truncated: true };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isValidKdfParams(value: unknown): value is import("../shared/types.ts").KdfParams {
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
