import type { MessageRecord } from "../shared/types.ts";
import { truncateUtf8, utf8ByteLength } from "../vault/encoding.ts";

function byteSize(messages: MessageRecord[]): number {
  let total = 0;
  for (const message of messages) total += utf8ByteLength(JSON.stringify(message));
  return total;
}

/**
 * Fit normalized messages into the conversation payload cap. HTML is dropped
 * first, then text is shortened from the newest messages backward, then whole
 * newest messages are dropped as a last resort. Always marks truncation.
 */
export function fitMessagesToBudget(
  input: MessageRecord[],
  maxBytes: number,
): { messages: MessageRecord[]; truncated: boolean } {
  const messages = input.map(cloneMessage);
  let total = byteSize(messages);
  if (total <= maxBytes) return { messages, truncated: false };
  let truncated = true;

  // Phase 1: when a message has plain text, the HTML alternative goes first.
  for (const message of messages) {
    if (message.html !== undefined && message.text !== undefined) {
      delete message.html;
      message.truncated = true;
    }
  }
  total = byteSize(messages);

  // Phase 2: trim remaining text/html from the newest messages backward.
  let progressed = true;
  while (total > maxBytes && progressed) {
    progressed = false;
    for (let i = messages.length - 1; i >= 0 && total > maxBytes; i--) {
      const message = messages[i];
      const field = message.text !== undefined ? "text" : message.html !== undefined ? "html" : null;
      if (!field) continue;
      const value = message[field] as string;
      if (value.length === 0) continue;
      const overshoot = total - maxBytes;
      const currentBytes = utf8ByteLength(value);
      // Leave a small margin so JSON escaping cannot leave the payload over budget.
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

  // Phase 3: as a last resort drop whole messages, newest first.
  while (total > maxBytes && messages.length > 0) {
    messages.pop();
    truncated = true;
    total = byteSize(messages);
  }

  return { messages, truncated };
}

function cloneMessage(message: MessageRecord): MessageRecord {
  return {
    ...message,
    to: [...message.to],
    cc: [...message.cc],
    bcc: [...message.bcc],
    attachments: message.attachments.map((attachment) => ({ ...attachment })),
  };
}
