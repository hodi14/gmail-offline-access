import test from "node:test";
import assert from "node:assert/strict";
import { fitMessagesToBudget } from "../src/capture/limits.ts";
import { truncateUtf8, utf8ByteLength, utf8Encode } from "../src/vault/encoding.ts";
import { message } from "./helpers.ts";

function byteSize(messages: unknown[]): number {
  return messages.reduce<number>((sum, item) => sum + utf8ByteLength(JSON.stringify(item)), 0);
}

test("fitMessagesToBudget keeps messages untouched when under budget and returns clones", () => {
  const input = [message({ text: "short", html: "<p>short</p>" })];
  const result = fitMessagesToBudget(input, 1_000_000);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.messages, input);
  assert.notEqual(result.messages[0], input[0]);
  assert.notEqual(result.messages[0].to, input[0].to);
  assert.notEqual(result.messages[0].attachments, input[0].attachments);
});

test("fitMessagesToBudget drops HTML first, then trims text, then drops newest messages", () => {
  const input = [
    message({ text: "A".repeat(400), html: `<p>${"a".repeat(400)}</p>`, subject: "One" }),
    message({ text: "B".repeat(400), html: `<p>${"b".repeat(400)}</p>`, subject: "Two" }),
  ];
  const fullSize = byteSize(input);

  // Slightly under the full size: only HTML needs to go.
  const afterHtml = fitMessagesToBudget(input, fullSize - 100);
  assert.equal(afterHtml.truncated, true);
  assert.equal(afterHtml.messages.length, 2);
  assert.equal(afterHtml.messages.every((m) => m.html === undefined), true);
  assert.equal(afterHtml.messages.every((m) => m.text?.length === 400), true);

  // Much smaller: text must be shortened while both messages remain if possible.
  const textOnly = byteSize(input.map(({ html: _html, ...rest }) => rest));
  const trimmed = fitMessagesToBudget(input, Math.floor(textOnly * 0.6));
  assert.equal(trimmed.truncated, true);
  assert.equal(trimmed.messages.length, 2);
  assert.ok(byteSize(trimmed.messages) <= Math.floor(textOnly * 0.6));
  assert.equal(trimmed.messages.some((m) => m.truncated), true);
  assert.equal(trimmed.messages.some((m) => /A{50}/.test(m.text ?? "")), true);

  // Very small budget: whole messages are dropped from the newest end.
  const tiny = fitMessagesToBudget(input, 260);
  assert.equal(tiny.truncated, true);
  assert.ok(byteSize(tiny.messages) <= 260);
  assert.ok(tiny.messages.length < 2);
  if (tiny.messages.length > 0) {
    assert.equal(tiny.messages[0].subject, "One");
  }

  // Impossible budget yields no messages rather than throwing.
  const empty = fitMessagesToBudget(input, 1);
  assert.equal(empty.messages.length, 0);
  assert.equal(empty.truncated, true);
});

test("fitMessagesToBudget never exceeds the conversation payload cap for large bodies", () => {
  const input = Array.from({ length: 5 }, (_, i) =>
    message({
      subject: `Message ${i}`,
      text: "T".repeat(1_000_000),
      html: `<p>${"H".repeat(1_000_000)}</p>`,
    }),
  );
  assert.ok(byteSize(input) > 8 * 1024 * 1024);
  const result = fitMessagesToBudget(input, 8 * 1024 * 1024);
  assert.equal(result.truncated, true);
  assert.ok(byteSize(result.messages) <= 8 * 1024 * 1024);
  assert.ok(result.messages.every((m) => m.html === undefined));
  assert.equal(result.messages.length, 5);
  assert.ok(result.messages.every((m) => m.text?.length === 1_000_000));
});

test("truncateUtf8 caps by bytes without splitting surrogate pairs", () => {
  const emoji = "a😀b";
  assert.equal(utf8ByteLength(emoji.slice(0, 3)), 5); // "a😀"
  assert.deepEqual(truncateUtf8("hello", 10), { text: "hello", truncated: false });
  assert.deepEqual(truncateUtf8("hello", 5), { text: "hello", truncated: false });
  assert.deepEqual(truncateUtf8("hello", 4), { text: "hell", truncated: true });
  assert.deepEqual(truncateUtf8(emoji, 5), { text: "a😀", truncated: true });
  assert.deepEqual(truncateUtf8(emoji, 4), { text: "a", truncated: true });
  assert.deepEqual(truncateUtf8(emoji, 2), { text: "a", truncated: true });
  assert.deepEqual(truncateUtf8(emoji, 0), { text: "", truncated: true });
  assert.deepEqual(truncateUtf8("", 0), { text: "", truncated: false });
  for (const limit of [1, 2, 3, 4, 5, 6]) {
    const result = truncateUtf8(emoji, limit);
    assert.ok(utf8ByteLength(result.text) <= limit);
    assert.equal(result.text, new TextDecoder().decode(utf8Encode(result.text)));
  }
});
