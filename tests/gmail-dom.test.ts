import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  ADAPTER_VERSION,
  MAX_SNAPSHOT_LIST_ROWS,
  MAX_SNAPSHOT_MESSAGES,
  MAX_SNIPPET_CHARS,
  MAX_SUBJECT_CHARS,
} from "../src/shared/constants.ts";
import { extractGmailSnapshot, fallbackIdentity } from "../src/capture/gmail-dom.ts";
import { parseGmailDate } from "../src/capture/dates.ts";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");

function docFor(html: string, url = "https://mail.google.com/mail/u/0/#inbox"): Document {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url });
  return dom.window.document;
}

test("list extraction captures row fields, labels, flags, dates, fallback identities, and health", () => {
  const doc = docFor(`
    <a aria-label="Google Account: Alice Example (alice@example.com)">Account</a>
    <div role="main">
      <table><tbody>
        <tr class="zA zE" data-legacy-thread-id="18abcthread001">
          <td class="yX"><span email="alice@example.com" name="Alice">Alice</span></td>
          <td><span class="bog">Quarterly report</span><span class="y2">Please review the numbers</span></td>
          <td class="xW"><span title="Tue, Dec 22, 2026, 9:15 AM">Dec 22</span></td>
          <td><span class="at" data-label="INBOX">Inbox</span><span class="at" data-label="IMPORTANT">Important</span></td>
          <td><span class="T-KT" aria-label="Starred"></span></td>
        </tr>
        <tr class="zA" data-thread-id="thread-visible-2">
          <td class="yW"><span email="bob@example.com" name="Bob">Bob</span><span email="carol@example.com"></span></td>
          <td><span class="bog">Lunch plans</span><span class="y2">How about noon?</span></td>
          <td><span class="xW">11:30 AM</span></td>
        </tr>
        <tr class="zA">
          <td class="yX"><span email="dave@example.com" name="Dave">Dave</span></td>
          <td><span class="bog">Fallback subject</span><span class="y2">No thread id here</span></td>
          <td><time datetime="2026-12-22T08:00:00.000Z">Dec 22</time></td>
        </tr>
      </tbody></table>
    </div>
  `);

  const snapshot = extractGmailSnapshot(doc, NOW);
  assert.equal(snapshot.adapterVersion, ADAPTER_VERSION);
  assert.equal(snapshot.capturedAt, NOW);
  assert.equal(snapshot.accountHint, "Google Account: Alice Example (alice@example.com)");
  assert.equal(snapshot.openThread, null);
  assert.equal(snapshot.listRows.length, 3);

  const [first, second, third] = snapshot.listRows;
  assert.equal(first.nativeId, "18abcthread001");
  assert.equal(first.fallbackId, false);
  assert.equal(first.subject, "Quarterly report");
  assert.deepEqual(first.participants, ["Alice <alice@example.com>"]);
  assert.equal(first.snippet, "Please review the numbers");
  assert.deepEqual(first.labels, ["INBOX", "IMPORTANT"]);
  assert.equal(first.unread, true);
  assert.equal(first.starred, true);
  assert.equal(first.dateSource, "title");
  assert.equal(first.latestDate, new Date(2026, 11, 22, 9, 15, 0, 0).toISOString());

  assert.equal(second.nativeId, "thread-visible-2");
  assert.equal(second.fallbackId, false);
  assert.deepEqual(second.participants, ["Bob <bob@example.com>", "carol@example.com"]);
  assert.equal(second.unread, false);
  assert.equal(second.starred, false);
  assert.equal(second.dateSource, "visible");
  assert.equal(Number.isFinite(Date.parse(second.latestDate)), true);
  assert.deepEqual(second.labels, []);

  assert.equal(third.nativeId, fallbackIdentity("Fallback subject", ["Dave <dave@example.com>"]));
  assert.match(third.nativeId, /^fb:[a-f0-9]{16}$/);
  assert.equal(third.fallbackId, true);
  assert.equal(third.dateSource, "datetime");
  assert.equal(third.latestDate, "2026-12-22T08:00:00.000Z");

  assert.equal(snapshot.selectorHealth.adapterVersion, ADAPTER_VERSION);
  assert.equal(snapshot.selectorHealth.listRowsMatched, 3);
  assert.equal(snapshot.selectorHealth.listRowsFallbackIdentity, 1);
  assert.equal(snapshot.selectorHealth.threadsMatched, 0);
  assert.equal(snapshot.selectorHealth.messagesMatched, 0);
  assert.equal(snapshot.selectorHealth.messageBodiesMatched, 0);
  assert.ok(snapshot.selectorHealth.locatorFamilies.includes("list-row:tr-thread-id"));
  assert.ok(snapshot.selectorHealth.locatorFamilies.includes("list-row:tr.zA"));
});

test("list extraction falls back to role=listitem containers when no table rows exist", () => {
  const doc = docFor(`
    <div role="main">
      <div role="list">
        <div role="listitem" data-legacy-thread-id="list-item-thread-1">
          <span class="bog">From listitem</span>
          <span class="y2">Preview</span>
        </div>
      </div>
    </div>
  `);
  const snapshot = extractGmailSnapshot(doc, NOW);
  assert.equal(snapshot.listRows.length, 1);
  assert.equal(snapshot.listRows[0].nativeId, "list-item-thread-1");
  assert.equal(snapshot.listRows[0].subject, "From listitem");
  assert.equal(snapshot.listRows[0].dateSource, "capture");
  assert.ok(snapshot.selectorHealth.locatorFamilies.includes("list-row:listitem-thread-id"));
});

test("open-thread extraction captures message headers, text, sanitized HTML, attachments, and dates", () => {
  const doc = docFor(
    `
    <div role="main">
      <h2 class="hP">Quarterly report</h2>
      <div class="adn" data-message-id="msg-1">
        <span class="gD" name="Alice" email="alice@example.com">Alice</span>
        <span class="g2">to Bob &lt;bob@example.com&gt;, carol@example.com</span>
        <span class="g3" title="Tue, Dec 22, 2026, 9:15 AM">Dec 22</span>
        <div class="a3s aiL">
          <div>Hello <b>Bob</b>,</div>
          <p>Please review the <a href="https://example.com/report" onclick="steal()">report</a>.</p>
          <img src="https://tracker.example/p.png" onerror="steal()">
          <script>steal()</script>
        </div>
        <div class="aQH"><span data-attachment-name="report.pdf"></span><span data-attachment-name="notes.txt"></span></div>
      </div>
      <div class="adn" data-message-id="msg-2">
        <span class="gD" data-from="Bob &lt;bob@example.com&gt;">Bob</span>
        <span class="g2">to Alice &lt;alice@example.com&gt;</span>
        <time datetime="2026-12-22T10:30:00.000Z">Dec 22</time>
        <div class="a3s"><p>Looks <em>good</em> to me.</p></div>
        <div class="aQH"><span download="final.txt"></span></div>
      </div>
    </div>
  `,
    "https://mail.google.com/mail/u/0/#inbox/FMfcgzQbcd1234",
  );

  const snapshot = extractGmailSnapshot(doc, NOW);
  assert.equal(snapshot.listRows.length, 0);
  const thread = snapshot.openThread;
  assert.ok(thread);
  assert.equal(thread.nativeId, "FMfcgzQbcd1234");
  assert.equal(thread.fallbackId, false);
  assert.equal(thread.subject, "Quarterly report");
  assert.deepEqual(thread.participants, ["Alice <alice@example.com>", "Bob <bob@example.com>"]);
  assert.equal(thread.labels, undefined);
  assert.equal(thread.unread, undefined);
  assert.equal(thread.starred, undefined);
  assert.equal(thread.messages.length, 2);
  assert.equal(thread.truncated, false);

  const [first, second] = thread.messages;
  assert.equal(first.nativeId, "msg-1");
  assert.equal(first.from, "Alice <alice@example.com>");
  assert.deepEqual(first.to, ["Bob <bob@example.com>", "carol@example.com"]);
  assert.deepEqual(first.cc, []);
  assert.deepEqual(first.bcc, []);
  assert.equal(first.subject, "Quarterly report");
  assert.equal(first.date, new Date(2026, 11, 22, 9, 15, 0, 0).toISOString());
  assert.equal(first.dateSource, "title");
  assert.equal(first.truncated, false);
  assert.deepEqual(first.attachments, [{ name: "report.pdf" }, { name: "notes.txt" }]);
  assert.equal(first.text?.includes("Hello Bob"), true);
  assert.equal(first.text?.includes("Please review the report"), true);
  assert.equal(first.text?.includes("steal"), false);
  assert.ok(first.html);
  assert.equal(first.html?.includes("<b>Bob</b>"), true);
  assert.equal(first.html?.includes("<em>"), false);
  assert.equal(first.html?.includes("[image]"), true);
  assert.equal(first.html?.includes("<script"), false);
  assert.equal(first.html?.includes("onclick"), false);
  assert.equal(first.html?.includes("onerror"), false);
  assert.equal(first.html?.includes("tracker.example"), false);

  assert.equal(second.nativeId, "msg-2");
  assert.equal(second.from, "Bob <bob@example.com>");
  assert.deepEqual(second.to, ["Alice <alice@example.com>"]);
  assert.equal(second.date, "2026-12-22T10:30:00.000Z");
  assert.equal(second.dateSource, "datetime");
  assert.deepEqual(second.attachments, [{ name: "final.txt" }]);
  assert.equal(second.text, "Looks good to me.");
  assert.equal(second.html, "<p>Looks <em>good</em> to me.</p>");

  const parsedDates = thread.messages.map((m) => Date.parse(m.date));
  assert.equal(thread.latestDate, new Date(Math.max(...parsedDates)).toISOString());
  const latestIndex = parsedDates.indexOf(Math.max(...parsedDates));
  assert.equal(thread.dateSource, thread.messages[latestIndex].dateSource);

  assert.equal(snapshot.selectorHealth.threadsMatched, 1);
  assert.equal(snapshot.selectorHealth.messagesMatched, 2);
  assert.equal(snapshot.selectorHealth.messageBodiesMatched, 2);
  for (const family of [
    "messages:message-id-attr",
    "thread-heading:h2.hP",
    "body:.a3s",
    "thread-id:stable",
  ]) {
    assert.ok(snapshot.selectorHealth.locatorFamilies.includes(family), family);
  }
});

test("open-thread extraction uses thread attributes or a deterministic fallback identity", () => {
  const withAttr = docFor(`
    <div role="main" data-legacy-thread-id="legacy-thread-attr-1">
      <h2 class="hP">Attribute thread</h2>
      <div class="adn">
        <span class="gD" email="alice@example.com"></span>
        <div class="a3s"><p>Body</p></div>
      </div>
    </div>
  `);
  const attrSnapshot = extractGmailSnapshot(withAttr, NOW);
  assert.equal(attrSnapshot.openThread?.nativeId, "legacy-thread-attr-1");
  assert.equal(attrSnapshot.openThread?.fallbackId, false);

  const fallbackDoc = docFor(`
    <div role="main">
      <h2 class="hP">No IDs anywhere</h2>
      <div class="adn">
        <span class="gD" email="alice@example.com" name="Alice">Alice</span>
        <div class="a3s"><p>Body</p></div>
      </div>
    </div>
  `);
  const fallbackSnapshot = extractGmailSnapshot(fallbackDoc, NOW);
  const expectedId = fallbackIdentity("No IDs anywhere", ["Alice <alice@example.com>"]);
  assert.equal(fallbackSnapshot.openThread?.nativeId, expectedId);
  assert.equal(fallbackSnapshot.openThread?.fallbackId, true);
  assert.equal(fallbackSnapshot.openThread?.messages[0].from, "Alice <alice@example.com>");
  assert.equal(fallbackSnapshot.openThread?.messages[0].subject, "No IDs anywhere");
  assert.equal(fallbackSnapshot.openThread?.messages[0].dateSource, "capture");
  assert.equal(fallbackSnapshot.openThread?.dateSource, "capture");
  assert.equal(fallbackSnapshot.openThread?.messages[0].text, "Body");
});

test("extraction enforces list-row and message caps and marks truncated threads", () => {
  const rowsHtml = Array.from(
    { length: MAX_SNAPSHOT_LIST_ROWS + 25 },
    (_, i) => `<tr class="zA" data-legacy-thread-id="tid-${i}"><td><span class="bog">Subject ${i}</span></td></tr>`,
  ).join("");
  const listDoc = docFor(`<div role="main"><table><tbody>${rowsHtml}</tbody></table></div>`);
  const listSnapshot = extractGmailSnapshot(listDoc, NOW);
  assert.equal(listSnapshot.listRows.length, MAX_SNAPSHOT_LIST_ROWS);
  assert.equal(listSnapshot.selectorHealth.listRowsMatched, MAX_SNAPSHOT_LIST_ROWS);

  const messagesHtml = Array.from(
    { length: MAX_SNAPSHOT_MESSAGES + 5 },
    (_, i) =>
      `<div class="adn" data-message-id="m-${i}"><span class="gD" email="x@example.com"></span><div class="a3s"><p>Body ${i}</p></div></div>`,
  ).join("");
  const threadDoc = docFor(
    `<div role="main"><h2 class="hP">Too many messages</h2>${messagesHtml}</div>`,
    "https://mail.google.com/mail/u/0/#inbox/FMfcgzQbcd1234",
  );
  const threadSnapshot = extractGmailSnapshot(threadDoc, NOW);
  assert.equal(threadSnapshot.openThread?.messages.length, MAX_SNAPSHOT_MESSAGES);
  assert.equal(threadSnapshot.openThread?.truncated, true);
  assert.equal(threadSnapshot.selectorHealth.messagesMatched, MAX_SNAPSHOT_MESSAGES);
});

test("extraction truncates oversized row strings and long message text/html safely", () => {
  const doc = docFor(`
    <div role="main">
      <table><tbody>
        <tr class="zA" data-legacy-thread-id="long-row">
          <td class="yX"><span email="x@example.com" name="X"></span></td>
          <td><span class="bog">${"S".repeat(MAX_SUBJECT_CHARS + 50)}</span><span class="y2">${"P".repeat(MAX_SNIPPET_CHARS + 50)}</span></td>
        </tr>
      </tbody></table>
      <h2 class="hP">Big body</h2>
      <div class="adn" data-message-id="big-msg">
        <span class="gD" email="x@example.com"></span>
        <div class="a3s"><p>${"T".repeat(2 * 1024 * 1024 + 10)}</p></div>
      </div>
    </div>
  `, "https://mail.google.com/mail/u/0/#inbox/FMfcgzQbcd1234");

  const snapshot = extractGmailSnapshot(doc, NOW);
  assert.equal(snapshot.listRows[0].subject.length, MAX_SUBJECT_CHARS);
  assert.equal(snapshot.listRows[0].snippet.length, MAX_SNIPPET_CHARS);
  const message = snapshot.openThread?.messages[0];
  assert.equal(message?.truncated, true);
  assert.ok(new TextEncoder().encode(message?.text ?? "").length <= 2 * 1024 * 1024);
});

test("parseGmailDate handles relative visible forms, explicit timestamps, and rejects nonsense", () => {
  const now = Date.parse("2026-12-23T12:00:00.000Z");
  assert.equal(parseGmailDate("2026-12-22T10:30:00.000Z", now, "datetime")?.iso, "2026-12-22T10:30:00.000Z");
  assert.equal(parseGmailDate("Tue, Dec 22, 2026, 9:15 AM", now, "title")?.source, "title");
  assert.equal(parseGmailDate("Dec 22", now, "visible")?.iso, new Date(2026, 11, 22, 0, 0, 0, 0).toISOString());
  const timeOnly = parseGmailDate("3:45 PM", now, "visible");
  assert.equal(timeOnly?.source, "visible");
  const timeLocal = new Date(timeOnly?.iso ?? 0);
  assert.equal(timeLocal.getHours(), 15);
  assert.equal(timeLocal.getMinutes(), 45);
  assert.equal(parseGmailDate("nonsense", now, "title"), null);
  assert.equal(parseGmailDate("", now, "visible"), null);
  assert.equal(parseGmailDate("99:99 PM", now, "visible"), null);
  assert.equal(parseGmailDate("Dec 40, 2026", now, "title"), null);
  assert.equal(parseGmailDate(null, now, "datetime"), null);
});
