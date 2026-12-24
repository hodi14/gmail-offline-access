import type { KdfParams, KeyBundle, VaultMeta } from "../shared/types.ts";
import {
  createNewVaultMaterial,
  createRotatedVaultMaterial,
  deriveKek,
  encodeKeyBundle,
  unwrapKeyBundle,
  zeroize,
} from "../vault/crypto.ts";
import { MAX_PASSPHRASE_LENGTH, MIN_PASSPHRASE_LENGTH } from "../shared/constants.ts";
import { sendUi, type UiResult } from "./client.ts";

/** Bases of the most guessed passwords, compared after removing digits and symbols. */
const COMMON_WORDS = new Set([
  "password", "passphrase", "passwort", "qwerty", "qwertyuiop", "qwertyuiopasdfghjklzxcvbnm",
  "asdfghjkl", "zxcvbnm", "azerty", "azertyuiop", "abcdefgh", "abcdefghijkl",
  "abcdefghijklmnopqrstuvwxyz", "iloveyou", "letmein", "welcome", "admin", "administrator",
  "changeme", "gmail", "google", "gmailpassword", "mypassword", "sunshine", "princess",
  "football", "baseball", "dragon", "monkey", "superman", "trustno", "secret", "default",
]);

function isEasilyGuessed(passphrase: string): boolean {
  const lower = passphrase.toLowerCase();
  if (new Set(lower).size < 6) return true;
  // One short piece repeated, such as "hunter2hunter2".
  if (/^(.{1,8})\1+$/.test(lower)) return true;
  const word = lower.replace(/[^\p{L}]/gu, "");
  // Mostly digits and symbols around a short word still needs real length.
  if (word.length === 0) return passphrase.length < 20;
  // "P@ssw0rd123!" is "password" with decoration.
  const core = lower.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
  const plain = core.replace(/@/g, "a").replace(/0/g, "o").replace(/[1!]/g, "i").replace(/3/g, "e").replace(/[$5]/g, "s");
  return COMMON_WORDS.has(word) || COMMON_WORDS.has(plain.replace(/[^\p{L}]/gu, ""));
}

export function passphraseProblem(passphrase: string): string | null {
  if (passphrase.length === 0) return "Enter a passphrase.";
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    return `Use at least ${MIN_PASSPHRASE_LENGTH} characters.`;
  }
  if (passphrase.length > MAX_PASSPHRASE_LENGTH) {
    return `Use at most ${MAX_PASSPHRASE_LENGTH} characters.`;
  }
  if (isEasilyGuessed(passphrase)) {
    return "This passphrase is easy to guess. Try four or more unrelated words.";
  }
  return null;
}

export interface CreateVaultOptions {
  kdfOverrides?: Partial<Pick<KdfParams, "memoryKiB" | "iterations" | "parallelism">>;
}

/**
 * Derive the KEK and generate a brand-new key bundle in this trusted page,
 * then hand the wrapped material to the background coordinator. The passphrase
 * and KEK never leave this page.
 */
export async function createVault(
  passphrase: string,
  options: CreateVaultOptions = {},
): Promise<UiResult> {
  const problem = passphraseProblem(passphrase);
  if (problem) return { ok: false, error: "weak-passphrase" };
  try {
    const material = await createNewVaultMaterial(passphrase, {
      kdfOverrides: options.kdfOverrides,
    });
    return sendUi({ type: "ui.initVault", meta: material.meta, keys: material.keys });
  } catch {
    return { ok: false, error: "init-failed" };
  }
}

/** Derive the KEK from the passphrase and unwrap the vault keys locally. */
export async function unwrapVaultKeys(passphrase: string, meta: VaultMeta): Promise<KeyBundle> {
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new Error("empty-passphrase");
  }
  let kek: Uint8Array | null = null;
  let raw: { dek: Uint8Array; indexKey: Uint8Array } | null = null;
  try {
    kek = await deriveKek(passphrase, meta.kdf);
    raw = await unwrapKeyBundle(kek, meta.wrappedKeys, meta.vaultId, meta.keyVersion);
    return encodeKeyBundle(raw);
  } finally {
    zeroize(kek ?? undefined, raw?.dek, raw?.indexKey);
  }
}

export async function unlockVault(passphrase: string, meta: VaultMeta): Promise<UiResult> {
  try {
    const keys = await unwrapVaultKeys(passphrase, meta);
    return sendUi({ type: "ui.unlockVault", keys });
  } catch {
    // Generic failure for wrong passphrases and malformed wrapped material.
    return { ok: false, error: "unlock-failed" };
  }
}

/** Change the passphrase and move the vault to a new data key. */
export async function rewrapVault(
  meta: VaultMeta,
  currentPassphrase: string,
  newPassphrase: string,
): Promise<UiResult> {
  const problem = passphraseProblem(newPassphrase);
  if (problem) return { ok: false, error: "weak-passphrase" };
  let kek: Uint8Array | null = null;
  let raw: { dek: Uint8Array; indexKey: Uint8Array } | null = null;
  try {
    kek = await deriveKek(currentPassphrase, meta.kdf);
    raw = await unwrapKeyBundle(kek, meta.wrappedKeys, meta.vaultId, meta.keyVersion);
  } catch {
    zeroize(kek ?? undefined, raw?.dek, raw?.indexKey);
    return { ok: false, error: "unlock-failed" };
  }
  try {
    const next = await createRotatedVaultMaterial(meta, raw, newPassphrase);
    return await sendUi({ type: "ui.rewrapVault", meta: next.meta, keys: next.keys });
  } catch {
    return { ok: false, error: "internal-error" };
  } finally {
    zeroize(kek ?? undefined, raw?.dek, raw?.indexKey);
  }
}

export function readPassphraseInputs(
  win: Window,
  inputId: string,
  confirmId?: string,
): { passphrase: string } | { error: string } {
  const input = win.document.getElementById(inputId) as HTMLInputElement | null;
  const passphrase = input?.value ?? "";
  const problem = passphraseProblem(passphrase);
  if (problem) return { error: problem };
  if (confirmId) {
    const confirm = win.document.getElementById(confirmId) as HTMLInputElement | null;
    if ((confirm?.value ?? "") !== passphrase) return { error: "Passphrases do not match." };
  }
  return { passphrase };
}
