/** Gmail accounts, identified by the address Gmail shows for the signed-in user. */

/** Lowercased address in an account label such as "Google Account: Alice (alice@example.com)". */
export function accountEmail(label: string | undefined): string | null {
  const found = label?.match(/[^\s@()<>,;:"]+@[^\s@()<>,;:"]+/g);
  return found ? found[found.length - 1].toLowerCase() : null;
}

/** Display name in an account label, or "" when the label is only an address. */
export function accountName(label: string | undefined): string {
  return /[:：]\s*([^:：]+?)\s*\([^()]*@[^()]*\)\s*$/.exec(label ?? "")?.[1] ?? "";
}

/** Records without a known account may belong to any account. */
export function mayShareAccount(a: string | null, b: string | null): boolean {
  return a === null || b === null || a === b;
}

/** Gmail shows the same account with and without a name; keep the fuller label. */
export function mergeAccountLabel(existing: string | undefined, incoming: string | undefined): string | undefined {
  if (!existing || !incoming) return incoming ?? existing;
  if (accountEmail(incoming) === null) return existing;
  const same = accountEmail(existing) === accountEmail(incoming);
  return same && !accountName(incoming) ? existing : incoming;
}
