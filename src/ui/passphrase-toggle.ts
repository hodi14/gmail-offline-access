/** Eye buttons inside passphrase fields. Each one shows or hides its own field. */

function setVisible(toggle: HTMLButtonElement, visible: boolean): void {
  const input = toggle.parentElement?.querySelector("input");
  if (!input) return;
  input.type = visible ? "text" : "password";
  const label = visible ? "Hide passphrase" : "Show passphrase";
  toggle.classList.toggle("visible", visible);
  toggle.title = label;
  toggle.setAttribute("aria-label", label);
}

function toggles(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>(".reveal-toggle"));
}

export function initPassphraseToggles(): void {
  for (const toggle of toggles()) {
    setVisible(toggle, false);
    // Keep the cursor in the field.
    toggle.addEventListener("mousedown", (event) => event.preventDefault());
    toggle.addEventListener("click", () => setVisible(toggle, !toggle.classList.contains("visible")));
  }
}

/** Mask every field again, so the next passphrase typed is not shown. */
export function hidePassphrases(): void {
  for (const toggle of toggles()) setVisible(toggle, false);
}
