import type { CaptureSnapshot, ThreadSnapshot } from "./types.ts";

/** Fast 64-bit change detector. Not cryptographic; never used for identity. */
function hashString(value: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b);
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
  return hex(h1) + hex(h2);
}

/**
 * Drop fields that differ between two captures of the same page: capture
 * bookkeeping, and dates that are only the capture time as a placeholder.
 */
function stable(this: unknown, key: string, value: unknown): unknown {
  if (key === "capturedAt" || key === "selectorHealth") return undefined;
  if (
    (key === "latestDate" || key === "date") &&
    (this as { dateSource?: unknown }).dateSource === "capture"
  ) {
    return undefined;
  }
  return value;
}

export function snapshotFingerprint(snapshot: CaptureSnapshot): string {
  return hashString(JSON.stringify(snapshot, stable));
}

export function threadFingerprint(thread: ThreadSnapshot): string {
  return hashString(JSON.stringify(thread, stable));
}
