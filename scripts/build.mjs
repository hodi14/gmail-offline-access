#!/usr/bin/env node
import { build } from "esbuild";
import { mkdir, cp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));

const TARGETS = [
  { name: "chromium", esbuildTarget: "chrome116", manifest: "manifests/chromium.json" },
  { name: "firefox", esbuildTarget: "firefox128", manifest: "manifests/firefox.json" },
];

const entryPoints = {
  background: "src/background/index.ts",
  content: "src/content/index.ts",
  "ui/popup": "src/ui/popup.ts",
  "ui/onboarding": "src/ui/onboarding.ts",
  "ui/viewer": "src/ui/viewer.ts",
  "ui/settings": "src/ui/settings.ts",
};

async function copyUiAssets(outDir) {
  const uiDir = path.join(outDir, "ui");
  await mkdir(uiDir, { recursive: true });
  const pagesDir = path.join(root, "src/ui/pages");
  for (const file of await readdir(pagesDir)) {
    if (file.endsWith(".html")) {
      await cp(path.join(pagesDir, file), path.join(uiDir, file));
    }
  }
  await cp(path.join(root, "src/ui/styles.css"), path.join(uiDir, "styles.css"));
  await cp(path.join(root, "src/ui/email.css"), path.join(uiDir, "email.css"));

  const assetsDir = path.join(root, "src/ui/assets");
  for (const file of await readdir(assetsDir)) {
    await cp(path.join(assetsDir, file), path.join(uiDir, file));
  }

  const iconsDir = path.join(root, "src/icons");
  const outIconsDir = path.join(outDir, "icons");
  await mkdir(outIconsDir, { recursive: true });
  for (const file of await readdir(iconsDir)) {
    await cp(path.join(iconsDir, file), path.join(outIconsDir, file));
  }
}

async function writeManifest(target, outDir) {
  const raw = JSON.parse(await readFile(path.join(root, target.manifest), "utf8"));
  raw.version = pkg.version;
  await writeFile(path.join(outDir, "manifest.json"), `${JSON.stringify(raw, null, 2)}\n`, "utf8");
}

/** Bundling strips licence comments, so each package carries the texts itself. */
async function writeLicenses(outDir) {
  await cp(path.join(root, "LICENSE"), path.join(outDir, "LICENSE"));
  const parts = ["This extension includes the following third-party software.\n"];
  for (const name of Object.keys(pkg.dependencies).sort()) {
    const dir = path.join(root, "node_modules", name);
    const { version, license } = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8"));
    const text = await readFile(path.join(dir, "LICENSE"), "utf8");
    parts.push(`${"=".repeat(72)}\n${name} ${version} (${license})\n${"=".repeat(72)}\n\n${text.trim()}\n`);
  }
  await writeFile(path.join(outDir, "THIRD-PARTY-NOTICES.txt"), parts.join("\n"), "utf8");
}

for (const target of TARGETS) {
  const outDir = path.join(root, target.name);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  await build({
    absWorkingDir: root,
    entryPoints,
    outdir: outDir,
    bundle: true,
    format: "iife",
    platform: "browser",
    target: target.esbuildTarget,
    minify: false,
    legalComments: "none",
    sourcemap: false,
    logLevel: "warning",
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
    },
  });

  await copyUiAssets(outDir);
  await writeManifest(target, outDir);
  await writeLicenses(outDir);

  console.log(`Built ${target.name}/ (target ${target.esbuildTarget}, version ${pkg.version})`);
}
