/**
 * Make a file name safe to show and to save: no folders, control characters, or
 * direction marks that can disguise an extension ("exe.pdf" for "fdp.exe").
 */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = base
    .replace(/[\p{Cc}\p{Cf}<>:"|?*]/gu, "")
    .replace(/^[\s.]+|[\s.]+$/g, "");
  return Array.from(clean).slice(-200).join("") || "file";
}
