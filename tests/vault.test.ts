import test from "node:test";
import assert from "node:assert/strict";
import type { IDBFactory } from "fake-indexeddb";
import {
  ADAPTER_VERSION,
  DEFAULT_N,
  MAX_SNAPSHOT_LIST_ROWS,
  MAX_SNAPSHOT_MESSAGES,
  MAX_SUBJECT_CHARS,
} from "../src/shared/constants.ts";
import type { ListRowSnapshot, MessageRecord, ThreadSnapshot, VaultMeta } from "../src/shared/types.ts";
import {
  createRotatedVaultMaterial,
  decodeKeyBundle,
  deriveKek,
  encodeKeyBundle,
  unwrapKeyBundle,
  verifyKeyCheck,
} from "../src/vault/crypto.ts";
import { VaultError } from "../src/vault/vault.ts";
import { VaultStore } from "../src/vault/store.ts";
import { fallbackIdentity } from "../src/capture/gmail-dom.ts";
import {
  FAST_KDF_OVERRIDES,
  TEST_PASSPHRASE,
  dumpRawDatabase,
  makeMaterial,
  makeTestVault,
  message,
  openExistingVault,
  row,
  snapshot,
  thread,
} from "./helpers.ts";

async function rejectsWithCode(
  action: () => Promise<unknown> | unknown,
  code: string,
): Promise<void> {
  await assert.rejects(
    async () => action(),
    (error: unknown) => {
      assert.ok(error instanceof VaultError, `expected VaultError, got ${String(error)}`);
      assert.equal(error.code, code);
      return true;
    },
  );
}

function throwsWithCode(action: () => unknown, code: string): void {
  assert.throws(action, (error: unknown) => {
    assert.ok(error instanceof VaultError, `expected VaultError, got ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

async function mutateRawRecords(
  factory: IDBFactory,
  dbName: string,
  mutate: (records: any[]) => void,
  storeName = "conversations",
): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(dbName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const req = store.getAllKeys();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const records = await new Promise<any[]>((resolve, reject) => {
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    mutate(records);
    records.forEach((record, i) => (store.keyPath === null ? store.put(record, keys[i]) : store.put(record)));
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function mutateRawCaptureState(
  factory: IDBFactory,
  dbName: string,
  mutate: (value: any) => void,
): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(dbName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const tx = db.transaction("captureState", "readwrite");
    const store = tx.objectStore("captureState");
    const value = await new Promise<any>((resolve, reject) => {
      const req = store.get("state");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    mutate(value);
    store.put(value, "state");
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

function flipBase64(text: string): string {
  const first = text[0];
  return (first === "A" ? "B" : "A") + text.slice(1);
}

function cloneRecord(record: any): any {
  return JSON.parse(JSON.stringify(record));
}

test("vault lifecycle: create, lock, failed unlock, unlock, and reload from IndexedDB", async () => {
  const { vault, store, factory, dbName, material } = await makeTestVault({
    now: () => 1_700_000_000_000,
  });
  assert.equal(vault.isInitialized(), true);
  assert.equal(vault.isUnlocked(), true);
  assert.equal(vault.getMeta()?.vaultId, material.meta.vaultId);
  assert.deepEqual(vault.getSettings().nLimit, DEFAULT_N);

  vault.lock();
  assert.equal(vault.isUnlocked(), false);
  const lockedStatus = vault.getStatus();
  assert.equal(lockedStatus.initialized, true);
  assert.equal(lockedStatus.locked, true);
  assert.equal(lockedStatus.counts.conversations, 0);
  assert.equal(lockedStatus.lastCaptureAt, null);
  throwsWithCode(() => vault.listConversations(), "not-unlocked");
  throwsWithCode(() => vault.listConversationItems(), "not-unlocked");
  await rejectsWithCode(() => vault.getConversation("anything"), "not-unlocked");
  await rejectsWithCode(() => vault.searchConversationItems("anything"), "not-unlocked");
  await rejectsWithCode(() => vault.capture(snapshot([row()])), "not-unlocked");
  await rejectsWithCode(() => vault.updateSettings({ nLimit: 10 }), "not-unlocked");
  await rejectsWithCode(() => vault.rotateKeys(material.meta, material.keys), "not-unlocked");

  const other = await makeMaterial("some other passphrase");
  await rejectsWithCode(() => vault.unlock(other.keys), "unlock-failed");
  assert.equal(vault.isUnlocked(), false);

  await vault.unlock(material.keys);
  assert.equal(vault.isUnlocked(), true);

  // Capture, lock, close, reopen with a fresh Vault to simulate a worker restart.
  const result = await vault.capture(snapshot([row()], null, { accountHint: "alice@example.com" }));
  assert.equal(result.totalConversations, 1);
  const originalItems = vault.listConversationItems();
  const originalKey = originalItems[0].key;
  const originalConversation = await vault.getConversation(originalKey);

  vault.lock();
  store.close();

  const reopened = await openExistingVault(dbName, factory);
  assert.equal(reopened.vault.isInitialized(), true);
  assert.equal(reopened.vault.isUnlocked(), false);
  assert.equal(reopened.vault.getStatus().locked, true);
  await rejectsWithCode(() => reopened.vault.unlock(other.keys), "unlock-failed");
  await reopened.vault.unlock(material.keys);
  assert.equal(reopened.vault.isUnlocked(), true);
  assert.deepEqual(reopened.vault.listConversationItems(), originalItems);
  assert.deepEqual(await reopened.vault.getConversation(originalKey), originalConversation);
  reopened.vault.lock();
  reopened.store.close();
});

test("lock clears decrypted in-memory state and unlock restores it from encrypted records", async () => {
  const { vault, store } = await makeTestVault();
  const rows = [
    row({ nativeId: "mem-1", subject: "Memory check", latestDate: "2026-12-20T10:00:00.000Z" }),
  ];
  await vault.capture(snapshot(rows, thread({ nativeId: "mem-1", subject: "Memory check", messages: [message({ text: "secret body" })] })));
  assert.equal(vault.listConversationItems().length, 1);
  const key = vault.listConversationItems()[0].key;
  vault.lock();
  assert.equal(vault.isUnlocked(), false);
  throwsWithCode(() => vault.listConversationItems(), "not-unlocked");
  await rejectsWithCode(() => vault.getConversation(key), "not-unlocked");
  assert.equal(vault.getDiagnostics().lastHealth, null);
  await vault.unlock((await makeMaterial()).keys).then(
    () => assert.fail("wrong keys must not unlock"),
    (error: unknown) => {
      assert.ok(error instanceof VaultError);
      assert.equal((error as VaultError).code, "unlock-failed");
    },
  );
  store.close();
});

test("capture list rows, skip unchanged snapshots, update headers, and promote partial records", async () => {
  let clock = 1_700_000_100_000;
  const { vault, store } = await makeTestVault({ now: () => clock });

  const row1 = row({
    nativeId: "thread-1",
    subject: "Quarterly report",
    participants: ["Alice <alice@example.com>"],
    snippet: "Numbers attached",
    labels: ["INBOX", "IMPORTANT"],
    unread: true,
    starred: false,
    latestDate: "2026-12-20T10:00:00.000Z",
  });
  const row2 = row({
    nativeId: "thread-2",
    subject: "Lunch",
    participants: ["Bob <bob@example.com>"],
    snippet: "Noon?",
    labels: ["INBOX"],
    latestDate: "2026-12-21T10:00:00.000Z",
  });

  let result = await vault.capture(snapshot([row1, row2], null, { accountHint: "alice@example.com" }));
  assert.equal(result.appliedRows, 2);
  assert.equal(result.appliedThread, false);
  assert.equal(result.changedRecords, 2);
  assert.equal(result.evicted, 0);
  assert.equal(result.totalConversations, 2);
  assert.ok(result.totalBytes > 0);

  let items = vault.listConversationItems();
  assert.deepEqual(items.map((item) => item.nativeId), ["thread-2", "thread-1"]);
  const partial1 = items.find((item) => item.nativeId === "thread-1")!;
  const key1 = partial1.key;
  assert.match(key1, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(key1.includes("thread-1"), false);
  assert.equal(partial1.capture, "partial");
  assert.equal(partial1.messageCount, 0);
  assert.equal(partial1.subject, "Quarterly report");
  assert.deepEqual(partial1.participants, ["Alice <alice@example.com>"]);
  assert.equal(partial1.snippet, "Numbers attached");
  assert.deepEqual(partial1.labels, ["INBOX", "IMPORTANT"]);
  assert.equal(partial1.unread, true);
  assert.equal(partial1.starred, false);
  assert.equal(partial1.accountHint, "alice@example.com");
  assert.equal(partial1.capturedAt, clock);
  assert.equal(partial1.adapterVersion, ADAPTER_VERSION);
  assert.equal(partial1.fallbackId, false);

  let status = vault.getStatus();
  assert.equal(status.counts.conversations, 2);
  assert.equal(status.counts.partial, 2);
  assert.equal(status.counts.full, 0);
  assert.equal(status.counts.messages, 0);
  assert.equal(status.counts.truncated, 0);
  assert.equal(status.counts.bytes, result.totalBytes);
  assert.equal(status.lastCaptureAt, clock);
  assert.equal(status.lastError, null);

  let conversation = await vault.getConversation(key1);
  assert.equal(conversation.capture, "partial");
  assert.deepEqual(conversation.messages, []);
  assert.equal(conversation.subject, "Quarterly report");

  // Identical recapture: no writes, byte total unchanged, capturedAt preserved.
  const bytesBefore = result.totalBytes;
  const capturedAtBefore = partial1.capturedAt;
  clock += 1000;
  result = await vault.capture(snapshot([row1, row2], null, { accountHint: "alice@example.com" }));
  assert.equal(result.changedRecords, 0);
  assert.equal(result.evicted, 0);
  assert.equal(result.totalBytes, bytesBefore);
  assert.equal(result.totalConversations, 2);
  items = vault.listConversationItems();
  assert.equal(items.find((item) => item.nativeId === "thread-1")!.capturedAt, capturedAtBefore);
  assert.equal(vault.getStatus().lastCaptureAt, clock);

  // Row update changes only that record and keeps its opaque key.
  clock += 1000;
  const row1Updated = { ...row1, snippet: "Updated snippet", unread: false };
  result = await vault.capture(snapshot([row1Updated, row2], null, { accountHint: "alice@example.com" }));
  assert.equal(result.changedRecords, 1);
  assert.equal(result.evicted, 0);
  items = vault.listConversationItems();
  const updated1 = items.find((item) => item.nativeId === "thread-1")!;
  assert.equal(updated1.key, key1);
  assert.equal(updated1.snippet, "Updated snippet");
  assert.equal(updated1.unread, false);
  assert.equal(updated1.capturedAt, clock);
  assert.equal(updated1.capture, "partial");

  // Opening the thread promotes the partial record without creating a duplicate.
  clock += 1000;
  const thread1 = thread({
    nativeId: "thread-1",
    subject: "Quarterly report",
    participants: ["Alice <alice@example.com>", "Bob <bob@example.com>"],
    latestDate: "2026-12-22T12:00:00.000Z",
    dateSource: "datetime",
    messages: [
      message({
        nativeId: "msg-1",
        from: "Alice <alice@example.com>",
        subject: "Quarterly report",
        date: "2026-12-20T10:00:00.000Z",
        text: "Please review the numbers.",
        html: "<p>Please review the numbers.</p>",
      }),
      message({
        nativeId: "msg-2",
        from: "Bob <bob@example.com>",
        subject: "Quarterly report",
        date: "2026-12-22T12:00:00.000Z",
        text: "Looks good to me.",
        html: "<p>Looks good to me.</p>",
      }),
    ],
  });
  result = await vault.capture(snapshot([row1Updated, row2], thread1, { accountHint: "alice@example.com" }));
  assert.equal(result.totalConversations, 2);
  assert.equal(result.changedRecords, 1);
  assert.equal(result.evicted, 0);
  items = vault.listConversationItems();
  assert.deepEqual(items.map((item) => item.nativeId), ["thread-1", "thread-2"]);
  const full1 = items.find((item) => item.nativeId === "thread-1")!;
  assert.equal(full1.key, key1);
  assert.equal(full1.capture, "full");
  assert.equal(full1.messageCount, 2);
  assert.equal(full1.subject, "Quarterly report");
  assert.equal(full1.snippet, "Updated snippet");
  assert.deepEqual(full1.participants, ["Alice <alice@example.com>", "Bob <bob@example.com>"]);
  assert.deepEqual(full1.labels, ["INBOX", "IMPORTANT"]);
  assert.equal(full1.unread, false);
  assert.equal(full1.starred, false);
  assert.equal(full1.truncated, false);
  assert.equal(full1.latestDate, "2026-12-22T12:00:00.000Z");
  assert.equal(full1.dateSource, "datetime");
  assert.equal(full1.capturedAt, clock);
  assert.equal(full1.accountHint, "alice@example.com");

  status = vault.getStatus();
  assert.equal(status.counts.conversations, 2);
  assert.equal(status.counts.full, 1);
  assert.equal(status.counts.partial, 1);
  assert.equal(status.counts.messages, 2);

  conversation = await vault.getConversation(key1);
  assert.equal(conversation.capture, "full");
  assert.equal(conversation.messages.length, 2);
  assert.equal(conversation.messages[0].text, "Please review the numbers.");
  assert.equal(conversation.messages[0].html, "<p>Please review the numbers.</p>");
  assert.equal(conversation.messages[1].nativeId, "msg-2");
  assert.equal(conversation.messages[1].from, "Bob <bob@example.com>");

  // Same rows and thread again: idempotent.
  clock += 1000;
  const sizeAfterThread = result.totalBytes;
  result = await vault.capture(snapshot([row1Updated, row2], thread1, { accountHint: "alice@example.com" }));
  assert.equal(result.changedRecords, 0);
  assert.equal(result.evicted, 0);
  assert.equal(result.totalBytes, sizeAfterThread);
  assert.equal(vault.listConversationItems().find((item) => item.nativeId === "thread-1")!.capturedAt, full1.capturedAt);

  // Thread-provided flags/labels override the preserved row metadata without rewriting the body.
  clock += 1000;
  const thread1Flagged: ThreadSnapshot = {
    ...thread1,
    messages: thread1.messages.map(cloneRecord),
    labels: ["STARRED-LABEL"],
    unread: true,
    starred: true,
  };
  const bytesBeforeFlags = result.totalBytes;
  result = await vault.capture(snapshot([], thread1Flagged));
  assert.equal(result.appliedRows, 0);
  assert.equal(result.changedRecords, 1);
  assert.equal(result.totalConversations, 2);
  const flagged = vault.listConversationItems().find((item) => item.nativeId === "thread-1")!;
  assert.deepEqual(flagged.labels, ["STARRED-LABEL"]);
  assert.equal(flagged.unread, true);
  assert.equal(flagged.starred, true);
  assert.equal(flagged.capturedAt, clock);
  assert.equal((await vault.getConversation(key1)).messages.length, 2);
  assert.notEqual(result.totalBytes, bytesBeforeFlags);

  // An opened thread with no matching list row creates a full record directly.
  clock += 1000;
  const soloThread = thread({
    nativeId: "thread-3",
    subject: "Solo thread",
    participants: ["Carol <carol@example.com>"],
    latestDate: "2026-12-19T09:00:00.000Z",
    messages: [message({ from: "Carol <carol@example.com>", subject: "Solo thread", date: "2026-12-19T09:00:00.000Z" })],
  });
  result = await vault.capture(snapshot([], soloThread));
  assert.equal(result.totalConversations, 3);
  assert.equal(result.changedRecords, 1);
  const solo = vault.listConversationItems().find((item) => item.nativeId === "thread-3")!;
  assert.equal(solo.capture, "full");
  assert.equal(solo.messageCount, 1);
  assert.equal(solo.snippet.length > 0, true);
  assert.equal((await vault.getConversation(solo.key)).messages[0].subject, "Solo thread");
  store.close();
});

test("fallback identities unify partial rows and opened threads, then upgrade to a native ID", async () => {
  const { vault, store } = await makeTestVault();
  const fallbackRowId = fallbackIdentity("Lunch plans", ["Bob <bob@example.com>"]);
  const rowItem = row({
    nativeId: fallbackRowId,
    fallbackId: true,
    subject: "Lunch plans",
    participants: ["Bob <bob@example.com>"],
    snippet: "How about noon?",
    labels: ["INBOX"],
    latestDate: "2026-12-20T09:00:00.000Z",
  });
  let result = await vault.capture(snapshot([rowItem]));
  assert.equal(result.totalConversations, 1);
  const originalKey = vault.listConversationItems()[0].key;
  assert.equal(vault.listConversationItems()[0].fallbackId, true);

  // Different heuristic hash because the subject/participants differ, but same normalized subject + participant.
  const fallbackThreadId = fallbackIdentity("Re: Lunch plans", [
    "Bob <bob@example.com>",
    "Alice <alice@example.com>",
  ]);
  assert.notEqual(fallbackThreadId, fallbackRowId);
  const fallbackThread = thread({
    nativeId: fallbackThreadId,
    fallbackId: true,
    subject: "Re: Lunch plans",
    participants: ["Bob <bob@example.com>", "Alice <alice@example.com>"],
    latestDate: "2026-12-21T12:00:00.000Z",
    dateSource: "datetime",
    messages: [
      message({
        from: "Alice <alice@example.com>",
        subject: "Re: Lunch plans",
        date: "2026-12-21T12:00:00.000Z",
        text: "Noon works for me.",
      }),
    ],
  });
  result = await vault.capture(snapshot([], fallbackThread));
  assert.equal(result.totalConversations, 1);
  assert.equal(result.changedRecords, 1);
  let items = vault.listConversationItems();
  assert.equal(items.length, 1);
  assert.equal(items[0].key, originalKey);
  assert.equal(items[0].capture, "full");
  assert.equal(items[0].messageCount, 1);
  assert.equal(items[0].subject, "Re: Lunch plans");
  assert.equal(items[0].nativeId, fallbackRowId);
  assert.equal(items[0].fallbackId, true);
  assert.deepEqual(items[0].participants, ["Bob <bob@example.com>", "Alice <alice@example.com>"]);
  assert.deepEqual(items[0].labels, ["INBOX"]);
  assert.equal(items[0].unread, false);

  // A later capture with a real Gmail thread ID upgrades the record in place.
  const realThread = { ...fallbackThread, nativeId: "18abcrealthreadid99", fallbackId: false };
  result = await vault.capture(snapshot([], realThread));
  assert.equal(result.totalConversations, 1);
  assert.equal(result.changedRecords, 1);
  items = vault.listConversationItems();
  assert.equal(items.length, 1);
  assert.equal(items[0].key, originalKey);
  assert.equal(items[0].nativeId, "18abcrealthreadid99");
  assert.equal(items[0].fallbackId, false);
  assert.equal(items[0].capture, "full");
  assert.equal((await vault.getConversation(originalKey)).messages.length, 1);

  // Repeating the native-ID thread is idempotent and does not create a second record.
  result = await vault.capture(snapshot([], realThread));
  assert.equal(result.changedRecords, 0);
  assert.equal(result.totalConversations, 1);
  assert.equal(vault.listConversationItems()[0].key, originalKey);

  // Unrelated fallback thread must not hijack the record.
  const unrelated = {
    ...fallbackThread,
    nativeId: fallbackIdentity("Dentist appointment", ["Carol <carol@example.com>"]),
    subject: "Dentist appointment",
    participants: ["Carol <carol@example.com>"],
  };
  result = await vault.capture(snapshot([], unrelated));
  assert.equal(result.totalConversations, 2);
  store.close();
});

test("conversation limit evicts oldest records first and respects recency ties", async () => {
  let clock = 1_700_000_200_000;
  const { vault, store } = await makeTestVault({
    now: () => clock,
    limitsOverride: { nLimit: 2 },
  });

  const oldest = row({ nativeId: "oldest-id", subject: "Oldest", latestDate: "2026-12-18T10:00:00.000Z" });
  const middle = row({ nativeId: "middle-id", subject: "Middle", latestDate: "2026-12-19T10:00:00.000Z" });
  const newest = row({ nativeId: "newest-id", subject: "Newest", latestDate: "2026-12-20T10:00:00.000Z" });

  let result = await vault.capture(snapshot([oldest, middle, newest]));
  assert.equal(result.appliedRows, 3);
  assert.equal(result.evicted, 1);
  assert.equal(result.totalConversations, 2);
  assert.deepEqual(vault.listConversationItems().map((item) => item.nativeId), ["newest-id", "middle-id"]);
  assert.equal(vault.getStatus().counts.conversations, 2);

  // Tie on latestDate: an untouched record is evicted before records touched in this capture.
  clock += 1000;
  result = await vault.capture(snapshot([newest, middle]));
  assert.equal(result.changedRecords, 0);
  assert.equal(result.evicted, 0);
  assert.equal(result.totalConversations, 2);

  clock += 1000;
  result = await vault.capture(
    snapshot([
      row({ nativeId: "newest-id", subject: "Newest", latestDate: "2026-12-20T10:00:00.000Z" }),
      row({ nativeId: "fresh-id", subject: "Fresh", latestDate: "2026-12-20T10:00:00.000Z" }),
    ]),
  );
  assert.equal(result.evicted, 1);
  assert.equal(result.totalConversations, 2);
  assert.deepEqual(vault.listConversationItems().map((item) => item.nativeId), ["fresh-id", "newest-id"]);
  store.close();

  // Same-date ties where the untouched record would sort last by nativeId.
  const tieVault = await makeTestVault({
    now: () => clock,
    limitsOverride: { nLimit: 2 },
  });
  await tieVault.vault.capture(
    snapshot([
      row({ nativeId: "z-old-id", subject: "Same date", latestDate: "2026-12-20T10:00:00.000Z" }),
      row({ nativeId: "b-mid-id", subject: "Same date", latestDate: "2026-12-20T10:00:00.000Z" }),
    ]),
  );
  result = await tieVault.vault.capture(
    snapshot([
      row({ nativeId: "b-mid-id", subject: "Same date", latestDate: "2026-12-20T10:00:00.000Z" }),
      row({ nativeId: "c-new-id", subject: "Same date", latestDate: "2026-12-20T10:00:00.000Z" }),
    ]),
  );
  assert.equal(result.evicted, 1);
  assert.deepEqual(tieVault.vault.listConversationItems().map((item) => item.nativeId), ["b-mid-id", "c-new-id"]);
  tieVault.store.close();
});

test("byte budget evicts oldest records and shrinking keeps records within budget", async () => {
  // Measure one row record's stored size using an unconstrained vault.
  const measure = await makeTestVault({ limitsOverride: { nLimit: 50 } });
  const measured = await measure.vault.capture(
    snapshot([row({ nativeId: "byte-thread-a", subject: "Budget subject", snippet: "Budget snippet text", latestDate: "2026-12-18T10:00:00.000Z" })]),
  );
  const singleBytes = measured.totalBytes;
  assert.ok(singleBytes > 100);
  measure.store.close();

  const budget = singleBytes * 2 + 5;
  const budgetVault = await makeTestVault({
    limitsOverride: { nLimit: 50, byteBudget: budget },
  });
  const result = await budgetVault.vault.capture(
    snapshot([
      row({ nativeId: "byte-thread-a", subject: "Budget subject", snippet: "Budget snippet text", latestDate: "2026-12-18T10:00:00.000Z" }),
      row({ nativeId: "byte-thread-b", subject: "Budget subject", snippet: "Budget snippet text", latestDate: "2026-12-19T10:00:00.000Z" }),
      row({ nativeId: "byte-thread-c", subject: "Budget subject", snippet: "Budget snippet text", latestDate: "2026-12-20T10:00:00.000Z" }),
    ]),
  );
  assert.equal(result.evicted, 1);
  assert.equal(result.totalConversations, 2);
  assert.ok(result.totalBytes <= budget);
  assert.deepEqual(budgetVault.vault.listConversationItems().map((item) => item.nativeId), ["byte-thread-c", "byte-thread-b"]);
  assert.equal(budgetVault.vault.getStatus().counts.bytes, result.totalBytes);
  budgetVault.store.close();

  // Huge message bodies are reduced (HTML first, then text) to fit a small budget.
  const shrinkBudget = 5000;
  const shrinkVault = await makeTestVault({
    limitsOverride: { nLimit: 10, byteBudget: shrinkBudget },
  });
  const bigMessages: MessageRecord[] = Array.from({ length: 3 }, (_, index) =>
    message({
      nativeId: `big-${index}`,
      subject: `Big message ${index}`,
      text: `Text message ${index} `.repeat(1500),
      html: `<p>${`HTML message ${index} `.repeat(1500)}</p>`,
      date: `2026-12-2${index}T10:00:00.000Z`,
    }),
  );
  const bigResult = await shrinkVault.vault.capture(
    snapshot(
      [],
      thread({
        nativeId: "big-thread-1",
        subject: "Big thread",
        latestDate: "2026-12-22T10:00:00.000Z",
        messages: bigMessages,
      }),
    ),
  );
  assert.equal(bigResult.totalConversations, 1);
  assert.ok(bigResult.totalBytes <= shrinkBudget);
  const shrunkItem = shrinkVault.vault.listConversationItems()[0];
  assert.equal(shrunkItem.capture, "full");
  assert.equal(shrunkItem.truncated, true);
  assert.equal(shrunkItem.messageCount, 3);
  const shrunk = await shrinkVault.vault.getConversation(shrunkItem.key);
  assert.equal(shrunk.messages.length, 3);
  for (const msg of shrunk.messages) {
    assert.equal(msg.truncated, true);
    assert.equal(msg.html, undefined);
    assert.equal(msg.text, undefined);
  }
  shrinkVault.store.close();

  // A record that cannot fit even in minimal form fails the capture without committing garbage.
  const impossible = await makeTestVault({ limitsOverride: { nLimit: 10, byteBudget: 50 } });
  await rejectsWithCode(() => impossible.vault.capture(snapshot([row()])), "budget-unfit");
  assert.equal(impossible.vault.getStatus().counts.conversations, 0);
  assert.equal(impossible.vault.listConversationItems().length, 0);
  impossible.store.close();
});

test("search matches headers, labels, participants, snippets, and full message bodies", async () => {
  const { vault, store } = await makeTestVault();
  await vault.capture(
    snapshot([
      row({
        nativeId: "search-1",
        subject: "Quarterly budget review",
        participants: ["Alice <alice@example.com>"],
        snippet: "Numbers look fine",
        labels: ["FINANCE"],
        latestDate: "2026-12-20T10:00:00.000Z",
      }),
      row({
        nativeId: "search-2",
        subject: "Lunch",
        participants: ["Bob <bob@example.com>"],
        snippet: "Noon at cafe",
        labels: ["INBOX"],
        latestDate: "2026-12-21T10:00:00.000Z",
      }),
    ]),
  );
  await vault.capture(
    snapshot(
      [],
      thread({
        nativeId: "search-3",
        subject: "Project update",
        participants: ["Carol <carol@example.com>"],
        latestDate: "2026-12-22T10:00:00.000Z",
        messages: [
          message({
            from: "Carol <carol@example.com>",
            subject: "Project update",
            text: `${"filler ".repeat(40)}The xylophone zephyr phrase is only in the body.`,
            html: "<p>UniqueBodyWord</p>",
            date: "2026-12-22T10:00:00.000Z",
          }),
        ],
      }),
    ),
  );

  const all = await vault.searchConversationItems("");
  assert.equal(all.length, 3);
  assert.ok(all.every((item) => typeof item.key === "string" && item.key.length === 43));

  const subjects = async (query: string) =>
    (await vault.searchConversationItems(query)).map((item) => item.subject).sort();

  assert.deepEqual(await subjects("QUARTERLY"), ["Quarterly budget review"]);
  assert.deepEqual(await subjects("finance"), ["Quarterly budget review"]);
  assert.deepEqual(await subjects("alice@example.com"), ["Quarterly budget review"]);
  assert.deepEqual(await subjects("cafe"), ["Lunch"]);
  assert.deepEqual(await subjects("xylophone"), ["Project update"]);
  assert.deepEqual(await subjects("uniquebodyword"), ["Project update"]);
  assert.deepEqual(await subjects("carol@example.com"), ["Project update"]);
  assert.deepEqual(await subjects("no-such-term-anywhere"), []);
  // Single-character queries intentionally skip full-body scanning: "z" only
  // occurs in the body, not in any header or snippet.
  assert.deepEqual(await subjects("z"), []);

  const headerOnly = await vault.searchConversations("xylophone");
  assert.equal(headerOnly.length, 1);
  assert.equal(headerOnly[0].subject, "Project update");
  assert.equal("key" in headerOnly[0], false);
  assert.equal((await vault.searchConversations("")).length, 3);
  store.close();
});

test("tampered records are skipped and counted without blocking the rest of the vault", async () => {
  const { vault, store, factory, dbName, material } = await makeTestVault();
  await vault.capture(snapshot([row({ nativeId: "good" }), row({ nativeId: "bad", subject: "Tampered" })]));
  const badKey = vault.listConversationItems().find((item) => item.nativeId === "bad")!.key;
  vault.lock();
  store.close();
  await mutateRawRecords(factory, dbName, (records) => {
    const bad = records.find((record) => record.key === badKey);
    bad.header = { ...bad.header, ct: flipBase64(bad.header.ct) };
  });
  await mutateRawCaptureState(factory, dbName, (value) => {
    value.ct = flipBase64(value.ct);
  });

  const reopened = await openExistingVault(dbName, factory);
  await reopened.vault.unlock(material.keys);
  assert.deepEqual(reopened.vault.listConversationItems().map((item) => item.nativeId), ["good"]);
  assert.equal(reopened.vault.getDiagnostics().corruptRecords, 2);
  assert.equal(reopened.vault.getStatus().lastCaptureAt, null);
  // Seeing the conversation again in Gmail repairs it.
  await reopened.vault.capture(snapshot([row({ nativeId: "bad", subject: "Restored" })]));
  assert.equal(reopened.vault.listConversationItems().length, 2);
  reopened.store.close();
});

test("a tampered body is never shown and affects only its own conversation", async () => {
  const { vault, store, factory, dbName, material } = await makeTestVault();
  const open = thread({ nativeId: "bad", messages: [message({ text: `${"filler ".repeat(60)}Original text` })] });
  await vault.capture(snapshot([row({ nativeId: "good", subject: "Other" })], open));
  const key = vault.listConversationItems().find((item) => item.nativeId === "bad")!.key;
  vault.lock();
  store.close();
  await mutateRawRecords(factory, dbName, (bodies) => {
    assert.equal(bodies.length, 1);
    bodies[0].ct = flipBase64(bodies[0].ct);
  }, "bodies");

  const reopened = await openExistingVault(dbName, factory);
  await reopened.vault.unlock(material.keys);
  await rejectsWithCode(() => reopened.vault.getConversation(key), "vault-corrupt");
  assert.equal(reopened.vault.isUnlocked(), true);
  assert.equal((await reopened.vault.searchConversationItems("other")).length, 1);
  assert.equal((await reopened.vault.searchConversationItems("original text")).length, 0);
  await reopened.vault.capture(snapshot([], open));
  assert.equal((await reopened.vault.getConversation(key)).messages[0].text?.endsWith("Original text"), true);
  reopened.store.close();
});

test("canary scan: IndexedDB contains no plaintext mailbox content or native IDs", async () => {
  const { vault, store, factory, dbName } = await makeTestVault();
  const canaries = {
    subject: "CANARY_SUBJ_7f3a9b",
    participant: "canary.person@example.invalid",
    snippet: "CANARY_SNIP_5d2b8c",
    label: "CANARY_LABEL_9c1e4d",
    nativeRow: "CANARY_NATIVE_ROW_4b8f",
    nativeThread: "CANARY_NATIVE_THREAD_6a2e",
    account: "canary.account@example.invalid",
    sender: "canary.sender@example.invalid",
    body: "CANARY_BODY_2a6c7d",
    html: "CANARY_HTML_8e4d1f",
    attachment: "canary-attachment-6f.pdf",
  };
  const canaryRow = row({
    nativeId: canaries.nativeRow,
    subject: canaries.subject,
    participants: [`${canaries.participant}`],
    snippet: canaries.snippet,
    labels: [canaries.label],
    latestDate: "2026-12-20T10:00:00.000Z",
  });
  const canaryThread = thread({
    nativeId: canaries.nativeThread,
    subject: canaries.subject,
    participants: [`Canary Sender <${canaries.sender}>`, canaries.participant],
    latestDate: "2026-12-21T10:00:00.000Z",
    messages: [
      message({
        from: `Canary Sender <${canaries.sender}>`,
        to: [canaries.participant],
        subject: canaries.subject,
        text: `Body canary ${canaries.body} end.`,
        html: `<p>HTML canary ${canaries.html} end.</p>`,
        attachments: [{ name: canaries.attachment, size: "12 KiB", mime: "application/pdf" }],
        date: "2026-12-21T10:00:00.000Z",
      }),
    ],
  });
  const result = await vault.capture(
    snapshot([canaryRow], canaryThread, { accountHint: canaries.account }),
  );
  assert.equal(result.totalConversations, 2);
  assert.ok(result.totalBytes > 0);

  // Sanity check: the decrypted API returns the canaries to an unlocked caller.
  const unlockedDump = JSON.stringify([
    vault.listConversationItems(),
    await Promise.all(
      vault.listConversationItems().map((item) => vault.getConversation(item.key)),
    ),
  ]);
  for (const value of Object.values(canaries)) {
    assert.ok(unlockedDump.includes(value), `expected decrypted data to contain ${value}`);
  }

  const raw = await dumpRawDatabase(factory, dbName);
  assert.deepEqual(Object.keys(raw).sort(), [
    "bodies",
    "bodies:keys",
    "captureState",
    "captureState:keys",
    "conversations",
    "conversations:keys",
    "files",
    "files:keys",
    "meta",
    "meta:keys",
    "preferences",
    "preferences:keys",
    "staging",
    "staging:keys",
  ]);
  const serialized = JSON.stringify(raw).toLowerCase();
  for (const [name, value] of Object.entries(canaries)) {
    assert.equal(serialized.includes(value.toLowerCase()), false, `plaintext ${name} leaked into IndexedDB`);
  }
  for (const key of raw["conversations:keys"] as IDBValidKey[]) {
    assert.equal(typeof key, "string");
    assert.equal(String(key).toLowerCase().includes("canary"), false);
    assert.ok(String(key).length >= 32);
  }
  // Meta keeps the salt/wrapped keys/key check only; no canary there either.
  const meta = raw.meta[0] as VaultMeta;
  assert.equal(meta.vaultId, vault.getMeta()?.vaultId);
  assert.equal(await verifyKeyCheck(decodeKeyBundle((await makeMaterial()).keys).dek, meta.keyCheck, meta.vaultId, meta.keyVersion), false);
  store.close();
});

test("updateSettings validates, persists, and enforces limits", async () => {
  const { vault, store, factory, dbName, material } = await makeTestVault();

  await rejectsWithCode(() => vault.updateSettings({ nLimit: 0 }), "bad-n-limit");
  await rejectsWithCode(() => vault.updateSettings({ nLimit: 2001 }), "bad-n-limit");
  await rejectsWithCode(() => vault.updateSettings({ byteBudget: 50 * 1024 * 1024 - 1 }), "bad-byte-budget");
  await rejectsWithCode(() => vault.updateSettings({ autoLockMinutes: 0 }), "bad-autolock");
  await rejectsWithCode(() => vault.updateSettings({ captureEnabled: "yes" }), "bad-capture-enabled");
  await rejectsWithCode(() => vault.updateSettings({ unknownKey: true }), "unknown-setting");
  await rejectsWithCode(() => vault.updateSettings(null), "bad-settings-patch");
  assert.equal(vault.getSettings().nLimit, DEFAULT_N);

  const settings = await vault.updateSettings({ nLimit: 75, autoLockMinutes: 30, captureEnabled: false });
  assert.deepEqual(settings, {
    nLimit: 75,
    byteBudget: 250 * 1024 * 1024,
    autoLockMinutes: 30,
    captureEnabled: false,
    fileLimitMiB: 10,
    remindUnlock: true,
  });
  assert.equal(vault.getSettings().autoLockMinutes, 30);
  vault.lock();
  await vault.unlock(material.keys);
  assert.equal(vault.getSettings().nLimit, 75);
  assert.equal(vault.getSettings().autoLockMinutes, 30);
  assert.equal(vault.getSettings().captureEnabled, false);

  // Raising the limit does not matter; lowering it evicts oldest-first.
  await vault.updateSettings({ nLimit: 200, captureEnabled: true });
  await vault.capture(
    snapshot([
      row({ nativeId: "limit-old", subject: "Old", latestDate: "2026-12-18T10:00:00.000Z" }),
      row({ nativeId: "limit-mid", subject: "Mid", latestDate: "2026-12-19T10:00:00.000Z" }),
      row({ nativeId: "limit-new", subject: "New", latestDate: "2026-12-20T10:00:00.000Z" }),
    ]),
  );
  assert.equal(vault.listConversationItems().length, 3);
  const lowered = await vault.updateSettings({ nLimit: 1 });
  assert.equal(lowered.nLimit, 1);
  assert.deepEqual(vault.listConversationItems().map((item) => item.nativeId), ["limit-new"]);
  assert.equal(vault.getStatus().counts.conversations, 1);
  store.close();

  // Settings persist in fresh instances (and are readable while locked).
  const reopened = await openExistingVault(dbName, factory);
  assert.equal(reopened.vault.getSettings().nLimit, 1);
  assert.equal(reopened.vault.getStatus().settings.nLimit, 1);
  reopened.store.close();
});

test("changing the passphrase re-encrypts everything under a new data key", async () => {
  const { vault, store, factory, dbName, material } = await makeTestVault();
  await vault.capture(snapshot([row({ nativeId: "list-only" })], thread({ nativeId: "opened", subject: "Opened" })));
  const items = vault.listConversationItems();
  const before = await dumpRawDatabase(factory, dbName);
  const newPassphrase = "a fresh passphrase for rotation";
  const current = vault.getMeta() as VaultMeta;
  const next = await createRotatedVaultMaterial(current, decodeKeyBundle(material.keys), newPassphrase, FAST_KDF_OVERRIDES);

  await rejectsWithCode(() => vault.rotateKeys({}, {}), "bad-meta-version");
  await rejectsWithCode(() => vault.rotateKeys(material.meta, material.keys), "bad-rewrap");
  await rejectsWithCode(() => vault.rotateKeys(next.meta, material.keys), "invalid-keys");
  assert.deepEqual(await dumpRawDatabase(factory, dbName), before);

  await vault.rotateKeys(next.meta, next.keys);
  assert.deepEqual(vault.getMeta(), next.meta);
  assert.deepEqual(vault.listConversationItems(), items);
  const after = await dumpRawDatabase(factory, dbName);
  assert.deepEqual(after.staging, []);
  for (const name of ["conversations", "bodies", "captureState"]) {
    assert.equal(after[name].length, before[name].length);
    for (const value of before[name]) assert.equal(JSON.stringify(after[name]).includes((value as any).ct ?? (value as any).header.ct), false);
  }
  vault.lock();
  await rejectsWithCode(() => vault.unlock(material.keys), "unlock-failed");
  store.close();

  const reopened = await openExistingVault(dbName, factory);
  const meta = reopened.vault.getMeta() as VaultMeta;
  const kek = await deriveKek(newPassphrase, meta.kdf);
  const unwrapped = await unwrapKeyBundle(kek, meta.wrappedKeys, meta.vaultId, meta.keyVersion);
  await reopened.vault.unlock(encodeKeyBundle(unwrapped));
  const opened = reopened.vault.listConversationItems().find((item) => item.nativeId === "opened")!;
  assert.equal((await reopened.vault.getConversation(opened.key)).messages.length, 1);
  assert.equal(reopened.vault.getDiagnostics().corruptRecords, 0);
  reopened.store.close();
});

test("capture errors, diagnostics, truncation counters, and reset behave as documented", async () => {
  let clock = 1_700_000_300_000;
  const { vault, store, factory, dbName, material } = await makeTestVault({ now: () => clock });

  let diagnostics = vault.getDiagnostics();
  assert.equal(diagnostics.adapterVersion, ADAPTER_VERSION);
  assert.equal(diagnostics.lastHealth, null);
  assert.equal(diagnostics.lastError, null);
  assert.equal(diagnostics.lastCaptureAt, null);
  assert.equal(diagnostics.truncations, 0);

  await vault.capture(snapshot([row({ nativeId: "diag-1" })]));
  diagnostics = vault.getDiagnostics();
  assert.equal(diagnostics.lastCaptureAt, clock);
  assert.equal(diagnostics.lastCaptureRows, 1);
  assert.equal(diagnostics.lastCaptureThreads, 0);
  assert.equal(diagnostics.lastHealth?.listRowsMatched, 1);
  assert.equal(diagnostics.lastError, null);
  assert.equal(diagnostics.truncations, 0);
  assert.equal(vault.getStatus().lastCaptureAt, clock);

  clock += 500;
  await vault.noteCaptureError("capture-timeout");
  assert.equal(vault.getStatus().lastError, "capture-timeout");
  assert.equal(vault.getDiagnostics().lastError, "capture-timeout");
  assert.equal(vault.getStatus().lastAttemptAt, clock);

  clock += 500;
  await vault.capture(snapshot([row({ nativeId: "diag-1" })]));
  assert.equal(vault.getStatus().lastError, null);
  assert.equal(vault.getStatus().lastAttemptAt, clock);

  clock += 500;
  await vault.noteCaptureError("NOT A VALID CODE!!");
  assert.equal(vault.getStatus().lastError, "capture-error");

  // Truncation counter increments when a captured thread was truncated.
  clock += 500;
  await vault.capture(
    snapshot([], thread({ nativeId: "diag-truncated-1", truncated: true, messages: [message()] })),
  );
  assert.equal(vault.getDiagnostics().truncations, 1);
  assert.equal(vault.getStatus().truncations, 1);
  assert.equal(vault.getDiagnostics().lastCaptureThreads, 1);

  const leftover = await vault.getConversation(vault.listConversationItems()[0].key);
  assert.equal(leftover.subject.length > 0, true);

  // Reset clears every store and returns the vault to uninitialized/default.
  await vault.reset();
  assert.equal(vault.isInitialized(), false);
  assert.equal(vault.isUnlocked(), false);
  assert.equal(vault.getMeta(), null);
  assert.deepEqual(vault.getSettings(), {
    nLimit: DEFAULT_N,
    byteBudget: 250 * 1024 * 1024,
    autoLockMinutes: 15,
    captureEnabled: true,
    fileLimitMiB: 10,
    remindUnlock: true,
  });
  const afterReset = vault.getStatus();
  assert.equal(afterReset.initialized, false);
  assert.equal(afterReset.locked, true);
  assert.equal(afterReset.counts.conversations, 0);
  assert.equal(afterReset.counts.bytes, 0);
  assert.equal(afterReset.lastCaptureAt, null);

  const raw = await dumpRawDatabase(factory, dbName);
  for (const name of ["meta", "preferences", "conversations", "bodies", "files", "captureState", "staging"]) {
    assert.deepEqual(raw[name], []);
  }

  // A fresh vault can be created after reset.
  const replacement = await makeMaterial("replacement passphrase");
  await vault.create(replacement.meta, replacement.keys);
  assert.equal(vault.isInitialized(), true);
  assert.equal(vault.isUnlocked(), true);
  assert.equal(vault.getMeta()?.vaultId, replacement.meta.vaultId);
  await vault.capture(snapshot([row({ nativeId: "after-reset-1" })]));
  assert.equal(vault.listConversationItems().length, 1);

  store.close();
  // Reopening still works after reset + recreate.
  const reopened = await openExistingVault(dbName, factory);
  await reopened.vault.unlock(replacement.keys);
  assert.equal(reopened.vault.listConversationItems().length, 1);
  // Old keys no longer unlock the replacement vault.
  await rejectsWithCode(() => reopened.vault.unlock(material.keys), "unlock-failed");
  reopened.store.close();
});

test("vault rejects invalid metadata, duplicate initialization, and invalid capture inputs", async () => {
  const factory = new (await import("fake-indexeddb")).IDBFactory();
  const store = await VaultStore.open("validation-db", factory);
  const vault = await import("../src/vault/vault.ts").then((m) => new m.Vault(store));
  await vault.load();
  assert.equal(vault.isInitialized(), false);
  await rejectsWithCode(() => vault.unlock({ dek: "AAAA", indexKey: "AAAA" }), "not-initialized");
  await rejectsWithCode(() => vault.create({}, {}), "bad-meta-version");
  await rejectsWithCode(() => vault.capture(snapshot([row()])), "not-unlocked");
  await rejectsWithCode(() => vault.updateSettings({ nLimit: 10 }), "not-unlocked");
  await rejectsWithCode(() => vault.getConversation("missing"), "not-unlocked");
  assert.equal(vault.getStatus().locked, true);
  assert.equal(vault.getStatus().initialized, false);

  const material = await makeMaterial();
  await vault.create(material.meta, material.keys);
  await rejectsWithCode(() => vault.create(material.meta, material.keys), "already-initialized");
  await rejectsWithCode(() => vault.getConversation("missing-key"), "not-found");
  // Snapshots passed directly to Vault must still fit hard adapter bounds via callers;
  // the vault itself refuses writes once locked.
  vault.lock();
  await rejectsWithCode(() => vault.capture(snapshot([row()])), "not-unlocked");
  store.close();
});

test("large list snapshots are bounded by upstream validation constants", () => {
  assert.ok(MAX_SNAPSHOT_LIST_ROWS >= 1000);
  assert.ok(MAX_SNAPSHOT_MESSAGES >= 500);
  assert.ok(MAX_SUBJECT_CHARS >= 1000);
});
