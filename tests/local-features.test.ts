/** Files the user adds, the unlock reminder, and links back to Gmail. */
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { Coordinator } from "../src/background/coordinator.ts";
import { UnlockReminder } from "../src/content/reminder.ts";
import { cleanFileName } from "../src/shared/file-name.ts";
import { gmailThreadUrl } from "../src/shared/gmail-url.ts";
import { validateSettings } from "../src/shared/validate.ts";
import { createRotatedVaultMaterial, decodeKeyBundle } from "../src/vault/crypto.ts";
import { bytesToBase64 } from "../src/vault/encoding.ts";
import { VaultStore } from "../src/vault/store.ts";
import { IDBFactory } from "fake-indexeddb";
import { CONTENT_SENDER, EXT_ORIGIN, FakeChromeEnv, UI_SENDER } from "./fake-browser.ts";
import { FAST_KDF_OVERRIDES, dumpRawDatabase, makeMaterial, makeTestVault, openExistingVault, row, snapshot, thread } from "./helpers.ts";

const code = (expected: string) => (error: any) => error.code === expected;
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const TICKET = new TextEncoder().encode("CANARY boarding pass, seat 12A");

afterEach(() => {
  const g = globalThis as any;
  for (const name of ["chrome", "browser", "indexedDB", "document"]) delete g[name];
});

test("added files are encrypted, survive captures and key changes, and are removed", async () => {
  const { vault, store, factory, dbName, material } = await makeTestVault();
  await vault.capture(snapshot([], thread()));
  const [{ key }] = vault.listConversationItems();
  const before = vault.getStatus().counts.bytes;
  await vault.addFile(key, "CANARY-ticket.pdf", TICKET);
  const file = vault.listConversationItems()[0].files![0];
  assert.deepEqual([file.name, file.size], ["CANARY-ticket.pdf", TICKET.length]);
  assert.ok(vault.getStatus().counts.bytes >= before + TICKET.length, "files count toward the budget");
  assert.equal((await vault.searchConversationItems("ticket.pdf")).length, 1);

  const raw = await dumpRawDatabase(factory);
  assert.equal(raw.files.length, 1);
  const stored = raw.files[0] as { ct: Uint8Array };
  assert.equal(Buffer.from(stored.ct).includes("CANARY"), false);
  assert.equal(JSON.stringify(raw).includes("CANARY"), false);

  // Later captures of the row and the thread keep the file.
  await vault.capture(snapshot([row({ snippet: "New", unread: true })], thread({ subject: "Renamed" })));
  assert.equal(vault.listConversationItems()[0].files?.length, 1);

  const next = await createRotatedVaultMaterial(material.meta, decodeKeyBundle(material.keys), "a brand new passphrase", FAST_KDF_OVERRIDES);
  await vault.rotateKeys(next.meta, next.keys);
  const rotated = (await dumpRawDatabase(factory)).files[0] as { ct: Uint8Array };
  assert.notDeepEqual(rotated.ct, stored.ct);
  vault.lock();
  store.close();

  const reopened = await openExistingVault(dbName, factory);
  await assert.rejects(reopened.vault.readFile(key, file.id), code("not-unlocked"));
  await reopened.vault.unlock(next.keys);
  assert.equal(text((await reopened.vault.readFile(key, file.id)).bytes), text(TICKET));
  const sizeBefore = reopened.vault.getStatus().counts.bytes;
  await reopened.vault.removeFile(key, file.id);
  assert.ok(reopened.vault.getStatus().counts.bytes <= sizeBefore - TICKET.length);
  assert.equal((await dumpRawDatabase(factory)).files.length, 0);
  assert.equal((await reopened.vault.getConversation(key)).messages.length, 1);
  await assert.rejects(reopened.vault.readFile(key, file.id), code("not-found"));
  reopened.store.close();
});

test("file limits are enforced and conversations with files are evicted last", async () => {
  const { vault, store } = await makeTestVault({ limitsOverride: { nLimit: 2, byteBudget: 100_000 } });
  await vault.capture(snapshot([row({ nativeId: "old", subject: "Old", latestDate: "2020-01-01T00:00:00.000Z" })]));
  const [{ key }] = vault.listConversationItems();
  await vault.addFile(key, "a.txt", TICKET);
  await assert.rejects(vault.addFile(key, "big.bin", new Uint8Array(200_000)), code("vault-full"));
  await assert.rejects(vault.addFile(key, "huge.bin", new Uint8Array(11 * 1024 * 1024)), code("file-too-large"));
  await assert.rejects(vault.addFile("missing", "a.txt", TICKET), code("not-found"));
  await vault.capture(snapshot([row({ nativeId: "n1", subject: "N1" }), row({ nativeId: "n2", subject: "N2" })]));
  assert.ok(vault.listConversationItems().some((item) => item.nativeId === "old"));
  assert.equal(vault.listConversationItems().length, 2);
  store.close();

  const single = await makeTestVault({ limitsOverride: { nLimit: 1 } });
  await single.vault.capture(snapshot([row({ nativeId: "a", subject: "A" })]));
  const [first] = single.vault.listConversationItems();
  await single.vault.addFile(first.key, "a.txt", TICKET);
  await single.vault.capture(snapshot([row({ nativeId: "b", subject: "B" })]));
  const [kept] = single.vault.listConversationItems();
  assert.equal(kept.nativeId, "a");
  await single.vault.addFile(kept.key, "b.txt", TICKET);
  await single.vault.reset();
  assert.equal((await dumpRawDatabase(single.factory)).files.length, 0);
  single.store.close();
});

test("a damaged or swapped file is refused", async () => {
  const { vault, store } = await makeTestVault();
  await vault.capture(snapshot([row()]));
  const [{ key }] = vault.listConversationItems();
  await vault.addFile(key, "a.txt", TICKET);
  await vault.addFile(key, "b.txt", new TextEncoder().encode("other"));
  const [a, b] = vault.listConversationItems()[0].files!;
  await store.commit({ puts: [], deletes: [], filePuts: [{ id: a.id, file: (await store.getFile(b.id)) as any }] });
  await assert.rejects(vault.readFile(key, a.id), code("vault-corrupt"));
  assert.equal(text((await vault.readFile(key, b.id)).bytes), "other");
  store.close();
});

test("only extension pages can use files, and Gmail is told when to remind", async () => {
  const env = new FakeChromeEnv();
  env.install();
  const coordinator = new Coordinator();
  coordinator.registerListeners();
  const ui = (m: any) => coordinator.handleMessage(m, UI_SENDER) as Promise<any>;
  const gmail = (m: any) => coordinator.handleMessage({ at: Date.now(), ...m }, CONTENT_SENDER) as Promise<any>;

  assert.notEqual((await gmail({ type: "gmail.hello" })).remindUnlock, true, "no vault, no reminder");
  const material = await makeMaterial();
  await ui({ type: "ui.initVault", meta: material.meta, keys: material.keys });
  await (coordinator as any).vault.capture(snapshot([row()]));
  const [{ key }] = (await ui({ type: "ui.listConversations" })).headers;
  assert.deepEqual(await ui({ type: "ui.addFile", key, name: "../x\u202Efdp.exe", data: bytesToBase64(TICKET) }), { ok: true });
  const [file] = (await ui({ type: "ui.listConversations" })).headers[0].files;
  assert.equal(file.name, "xfdp.exe");
  assert.equal((await ui({ type: "ui.getFile", key, id: file.id })).data, bytesToBase64(TICKET));
  assert.equal((await gmail({ type: "ui.getFile", key, id: file.id })).error, "forbidden");
  assert.equal((await ui({ type: "ui.addFile", key, name: "x", data: "%%%" })).error, "bad-request");

  await ui({ type: "ui.updateSettings", patch: { remindUnlock: true } });
  await ui({ type: "ui.lockVault" });
  assert.equal((await gmail({ type: "gmail.hello" })).remindUnlock, true);
  await gmail({ type: "gmail.openViewer" });
  assert.equal(env.createdTabs.at(-1).url, `${EXT_ORIGIN}ui/viewer.html`);
  await ui({ type: "ui.unlockVault", keys: material.keys });
  await ui({ type: "ui.updateSettings", patch: { remindUnlock: false } });
  await ui({ type: "ui.lockVault" });
  assert.notEqual((await gmail({ type: "gmail.hello" })).remindUnlock, true);
});

test("the reminder appears once, outside the page body, and hides after unlocking", () => {
  const { document } = new JSDOM("<!doctype html><body></body>").window;
  (globalThis as any).document = document;
  const reminder = new UnlockReminder(() => undefined);
  const count = () => document.documentElement.children.length - 2;
  reminder.update(true);
  reminder.update(true);
  assert.equal(count(), 1);
  assert.equal(document.body.children.length, 0);
  assert.equal((document.documentElement.lastElementChild as HTMLElement).shadowRoot, null, "closed to the page");
  reminder.update(false);
  assert.equal(count(), 0);
});

test("Gmail links, file names, and old settings", () => {
  const link = (nativeId: string, fallbackId = false) => gmailThreadUrl({ nativeId, fallbackId }, "a+b@example.com");
  assert.equal(link("18abfffe2f351c71"), "https://mail.google.com/mail/?authuser=a%2Bb%40example.com#all/18abfffe2f351c71");
  assert.equal(link("fb:0123456789abcdef", true), null);
  assert.equal(link("x/../evil?a"), null);
  assert.equal(cleanFileName("C:\\dir\\tick\u202Eet.pdf"), "ticket.pdf");
  assert.equal(cleanFileName("../.."), "file");
  const old = validateSettings({ nLimit: 200, byteBudget: 262144000, autoLockMinutes: 15, captureEnabled: true });
  assert.deepEqual([old.fileLimitMiB, old.remindUnlock], [10, true]);
  assert.throws(() => validateSettings({ ...old, fileLimitMiB: 26 }));
});

test("a version 2 database gains the files store without losing anything", async () => {
  const factory = new IDBFactory();
  const stores = ["meta", "preferences", "bodies", "captureState"];
  await new Promise<void>((resolve, reject) => {
    const request = factory.open("old", 2);
    request.onupgradeneeded = () => {
      for (const name of stores) request.result.createObjectStore(name).put({ from: name }, "x");
      for (const name of ["conversations", "staging"]) request.result.createObjectStore(name, { keyPath: "key" });
      request.transaction!.objectStore("conversations").put({ key: "x", keep: true });
    };
    request.onsuccess = () => (request.result.close(), resolve());
    request.onerror = () => reject(request.error);
  });
  const store = await VaultStore.open("old", factory);
  assert.deepEqual(await store.getAllConversationHeaderRecords(), [{ key: "x", keep: true }]);
  assert.equal(await store.getFile("x"), null);
  const db = (store as any).db as IDBDatabase;
  const tx = db.transaction(stores, "readonly");
  for (const name of stores) {
    const request = tx.objectStore(name).get("x");
    await new Promise((resolve) => (request.onsuccess = resolve));
    assert.deepEqual(request.result, { from: name });
  }
  store.close();
});
