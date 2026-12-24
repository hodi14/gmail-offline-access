# Gmail Offline Access

> **Status: early version (0.1.0), not yet tested with real Gmail.** Automated tests pass, and the Chromium package has worked in headless Microsoft Edge against a *fake* Gmail page. It has not been tested on live Gmail, in a Gmail PWA window, or in Firefox at all, and nobody independent has reviewed its security. Do not rely on it as your only copy of anything important. See [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md) for coverage and open items.

Gmail Offline Access is a local-first browser extension for Chromium-based browsers and Firefox. While you use Gmail at `https://mail.google.com`, it keeps an encrypted copy of what Gmail shows you, up to a limit you choose. Without a connection, you open an extension page to search and read what was saved. Conversations you never opened are saved as a subject and snippet only.

It is not a mail client and it is not a replacement for Gmail. There is no project server, no account, no cloud sync, no analytics, no Gmail API, no OAuth, and no third-party data sharing.

## Is it for you?

**It may help if** you want offline copies of mail you have already read, protected by a separate passphrase. The main benefit is against someone who gets your browser files: a shared computer, a copied profile or backup, or a stolen laptop without disk encryption.

**It is probably not for you if:**

- You need new or unread mail offline without opening it first. Gmail's own offline mode or a desktop mail app does that; this extension does not.
- You want attachments saved for you. You have to download each one and add it by hand.
- You want to write, send, or organize mail offline.
- You already use full-disk encryption on a computer only you use. The added protection is then small.

It does not make Gmail itself more private: Google can still read your mail. It is also one more piece of software that can read your open Gmail pages, so you have to trust its code and its updates.

## At a glance

| Area | Current behavior |
| --- | --- |
| Packaging | `npm run build` generates two self-contained builds: `chromium/` (Manifest V3 service worker) and `firefox/` (Manifest V3 event page) |
| Capture | Rendered snapshots read from the Gmail page: visible conversation-list rows and the messages of conversations you open |
| Limit | At most `N` conversations, default 200, range 1–2,000, plus a byte budget (default 250 MiB, range 50 MiB–5 GiB); per-message and per-conversation byte caps also apply |
| Offline use | A dedicated extension page (viewer) that loads from the extension package with no network connection |
| Encryption | Argon2id-derived key wraps a random data key and index key; AES-256-GCM encrypted records in extension-local IndexedDB |
| Files | You can add downloaded attachments to a conversation; copies are encrypted in the vault (default limit 10 MiB each, up to 25 MiB) |
| Network | The extension sends no requests of its own: no Gmail API, OAuth, telemetry, or remote assets. It opens Gmail or a link in a tab only when you click. See [what enforces this](#no-network-requests-of-its-own) |
| Access | Read-only: has no code to send, reply, archive, label, or delete. Gmail itself marks a conversation as read when you open it, including through **Open in Gmail** |
| PWA | Designed for Gmail installed as a Chromium PWA window; still an unverified validation gate |
| Distribution | Unpacked/temporary builds only; not signed or submitted to any store |

## Quick start

Prerequisites: Node.js and npm (developed and tested with Node v26.15.0). Browser targets are pinned provisionally: Chrome/Edge 116+ and Firefox 128+.

```sh
npm install
npm run build       # regenerate chromium/ and firefox/
npm run typecheck   # strict TypeScript check over src/ and tests/
npm test            # build, then run Node tests
npm run check       # typecheck + tests
```

Load the generated packages directly from this repository:

- **Chromium / Edge:** open `chrome://extensions` (or `edge://extensions`), enable Developer mode, choose **Load unpacked**, and select `chromium/`.
- **Firefox:** open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `firefox/manifest.json`. Firefox requires you to grant access to `https://mail.google.com/*` from onboarding or settings.

First run:

1. Onboarding opens after install. Allow access to Gmail if the browser asks, then create a passphrase (at least 12 characters; common and repetitive ones are refused). There is no recovery; store it safely.
2. Open Gmail in a normal tab or installed PWA window and let it render the conversation list or a thread.
3. Open the offline viewer from the toolbar popup or with `Alt+Shift+O`. The viewer and settings pages are extension pages; `Alt+Shift+L` locks the vault. The UI follows a simplified Material 3 Expressive style with pill-shaped buttons/cards, follows your device's light/dark setting by default (switch with the sun/moon button, switching back to the device's own mode resumes following it), and uses the bundled logo and toolbar icons locally.
4. Unlocking derives the key with Argon2id in the extension page. After the background context is suspended, the unlocked session is restored from memory-only `storage.session` until lock or browser exit.

Only `chromium/` and `firefox/` are extension packages. They are generated output; do not hand-edit them. See [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md) for the implemented behavior, tests, and pending real-browser checks.

## Is this possible?

**Partly: the extension can save only what Gmail has actually shown on the page.**

Gmail's web app does not use the public Gmail API inside the browser. When you open Gmail at `mail.google.com`, Google's web frontend authenticates using your Google account cookies and talks to Google's own web frontends and internal, undocumented endpoints (including batched internal RPCs and a live update channel). It renders the result as the Gmail interface.

The **public Gmail API** (`gmail.googleapis.com`) is a separate developer interface. It requires OAuth consent and access tokens with scopes such as `gmail.readonly`, which can read the mailbox outside Gmail's UI. This project deliberately does **not** use it, and does not access Gmail's cookies or replay its private internal endpoints either.

The extension reads only the rendered Gmail DOM through a content script on `mail.google.com`:

- It cannot ask Gmail for an email that has not been rendered.
- It cannot see response bodies of Gmail's own network requests.
- It cannot access Gmail's private offline cache reliably or safely.
- It will not click, scroll, or auto-open conversations to harvest them; doing so changes Gmail state (opening a thread normally marks it read), interferes with the UI, and is fragile.
- It makes no network requests of its own. Everything it saves comes from what Gmail already displayed.

The pieces needed for offline access exist in the browser and are implemented here: extension pages load offline, and IndexedDB plus Web Crypto hold a bounded, encrypted vault. `unlimitedStorage` plus a persistent-storage request allows larger vaults (the largest one tried was about 137 MiB, with synthetic mail); the byte budget and `N` limit keep usage bounded.

## How capture works

A content script runs only on `https://mail.google.com/*`. Gmail is a single-page app, so the script observes DOM mutations, hash/navigation events, focus, visibility, and page restore. It debounces those signals (1.8 seconds of quiet, capped at 5 seconds) and sends only a content-free activity message (`kind`, timestamp). The background coordinator rate-limits automatic capture per tab (4-second minimum interval), keeps one in-flight request per tab, and asks the content script for a snapshot only when the vault is unlocked and capture is enabled.

On request, the content script reads what is currently rendered and returns a normalized, size-capped snapshot in one response (a 15-second timeout applies):

- **Saved from the conversation list:** rendered rows — subject, participants, snippet, best available date, visible labels, unread/starred state, and the Gmail thread ID when exposed.
- **Saved from an opened conversation:** the rendered messages of that thread — sender, recipients (`to`/`cc`), per-message subject/date when exposed, plain text, sanitized HTML, truncation flags, and attachment names/metadata visible in the DOM.
- **Not saved:** message bodies of conversations you never open, rows Gmail has not rendered because its list is virtualized, attachment contents (unless you add the file yourself, see below), remote images, or anything from other sites.
- **Gmail state:** the extension only reads. It never clicks, scrolls, or navigates Gmail, adds nothing to the page except the unlock reminder, and it has no send/reply/archive/label/delete code. If you open a conversation, Gmail itself may mark it read as usual.
- **Fragility:** Gmail's page structure changes. Locators live in one adapter (`src/capture/gmail-dom.ts`) with synthetic fixture tests and a diagnostics view, but they have not yet been checked against live Gmail; selector drift may require an update.

Opening a conversation while the vault is unlocked promotes its list entry from a snippet-only snapshot to a fuller one. If Gmail does not expose a stable thread ID, the adapter derives a deterministic fallback identity from subject and participants and marks it `fallbackId`; the viewer labels these records **HEURISTIC ID**. Such records can still be promoted by exact or heuristic subject/participant matching, but without stable live selectors duplicate or mismatched records are possible. Browsing more of Gmail fills in more conversations, up to the limits. No complete-mailbox sync exists.

### Preparing to go offline

Saving mail you have not opened would require network requests, so the extension does not do it. Instead:

- **Not fully saved** in the viewer lists conversations that only have a snippet. **Open in Gmail** opens one in Gmail, where it is captured as usual. Opening an unread email in Gmail marks it as read.
- **Add file** keeps an encrypted copy of an attachment you downloaded from Gmail. The original stays in your Downloads folder, unencrypted, until you delete it. **Save a copy** writes a decrypted copy back to disk.
- **Unlock reminder:** while the vault is locked, a small notice in Gmail says that nothing is being saved. It contains no mail data, sits in a closed shadow root outside the page body, and can be turned off in Settings.

## What gets saved, and for how long

- **`N` counts conversations, not individual messages**, matching Gmail's UI. A conversation with ten messages counts as one toward `N`. Default: 200. Allowed range: 1–2,000. `N` is an upper bound, not a promise to fill.
- **Byte budget:** default 250 MiB, adjustable from 50 MiB to 5 GiB. Stored size counts encrypted record bytes, including envelopes and metadata.
- **Body caps:** each message is capped at 2 MiB of text and 2 MiB of HTML. A conversation's normalized message payload is capped at 8 MiB: HTML with a text alternative is dropped first, then text is trimmed from the newest messages backward, then whole messages are dropped from the newest end if still over budget. Truncated flags are set and surfaced in the viewer.
- **Eviction:** when `N` or the byte budget is exceeded, records are removed oldest-first by latest date. Ties put unchanged records before updated ones, then compare native IDs. A just-added or just-updated record can itself be evicted if it is among the oldest; the background status reports evicted records. Before eviction, a dirty record that exceeds the whole byte budget is shrunk: HTML is removed, then text, then the body is dropped to leave a partial header-only record, and as a last resort header text is shortened.
- **Added files:** count toward the byte budget. A file that does not fit is refused instead of evicting mail. Conversations with files are evicted last, and their files are deleted with them.
- **Partial vs full:** every saved conversation is labeled as snippet-only (`partial`, no rendered messages captured) or as containing captured message content (`full`, at least one rendered message). A snippet-only entry is useful offline, but it is not a saved email body. The viewer, popup, diagnostics, and counts distinguish the two.
- **Read-only:** removing something from the vault never touches Gmail.
- **Not stored in v1:** attachments you did not add yourself, remote images, fonts or stylesheets fetched from the network, drafts, composed replies, or Gmail data from private caches.
- **No backup:** the vault lives only in this browser profile. There is no export, import, or sync between devices in v1. If the profile, extension data, or passphrase is lost, the saved vault is lost. Reset in settings clears the local vault and session keys.

## When the vault updates

- **Triggers:** observable Gmail DOM activity, SPA navigation, returning to or focusing a Gmail tab, unlocking or creating the vault, enabling capture, and the manual **Capture now** action.
- **Debouncing and throttling:** the content script waits for 1.8 seconds of quiet (5-second maximum wait) before signaling activity; the background rate-limits automatic capture per tab to one request every 4 seconds, coalesces newer activity while a request is in flight, and times out a tab response after 15 seconds.
- **Locked vault:** no capture. The content script still signals that Gmail activity happened (no email content), and the background records the tab ID for later use. Any snapshot response that arrives after lock is discarded, and manual capture/unlock-dependent operations fail with `not-unlocked`.
- **Capture disabled:** settings can disable capture; automatic and manual capture then do nothing/fail with `capture-disabled`.
- **Offline:** Gmail cannot load new content, so nothing new is captured; the offline viewer still works from local records.
- **Browser closed:** nothing runs. The vault reflects the last successful capture.
- **Worker suspension:** Chromium's service worker and Firefox's event page can stop at any time. On restart, the coordinator reloads the vault and restores an unlocked session from memory-only `storage.session` only if it matches the stored vault and key version; unusable or mismatched session material is removed and the vault stays locked.

"Each time the Gmail window updates" is implemented as **debounced capture after observable Gmail UI activity**, not one snapshot per DOM mutation. There is no background sync, no push, no polling loop, and no network activity.

## Offline access and the Gmail PWA

- The offline viewer is an extension page, not a Gmail page. It loads from the extension package and does not depend on `mail.google.com`, Gmail's built-in offline mode, or any network request.
- A Gmail PWA on Chromium is a standalone window for `mail.google.com` in the same browser profile. Content scripts and host permissions are expected to apply there as they do in a normal tab, but this has **not yet been verified** on target Chrome/Edge versions.
- A PWA window may hide the extensions toolbar. Access paths that do not depend on Gmail being reachable: the `open-viewer` and `lock-vault` keyboard commands (default `Alt+Shift+O` / `Alt+Shift+L`, configurable in browser shortcut settings), and opening the viewer's extension URL from any browser window.
- Firefox has no Chromium-style PWA installation for Gmail; the extension is built for normal Firefox tabs (and any site-specific browsing Firefox itself supports).

## Security and privacy

### No network requests of its own

- The extension code contains **no network requests**: no Gmail API, no OAuth, no token refresh, no analytics, no crash reporting, no CDNs, no remote fonts, no extension-initiated update checks. `dompurify` and `hash-wasm` (including its WASM) are bundled into the generated packages.
- The only host permission is `https://mail.google.com/*`. Extension pages use this Content Security Policy:

  ```text
  default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'self'
  ```

  `'wasm-unsafe-eval'` is required to compile the bundled Argon2id WASM; no inline scripts, `unsafe-eval`, remote scripts, or remote frames are allowed.
- The extension never reads Gmail cookies, access tokens, or session data, and never calls Gmail's internal RPC endpoints. The content script has no IndexedDB, Web Crypto, or vault access.
- **What enforces this:** the policy above makes the browser block connections from the extension's own pages. It does **not** cover the content script that runs inside Gmail. That script has no networking code, and tests scan for common network APIs, but there the guarantee rests on the code rather than on the browser.
- **Open in Gmail** opens a `mail.google.com` address containing the conversation ID and, when known, your account address. Links in saved mail open only after you confirm them.
- The Gmail page itself still communicates with Google as usual; the extension does not change that.
- Static tests scan first-party source and generated bundles for network APIs, Gmail API/OAuth origins, sync storage, cookies, and related permissions. Real-browser network-log verification is still pending.

### Encryption at rest

- A passphrase is stretched with **Argon2id** (`hash-wasm`) using **64 MiB memory, 3 iterations, parallelism 1, 32-byte output, and a fresh 16-byte salt** to produce a key-encryption key (KEK). Test helpers override the KDF parameters only in tests; production defaults are as listed.
- The KEK wraps a random 256-bit data-encryption key (DEK) and a separate 256-bit index key together in one AES-256-GCM envelope. A separate key-check envelope under the DEK verifies keys on unlock. Changing the passphrase generates a new DEK and re-encrypts every record, so an old profile copy plus the old passphrase cannot read later data. Records are staged and swapped in with one transaction; an interruption leaves the old passphrase and data working. Records that already failed their integrity check are discarded at that point.
- Every stored envelope is encrypted with AES-256-GCM using a fresh random 96-bit nonce and additional authenticated data (AAD) binding the schema version, vault ID, record/envelope type, and opaque conversation key. Envelopes look like `{ v: 1, alg: "AES-256-GCM", iv, ct }`.
- **Encrypted:** conversation headers (subjects, participants, snippets, labels, dates, flags, account hint), full message bodies and metadata, added files and their names, and capture state/diagnostics.
- **Storage keys** are opaque 256-bit HMAC-SHA-256 values under the index key over a domain prefix and native ID (or fallback identity), encoded as base64url, not Gmail IDs or subjects. There is no plaintext search index; list and search operate on decrypted headers in memory while unlocked, and search decrypts bodies on demand for queries of two or more characters.
- **Storage location:** extension-origin IndexedDB (`gmail-offline-vault`, database version 3, which keeps message bodies and added files in separate stores so unlocking reads only headers; older databases are migrated automatically) only. The light/dark choice is kept unencrypted in a separate small database (`gmail-offline-ui`). `storage.sync` and `storage.local` are never used. A raw-database test checks that content canaries do not appear in plaintext.
- **Not hidden:** the existence of a vault, KDF parameters and salt, wrapped key/key-check envelopes, settings/preferences, record and file counts, ciphertext sizes, and approximate timing/usage are structurally visible to someone inspecting browser storage. The passphrase itself is never stored or logged. `storage.session` holds raw session keys in memory only while unlocked, restricted to trusted extension contexts where supported.

### Keys, unlock, and auto-lock

- Setup and unlock derive the KEK and unwrap keys in a trusted extension page (`src/ui/auth.ts`). The wrapped metadata lives in IndexedDB; unwrapped `KeyBundle` material is handed to the background via an internal runtime message from trusted extension UI. Only trusted extension pages (identified by extension origin and sender checks) can request data or operations.
- The background context is short-lived in Chromium (MV3 service worker) and non-persistent in Firefox (event page). To avoid asking for the passphrase after every suspension, unlocked session keys are kept in the browser's **memory-only `storage.session` area**, which is not persisted to disk and is cleared on browser exit. The coordinator attempts `storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })` where supported. Lock removes the session entry and clears in-memory keys, decrypted headers, and pending capture state.
- Raw key material exists in memory while unlocked and in `storage.session` while unlocked. **Auto-lock** (default 15 minutes, configurable 1–240) triggers on whichever comes first: the system becoming idle or locked (`idle` API), or that long without using Gmail or the extension. Mail arriving by itself does not count as use. No `alarms` permission is requested, so a suspended worker checks for expiry when it next wakes, before using the keys; an open viewer wakes it every minute. Manual lock and browser exit also lock.
- On lock, the background increments its capture generation, drops in-flight results, clears session material, broadcasts a lock event, and the viewer clears decrypted lists/details from the DOM. The badge shows `LOCK`. Session keys are removed first, before any step that can fail.
- Records that fail their integrity check are skipped, counted in Diagnostics, and never displayed; they no longer block the rest of the vault. If the vault metadata itself is damaged, reset still works.
- The extension is disabled in private/incognito windows, so private browsing is never saved to the vault.
- While unlocked, up to 32 million characters of decrypted message text may be cached in memory to speed up search. It is dropped on lock.
- **There is no passphrase recovery.** Losing the passphrase means losing the local copy. Offline guessing of the wrapped key cannot be rate-limited by the extension, so passphrase strength matters.

### Rendering untrusted email

Email HTML is treated as hostile input. Plain text is preferred and shown directly as inert text. HTML is normalized at capture inside the content script (using DOMPurify with a strict tag/attribute allowlist; scripts, styles, frames, forms, objects, SVG/MathML, event handlers, and unsafe URLs are removed; media elements are replaced with `[image]` / `[embedded content]` placeholders), stored only as ciphertext, and sanitized again with the same allowlist immediately before display in the trusted viewer. In the display pass, anchors lose `href`/`target`; only explicitly allowed `https:`, `http:`, `mailto:`, and `tel:` destinations of at most 4,096 characters are recorded in `data-link` with `rel="noopener noreferrer"`.

Formatted mail is rendered into an iframe with `sandbox="allow-same-origin"` only — no `allow-scripts`, `allow-forms`, `allow-popups`, or top navigation — and the extension page CSP (`connect-src 'none'`) applies. Remote content is never fetched: images and embedded content remain placeholders, CSS URLs are stripped, and the only stylesheet placed in the frame is the bundled extension `email.css` when its URL is an extension URL. Clicking a display link is intercepted by the parent viewer, which shows the destination in a confirmation bar and only opens it after an explicit **Open link** click. Attachments in captured mail are labels only. Files you add are never opened by the extension: **Save a copy** hands them to the browser as a generic download, with unsafe characters removed from the name.

Sanitizers are not perfect, which is why capture reduction, display sanitization, sandboxing, and CSP are layered. The HTML sanitizer and sandbox behavior are covered by jsdom tests and hostile fixtures, but real-browser CSP/frame enforcement still needs validation.

### Threat model

**Designed to protect against**

- Someone reading the extension's on-disk storage without the passphrase or an unlocked session, subject to passphrase strength.
- Mail leaking through a project server or a stolen Gmail token: there is no server, and the extension never has a token.
- Tracking pixels and remote resources when reading saved mail in the viewer. Gmail may already have loaded them.
- Accidental changes to Gmail state: the extension has no mutation code and never writes to Gmail.

**Not designed to protect against**

- **Mistakes in this extension.** The design uses standard algorithms, but the implementation has had no independent audit.
- **A malicious or compromised update.** Whoever controls the extension's code could change what it does with the mail it can read.
- **Google, or anyone with access to your Google account.** This is not end-to-end encryption of email; Google still holds and can read your mail. The encrypted vault protects the local snapshot made by this extension only.
- **Gmail's own caches, cookies, service worker, and browser cache.** Gmail may store mail data for its own offline features outside this extension's control.
- **What the Gmail page itself shares with Google.** The extension does not alter or proxy Gmail's own traffic.
- **A compromised device, browser, or profile**, malware, keyloggers, or someone using your unlocked browser session. Other extensions with access to `mail.google.com` can read Gmail regardless of this extension.
- **Memory inspection while unlocked, and possibly shortly after locking.** Locking drops the keys and overwrites them where it can, but JavaScript cannot guarantee that no copy remains. This includes swap, hibernation, crash dumps, `storage.session` in the browser process, or browser session-restore artifacts.
- **Guaranteed secure deletion.** Deleting records or resetting the vault clears stored data, session keys, and in-memory state through browser APIs, but SSD wear-leveling, snapshots, and backups mean old ciphertext or keys may persist beyond the extension's reach. Cryptographic erasure in browser storage is best-effort, not a guarantee.
- **Availability.** Lost passphrase, cleared browser data, uninstalled extension, or a lost browser profile means the vault is gone. There is no vault backup in v1.
- **Several Gmail accounts.** All accounts opened in this browser profile share one vault, passphrase, and set of storage limits. Records are kept apart by the address Gmail shows, and the account button in the viewer switches between them; this is a filter, not a security boundary. Mail saved before Gmail's address could be read appears under “Unknown account” until it is captured again. Use separate browser profiles if accounts need separate passphrases.
- **Capture completeness.** Nothing warns you if a Gmail redesign makes capture miss something, so check that what you need was saved before going offline. Unopened conversations remain snippet-only, Gmail rows that were never rendered are absent, and heuristic identities may mismatch when Gmail changes or omits thread IDs.

### Permissions

| Permission | Why | When |
| --- | --- | --- |
| `storage` | Settings (`storage.local` is not used; only extension `storage.session` for memory-only session keys; settings live in IndexedDB) | Install |
| `unlimitedStorage` | Vault larger than the default extension storage quota; paired with persistent-storage request in onboarding/settings | Install |
| `idle` | Auto-lock after system inactivity or screen lock | Install |
| Host `https://mail.google.com/*` | Content script for Gmail snapshot capture and activity signals; limited `tabs.query` for Gmail tabs and tab messaging without the `tabs` permission | Install; Firefox users grant host access during onboarding/settings |
| `commands` (not a permission) | Keyboard commands `open-viewer` and `lock-vault`, including when the PWA hides the toolbar | Manifest |

No `alarms`, `tabs`, `identity`, `cookies`, `webRequest`, `clipboard`, `downloads`, `history`, `scripting`, optional host permissions, or all-sites access is present. `tabs.query({ url: "https://mail.google.com/*" })` and `tabs.create` are used without the `tabs` permission (query results are limited by host access; errors are handled). Exact real-browser behavior is part of pending validation.

## Non-goals

- Gmail API access, OAuth, Google account tokens, reading Gmail cookies, or calling Gmail's private endpoints.
- Sending, replying, forwarding, drafting, scheduling, archiving, labeling, deleting, or marking mail as read.
- Offline actions that queue and replay when back online.
- Downloading attachments from Gmail automatically, opening them, or loading remote images.
- Saving every conversation or every message body automatically.
- Providers other than Gmail, or domains other than `mail.google.com` for capture.
- Cloud backup, cross-device sync, export/import, mobile browsers, or a standalone desktop app.
- End-to-end encryption between email correspondents.

## Browser support and validation status

Pinned targets are Chrome/Edge 116+ and Firefox 128+ (provisional until tested in real browsers). Other Chromium browsers are best-effort because storage and API behavior can differ. The following Phase 0 gates are **still open** and must be verified with the generated packages before treating the extension as production-ready:

1. Content scripts run and can exchange messages in an installed Gmail PWA window on target Chromium versions, and the viewer can be opened offline via keyboard commands.
2. The shared background code runs under Chromium's service worker and Firefox's event page, including IndexedDB, Web Crypto, `storage.session` key recovery after worker suspension, and idle-triggered auto-lock.
3. The bundled Argon2id WASM (`hash-wasm`) runs under both browsers' extension CSP with acceptable unlock time.
4. Gmail's current DOM exposes enough stable semantics to capture conversation list rows and opened threads reliably with the implemented adapter, without obfuscated class names or synthetic actions.
5. Sanitized email HTML renders in the sandboxed frame with scripts and all network access blocked under real browser CSP enforcement.

What has been verified locally: `npm run check` (strict typecheck, builds, and Node tests, including `tests/hardening.test.ts` for races, data loss, auto-lock, migration, and spoofing). The Chromium package was also driven in headless Microsoft Edge against a **fake** Gmail page: setup, capture, viewing, link prompt, passphrase change, lock/unlock, search, adding and saving back a file, and the unlock reminder. Not verified: live Gmail or PWA capture, the **Open in Gmail** link format on real Gmail, Firefox, or network-panel observation. Details are tracked in [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md).

## Project layout

```text
.
├── README.MD                # this document
├── LICENSE                  # MIT
├── docs/IMPLEMENTATION.md   # as-built notes, verification, open validation items
├── chromium/                # generated, loadable Chromium/Edge extension
├── firefox/                 # generated, loadable Firefox extension
├── manifests/               # browser-specific manifest overlays
├── scripts/build.mjs        # esbuild + UI asset/manifest generation
├── src/
│   ├── background/          # service-worker/event-page entry and coordinator
│   ├── capture/             # Gmail DOM adapter, dates, payload limits
│   ├── content/             # Gmail activity observer and capture responder
│   ├── platform/            # Chromium/Firefox WebExtension wrappers
│   ├── shared/              # constants, types, protocol, validation, HTML safety
│   ├── ui/                  # onboarding, popup, viewer, settings, auth, DOM helpers
│   └── vault/               # encoding, crypto, IndexedDB store, vault service
└── tests/                   # Node unit, fixture, security, build, coordinator tests
```

Only `chromium/` and `firefox/` are extension packages. They are generated from the same source so behavior stays aligned; differences are limited to manifest declarations, background registration, host-permission prompting, and storage-access details.

## Roadmap and current phase status

| Phase | Status |
| --- | --- |
| 0. Feasibility gates | **Pending.** Open items 1–5 above have not been tested in live browsers or Gmail. |
| 1. Encrypted vault | **Implemented and Node-tested.** Setup/unlock/lock, passphrase change, encrypted records, session-key handling, limits, storage adapter, UI pages. |
| 2. Snapshot MVP | **Implemented and Node/fixture-tested; live validation pending.** Rendered-snapshot capture, offline viewer/search, caps and eviction, sanitized rendering, static scans for network APIs. |
| 3. Hardening and packaging | **Not started.** Live browser/PWA test matrix, sanitizer/fuzz expansion, real message-size/CSP/sandbox checks, dependency/SBOM review, store packaging/signing. |

## Status and open decisions

The code exists and generates both packages; the remaining work is real-browser validation, hardening, and release decisions. Open owner decisions:

- Whether the implemented defaults fit: `N` counts conversations (default 200, range 1–2,000), 250 MiB byte budget (range 50 MiB–5 GiB), 15-minute idle auto-lock (range 1–240), 12-character minimum passphrase.
- Whether each account needs its own storage limits, so a busy account cannot push out another account's older conversations.
- Project name, and whether distribution is personal/self-hosted or public stores.

## Disclaimer

This project is not affiliated with, endorsed by, or sponsored by Google. Gmail is a trademark of Google LLC. 

Released under the [MIT License](LICENSE). Bundled libraries keep their own licenses, listed in `THIRD-PARTY-NOTICES.txt` in each built package.
