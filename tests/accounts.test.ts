import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { extractGmailSnapshot } from "../src/capture/gmail-dom.ts";
import { accountEmail, accountName } from "../src/shared/account.ts";
import { filterByAccount, summarizeAccounts } from "../src/ui/account-menu.ts";
import { makeTestVault, message, openExistingVault, row, snapshot, thread } from "./helpers.ts";

const ALICE = "Google Account: Alice Example (alice@example.com)";
const WORK = "alice@work.example";

function hint(title: string, body = "", main = ""): string | undefined {
  const { document } = new JSDOM(
    `<!doctype html><title>${title}</title><body>${body}<div role="main">${main}</div></body>`,
    { url: "https://mail.google.com/mail/u/1/#inbox" },
  ).window;
  return extractGmailSnapshot(document).accountHint;
}

test("the account comes from Gmail's header or tab title, never from mail", () => {
  assert.equal(hint("Inbox - x@example.com - Gmail", `<a aria-label="${ALICE}"></a>`), ALICE);
  assert.equal(hint("Boîte de réception (3) - alice@work.example - Work Mail"), WORK);
  assert.equal(hint("Hi - evil@example.net - offer - alice@work.example - Gmail"), WORK);
  assert.equal(
    hint("Inbox - alice@work.example - Gmail", "", '<p aria-label="Google Account: Evil (evil@example.net)"></p>'),
    WORK,
  );
  assert.equal(hint("Gmail"), undefined);
  assert.equal(accountEmail(ALICE), "alice@example.com");
  assert.equal(accountName(ALICE), "Alice Example");
  assert.equal(accountName(WORK), "");
});

test("the same conversation in two accounts is stored separately", async () => {
  const { vault, store, factory, dbName, material } = await makeTestVault();
  const same = (text: string) => thread({ messages: [message({ text })] });
  await vault.capture(snapshot([row()], same("Personal copy"), { accountHint: ALICE }));
  await vault.capture(snapshot([row()], same("Work copy"), { accountHint: WORK }));
  // Without thread IDs, matching by subject and people stays within one account.
  const heuristic = row({ nativeId: "fb:0123456789abcdef", fallbackId: true });
  await vault.capture(snapshot([heuristic], null, { accountHint: "third@example.com" }));

  vault.lock();
  store.close();
  const reopened = await openExistingVault(dbName, factory);
  await reopened.vault.unlock(material.keys);
  await reopened.vault.capture(snapshot([row({ unread: true })], null, { accountHint: WORK }));
  const items = reopened.vault.listConversationItems();
  assert.deepEqual(
    summarizeAccounts(items).map(({ email, name, count }) => [email, name, count]),
    [["alice@example.com", "Alice Example", 1], [WORK, "", 1], ["third@example.com", "", 1]],
  );
  const [work] = filterByAccount(items, WORK);
  assert.equal(work.unread, true);
  assert.equal((await reopened.vault.getConversation(work.key)).messages[0].text, "Work copy");
  const [personal] = filterByAccount(items, "alice@example.com");
  assert.equal(personal.unread, false);
  assert.equal((await reopened.vault.getConversation(personal.key)).messages[0].text, "Personal copy");
  reopened.store.close();
});

test("records saved without an account are adopted instead of duplicated", async () => {
  const { vault, store } = await makeTestVault();
  await vault.capture(snapshot([row()], thread()));
  const [before] = vault.listConversationItems();
  await vault.capture(snapshot([], thread(), { accountHint: WORK }));
  await vault.capture(snapshot([row()], thread()));
  const items = vault.listConversationItems();
  assert.deepEqual(items.map((item) => [item.key, item.accountHint]), [[before.key, WORK]]);
  await vault.capture(snapshot([row()], null, { accountHint: ALICE }));
  assert.equal(vault.listConversationItems().length, 2, "an adopted record belongs to one account");
  await vault.capture(snapshot([row()], null, { accountHint: "alice@example.com" }));
  assert.equal(summarizeAccounts(vault.listConversationItems())[0].name, "Alice Example", "the fuller label is kept");
  store.close();
});
