import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { Coordinator } from "../src/background/coordinator.ts";
import type { CaptureSnapshot } from "../src/shared/types.ts";
import {
  CONTENT_SENDER,
  EXT_ID,
  EXT_ORIGIN,
  FakeChromeEnv,
  GMAIL_URL,
  SESSION_KEY,
  UI_SENDER,
} from "./fake-browser.ts";
import { dumpRawDatabase, makeMaterial, message, row, snapshot, thread } from "./helpers.ts";

afterEach(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  delete g.chrome;
  delete g.browser;
  delete g.indexedDB;
});

async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("timed out waiting for condition");
}

async function newCoordinator(env: FakeChromeEnv): Promise<Coordinator> {
  env.install();
  const coordinator = new Coordinator();
  coordinator.registerListeners();
  await coordinator.ensureInit();
  return coordinator;
}

async function ui(
  coordinator: Coordinator,
  messageValue: Record<string, unknown>,
  sender: unknown = UI_SENDER,
): Promise<any> {
  return coordinator.handleMessage(messageValue, sender);
}

function makeSnapshot(capturedAt: number): CaptureSnapshot {
  const latestDate = new Date(capturedAt - 60 * 60 * 1000).toISOString();
  return snapshot(
    [
      row({
        nativeId: "thread-1",
        subject: "Quarterly report",
        participants: ["Alice <alice@example.com>"],
        snippet: "Snippet text visible on the list row",
        latestDate,
        dateSource: "datetime",
      }),
    ],
    thread({
      nativeId: "thread-1",
      subject: "Quarterly report",
      participants: ["Alice <alice@example.com>", "Bob <bob@example.com>"],
      latestDate,
      dateSource: "datetime",
      messages: [
        message({
          nativeId: "msg-1",
          subject: "Quarterly report",
          date: latestDate,
          dateSource: "datetime",
          text: "Meet at noon in the cafe.",
          html: "<p>Meet at <b>noon</b> in the cafe.</p>",
        }),
      ],
    }),
    { capturedAt },
  );
}

test("background router enforces sender, frame, and message-type authorization", async () => {
  const env = new FakeChromeEnv();
  const coordinator = await newCoordinator(env);
  const forbidden = { ok: false, error: "forbidden" };

  let result = await ui(coordinator, { type: "ui.status" });
  assert.equal(result.ok, true);
  assert.equal(result.status.initialized, false);

  // Trusted extension page in a tab (frame 0) is accepted.
  result = await ui(
    coordinator,
    { type: "ui.status" },
    { id: EXT_ID, url: `${EXT_ORIGIN}ui/settings.html`, tab: { id: 3 }, frameId: 0 },
  );
  assert.equal(result.ok, true);

  // Gmail web page or content script cannot call UI operations.
  assert.deepEqual(
    await coordinator.handleMessage(
      { type: "ui.status" },
      { id: EXT_ID, url: GMAIL_URL, tab: { id: 7 } },
    ),
    forbidden,
  );
  assert.deepEqual(
    await coordinator.handleMessage({ type: "ui.status" }, { url: GMAIL_URL, tab: { id: 7 } }),
    forbidden,
  );
  assert.deepEqual(
    await coordinator.handleMessage(
      { type: "ui.status" },
      { id: "other-extension-id", url: "chrome-extension://other/ui/popup.html" },
    ),
    forbidden,
  );

  // Only the top frame of a Gmail tab is a valid content sender.
  assert.deepEqual(
    await coordinator.handleMessage(
      { type: "gmail.hello", at: Date.now() },
      { id: EXT_ID, url: GMAIL_URL, tab: { id: 7 }, frameId: 1 },
    ),
    forbidden,
  );
  assert.deepEqual(
    await coordinator.handleMessage(
      { type: "gmail.hello", at: Date.now() },
      { id: EXT_ID, url: GMAIL_URL },
    ),
    forbidden,
  );
  assert.deepEqual(
    await coordinator.handleMessage(
      { type: "gmail.hello", at: Date.now() },
      { id: "other-extension-id", url: GMAIL_URL, tab: { id: 7 }, frameId: 0 },
    ),
    forbidden,
  );
  assert.deepEqual(await coordinator.handleMessage({ type: "gmail.hello", at: Date.now() }, null), forbidden);

  // Message types are confined to their direction.
  assert.deepEqual(await ui(coordinator, { type: "gmail.hello", at: Date.now() }), forbidden);
  assert.deepEqual(await ui(coordinator, { type: "capture.request", generation: 0, requestId: "abc" }), forbidden);
  assert.deepEqual(
    await ui(coordinator, { type: "ui.status" }, CONTENT_SENDER),
    forbidden,
  );
  assert.deepEqual(
    await ui(coordinator, { type: "capture.request", generation: 0, requestId: "abc" }, CONTENT_SENDER),
    forbidden,
  );
  assert.deepEqual(
    await ui(coordinator, { type: "content.injected", at: Date.now() }, CONTENT_SENDER),
    forbidden,
  );

  // Content activity is accepted while locked, but produces no capture.
  result = await ui(coordinator, { type: "gmail.hello", at: Date.now() }, CONTENT_SENDER);
  assert.deepEqual(result, { ok: true, remindUnlock: false });
  result = await ui(coordinator, { type: "gmail.activity", kind: "mutations", at: Date.now() }, CONTENT_SENDER);
  assert.deepEqual(result, { ok: true, remindUnlock: false });

  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(env.tabMessages.length, 0);
  assert.equal(env.broadcasts.length, 0);

  // The runtime.onMessage bridge uses the callback form compatible with Chrome 116+.
  const invocation = env.runtimeOnMessage.invokeWithResponse({ type: "ui.status" }, UI_SENDER);
  assert.equal(invocation.length, 1);
  assert.equal(invocation[0].returned, true);
  await waitFor(() => invocation[0].responses.length === 1);
  assert.equal((invocation[0].responses[0] as any).ok, true);
});

test("vault lifecycle encrypts captures, keeps keys in memory-only session storage, and locks safely", async () => {
  const env = new FakeChromeEnv();
  const coordinator = await newCoordinator(env);
  const material = await makeMaterial();

  assert.equal(env.sessionAccessLevel, "TRUSTED_CONTEXTS");

  let result = await ui(coordinator, { type: "ui.getVaultMeta" });
  assert.equal(result.ok, true);
  assert.equal(result.meta, null);

  result = await ui(coordinator, { type: "ui.unlockVault", keys: material.keys });
  assert.deepEqual(result, { ok: false, error: "not-initialized" });

  result = await ui(coordinator, { type: "ui.initVault", meta: material.meta, keys: material.keys });
  assert.equal(result.ok, true);
  assert.equal(env.idleInterval, 15 * 60);
  assert.equal(env.badgeText, "0");
  assert.ok(env.broadcasts.some((event: any) => event.type === "vault.unlocked"));

  const storedSession = env.session.get(SESSION_KEY) as any;
  assert.equal(storedSession.vaultId, material.meta.vaultId);
  assert.equal(storedSession.keyVersion, material.meta.keyVersion);
  assert.deepEqual(storedSession.keys, material.keys);

  result = await ui(coordinator, { type: "ui.initVault", meta: material.meta, keys: material.keys });
  assert.deepEqual(result, { ok: false, error: "already-initialized" });

  // Capture via the single-flight capture path; the content response is validated and stored.
  env.tabQueryResult = [{ id: 7 }];
  const capturedAt = Date.now();
  const snap = makeSnapshot(capturedAt);
  let request: any = null;
  env.tabResponder = async (_tabId, messageValue) => {
    request = messageValue;
    return {
      ok: true,
      generation: messageValue.generation,
      requestId: messageValue.requestId,
      snapshot: snap,
    };
  };
  result = await ui(coordinator, { type: "ui.captureNow" });
  assert.equal(result.ok, true);
  assert.equal(result.tabs, 1);
  assert.equal(result.results, 1);
  assert.equal(request.type, "capture.request");
  assert.equal(Number.isInteger(request.generation), true);
  assert.match(request.requestId, /^[a-f0-9]{24}$/);
  assert.equal(env.tabMessages[0].tabId, 7);
  assert.equal(env.badgeText, "1");
  assert.ok(env.broadcasts.some((event: any) => event.type === "vault.updated"));

  result = await ui(coordinator, { type: "ui.listConversations" });
  assert.equal(result.ok, true);
  assert.equal(result.headers.length, 1);
  const header = result.headers[0];
  assert.equal(header.capture, "full");
  assert.equal(header.messageCount, 1);
  assert.equal(header.subject, "Quarterly report");
  assert.equal(header.nativeId, "thread-1");
  assert.notEqual(header.key, "thread-1");
  assert.match(header.key, /^[A-Za-z0-9_-]{43}$/);

  result = await ui(coordinator, { type: "ui.getConversation", key: header.key });
  assert.equal(result.ok, true);
  assert.equal(result.conversation.messages.length, 1);
  assert.equal(result.conversation.messages[0].text, "Meet at noon in the cafe.");
  assert.match(result.conversation.messages[0].html, /<b>noon<\/b>/);

  result = await ui(coordinator, { type: "ui.searchConversations", query: "quarterly" });
  assert.equal(result.headers.length, 1);
  result = await ui(coordinator, { type: "ui.searchConversations", query: "no-such-phrase" });
  assert.equal(result.headers.length, 0);

  // Stored objects are ciphertext plus opaque keys and settings only.
  const raw = JSON.stringify(await dumpRawDatabase(env.factory));
  for (const canary of [
    "Quarterly report",
    "Meet at noon",
    "alice@example.com",
    "Snippet text visible",
    "thread-1",
    "msg-1",
  ]) {
    assert.equal(raw.includes(canary), false, `plaintext leaked to IndexedDB: ${canary}`);
  }
  assert.match(raw, /"ct":"[A-Za-z0-9+/=]+"/);

  // Settings updates are validated and applied to the idle detector.
  env.tabQueryResult = [];
  result = await ui(coordinator, { type: "ui.updateSettings", patch: { autoLockMinutes: 30 } });
  assert.equal(result.ok, true);
  assert.equal(env.idleInterval, 30 * 60);

  result = await ui(coordinator, { type: "ui.updateSettings", patch: { nLimit: 50 } });
  assert.equal(result.ok, true);
  assert.equal(result.settings.nLimit, 50);

  result = await ui(coordinator, { type: "ui.updateSettings", patch: { captureEnabled: false } });
  assert.equal(result.ok, true);
  assert.deepEqual(await ui(coordinator, { type: "ui.captureNow" }), {
    ok: false,
    error: "capture-disabled",
  });
  result = await ui(coordinator, { type: "ui.updateSettings", patch: { captureEnabled: true } });
  assert.equal(result.ok, true);

  // Lock clears the in-memory session and rejects every data operation.
  result = await ui(coordinator, { type: "ui.lockVault" });
  assert.deepEqual(result, { ok: true });
  assert.equal(env.session.has(SESSION_KEY), false);
  assert.equal(env.badgeText, "LOCK");
  assert.deepEqual(await ui(coordinator, { type: "ui.listConversations" }), {
    ok: false,
    error: "not-unlocked",
  });
  assert.deepEqual(await ui(coordinator, { type: "ui.getConversation", key: header.key }), {
    ok: false,
    error: "not-unlocked",
  });
  assert.deepEqual(await ui(coordinator, { type: "ui.searchConversations", query: "quarterly" }), {
    ok: false,
    error: "not-unlocked",
  });
  assert.deepEqual(await ui(coordinator, { type: "ui.captureNow" }), {
    ok: false,
    error: "not-unlocked",
  });
  assert.deepEqual(await ui(coordinator, { type: "ui.updateSettings", patch: { nLimit: 10 } }), {
    ok: false,
    error: "not-unlocked",
  });

  // Wrong keys fail closed and leave the session empty.
  const wrongKey = Buffer.alloc(32, 7).toString("base64");
  result = await ui(coordinator, {
    type: "ui.unlockVault",
    keys: { dek: wrongKey, indexKey: wrongKey },
  });
  assert.deepEqual(result, { ok: false, error: "unlock-failed" });
  assert.equal(env.session.has(SESSION_KEY), false);
  assert.deepEqual(await ui(coordinator, { type: "ui.searchConversations", query: "quarterly" }), {
    ok: false,
    error: "not-unlocked",
  });

  // Correct keys restore the session and data access.
  result = await ui(coordinator, { type: "ui.unlockVault", keys: material.keys });
  assert.equal(result.ok, true);
  assert.equal(env.session.has(SESSION_KEY), true);
  result = await ui(coordinator, { type: "ui.listConversations" });
  assert.equal(result.ok, true);
  assert.equal(result.headers.length, 1);
  result = await ui(coordinator, { type: "ui.getConversation", key: header.key });
  assert.equal(result.conversation.messages[0].text, "Meet at noon in the cafe.");
});

test("worker suspension restores the unlocked session from storage.session and cleans unusable sessions", async () => {
  const env = new FakeChromeEnv();
  const coordinatorA = await newCoordinator(env);
  const material = await makeMaterial();

  let result = await ui(coordinatorA, {
    type: "ui.initVault",
    meta: material.meta,
    keys: material.keys,
  });
  assert.equal(result.ok, true);

  env.tabQueryResult = [{ id: 7 }];
  env.tabResponder = async (_tabId, messageValue) => ({
    ok: true,
    generation: messageValue.generation,
    requestId: messageValue.requestId,
    snapshot: makeSnapshot(Date.now()),
  });
  result = await ui(coordinatorA, { type: "ui.captureNow" });
  assert.equal(result.results, 1);
  assert.equal(env.session.has(SESSION_KEY), true);

  // A fresh Coordinator behaves like the restarted service worker/event page.
  const coordinatorB = await newCoordinator(env);
  result = await ui(coordinatorB, { type: "ui.status" });
  assert.equal(result.ok, true);
  assert.equal(result.status.initialized, true);
  assert.equal(result.status.locked, false);
  assert.equal(result.status.counts.full, 1);
  result = await ui(coordinatorB, { type: "ui.getConversation", key: (await ui(coordinatorB, { type: "ui.listConversations" })).headers[0].key });
  assert.equal(result.conversation.messages[0].text, "Meet at noon in the cafe.");

  // Session material from another vault must be discarded, not kept around.
  const session = env.session.get(SESSION_KEY) as any;
  env.session.set(SESSION_KEY, { ...session, vaultId: "0".repeat(32) });
  const coordinatorC = await newCoordinator(env);
  result = await ui(coordinatorC, { type: "ui.status" });
  assert.equal(result.status.initialized, true);
  assert.equal(result.status.locked, true);
  assert.equal(env.session.has(SESSION_KEY), false);
  assert.deepEqual(await ui(coordinatorC, { type: "ui.listConversations" }), {
    ok: false,
    error: "not-unlocked",
  });

  // Matching session metadata with unusable keys also fails closed and is removed.
  env.session.set(SESSION_KEY, {
    vaultId: material.meta.vaultId,
    keyVersion: material.meta.keyVersion,
    keys: {
      dek: Buffer.alloc(32, 1).toString("base64"),
      indexKey: Buffer.alloc(32, 2).toString("base64"),
    },
  });
  const coordinatorD = await newCoordinator(env);
  result = await ui(coordinatorD, { type: "ui.status" });
  assert.equal(result.status.locked, true);
  assert.equal(env.session.has(SESSION_KEY), false);
});

test("idle auto-lock and commands lock the vault and clear session material", async () => {
  const env = new FakeChromeEnv();
  const coordinator = await newCoordinator(env);
  const material = await makeMaterial();
  let result = await ui(coordinator, {
    type: "ui.initVault",
    meta: material.meta,
    keys: material.keys,
  });
  assert.equal(result.ok, true);
  assert.equal(env.session.has(SESSION_KEY), true);

  // A non-idle state changes nothing.
  env.idleOnStateChanged.invokeWithResponse("active");
  await new Promise((resolve) => setTimeout(resolve, 20));
  result = await ui(coordinator, { type: "ui.status" });
  assert.equal(result.status.locked, false);
  assert.equal(env.session.has(SESSION_KEY), true);

  // System idle triggers an automatic lock.
  env.idleOnStateChanged.invokeWithResponse("idle");
  await waitFor(async () => {
    const status = await ui(coordinator, { type: "ui.status" });
    return status.ok && status.status.locked === true;
  });
  await waitFor(() => env.badgeText === "LOCK");
  assert.equal(env.session.has(SESSION_KEY), false);
  assert.deepEqual(await ui(coordinator, { type: "ui.listConversations" }), {
    ok: false,
    error: "not-unlocked",
  });

  // Unlock again, then exercise keyboard commands.
  result = await ui(coordinator, { type: "ui.unlockVault", keys: material.keys });
  assert.equal(result.ok, true);

  env.commandOnCommand.invokeWithResponse("open-viewer");
  await waitFor(() => env.createdTabs.length === 1);
  assert.equal(env.createdTabs[0].url, `${EXT_ORIGIN}ui/viewer.html`);

  env.commandOnCommand.invokeWithResponse("lock-vault");
  await waitFor(async () => {
    const status = await ui(coordinator, { type: "ui.status" });
    return status.ok && status.status.locked === true;
  });
  assert.equal(env.session.has(SESSION_KEY), false);
});

test("in-flight capture responses arriving after lock are discarded", async () => {
  const env = new FakeChromeEnv();
  const coordinator = await newCoordinator(env);
  const material = await makeMaterial();
  let result = await ui(coordinator, {
    type: "ui.initVault",
    meta: material.meta,
    keys: material.keys,
  });
  assert.equal(result.ok, true);

  env.tabQueryResult = [{ id: 7 }];
  let resolveRequest: ((value: unknown) => void) | null = null;
  env.tabResponder = (tabId) => {
    assert.equal(tabId, 7);
    return new Promise((resolve) => {
      resolveRequest = resolve;
    });
  };

  const capturePromise = ui(coordinator, { type: "ui.captureNow" });
  await waitFor(() => resolveRequest !== null);
  await waitFor(() => env.tabMessages.length === 1);
  const requestMessage = env.tabMessages[0].message;
  assert.equal(requestMessage.type, "capture.request");

  // Lock while the content script is still producing its snapshot.
  result = await ui(coordinator, { type: "ui.lockVault" });
  assert.deepEqual(result, { ok: true });
  const pendingResolve = resolveRequest as unknown as (value: unknown) => void;
  pendingResolve({
    ok: true,
    generation: requestMessage.generation,
    requestId: requestMessage.requestId,
    snapshot: makeSnapshot(Date.now()),
  });

  result = await capturePromise;
  assert.deepEqual(result, { ok: true, tabs: 1, results: 0 });
  assert.equal(env.badgeText, "LOCK");

  // Activity arriving while locked is acknowledged but never requests a capture.
  const before = env.tabMessages.length;
  assert.deepEqual(
    await ui(coordinator, { type: "gmail.activity", kind: "navigation", at: Date.now() }, CONTENT_SENDER),
    { ok: true, remindUnlock: true },
  );
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(env.tabMessages.length, before);
  assert.equal(env.broadcasts.some((event: any) => event.type === "vault.updated"), false);

  // The rejected snapshot was not committed.
  result = await ui(coordinator, { type: "ui.unlockVault", keys: material.keys });
  assert.equal(result.ok, true);
  result = await ui(coordinator, { type: "ui.listConversations" });
  assert.equal(result.ok, true);
  assert.equal(result.headers.length, 0);
  assert.equal(env.badgeText, "0");
});
