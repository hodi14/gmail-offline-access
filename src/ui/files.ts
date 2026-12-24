import { cleanFileName } from "../shared/file-name.ts";
import type { SavedFile } from "../shared/types.ts";
import { base64ToBytes, bytesToBase64 } from "../vault/encoding.ts";
import { sendUi } from "./client.ts";
import { append, button, describeError, formatBytes, make, setMessage } from "./dom.ts";

/** Hand a decrypted file to the browser's download, never opening it here. */
function download(name: string, bytes: Uint8Array): void {
  // A generic type keeps the browser from rendering it on the extension's origin.
  const blob = new Blob([bytes as BlobPart], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const link = make("a", { attrs: { href: url, download: cleanFileName(name) } });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Files the user added to one conversation. `onChange` reloads the conversation. */
export function renderFiles(key: string, files: SavedFile[], onChange: () => void): HTMLElement {
  const section = make("section", { className: "saved-files", attrs: { "aria-label": "Saved files" } });
  const message = make("p", { className: "message muted", attrs: { role: "status" } });
  const list = make("ul", { className: "saved-file-list" });

  for (const file of files) {
    const item = make("li", { className: "saved-file" });
    const save = button("Save a copy", undefined, { small: true });
    save.addEventListener("click", () => {
      void sendUi<{ name: string; data: string }>({ type: "ui.getFile", key, id: file.id }).then((result) => {
        if (result.ok) download(result.name, base64ToBytes(result.data));
        else setMessage(message, describeError(result.error), "error");
      });
    });
    const remove = button("Remove", undefined, { small: true });
    remove.addEventListener("click", () => {
      // Second click confirms: the encrypted copy cannot be brought back.
      if (!remove.classList.contains("danger")) {
        remove.classList.add("danger");
        remove.textContent = "Really remove?";
        return;
      }
      void sendUi({ type: "ui.removeFile", key, id: file.id }).then((result) => {
        if (result.ok) onChange();
        else setMessage(message, describeError(result.error), "error");
      });
    });
    append(
      item,
      make("span", { className: "saved-file-name", text: cleanFileName(file.name) }),
      make("span", { className: "hint", text: formatBytes(file.size) }),
      save,
      remove,
    );
    list.appendChild(item);
  }

  const input = make("input", { attrs: { type: "file", multiple: "", "aria-label": "Files to add" } });
  input.hidden = true;
  const add = button("Add file", undefined, { small: true });
  add.addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    void (async () => {
      add.disabled = true;
      setMessage(message, "Encrypting…", "muted");
      let added = 0;
      for (const file of Array.from(input.files ?? [])) {
        let error: string | undefined;
        try {
          const data = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
          const result = await sendUi({ type: "ui.addFile", key, name: file.name, data });
          if (!result.ok) error = result.error;
        } catch {
          error = "internal-error";
        }
        if (error) {
          input.value = "";
          add.disabled = false;
          setMessage(message, `${cleanFileName(file.name)}: ${describeError(error)}`, "error");
          return;
        }
        added += 1;
      }
      input.value = "";
      add.disabled = false;
      if (added > 0) onChange();
    })();
  });

  append(section, make("h3", { text: "Files" }));
  if (files.length > 0) section.appendChild(list);
  append(
    section,
    add,
    input,
    make("p", {
      className: "hint",
      text: "Download an attachment in Gmail, then add it here to keep an encrypted copy. The downloaded original stays in your Downloads folder until you delete it.",
    }),
    message,
  );
  return section;
}
