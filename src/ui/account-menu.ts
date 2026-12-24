import { accountEmail, accountName } from "../shared/account.ts";
import type { ConversationListItem } from "../shared/types.ts";
import { append, byId, clear, make } from "./dom.ts";

/** null shows every account; "" shows conversations whose account is unknown. */
export type AccountChoice = string | null;

export interface AccountSummary {
  email: string;
  name: string;
  count: number;
}

const AVATAR_COLORS = 6;

export function summarizeAccounts(items: ConversationListItem[]): AccountSummary[] {
  const accounts = new Map<string, AccountSummary>();
  for (const item of items) {
    const email = accountEmail(item.accountHint) ?? "";
    const known = accounts.get(email) ?? { email, name: "", count: 0 };
    known.count += 1;
    if (!known.name) known.name = accountName(item.accountHint);
    accounts.set(email, known);
  }
  // Unknown goes last.
  return [...accounts.values()].sort((a, b) =>
    a.email === "" ? 1 : b.email === "" ? -1 : a.email.localeCompare(b.email),
  );
}

export function filterByAccount(items: ConversationListItem[], choice: AccountChoice): ConversationListItem[] {
  if (choice === null) return items;
  return items.filter((item) => (accountEmail(item.accountHint) ?? "") === choice);
}

function avatar(account: AccountSummary | null): HTMLElement {
  if (!account) return make("span", { className: "avatar avatar-all", text: "All" });
  if (!account.email) return make("span", { className: "avatar avatar-all", text: "?" });
  let hash = 0;
  for (const char of account.email) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return make("span", {
    className: `avatar avatar-${hash % AVATAR_COLORS}`,
    text: (Array.from(account.name || account.email)[0] ?? "?").toUpperCase(),
  });
}

/** Account button and menu in the viewer's top bar. The choice is kept in memory only. */
export class AccountMenu {
  private readonly root = byId("account-switcher");
  private readonly trigger = byId<HTMLButtonElement>("account-button");
  private readonly menu = byId("account-menu");
  private readonly items = byId("account-items");
  private readonly onChange: () => void;
  private accounts: AccountSummary[] = [];
  private choice: AccountChoice = null;
  private drawn = "";

  constructor(onChange: () => void) {
    this.onChange = onChange;
    this.trigger.addEventListener("click", () => this.toggle(this.menu.hidden === true));
    this.root.addEventListener("keydown", (event) => this.onKey(event));
    document.addEventListener("pointerdown", (event) => {
      if (!this.root.contains(event.target as Node | null)) this.toggle(false);
    });
    // Clicks inside an email frame do not reach this document.
    window.addEventListener("blur", () => this.toggle(false));
    this.reset();
  }

  get selected(): AccountChoice {
    return this.choice;
  }

  get hasSeveral(): boolean {
    return this.accounts.length > 1;
  }

  /** Refresh from the complete, unfiltered conversation list. */
  update(all: ConversationListItem[]): void {
    this.accounts = summarizeAccounts(all);
    if (this.choice !== null && !this.accounts.some((account) => account.email === this.choice)) {
      this.choice = null;
    }
    this.root.hidden = false;
    this.render();
  }

  /** Forget everything on lock: addresses are vault content. */
  reset(): void {
    this.accounts = [];
    this.choice = null;
    this.root.hidden = true;
    this.toggle(false);
    this.render();
  }

  private toggle(open: boolean): void {
    if (this.menu.hidden === !open) return;
    this.menu.hidden = !open;
    this.trigger.setAttribute("aria-expanded", String(open));
    if (open) this.items.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }

  private onKey(event: KeyboardEvent): void {
    if (this.menu.hidden) return;
    if (event.key === "Escape") {
      this.toggle(false);
      this.trigger.focus();
      return;
    }
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const options = Array.from(this.items.querySelectorAll<HTMLElement>("button"));
    const index = options.indexOf(document.activeElement as HTMLElement);
    options[(index + step + options.length) % options.length]?.focus();
  }

  private select(choice: AccountChoice): void {
    this.toggle(false);
    this.trigger.focus();
    if (choice === this.choice) return;
    this.choice = choice;
    this.render();
    this.onChange();
  }

  private render(): void {
    const signature = JSON.stringify([this.choice, this.accounts]);
    if (signature === this.drawn) return;
    this.drawn = signature;
    const current = this.accounts.find((account) => account.email === this.choice) ?? null;
    const label = current ? current.email || "Unknown account" : "All accounts";
    clear(this.trigger);
    this.trigger.appendChild(avatar(current));
    this.trigger.title = label;
    this.trigger.setAttribute("aria-label", `Account: ${label}. Switch account`);

    const hadFocus = this.items.contains(document.activeElement);
    clear(this.items);
    const total = this.accounts.reduce((sum, account) => sum + account.count, 0);
    this.addItem(null, null, "All accounts", "", total);
    for (const account of this.accounts) {
      const title = account.name || account.email || "Unknown account";
      const detail = account.email ? (account.name ? account.email : "") : "Gmail did not show an address";
      this.addItem(account.email, account, title, detail, account.count);
    }
    if (hadFocus) this.items.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }

  private addItem(
    choice: AccountChoice,
    account: AccountSummary | null,
    title: string,
    detail: string,
    count: number,
  ): void {
    const item = make("button", {
      className: "account-item",
      attrs: { type: "button", role: "menuitemradio", "aria-checked": String(choice === this.choice) },
    });
    const text = make("span", { className: "account-text" });
    text.appendChild(make("span", { className: "account-title", text: title }));
    if (detail) text.appendChild(make("span", { className: "account-detail", text: detail }));
    append(item, avatar(account), text, make("span", { className: "account-count", text: String(count) }));
    item.addEventListener("click", () => this.select(choice));
    this.items.appendChild(item);
  }
}
