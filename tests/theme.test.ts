import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { IDBFactory } from "fake-indexeddb";
import { loadTheme, nextTheme, oppositeTheme, parseTheme, saveTheme } from "../src/ui/theme.ts";

test("the theme follows the device until the user chooses, and the choice is kept", async () => {
  (globalThis as any).indexedDB = new IDBFactory();
  try {
    assert.equal(await loadTheme(), "system");
    await saveTheme("dark");
    assert.equal(await loadTheme(), "dark");
    await saveTheme("system");
    assert.equal(await loadTheme(), "system");
  } finally {
    delete (globalThis as any).indexedDB;
  }
  assert.equal(await loadTheme(), "system", "storage failure falls back to the device");
  assert.equal(parseTheme("purple"), "system");
  assert.equal(oppositeTheme("system", true), "light");
  assert.equal(oppositeTheme("system", false), "dark");
  assert.equal(oppositeTheme("dark", false), "light");
  assert.equal(oppositeTheme("light", true), "dark");
  assert.equal(nextTheme("system", false), "dark");
  assert.equal(nextTheme("dark", false), "system", "back to the device's mode follows the device again");
});

test("device-dark and chosen-dark use the same colours", async () => {
  for (const file of ["styles.css", "email.css"]) {
    const css = await readFile(new URL(`../src/ui/${file}`, import.meta.url), "utf8");
    const vars = (selector: string) => {
      const start = css.indexOf(`${selector} {`);
      assert.notEqual(start, -1, `${file}: ${selector}`);
      return css.slice(start, css.indexOf("}", start)).match(/--[\w-]+:[^;]+/g);
    };
    const device = vars(':root:not([data-theme="light"])');
    assert.ok(device && device.length > 5);
    assert.deepEqual(vars(':root[data-theme="dark"]'), device, file);
  }
});
