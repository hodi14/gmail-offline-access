# Implementation notes — Gmail Offline Access v0.1.0

> **Status: implemented in source; local Node/build tests pass; the Chromium package passed one headless Edge run against a fake Gmail page; Firefox and live Gmail/PWA validation have not been performed.** This document describes what is actually in the repository, what has been verified locally, and what remains open. It is not a claim of production readiness.

- Date: 2026-12-23
- Package version: `0.1.0`
- Generated packages: `chromium/` (MV3 service worker) and `firefox/` (MV3 event page)
- Product overview and quick start: [README.MD](../README.MD)

## 1. What is built

A local-first, zero-network extension that:

- Runs only on `https://mail.google.com/*` through a classic content script.
- Saves an encrypted snapshot of **what Gmail has rendered**: visible conversation-list rows, and the rendered messages of opened threads only.
- Keeps at most `N` conversations (default 200, range 1–2,000) and a byte budget (default 250 MiB, range 50 MiB–5 GiB), evicting oldest-first.
- Stores encrypted records in extension-origin IndexedDB (`gmail-offline-vault`).
- Reads them offline in a bundled extension viewer page with search, list, conversation view, and sanitized HTML in a sandboxed frame.
- Locks manually, after system idle/lock or the same time without using Gmail or the extension (default 15 minutes, range 1–240), on browser exit, and on reset. There is no passphrase recovery.
- Makes no network requests and bundles all code, styles, and the Argon2id WASM. CSP has `connect-src 'none'`; no Gmail API, OAuth, cookies, private Gmail RPCs, page-world hooks, network interception, telemetry, backend, `storage.sync`, remote code, or remote assets.

Explicitly absent/non-goals in this version: automatic attachment downloads, remote images, export/import, cross-device sync, send/reply/archive/label/delete/mark-read, synthetic clicks/scrolls/opens, separate vaults per account, and passphrase recovery.

## 2. Repository layout and build

```text
.
├── src/
│   ├── background/        coordinator.ts (router/lifecycle/capture), index.ts (entry)
│   ├── capture/           gmail-dom.ts (adapter v1), dates.ts, limits.ts
│   ├── content/           index.ts (Gmail activity observer + capture responder)
│   ├── platform/          browser.ts (WebExtension wrappers)
│   ├── shared/            constants.ts, types.ts, protocol.ts, validate.ts, html-safety.ts
│   ├── ui/                onboarding.ts, popup.ts, viewer.ts, settings.ts, auth.ts,
│   │                      client.ts, dom.ts, theme.ts, account-menu.ts, passphrase-toggle.ts, pages/*.html, styles.css, email.css,
│   │                      assets/logo.png, assets/logo-mark.png
│   ├── icons/             icon16.png, icon32.png, icon48.png, icon128.png
│   └── vault/             crypto.ts, encoding.ts, store.ts, vault.ts
├── manifests/             chromium.json, firefox.json (version injected at build)
├── scripts/build.mjs      esbuild + HTML/CSS/image/manifest generation
├── tests/                 Node node:test suites plus test helpers
├── chromium/              generated loadable Chromium/Edge package
├── firefox/               generated loadable Firefox package
├── docs/IMPLEMENTATION.md this file
├── README.MD              product, quick start, security contract
└── LICENSE                MIT
```

`chromium/` and `firefox/` are **generated outputs** and should not be hand-edited. The build removes and recreates each target directory, emits classic IIFE bundles (`background.js`, `content.js`, and `ui/{onboarding,popup,settings,viewer}.js`), copies UI HTML/CSS and local logo assets plus toolbar icons, and writes `manifest.json` with the package version. Logos and icons are pre-rendered PNGs derived from the supplied `Offline Gmail logo.png` (bundled locally; no remote or `data:` image sources). Each generated package contains:

```text
manifest.json
background.js
content.js
icons/icon16.png  icons/icon32.png  icons/icon48.png  icons/icon128.png
ui/email.css
ui/logo.png         ui/logo-mark.png
ui/onboarding.html  ui/onboarding.js
ui/popup.html       ui/popup.js
ui/settings.html    ui/settings.js
ui/styles.css
ui/viewer.html      ui/viewer.js
```

Commands (Node v26.15.0 used during development; strict TypeScript via `tsc --noEmit`):

```sh
npm install
npm run build       # regenerate chromium/ and firefox/
npm run typecheck   # strict TypeScript, src/ and tests/
npm test            # build, then node --test tests/*.test.ts tests/*.test.mjs
npm run check       # typecheck + npm test
```

## 3. Runtime architecture

### 3.1 Manifests and permissions (generated)

Both targets use Manifest V3 with identical code except background registration and minimum-version fields:

| Field | Chromium (`chromium/`) | Firefox (`firefox/`) |
| --- | --- | --- |
| Background | `background.service_worker: "background.js"` | `background.scripts: ["background.js"]` (non-persistent event page) |
| Min version | `minimum_chrome_version: "116"` | `gecko.strict_min_version: "128.0"`, `gecko.id: "gmail-offline-access@local.invalid"` |
| Permissions | `storage`, `unlimitedStorage`, `idle` | same |
| Host permission | `https://mail.google.com/*` | same; MV3 host access is opt-in and onboarding/settings request it on a click |
| Content script | `content.js` at `document_idle`, `all_frames: false`, matches `https://mail.google.com/*` | same |
| Commands | `open-viewer` (`Alt+Shift+O`), `lock-vault` (`Alt+Shift+L`) | same |
| CSP (`extension_pages`) | `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'self'` | same |

There is no `externally_connectable`, `web_accessible_resources`, `optional_permissions`, `optional_host_permissions`, `alarms`, `tabs`, `identity`, `cookies`, `webRequest`, `scripting`, or all-sites access. `'wasm-unsafe-eval'` is present solely so the bundled `hash-wasm` Argon2id WASM can compile; `'unsafe-eval'` and `'unsafe-inline'` are absent. Min versions are provisional until tested in real browsers.

### 3.2 Message routing and authorization (`src/background/coordinator.ts`)

- `runtime.onMessage` uses the callback `sendResponse` form in Chromium-compatible style (`return true` in the browser bridge while awaiting `handleMessage`), so it does not depend on promise-returning listener behavior in Chrome 116+.
- UI sender must have `sender.id === runtime.id`, `sender.url` starting with the extension origin (`chrome-extension://<id>/` or equivalent), and not a Gmail URL. Only `ui.*` message types are accepted from UI senders.
- Content sender must have `sender.id === runtime.id`, `sender.url` starting with `https://mail.google.com/`, `sender.tab.id` numeric, and `frameId` undefined or `0`. Only `gmail.hello` and `gmail.activity` (with `at` timestamp and bounded `kind`) are accepted from content senders.
- Cross-direction type confusion, missing sender, unknown extension IDs, subframes, web pages, malformed shapes, and oversized requests are rejected with `{ok: false, error: "forbidden"}` (or a specific bounded error code).
- UI operations: `ui.status`, `ui.getVaultMeta`, `ui.initVault`, `ui.unlockVault`, `ui.lockVault`, `ui.rewrapVault`, `ui.updateSettings`, `ui.listConversations`, `ui.getConversation`, `ui.searchConversations`, `ui.captureNow`, `ui.getDiagnostics`, `ui.resetVault`, `ui.activity` (postpones auto-lock).
- Content messages: `gmail.hello`, `gmail.activity`. Background-to-content: `capture.request` with `generation` and a random 24-hex-character `requestId`.
- Content script never receives keys or decrypted vault data; it only extracts a snapshot when asked.

### 3.3 Capture pipeline

1. `src/content/index.ts` observes Gmail at `document_idle`: filtered `MutationObserver` on `document.body` plus `hashchange`, `popstate`, `focus`, `pageshow`, and `visibilitychange`. Mutations debounce for 1,800 ms of quiet with a 5,000 ms maximum wait; navigation/visibility/focus/restore flush immediately when no debounce is active (with a short guard while one is active). It sends only `gmail.hello` / `gmail.activity` with `kind` and timestamp — no email content.
2. Coordinator validates message shape and timestamp (within 10 minutes of background clock), tracks `sender.tab.id` in memory, and while locked or capture-disabled replies `{ok: true}` without scheduling anything.
3. While unlocked and capture-enabled, automatic capture is per-tab single-flight with a 4-second minimum interval, coalescing newer activity into one dirty follow-up. `gmail.hello` schedules after 250 ms; other activity immediately. On init/unlock, settings save with capture enabled, and manual `Capture now`, the coordinator refreshes known tabs from tracked IDs plus `queryGmailTabIds()` (`tabs.query({url: "https://mail.google.com/*"})`, used without the `tabs` permission and errors handled).
4. `captureTab` sends `capture.request` to the tab with a 15-second timeout. The content script verifies the sender is this extension and the message is a capture request, extracts using the DOM adapter, normalizes/caps/sanitizes, and responds via `sendResponse` with `{ok, generation, requestId, snapshot}`.
5. Coordinator re-checks unlocked state, capture-enabled, generation, response shape, generation/request match, then runs `validateSnapshot(snapshot, Date.now())` (adapter version, capture time ±10 min, at most 1,000 rows / 500 messages, field caps, valid dates, 8 MiB message payload). Invalid responses record a bounded error code and are discarded.
6. `Vault.capture` merges list rows then the open thread into a working set, skips unchanged records, encrypts changed headers/bodies, shrinks over-budget dirty records, enforces `N`/byte budget with oldest-first eviction, and commits puts/deletes plus the encrypted capture-state envelope in one IndexedDB transaction. Badge and `vault.updated` broadcast follow when records changed or were evicted.
7. Manual `ui.captureNow` runs tabs sequentially and returns `{tabs, results}`; earlier results are stopped if lock changes during the loop.

Not implemented: chunked transport (snapshot is one runtime message), background alarms/polling, automated Gmail interactions, page-world hooks, or network interception.

### 3.4 Gmail DOM adapter (`src/capture/gmail-dom.ts`, v1)

- **List rows:** semantic locators `tr[data-legacy-thread-id]`, `tr[data-thread-id]`, `tr[data-thread-perm-id]`, `tr.zA`, with `[role="listitem"]` fallback when it has a thread ID or `.bog` subject. Extracted fields: subject (`.bog` / `data-subject`), participants (`.yX [email]`, `.yW [email]`, span text, or `.yX`/`.yW` text), snippet (`.y2` / `data-snippet`), labels (`.at`, `[data-label]`), unread (`.zE`, `data-unread`), starred (`.T-KT`, `.starred`, `[data-starred]`), date candidates. Row count capped at 1,000.
- **Opened thread:** message containers from `[data-message-id]`, `[data-legacy-message-id]`, or `[data-message-key]` (expanded to `.adn` or self), then `.adn`, then `.a3s`, deduplicating nested containers. Per message: body from `.a3s` / `[data-message-body]`, sender from `.gD` attributes/visible text or `data-from`, recipients from `data-to`/`data-cc` or `.g2`, date candidates, subject (`.hP`), attachment names from `[data-attachment-name]`, `.aQH [download]`, `.aQH [data-tooltip]`, native ID when exposed. Thread subject from `h2.hP` / `h2[data-thread-subject]` or first message subject. At most 500 messages kept.
- **Identity:** native thread IDs come from `data-*` attributes outside email bodies (`#thread-f:<decimal>` is normalized to hex), then from the location hash. If absent, a deterministic fallback `fb:<16 hex chars>` is derived from lowercased subject and participants and marked `fallbackId` (viewer shows **HEURISTIC ID**). The vault resolves exact native IDs, or for fallback identities by normalized subject plus participant overlap when a single candidate matches; opening a thread can upgrade a fallback identity to a native ID. Live Gmail identity behavior is unvalidated.
- **Dates:** `parseGmailDate` prefers `time[datetime]` and `data-date`/`title`, handles relative visible forms (e.g. "Dec 22") before generic `Date.parse`, supports long English and numeric dates with a year, and falls back to capture time. Source is recorded as `datetime`, `title`, `visible`, `header`, or `capture`. Other Gmail display languages are parsed using `Intl` month names and field order from the page language. A capture-time fallback never replaces a real date.
- **Account:** read from Gmail's account button (`[data-account-email]` or a `Google Account` label outside `[role=main]`), else from the tab title (`… - address - …`). Capped at 200 chars and stored encrypted. The lowercased address is part of a conversation's identity and new storage keys; records without one are adopted by the first matching capture. The viewer's switcher (`account-menu.ts`) filters by it and keeps the choice in memory only.
- **Selector health:** adapter version, counts of rows/fallback identities/threads/messages/bodies, up to 20 locator-family names (no email content). Stored encrypted in capture state and shown in settings diagnostics.
- **DOM access is read-only:** no clicks, scrolls, focus changes, navigations, or mutations to Gmail page content.

### 3.5 Limits, truncation, eviction

- Constants live in `src/shared/constants.ts`: `DEFAULT_N=200` (1–2000), `DEFAULT_BYTE_BUDGET=250 MiB` (50 MiB–5 GiB), per-message text/HTML caps 2 MiB, normalized conversation payload cap 8 MiB, snapshot bounds 1,000 rows / 500 messages, max subject 1,000 chars, snippet 2,000 chars, participants/labels/attachments 50 each.
- `fitMessagesToBudget` (capture normalization): drops HTML where text exists, then trims remaining text/html from newest messages backward to fit, then drops whole messages newest-first as a last resort. Sets `truncated` flags.
- `Vault.capture`: applies list rows then the open thread. All state-changing vault operations run through one queue; `lock()` bypasses it and running work re-checks the lock before every write. Row updates rewrite only the header. Rendered messages are merged into stored ones by message ID (or sender, subject, and date), so collapsed messages are never erased. An unchanged page is detected by fingerprint and not sent again.
- Before eviction, a dirty over-budget record is shrunk: remove all message HTML, then all text, then drop the body to a partial header-only record, then as a last resort shorten header subject/snippet/participants/labels/account hint. If it still cannot fit, capture fails with `budget-unfit`.
- Eviction order: oldest `latestDate` first (unparseable dates fall back to capture time); ties put untouched records before touched ones; then native ID lexical order. Conversation count `N` and byte budget are enforced together. A newly added/updated record can be evicted if among the oldest.
- Snippet-only rows are `capture: "partial"` and count toward `N`/budget. A conversation with at least one rendered message is `capture: "full"`. Viewer, popup, counts, and diagnostics distinguish them.

### 3.6 Encryption and storage

- **KDF:** Argon2id via bundled `hash-wasm@4.13.0` with production defaults 64 MiB (`memoryKiB: 65536`), 3 iterations, parallelism 1, 32-byte output, 16-byte random salt. Parameters per vault are stored in plaintext `meta.kdf`. Tests override KDF values through explicit helper options to stay fast; production defaults are unchanged.
- **Key hierarchy:** random 256-bit DEK and 256-bit index key are generated in a trusted extension page, wrapped together in an AES-256-GCM envelope under the passphrase-derived KEK (AAD binds vault ID and key version). A key-check envelope under the DEK verifies keys on unlock. Passphrase change (`rewrapVault` → `Vault.rotateKeys`) creates a new DEK and KEK, stages re-encrypted records, and swaps them in atomically. Reset clears all stores and session keys.
- **Envelopes:** `{v: 1, alg: "AES-256-GCM", iv, ct}` with a fresh random 96-bit nonce per encryption. AAD binds schema version, vault ID, record/envelope type, and opaque key. Encryption/decryption throw on tamper; damaged headers are skipped and counted at unlock, and a damaged body fails only its own conversation with a generic error code.
- **Opaque storage keys:** HMAC-SHA-256 under the index key over a domain prefix plus native ID (or fallback identity), base64url-encoded (43 chars). Gmail IDs and subjects are not exposed as IndexedDB keys.
- **IndexedDB** (`gmail-offline-vault`, version 3) stores:
  - `meta/vault`: `schemaVersion`, `vaultId`, `createdAt`, `keyVersion`, `kdf`, `wrappedKeys` envelope, `keyCheck` envelope.
  - `preferences/settings`: non-sensitive `{nLimit, byteBudget, autoLockMinutes, captureEnabled, fileLimitMiB, remindUnlock}`.
  - `captureState/state`: encrypted envelope containing last capture/attempt times, last error, truncation counter, selector health, row/thread counts, tab count/account hint.
  - `conversations`: records keyed by opaque key containing `{key, schemaVersion, bytes, header: envelope, hasBody}`.
  - `bodies`: body envelopes under the same opaque key.
  - `files`: files the user added, as binary `{iv, ct}` under a random ID; the AAD binds vault ID, conversation key and file ID. Names and sizes are only in the encrypted header.
  - `staging`: re-encrypted records during a passphrase change; otherwise empty.
- **In memory while unlocked:** decrypted header index in the background (`Vault.headerCache`) and decrypted data returned to trusted UI pages; bodies decrypted on demand. Search scans headers and, for queries of length ≥ 2, decrypts bodies and matches message text/HTML-stripped text; no plaintext search index is persisted.
- **Session keys:** `storage.session` under key `session` holds `{vaultId, keyVersion, keys}` only while unlocked. The coordinator calls `storage.session.setAccessLevel({accessLevel: "TRUSTED_CONTEXTS"})` where supported (errors handled). On lock/reset/browser exit, the key is removed/cleared; `storage.local`, `storage.sync`, cookies, and page-origin storage are unused.
- **Session restore and cleanup:** on background startup/init, the coordinator reloads the vault and, if a session entry exists and matches the stored `vaultId`/`keyVersion` and its keys pass unlock validation, restores the unlocked state. Mismatched, unusable, or stale session material is removed, leaving the vault locked. Uninitialized vaults remove any session entry.
- **Worker lifecycle:** listeners are registered at top level; the coordinator lazily initializes on messages/events/commands. Decrypted headers are not persisted; after worker suspension, they are rebuilt by decrypting stored headers and session keys are restored from `storage.session`.

### 3.7 Locking, auto-lock, and UI behavior

- Lock occurs on manual `ui.lockVault` / `lock-vault` command, `idle` API `idle` or `locked` state change, extension reset (`ui.resetVault`), and browser exit (browser clears `storage.session`). Idle detection interval is set from `autoLockMinutes * 60` (default 900 s, range 1–240 minutes) and refreshed at init and when settings are saved. A separate inactivity deadline is tracked in `storage.session` and checked by a timer, at worker start, and before each message; no `alarms` permission is used.
- `lockVault` increments capture generation, clears dirty/in-flight/last-request tracking (tracked Gmail tab IDs are retained in memory so a later unlock can refresh them), locks the vault (clearing in-memory keys/index), removes the session entry, updates the badge (`LOCK` when locked, conversation count when unlocked), and broadcasts `vault.locked`. In-flight capture responses arriving after lock are discarded (covered by tests). Disabling capture in settings likewise increments the generation and clears dirty tracking.
- Trusted UI (`ui/client.ts`) listens for `vault.locked`, `vault.unlocked`, `vault.updated` broadcasts. On `vault.locked`, the viewer switches to the locked panel, clears the passphrase field, and removes decrypted list/conversation views. `vault.updated` refreshes the list when unlocked.
- UI pages: onboarding (explanation, Firefox host permission request, passphrase setup ≥ 12 chars, not easily guessed, with confirmation, persistence request), popup (status, counts, partial/full, stored size, last capture, capture now, lock, settings, open viewer), viewer (search, list, conversation view, partial/full badges, sanitized HTML in sandboxed iframe, plain-text preference, link confirmation bar, lock/unlock, capture now), settings (limits, auto-lock, capture toggle, persistence/quota, passphrase change, diagnostics, reset). Pages use a Material 3 Expressive–inspired style (`styles.css`/`email.css`): rounded pill buttons and cards, tonal surfaces, and automatic light/dark theming via `prefers-color-scheme` with `color-scheme: light dark` (default; `theme.ts` adds a toggle on every page; toggling back to the device's own mode resumes following it. Stored in the separate `gmail-offline-ui` database, no extra permissions). The local logo appears on onboarding and the unlock screen (topbar/header pages use the logo mark), and manifest `icons`/`action.default_icon` use generated 16/32/48/128 PNGs. Onboarding and the viewer lock/unlock card center their contents horizontally and vertically; `.button-row` and `.btn.block` give buttons full width where the layout has room (onboarding, unlock, settings, popup), while compact topbar/link-bar actions stay inline. `describeError` maps known error codes to generic user messages; no content is logged.
- Without a vault (before setup or after a reset), the Settings page stays hidden and is replaced by onboarding.
- Commands: `open-viewer` opens the bundled viewer page in a tab; `lock-vault` locks and clears keys.

### 3.8 HTML sanitization and safe rendering

- `src/shared/html-safety.ts` pins `dompurify@3.5.2` with a strict allowlist (`EMAIL_ALLOWED_TAGS`/`EMAIL_ALLOWED_ATTR`, explicit forbid lists). Allowed tags are basic text/formatting/table/list/blockquote/link tags; attributes allowed are `href`, `title`, `colspan`, `rowspan`, `dir`, `lang`, `align`, `data-link`, and `rel`. Raw media (`img`, `picture`, `video`, `audio`, `canvas`, `svg`, `iframe`, `object`, `embed`), forms, styles, scripts, `style`/`src`/`srcset`/`action`/`background`/`ping`/`target`/event-handler attributes, `data-*` except the sanitizer-managed `data-link`, and ARIA attributes are removed. Capture-time `sanitizeHtmlAtCapture` first replaces media elements with `[image]`/`[embedded content]` placeholders, then applies DOMPurify (which strips unsafe URI schemes per its default protocol handling and keeps allowed `href` values for display validation). This is a reduction step, not the security boundary.
- Display-time `sanitizeEmailHtml` applies the same DOMPurify config again, then for each `<a>` removes `href`, `target`, `rel`, and any prior `data-link`; it records only destinations that pass `SAFE_LINK_SCHEME` (`https:`, `http:`, `mailto:`, `tel:`) and are ≤ 4,096 chars into `data-link` plus `rel="noopener noreferrer"`. All anchors are therefore inert in the frame; clicking is intercepted by the parent frame script.
- `viewer.ts` renders formatted HTML into an iframe with `sandbox="allow-same-origin"` only (no scripts, forms, popups, or top navigation). The only stylesheet inserted into the frame is the bundled extension `ui/email.css` URL. CSP `connect-src 'none'` applies to extension pages. Clicking a `data-link` is intercepted; the destination is shown in a confirmation bar and only opened after an explicit **Open link** click (`window.open(..., "_blank", "noopener,noreferrer")`). Attachments are metadata labels only.
- Plain text is preferred for reading; HTML is optional and truncated to caps.

## 4. Local verification evidence

Last run: `npm run check` — typecheck clean, build clean, **60/60 tests passing** (`node --test`). Test files:

| File | Tests | Focus |
| --- | --- | --- |
| `tests/crypto.test.ts` | 11 | KDF defaults/salt, AES-GCM round-trip/AAD/tamper/fresh nonces, envelope validation, Argon2id deterministic derivation, wrap/unwrap/key-check wrong passphrase, key encoding, vault material creation, key rotation, opaque HMAC keys, zeroization, base64/UTF-8 validation |
| `tests/validate.test.ts` | 8 | Defaults, settings bounds, settings merge, KDF param validation, vault metadata validation, snapshot validation and rejection (stale/oversized/malformed/unknown), protocol guards |
| `tests/limits.test.ts` | 4 | Message budget fit/drop HTML/trim/drop newest, cap never exceeded, UTF-8 truncation without splitting surrogate pairs |
| `tests/sanitize.test.ts` | 5 | Capture sanitizer removes active/remote content, display sanitizer moves links to `data-link`, allowed URL schemes, sandboxed iframe rendering/link gating, stability/empty input |
| `tests/gmail-dom.test.ts` | 7 | Synthesized list rows and role=listitem fallback, open-thread extraction, header/fallback identity and promotion, row/message caps and truncation, date parsing |
| `tests/vault.test.ts` | 15 | Lifecycle/lock/unlock/reload, lock clears memory, list capture/idempotence/update/promotion, fallback identity unify/upgrade, `N` eviction/ties, byte budget/shrink, search, tampered header/state/body isolation, canary scan of raw IDB, settings persist/enforce, key rotation, errors/diagnostics/reset, invalid input rejection, snapshot bounds |
| `tests/hardening.test.ts` | 18 | Lock/reset/capture races, merge without data loss, header-only unlock, v1 migration, interrupted key rotation, damaged metadata, inactivity lock, spoofed markup, localized dates, link prompt, weak passphrases |
| `tests/coordinator.test.ts` | 5 | Sender/frame/type authorization and runtime callback bridge, vault init/session/capture/encrypted-storage canary/settings/lock/wrong-key/unlock, worker-restart session restore and stale/unusable session cleanup, idle auto-lock and commands, lock-during-capture race discards snapshot |
| `tests/build.test.mjs` | 5 | Generated manifest permissions/host/CSP/min versions/commands/content-script restrictions, UI HTML no inline scripts/handlers/forms/frames/remote assets, CSS local-only, bundle parse + forbidden network/API scan + context boundary checks, first-party source scan for forbidden primitives and only allowed Gmail URL |

Additional checks performed by `tests/build.test.mjs` on the generated packages:

- Neither manifest contains forbidden permissions (`tabs`, `identity`, `cookies`, `webRequest*`, `declarativeNetRequest*`, `history`, `downloads`, `clipboard*`, `management`, `nativeMessaging`, `debugger`, `proxy`, `scripting`, `alarms`, notifications, bookmarks, geolocation, browsingData, privacy, webNavigation), optional permissions/hosts, `externally_connectable`, or `web_accessible_resources`.
- CSP directives are token-checked: `default-src 'none'`, `script-src 'self' 'wasm-unsafe-eval'`, `connect-src 'none'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`, `frame-src 'self'`, `style-src 'self'`, `img-src 'self'`, `font-src 'self'`; no unsafe-eval, unsafe-inline, data:, blob:, or remote sources. The regex/assertions specifically allow the `'wasm-unsafe-eval'` token.
- Generated bundles parse with `vm.Script` and contain none of: `fetch(`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `RTCPeerConnection`, `sendBeacon`, `importScripts(`, `eval(`, `new Function(`, `document.cookie`, `localStorage`, `sessionStorage`, `storage.sync`, `storage.local`, Gmail API/OAuth hosts, identity/cookie/webRequest APIs, `onMessageExternal`, `externally_connectable`, or `sourceMappingURL`. Content bundle boundary checks ensure no vault/IndexedDB/Web Crypto/UI operations are bundled into `content.js`.
- First-party source scan covers `.ts`, `.html`, `.css` for forbidden network/API primitives and allows only the `https://mail.google.com` host URL.
- Generated UI pages have no inline `<script>`, inline event handlers, `<form>`, `<iframe>`/`<object>`/`<embed>`/`<base>`, inline `<style>`/`style=`, remote asset references, or non-local script/link schemes; scripts are deferred local `.js`. CSS has no `@import`, `url()`, or `expression()`.

These are static/local checks only and do not replace real-browser verification.

## 5. Open validation and hardening checklist

None of the following has been executed in this environment (no browser or live Gmail was run). They are release-blocking gates:

1. **Load packages in real browsers:** load `chromium/` unpacked in Chrome/Edge 116+ and `firefox/` temporarily in Firefox 128+; confirm manifest accepted, service worker/event page starts, no CSP violations, and no console errors.
2. **Zero network observation:** inspect browser network panel / proxy logs in every flow (onboarding, unlock, capture, viewer, settings, reset, lock) and confirm zero extension-originated requests. Static scans already pass.
3. **Argon2id WASM under CSP:** verify `hash-wasm` Argon2id works under `script-src 'self' 'wasm-unsafe-eval'` in both browsers with acceptable unlock latency and test with real passphrases (production 64 MiB / 3 / 1).
4. **Live Gmail DOM selectors:** verify list-row and open-thread locators against current Gmail, including thread ID exposure, fallback identity behavior, dates, labels, attachments metadata, virtualized lists, large threads, and selector-health diagnostics. No live Gmail fixtures exist in the repository; selectors are validated only against synthetic jsdom fixtures.
5. **Gmail PWA window:** verify content script injection, capture, and keyboard command (`open-viewer`, `lock-vault`) behavior in an installed Chromium Gmail PWA window, and confirm viewer access when Gmail/network is unreachable.
6. **Firefox host permission flow:** verify onboarding/settings permission request, grant state, behavior before/after grant and revocation, and tab query/messaging without the `tabs` permission.
7. **Worker/event-page lifecycle:** verify `storage.session` restore after real service worker suspension and event page shutdown, clear-on-browser-exit behavior, `setAccessLevel` support/fallback, and idle-based auto-lock waking a suspended background promptly in both browsers.
8. **Sandbox/CSP enforcement in real browsers:** verify the viewer iframe sandbox blocks scripts/forms/popups/navigation as expected, external resources are not requested, CSP `connect-src 'none'` holds, and the link confirmation flow opens destinations only on explicit click. Verify browser history/back-forward does not resurrect decrypted views after lock.
9. **Storage behavior:** verify `navigator.storage.persist()` and estimate behavior, `unlimitedStorage`, quota pressure, reset clears IndexedDB/session keys, and raw storage contains no plaintext canaries in real profiles.
10. **Transport and performance:** verify snapshot message sizes near worst-case caps (1,000 rows / 500 messages / 8 MiB) through actual browser `runtime`/`tabs.sendMessage` channels; no chunked transport exists. Benchmark search/large vaults and unlock latency.
11. **Hardening/release tasks:** fuzz validators/normalizer/sanitizer with larger hostile corpus; dependency audit/SBOM; package signing/store readiness if distribution chosen; manual browser/PWA/version matrix recorded.

## 6. Known limitations and caveats

- **Rendered content only:** unopened conversations are snippet-only (`partial`); rows Gmail never rendered are absent. `N` is a ceiling, not a guarantee of full mailboxes.
- **Selectors provisional:** Gmail DOM adapter is synthetic-fixture tested only and may break or mis-identify rows/threads on live Gmail, including heuristic fallback identities.
- **No automatic attachment download or remote content:** captured mail has attachment metadata only; users can add files by hand (`Vault.addFile`, stored encrypted in the `files` store); remote images converted to placeholders.
- **Single-message snapshot transport:** no chunking; worst-case payload behavior across browsers is unverified.
- **Heuristic/idle auto-lock:** relies on `idle` state events; no alarm deadline fallback. Prompt wake after worker suspension is unverified.
- **No recovery/backup:** lost passphrase, cleared profile data, uninstalled extension, or reset loses vault.
- **Several accounts:** one vault, passphrase, and set of limits for all accounts in the browser profile; the switcher is a filter, not isolation.
- **Storage confidentiality scope:** metadata (vault existence, KDF params, settings, counts, ciphertext sizes) is visible to profile inspectors; deletion is best-effort, not guaranteed physical erasure. Memory/swap/session-restore exposure while unlocked is documented in README.
- **Min browser versions provisional:** Chrome/Edge 116+ and Firefox 128+ are declared in generated manifests but have not been exercised in real browsers.
- **No git repository:** this workspace is not a git repository; generated folders and docs are working-tree files only.

## 7. Pending changes if live validation finds issues

- Selector drift fixes belong only in `src/capture/gmail-dom.ts` and its synthetic fixture tests in `tests/gmail-dom.test.ts`; never add synthetic clicks/scrolling or Gmail RPC access.
- Browser-specific lifecycle/transport adjustments belong in `src/platform/browser.ts` or `src/background/coordinator.ts` with corresponding tests; keep `connect-src 'none'` and no new permissions without reviewing README.MD.
- If Argon2id WASM fails under real CSP, do not silently downgrade; record a decision and update KDF parameters/docs/tests consistently.
- If snapshot message sizes hit browser limits, implement a bounded port/chunking design with tests and update docs; do not relax validation caps silently.
