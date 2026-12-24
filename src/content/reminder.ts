/**
 * Notice shown in Gmail while the vault is locked, because nothing is being
 * saved. It holds no mail data and lives in a closed shadow root, so the page
 * can neither read nor click it.
 */
export class UnlockReminder {
  private host: HTMLElement | null = null;
  private dismissed = false;
  private readonly onUnlock: () => void;

  constructor(onUnlock: () => void) {
    this.onUnlock = onUnlock;
  }

  update(show: boolean): void {
    // Dismissing lasts until the vault has been unlocked and locked again.
    if (!show) this.dismissed = false;
    if (show && !this.dismissed) this.show();
    else this.hide();
  }

  private hide(): void {
    this.host?.remove();
    this.host = null;
  }

  private show(): void {
    if (this.host) return;
    const host = document.createElement("div");
    host.style.cssText = "all: initial; position: fixed; left: 24px; bottom: 24px; z-index: 2147483646;";
    const root = host.attachShadow({ mode: "closed" });

    const box = document.createElement("div");
    box.setAttribute("role", "status");
    box.style.cssText =
      "display: flex; align-items: center; gap: 8px; max-width: 420px; padding: 10px 10px 10px 18px; border-radius: 16px;" +
      "background: #2f3033; color: #f1f0f4; font: 14px/1.4 Roboto, system-ui, sans-serif; box-shadow: 0 4px 16px rgba(0,0,0,.3);";
    const text = document.createElement("span");
    text.textContent = "Offline Gmail is locked, so new mail isn’t being saved.";
    const unlock = this.button("Unlock", "#a8c7fa", () => {
      this.hide();
      this.dismissed = true;
      this.onUnlock();
    });
    const dismiss = this.button("Dismiss", "#c4c7c5", () => {
      this.hide();
      this.dismissed = true;
    });
    box.append(text, unlock, dismiss);
    root.append(box);
    // Outside <body>, so it does not count as Gmail activity.
    document.documentElement.append(host);
    this.host = host;
  }

  private button(label: string, color: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.style.cssText =
      `flex-shrink: 0; padding: 8px 10px; border: 0; border-radius: 999px; background: none; color: ${color};` +
      "font: inherit; font-weight: 600; cursor: pointer;";
    button.addEventListener("click", (event) => {
      if (event.isTrusted) onClick();
    });
    return button;
  }
}
