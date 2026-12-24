import { GMAIL_URL_PREFIX } from "./protocol.ts";

/** Address of a conversation in Gmail, or null when Gmail never showed a usable ID. */
export function gmailThreadUrl(
  conversation: { nativeId: string; fallbackId: boolean },
  email: string | null,
): string | null {
  if (conversation.fallbackId || !/^[A-Za-z0-9]{10,100}$/.test(conversation.nativeId)) return null;
  const account = email ? `?authuser=${encodeURIComponent(email)}` : "";
  return `${GMAIL_URL_PREFIX}mail/${account}#all/${conversation.nativeId}`;
}
