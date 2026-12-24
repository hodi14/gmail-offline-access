/** Regression tests for the security, performance, and data-loss review. */
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { JSDOM } from "jsdom";
import { Coordinator } from "../src/background/coordinator.ts";
import { parseGmailDate } from "../src/capture/dates.ts";
import { extractGmailSnapshot } from "../src/capture/gmail-dom.ts";
import { snapshotFingerprint } from "../src/shared/fingerprint.ts";
import { describeExternalUrl } from "../src/shared/html-safety.ts";
import { passphraseProblem } from "../src/ui/auth.ts";
import {
  aesEncrypt,
  createRotatedVaultMaterial,
  decodeKeyBundle,
  headerAad,
  bodyAad,
  importAesKey,
} from "../src/vault/crypto.ts";
import { CONTENT_SENDER, FakeChromeEnv, SESSION_KEY, UI_SENDER } from "./fake-browser.ts";
import {
  FAST_KDF_OVERRIDES,
  dumpRawDatabase,
  makeMaterial,
  makeTestVault,
  message,
  openExistingVault,
  row,
  snapshot,
  thread,
} from "./helpers.ts";

const ACTIVITY_KEY = "lastActivityAt";
const code = (expected: string) => (error: any) => error.code === expected;

afterEach(() => {
  const g = globalThis as any;
  delete g.chrome;
  delete g.browser;
  delete g.indexedDB;
});

/** Run `hook` once, in the middle of the named store call. */
function during(store: any, method: string, hook: () => void): void {
  const original = store[method].bind(store);
  store[method] = async (...args: unknown[]) => {
    store[method] = original;
    const pending = original(...args);
    hook();
    return pending;
  };
}

test("locking during a capture write leaves nothing decrypted in memory", async () => {
  const { vault, store, material } = await makeTestVault();
  during(store, "commit", () => vault.lock());
  await assert.rejects(vault.capture(snapshot([row()])), code("not-unlocked"));
  assert.equal(vault.isUnlocked(), false);
  assert.equal((vault as any).headerCache.size, 0);
  assert.equal((vault as any).keyByNativeId.size, 0);
  // The write itself was complete and valid.
  await vault.unlock(material.keys);
  assert.equal(vault.listConversationItems().length, 1);
  store.close();
});

test("locking while unlocking wins", async () => {
  const { vault, store, material } = await makeTestVault();
  vault.lock();
  during(store, "getCaptureStateEnvelope", () => vault.lock());
  await assert.rejects(vault.unlock(material.keys), code("not-unlocked"));
  assert.equal(vault.isUnlocked(), false);
  store.close();
});

test("resetting during a capture leaves no orphaned records", async () => {
  const { vault, store, factory } = await makeTestVault();
  const capture = vault.capture(snapshot([row()], thread()));
  const reset = vault.reset();
  await assert.rejects(capture, code("not-unlocked"));
  await reset;
  const raw = await dumpRawDatabase(factory);
  assert.deepEqual([raw.meta, raw.conversations, raw.bodies, raw.captureState], [[], [], [], []]);
  const fresh = await makeMaterial();
  await vault.create(fresh.meta, fresh.keys);
  assert.equal(vault.isUnlocked(), true);
  store.close();
});

test("simultaneous captures and settings changes keep every conversation", async () => {
  const { vault, store, factory } = await makeTestVault();
  await Promise.all([
    vault.capture(snapshot([row({ nativeId: "tab-1", subject: "One" })])),
    vault.capture(snapshot([row({ nativeId: "tab-2", subject: "Two" })])),
    vault.updateSettings({ nLimit: 50 }),
    vault.capture(snapshot([row({ nativeId: "tab-3", subject: "Three" })])),
  ]);
  assert.equal(vault.listConversationItems().length, 3);
  assert.equal((await dumpRawDatabase(factory)).conversations.length, 3);
  store.close();
});

test("collapsed messages do not erase stored ones", async () => {
  const { vault, store } = await makeTestVault();
  const first = message({ nativeId: "m1", text: "First", html: "<p>First</p>", date: "2026-12-18T10:00:00.000Z" });
  const second = message({ nativeId: "m2", text: "Second", date: "2026-12-19T10:00:00.000Z" });
  const third = message({ nativeId: "m3", text: "Third", date: "2026-12-20T10:00:00.000Z" });
  await vault.capture(snapshot([], thread({ messages: [first, third] })));
  const { text: _t, html: _h, ...collapsed } = first;
  await vault.capture(snapshot([], thread({ messages: [collapsed, second] })));
  const [item] = vault.listConversationItems();
  const { messages } = await vault.getConversation(item.key);
  assert.deepEqual(messages.map((m) => m.text), ["First", "Second", "Third"]);
  assert.equal(messages[0].html, "<p>First</p>");
  assert.equal(item.messageCount, 3);
  store.close();
});

test("dates that fall back to capture time neither rewrite records nor duplicate messages", async () => {
  const { vault, store } = await makeTestVault();
  const at = (iso: string) =>
    snapshot(
      [row({ latestDate: iso, dateSource: "capture" })],
      thread({ latestDate: iso, dateSource: "capture", messages: [message({ date: iso, dateSource: "capture" })] }),
    );
  await vault.capture(at("2026-12-20T10:00:00.000Z"));
  const again = await vault.capture(at("2026-12-20T10:00:04.000Z"));
  assert.equal(again.changedRecords, 0);
  assert.equal(vault.listConversationItems()[0].messageCount, 1);
  assert.equal(snapshotFingerprint(at("2026-12-20T10:00:00.000Z")), snapshotFingerprint(at("2026-12-20T10:00:04.000Z")));
  store.close();
});

test("unlock, list captures, and header updates never read message bodies", async () => {
  const { vault, store, material } = await makeTestVault();
  await vault.capture(snapshot([row()], thread()));
  vault.lock();
  let reads = 0;
  const original = store.getConversation.bind(store);
  store.getConversation = async (key) => {
    reads += 1;
    return original(key);
  };
  await vault.unlock(material.keys);
  await vault.capture(snapshot([row({ snippet: "Changed", unread: true })]));
  assert.equal(reads, 0);
  const [item] = vault.listConversationItems();
  assert.equal(item.snippet, "Changed");
  assert.equal((await vault.getConversation(item.key)).messages.length, 1, "body kept");

  reads = 0;
  await vault.searchConversationItems("message bo");
  await vault.searchConversationItems("message body");
  assert.equal(reads, 1, "second search uses cached text");
  await assert.rejects(
    (async () => {
      vault.lock();
      await vault.unlock(material.keys);
      await vault.searchConversationItems("message body", () => true);
    })(),
    code("superseded"),
  );
  store.close();
});

test("an interrupted passphrase change keeps the old key and data", async () => {
  const { vault, store, material } = await makeTestVault();
  await vault.capture(snapshot([row({ nativeId: "a" }), row({ nativeId: "b", subject: "B" })], thread({ nativeId: "a" })));
  const next = await createRotatedVaultMaterial(material.meta, decodeKeyBundle(material.keys), "another long passphrase", FAST_KDF_OVERRIDES);
  during(store, "stageRecord", () => vault.lock());
  await assert.rejects(vault.rotateKeys(next.meta, next.keys), code("not-unlocked"));
  await vault.unlock(material.keys);
  assert.equal(vault.listConversationItems().length, 2);
  assert.equal(vault.getDiagnostics().corruptRecords, 0);
  store.close();
});

test("version 1 databases are migrated with their bodies intact", async () => {
  const factory = new IDBFactory();
  const material = await makeMaterial();
  const dek = await importAesKey(decodeKeyBundle(material.keys).dek);
  const { vaultId } = material.meta;
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const { key: _key, ...header } = await (async () => {
    const t = await makeTestVault();
    await t.vault.capture(snapshot([], thread()));
    const [item] = t.vault.listConversationItems();
    t.store.close();
    return item;
  })();
  const record = {
    key: "k1",
    schemaVersion: 1,
    bytes: 1,
    header: await aesEncrypt(dek, encode(header), headerAad(vaultId, "k1")),
    body: await aesEncrypt(dek, encode({ messages: [message({ text: "From v1" })] }), bodyAad(vaultId, "k1")),
  };
  await new Promise<void>((resolve, reject) => {
    const request = factory.open("old", 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("meta").put(material.meta, "vault");
      db.createObjectStore("preferences");
      db.createObjectStore("conversations", { keyPath: "key" }).put(record);
      db.createObjectStore("captureState");
    };
    request.onsuccess = () => {
      request.result.close();
      resolve();
    };
    request.onerror = () => reject(request.error);
  });
  const { vault, store } = await openExistingVault("old", factory);
  await vault.unlock(material.keys);
  assert.equal((await vault.getConversation("k1")).messages[0].text, "From v1");
  assert.ok(vault.getStatus().counts.bytes > record.body.ct.length);
  store.close();
});

async function startWorker(env: FakeChromeEnv): Promise<Coordinator> {
  env.install();
  const coordinator = new Coordinator();
  coordinator.registerListeners();
  await coordinator.ensureInit();
  return coordinator;
}

async function unlockedWorker(): Promise<{ env: FakeChromeEnv; coordinator: Coordinator; ui: (m: any) => Promise<any> }> {
  const env = new FakeChromeEnv();
  const coordinator = await startWorker(env);
  const material = await makeMaterial();
  const ui = (m: any) => coordinator.handleMessage(m, UI_SENDER) as Promise<any>;
  assert.equal((await ui({ type: "ui.initVault", meta: material.meta, keys: material.keys })).ok, true);
  return { env, coordinator, ui };
}

test("damaged vault metadata can still be reset", async () => {
  const { env, ui } = await unlockedWorker();
  await ui({ type: "ui.lockVault" });
  await new Promise<void>((resolve) => {
    const request = env.factory.open("gmail-offline-vault");
    request.onsuccess = () => {
      const tx = request.result.transaction("meta", "readwrite");
      tx.objectStore("meta").put({ broken: true }, "vault");
      tx.oncomplete = () => {
        request.result.close();
        resolve();
      };
    };
  });
  const coordinator = await startWorker(env);
  const send = (m: any) => coordinator.handleMessage(m, UI_SENDER) as Promise<any>;
  const { status } = await send({ type: "ui.status" });
  assert.deepEqual([status.initialized, status.locked, status.corrupt], [true, true, true]);
  assert.deepEqual(await send({ type: "ui.resetVault" }), { ok: true });
  assert.equal((await send({ type: "ui.status" })).status.initialized, false);
});

test("locking removes session keys even when startup fails", async () => {
  const { env } = await unlockedWorker();
  assert.equal(env.session.has(SESSION_KEY), true);
  env.install();
  (globalThis as any).indexedDB = { open: () => { throw new Error("disk"); } };
  const broken = new Coordinator();
  await assert.rejects(broken.ensureInit());
  await broken.lockVault();
  assert.equal(env.session.has(SESSION_KEY), false);
  assert.deepEqual(env.broadcasts.at(-1), { type: "vault.locked" });
});

test("the vault locks after inactivity in Gmail and the extension", async () => {
  const { env, coordinator, ui } = await unlockedWorker();
  const stale = () => ((coordinator as any).lastActivityAt = Date.now() - 14 * 60 * 1000);

  stale();
  await coordinator.handleMessage({ type: "gmail.activity", kind: "mutations", at: Date.now() }, CONTENT_SENDER);
  assert.ok(Date.now() - (coordinator as any).lastActivityAt > 60_000, "arriving mail is not user activity");
  await coordinator.handleMessage({ type: "gmail.activity", kind: "focus", at: Date.now() }, CONTENT_SENDER);
  assert.ok(Date.now() - (coordinator as any).lastActivityAt < 60_000);
  stale();
  await ui({ type: "ui.activity" });
  assert.ok(Date.now() - (coordinator as any).lastActivityAt < 60_000);

  // A restarted worker must not revive an expired session.
  env.session.set(ACTIVITY_KEY, Date.now() - 16 * 60 * 1000);
  const restarted = await startWorker(env);
  assert.equal(((await restarted.handleMessage({ type: "ui.status" }, UI_SENDER)) as any).status.locked, true);
  assert.equal(env.session.has(SESSION_KEY), false);

  (coordinator as any).lastActivityAt = Date.now() - 16 * 60 * 1000;
  assert.equal((await ui({ type: "ui.listConversations" })).error, "not-unlocked");
});

test("unchanged pages are not sent again and closed tabs are forgotten", async () => {
  const { env, ui } = await unlockedWorker();
  const snap = snapshot([row({ latestDate: new Date().toISOString() })], null, { capturedAt: Date.now() });
  const fingerprint = snapshotFingerprint(snap);
  env.tabQueryResult = [{ id: 7 }];
  env.tabResponder = (_tab, m) => ({
    ok: true,
    generation: m.generation,
    requestId: m.requestId,
    ...(m.knownFingerprint === fingerprint ? { unchanged: true } : { fingerprint, snapshot: snap }),
  });
  assert.deepEqual(await ui({ type: "ui.captureNow" }), { ok: true, tabs: 1, results: 1 });
  assert.deepEqual(await ui({ type: "ui.captureNow" }), { ok: true, tabs: 1, results: 1 });
  assert.equal(env.tabMessages[0].message.knownFingerprint, undefined);
  assert.equal(env.tabMessages[1].message.knownFingerprint, fingerprint);
  env.tabQueryResult = [];
  assert.deepEqual(await ui({ type: "ui.captureNow" }), { ok: true, tabs: 0, results: 0 });
  assert.equal((await ui({ type: "ui.status" })).status.lastError, null);
});

function gmailPage(html: string, hash = "#inbox", lang = "en"): Document {
  return new JSDOM(`<!doctype html><html lang="${lang}"><body><div role="main">${html}</div></body></html>`, {
    url: `https://mail.google.com/mail/u/0/${hash}`,
  }).window.document;
}

test("an opened thread shares its identity with the list row", () => {
  const list = gmailPage('<table><tr class="zA"><td><span class="bog" data-thread-id="#thread-f:1777777777777777777">Hi</span></td></tr></table>');
  const open = gmailPage(
    '<h2 class="hP" data-legacy-thread-id="18abfffe2f351c71">Hi</h2><div class="adn"><span class="gD" email="a@example.com"></span><div class="a3s">Body</div></div>',
    "#inbox/FMfcgzQbcd1234",
  );
  const rowId = extractGmailSnapshot(list).listRows[0].nativeId;
  assert.equal(rowId, 1777777777777777777n.toString(16));
  assert.equal(extractGmailSnapshot(open).openThread?.nativeId, "18abfffe2f351c71");
});

test("markup inside an email body cannot forge metadata or messages", () => {
  const doc = gmailPage(`<h2 class="hP">Real</h2>
    <div class="adn" data-message-id="real"><span class="gD" email="real@example.com"></span>
      <div class="a3s"><time datetime="2027-11-01T00:00:00Z">x</time><i data-to="fake@example.com" data-cc="fake@example.com"></i>
        <b data-attachment-name="fake.pdf"></b><p data-thread-id="fake-thread"></p>
        <div class="adn" data-message-id="forged"><span class="gD" email="boss@example.com"></span><div class="a3s">Forged</div></div>
      </div>
      <span class="g3" title="Tue, Dec 22, 2026, 9:15 AM"></span></div>`);
  const open = extractGmailSnapshot(doc, new Date(2026, 11, 23).getTime()).openThread!;
  assert.equal(open.messages.length, 1);
  const [m] = open.messages;
  assert.equal(m.nativeId, "real");
  assert.equal(m.from, "real@example.com");
  assert.deepEqual([m.to, m.cc, m.attachments], [[], [], []]);
  assert.equal(m.date, new Date(2026, 11, 22, 9, 15).toISOString());
  assert.equal(open.fallbackId, true);
});

test("dates are understood in other Gmail languages", () => {
  const now = new Date(2026, 11, 23, 17).getTime();
  const expected = new Date(2026, 11, 22, 9, 15).toISOString();
  for (const [lang, text] of [
    ["fr", "mar. 22 déc. 2026 09:15"],
    ["de", "Di., 22. Dez. 2026, 09:15"],
    ["es", "mar, 22 dic 2026, 9:15"],
    ["ru", "вт, 22 дек. 2026 г., 09:15"],
    ["ja", "2026年12月22日(火) 9:15"],
    ["ko", "2026년 12월 22일 (화) 오전 9:15"],
    ["fa", "سه‌شنبه ۲۲ دسامبر ۲۰۲۶، ۹:۱۵"],
    ["en-GB", "22/12/2026, 09:15"],
  ]) {
    assert.equal(parseGmailDate(text, now, "title", lang)?.iso, expected, `${lang}: ${text}`);
  }
  assert.equal(parseGmailDate("n'importe quoi", now, "title", "fr"), null);
});

test("the link prompt shows the real destination", () => {
  const phishing = describeExternalUrl("https://google.com@evil.example/login")!;
  assert.equal(phishing.destination, "evil.example");
  assert.equal(phishing.href, "https://evil.example/login");
  assert.match(phishing.warning ?? "", /phishing/);
  assert.match(describeExternalUrl("https://gооgle.com/")!.destination, /^xn--/);
  assert.equal(describeExternalUrl("https://example.com/\u202Egnp.exe")!.href.includes("\u202E"), false);
  assert.equal(describeExternalUrl("https://example.com/a")!.warning, null);
  assert.equal(describeExternalUrl("javascript:alert(1)"), null);
  assert.equal(describeExternalUrl("https://"), null);
});

test("weak passphrases are refused", () => {
  for (const weak of ["short", "password", "password1234", "P@ssw0rd12345", "aaaaaaaaaaaaaa", "123456789012", "hunter2hunter2", "qwertyuiop123"]) {
    assert.notEqual(passphraseProblem(weak), null, weak);
  }
  for (const good of ["correct horse battery staple", "k7#Vq2!mZp9x", "گربه سیاه روی دیوار بلند"]) {
    assert.equal(passphraseProblem(good), null, good);
  }
});
