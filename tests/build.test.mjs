import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));

const TARGETS = [
  {
    name: "chromium",
    chromeVersion: "116",
    background: (manifest) => assert.equal(manifest.background?.service_worker, "background.js"),
  },
  {
    name: "firefox",
    chromeVersion: null,
    background: (manifest) => {
      assert.deepEqual(manifest.background?.scripts, ["background.js"]);
      assert.equal(manifest.background?.service_worker, undefined);
      assert.equal(manifest.browser_specific_settings?.gecko?.strict_min_version, "128.0");
      assert.match(manifest.browser_specific_settings?.gecko?.id ?? "", /^[a-z0-9._-]+@[a-z0-9.-]+$/i);
    },
  },
];

const FORBIDDEN_PERMISSIONS = [
  "tabs",
  "identity",
  "cookies",
  "webRequest",
  "webRequestBlocking",
  "declarativeNetRequest",
  "declarativeNetRequestWithHostAccess",
  "history",
  "downloads",
  "clipboardRead",
  "clipboardWrite",
  "management",
  "nativeMessaging",
  "debugger",
  "proxy",
  "scripting",
  "alarms",
  "notifications",
  "bookmarks",
  "geolocation",
  "browsingData",
  "privacy",
  "webNavigation",
];

const FORBIDDEN_CODE_PATTERNS = [
  ["fetch", /(?<![\w$.])fetch\s*\(/],
  ["XMLHttpRequest", /\bXMLHttpRequest\b/],
  ["WebSocket", /\bWebSocket\b/],
  ["EventSource", /\bEventSource\b/],
  ["RTCPeerConnection", /\bRTCPeerConnection\b/],
  ["sendBeacon", /\bsendBeacon\b/],
  ["importScripts", /\bimportScripts\s*\(/],
  ["eval", /(?<![\w$.])eval\s*\(/],
  ["new Function", /\bnew\s+Function\s*\(/],
  ["document.cookie", /\bdocument\.cookie\b/],
  ["localStorage", /\blocalStorage\b/],
  ["sessionStorage", /\bsessionStorage\b/],
  ["storage.sync", /\bstorage\.sync\b/],
  ["storage.local", /\bstorage\.local\b/],
  ["Gmail API host", /gmail\.googleapis\.com/i],
  ["Google OAuth", /oauth2|accounts\.google\.com/i],
  ["identity API", /\bidentity\.(?:getAuthToken|launchWebAuthFlow)\b/],
  ["cookie API", /\b(?:chrome|browser)\.cookies\b/],
  ["webRequest API", /\b(?:chrome|browser)\.webRequest\b/],
  ["onMessageExternal", /\bonMessageExternal\b/],
  ["externally_connectable", /\bexternally_connectable\b/],
];

async function listFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(full)));
    else out.push(full);
  }
  return out.sort();
}

function findPattern(text, [name, pattern]) {
  const match = pattern.exec(text);
  if (!match) return null;
  const line = text.slice(0, match.index).split("\n").length;
  return `${name} at line ${line}: ${JSON.stringify(match[0])}`;
}

function parseCsp(policy) {
  const directives = new Map();
  for (const part of policy.split(";")) {
    const bits = part.trim().split(/\s+/).filter(Boolean);
    if (bits.length === 0) continue;
    directives.set(bits[0], bits.slice(1));
  }
  return directives;
}

test("generated manifests pin permissions, host access, CSP, and minimum browser versions", async () => {
  for (const target of TARGETS) {
    const dir = path.join(root, target.name);
    const manifest = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8"));

    assert.equal(manifest.manifest_version, 3, target.name);
    assert.equal(manifest.version, pkg.version, target.name);
    assert.equal(manifest.incognito, "not_allowed", target.name);
    assert.deepEqual(manifest.permissions, ["storage", "unlimitedStorage", "idle"], target.name);
    assert.deepEqual(manifest.host_permissions, ["https://mail.google.com/*"], target.name);
    assert.equal(manifest.optional_permissions, undefined, target.name);
    assert.equal(manifest.optional_host_permissions, undefined, target.name);
    assert.equal(manifest.externally_connectable, undefined, target.name);
    assert.equal(manifest.web_accessible_resources, undefined, target.name);
    for (const permission of FORBIDDEN_PERMISSIONS) {
      assert.equal(manifest.permissions.includes(permission), false, `${target.name}: ${permission}`);
    }
    assert.equal(manifest.permissions.includes("storage"), true, target.name);

    target.background(manifest);
    assert.equal(manifest.action?.default_popup, "ui/popup.html", target.name);
    for (const size of ["16", "32", "48", "128"]) {
      assert.equal(manifest.icons?.[size], `icons/icon${size}.png`, `${target.name} icons ${size}`);
      assert.equal(manifest.action?.default_icon?.[size], `icons/icon${size}.png`, `${target.name} action icon ${size}`);
      const png = await readFile(path.join(dir, manifest.icons[size]));
      assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${target.name} icon${size}.png`);
    }
    assert.equal(manifest.options_ui?.page, "ui/settings.html", target.name);
    assert.equal(manifest.options_ui?.open_in_tab, true, target.name);
    assert.deepEqual(Object.keys(manifest.commands ?? {}).sort(), ["lock-vault", "open-viewer"]);
    for (const command of Object.values(manifest.commands)) {
      assert.ok(command.description, target.name);
      assert.match(command.suggested_key?.default ?? "", /^(Alt|Ctrl|Command|MacCtrl)\+Shift\+[A-Z]$/);
    }

    assert.equal(manifest.content_scripts?.length, 1, target.name);
    const script = manifest.content_scripts[0];
    assert.deepEqual(script.matches, ["https://mail.google.com/*"], target.name);
    assert.deepEqual(script.js, ["content.js"], target.name);
    assert.equal(script.run_at, "document_idle", target.name);
    assert.equal(script.all_frames, false, target.name);
    assert.equal(script.match_about_blank, undefined, target.name);

    const csp = manifest.content_security_policy?.extension_pages;
    assert.equal(typeof csp, "string", target.name);
    const directives = parseCsp(csp);
    assert.deepEqual(directives.get("default-src"), ["'none'"], target.name);
    assert.deepEqual(directives.get("connect-src"), ["'none'"], target.name);
    assert.deepEqual(directives.get("object-src"), ["'none'"], target.name);
    assert.deepEqual(directives.get("base-uri"), ["'none'"], target.name);
    assert.deepEqual(directives.get("form-action"), ["'none'"], target.name);
    assert.deepEqual(directives.get("frame-src"), ["'self'"], target.name);
    assert.deepEqual(directives.get("style-src"), ["'self'"], target.name);
    assert.deepEqual(directives.get("img-src"), ["'self'"], target.name);
    assert.deepEqual(directives.get("font-src"), ["'self'"], target.name);
    assert.deepEqual(directives.get("script-src"), ["'self'", "'wasm-unsafe-eval'"], target.name);
    assert.equal(directives.has("frame-ancestors"), false, target.name);
    assert.equal(directives.has("sandbox"), false, target.name);
    for (const [name, values] of directives) {
      for (const value of values) {
        assert.equal(value.includes("*"), false, `${target.name}: ${name} ${value}`);
        assert.equal(/^(?:https?|wss?|data|blob|filesystem):$/i.test(value), false, `${target.name}: ${name} ${value}`);
        assert.equal(value.startsWith("http://"), false, `${target.name}: ${name} ${value}`);
        assert.equal(value.startsWith("https://"), false, `${target.name}: ${name} ${value}`);
        assert.notEqual(value, "'unsafe-inline'", `${target.name}: ${name}`);
        assert.notEqual(value, "'unsafe-eval'", `${target.name}: ${name}`);
        assert.notEqual(value, "'unsafe-hashes'", `${target.name}: ${name}`);
      }
    }

    if (target.chromeVersion) {
      assert.equal(manifest.minimum_chrome_version, target.chromeVersion, target.name);
    } else {
      assert.equal(manifest.minimum_chrome_version, undefined, target.name);
    }
  }
});

test("generated UI pages have no inline script, inline handlers, forms, frames, or remote assets", async () => {
  for (const target of TARGETS) {
    const dir = path.join(root, target.name);
    const uiDir = path.join(dir, "ui");
    const htmlFiles = (await readdir(uiDir)).filter((name) => name.endsWith(".html")).sort();
    assert.deepEqual(htmlFiles, ["onboarding.html", "popup.html", "settings.html", "viewer.html"]);

    for (const file of htmlFiles) {
      const fullPath = path.join(uiDir, file);
      const html = await readFile(fullPath, "utf8");
      assert.equal(/<form\b/i.test(html), false, `${target.name}/ui/${file}`);
      assert.equal(/<(?:iframe|object|embed|base)\b/i.test(html), false, `${target.name}/ui/${file}`);
      assert.equal(/<style\b/i.test(html), false, `${target.name}/ui/${file}`);
      assert.equal(/\sstyle\s*=/i.test(html), false, `${target.name}/ui/${file}`);
      assert.equal(/\son[a-z]+\s*=/i.test(html), false, `${target.name}/ui/${file}`);
      assert.equal(/@import/i.test(html), false, `${target.name}/ui/${file}`);

      for (const tag of html.match(/<[^>]+>/g) ?? []) {
        for (const attr of tag.matchAll(/\b(?:src|href|action|poster|data)\s*=\s*["']([^"']*)["']/gi)) {
          const value = attr[1];
          assert.equal(/^(?:https?:)?\/\//i.test(value), false, `${target.name}/ui/${file}: remote asset ${value}`);
          assert.equal(/^(?:javascript|data|blob|filesystem):/i.test(value), false, `${target.name}/ui/${file}: ${value}`);
          assert.equal(value.includes(".."), false, `${target.name}/ui/${file}: parent path ${value}`);
        }
      }

      const scripts = Array.from(html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi));
      assert.ok(scripts.length >= 1, `${target.name}/ui/${file}: expected a bundled script`);
      for (const [, attrs, body] of scripts) {
        assert.equal(body.trim(), "", `${target.name}/ui/${file}: inline script text`);
        assert.equal(/\bsrc\s*=\s*["'][^"']+\.js["']/i.test(attrs), true, `${target.name}/ui/${file}`);
        assert.equal(/\bdefer\b/i.test(attrs), true, `${target.name}/ui/${file}: script must be deferred`);
        const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? "";
        assert.equal((await stat(path.join(uiDir, src))).isFile(), true, `${target.name}/ui/${src}`);
      }

      const styles = Array.from(html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi));
      assert.ok(styles.length >= 1, `${target.name}/ui/${file}: expected local stylesheet`);
      for (const [tag] of styles) {
        const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1] ?? "";
        assert.equal(href.length > 0 && !/^[a-z]+:/i.test(href), true, `${target.name}/ui/${file}: ${tag}`);
        assert.equal((await stat(path.join(uiDir, href))).isFile(), true, `${target.name}/ui/${file}: ${href}`);
      }

      for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) {
        const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1] ?? "";
        assert.equal(src.length > 0 && !/^[a-z]+:/i.test(src), true, `${target.name}/ui/${file}: local img ${tag}`);
        const png = await readFile(path.join(uiDir, src));
        assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `${target.name}/ui/${file}: ${src}`);
      }
    }
  }
});

test("generated CSS is local-only with no remote URLs or imports", async () => {
  for (const target of TARGETS) {
    for (const file of ["styles.css", "email.css"]) {
      const css = await readFile(path.join(root, target.name, "ui", file), "utf8");
      assert.equal(/@import\b/i.test(css), false, `${target.name}/ui/${file}`);
      assert.equal(/url\s*\(/i.test(css), false, `${target.name}/ui/${file}`);
      assert.equal(/expression\s*\(/i.test(css), false, `${target.name}/ui/${file}`);
    }
  }
});

test("generated bundles parse, avoid network/API primitives, and stay within context boundaries", async () => {
  for (const target of TARGETS) {
    const dir = path.join(root, target.name);
    const expected = [
      "LICENSE",
      "THIRD-PARTY-NOTICES.txt",
      "background.js",
      "content.js",
      "icons/icon128.png",
      "icons/icon16.png",
      "icons/icon32.png",
      "icons/icon48.png",
      "manifest.json",
      "ui/email.css",
      "ui/logo-mark.png",
      "ui/logo.png",
      "ui/onboarding.html",
      "ui/onboarding.js",
      "ui/popup.html",
      "ui/popup.js",
      "ui/settings.html",
      "ui/settings.js",
      "ui/styles.css",
      "ui/viewer.html",
      "ui/viewer.js",
    ];
    const files = (await listFiles(dir)).map((file) => path.relative(dir, file).split(path.sep).join("/"));
    assert.deepEqual(files, expected, target.name);

    for (const file of files.filter((name) => name.endsWith(".js"))) {
      const fullPath = path.join(dir, file);
      const code = await readFile(fullPath, "utf8");
      assert.ok(code.length > 0, `${target.name}/${file}`);
      assert.equal(/sourceMappingURL/i.test(code), false, `${target.name}/${file}`);
      assert.doesNotThrow(() => new vm.Script(code, { filename: `${target.name}/${file}` }), `${target.name}/${file}`);
      for (const entry of FORBIDDEN_CODE_PATTERNS) {
        const hit = findPattern(code, entry);
        assert.equal(hit, null, `${target.name}/${file}: ${hit}`);
      }
    }

    const content = await readFile(path.join(dir, "content.js"), "utf8");
    assert.match(content, /capture\.request/);
    assert.match(content, /gmail\.hello/);
    for (const forbidden of [
      ["indexedDB", /\bindexedDB\b/],
      ["crypto.subtle", /\bsubtle\b/],
      ["runtime.sendMessage response data", /ui\.getConversation/],
      ["node globals", /\brequire\s*\(/],
    ]) {
      const hit = findPattern(content, forbidden);
      assert.equal(hit, null, `${target.name}/content.js: ${hit}`);
    }

    const background = await readFile(path.join(dir, "background.js"), "utf8");
    assert.match(background, /indexedDB/);
    assert.match(background, /storage\.session/);
    assert.match(background, /idle/);
    assert.equal(/tabs\.executeScript|scripting\./.test(background), false, target.name);

    for (const [name, file] of [
      ["popup", "ui/popup.js"],
      ["onboarding", "ui/onboarding.js"],
      ["viewer", "ui/viewer.js"],
      ["settings", "ui/settings.js"],
    ]) {
      const bundle = await readFile(path.join(dir, file), "utf8");
      assert.match(bundle, /ui\.status/, `${target.name}/${file}: missing UI client`);
      assert.ok(bundle.length > 500, `${target.name}/${file} ${name}`);
    }
  }
});

test("first-party source contains no network or Gmail API primitives and only the Gmail host URL", async () => {
  const files = await listFiles(path.join(root, "src"));
  for (const fullPath of files) {
    if (!/\.(?:ts|html|css)$/.test(fullPath)) continue;
    const rel = path.relative(root, fullPath).split(path.sep).join("/");
    const source = await readFile(fullPath, "utf8");
    for (const entry of FORBIDDEN_CODE_PATTERNS) {
      const hit = findPattern(source, entry);
      assert.equal(hit, null, `${rel}: ${hit}`);
    }
    const urls = source.match(/https?:\/\/[^\s"'<>)]+/g) ?? [];
    for (const url of urls) {
      assert.match(url, /^https:\/\/mail\.google\.com(?:\/|\/\*)?$/, `${rel}: unexpected URL ${url}`);
    }
  }
});
