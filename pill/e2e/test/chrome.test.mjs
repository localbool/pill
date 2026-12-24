// The app's debug hooks (window.__pill) exist in a built app only when the page
// sets __PILL_TEST__ before it loads: every page the harness opens does.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findChrome, isFile, Page, systemChromePaths, TEST_HOOKS } from "../lib/chrome.mjs";

test("Page.init sets __PILL_TEST__ before the app's own scripts run", async () => {
  const sent = [];
  const page = new Page({ send: async (method, params, sessionId) => (sent.push({ method, params, sessionId }), {}) }, "s1", "t1");
  await page.init();
  const scripts = sent.filter((c) => c.method === "Page.addScriptToEvaluateOnNewDocument").map((c) => c.params.source);
  assert.ok(scripts.includes(TEST_HOOKS), "the test-hooks script is added on every new document");
  assert.ok(sent.findIndex((c) => c.method === "Page.enable") < sent.findIndex((c) => c.params?.source === TEST_HOOKS));
  assert.ok(sent.every((c) => c.sessionId === "s1"));
  const g = {};
  new Function("globalThis", TEST_HOOKS)(g);
  assert.equal(g.__PILL_TEST__, true);
});

// findChrome: the environment, then the PATH, then the usual install places, and only files count.

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "pill-e2e-find-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (...parts) => {
    const at = join(dir, ...parts);
    mkdirSync(join(at, ".."), { recursive: true });
    writeFileSync(at, "");
    return at;
  };
  const folder = (...parts) => {
    const at = join(dir, ...parts);
    mkdirSync(at, { recursive: true });
    return at;
  };
  return { dir, file, folder };
}

test("isFile: a file is one, a folder or a missing path is not", (t) => {
  const s = scratch(t);
  assert.equal(isFile(s.file("chrome")), true);
  assert.equal(isFile(s.folder("app")), false);
  assert.equal(isFile(join(s.dir, "missing")), false);
});

test("findChrome takes PILL_CHROME_BIN, then PILL_CHROME, then CHROME, then CHROME_PATH", (t) => {
  const s = scratch(t);
  const env = { PILL_CHROME_BIN: s.file("a"), PILL_CHROME: s.file("b"), CHROME: s.file("c"), CHROME_PATH: s.file("d"), PATH: "" };
  assert.equal(findChrome(env, "linux", isFile), env.PILL_CHROME_BIN);
  assert.equal(findChrome({ ...env, PILL_CHROME_BIN: "" }, "linux", isFile), env.PILL_CHROME);
  assert.equal(findChrome({ ...env, PILL_CHROME_BIN: "", PILL_CHROME: undefined }, "linux", isFile), env.CHROME);
  assert.equal(findChrome({ CHROME_PATH: env.CHROME_PATH, PATH: "" }, "linux", isFile), env.CHROME_PATH);
});

test("findChrome passes over a folder or a missing path in the environment", (t) => {
  const s = scratch(t);
  const chrome = s.file("chrome");
  assert.equal(findChrome({ PILL_CHROME_BIN: s.folder("Chrome.app"), PILL_CHROME: join(s.dir, "gone"), CHROME: chrome, PATH: "" }, "linux", isFile), chrome);
});

test("findChrome: the environment before the PATH, the PATH before the install places", (t) => {
  const s = scratch(t);
  const onPath = s.file("bin", "chromium");
  const env = s.file("env-chrome");
  assert.equal(findChrome({ CHROME_PATH: env, PATH: join(s.dir, "bin") }, "linux", isFile), env);
  const installed = systemChromePaths("linux", {})[0];
  const exists = (p) => p === onPath || p === installed;
  assert.equal(findChrome({ PATH: join(s.dir, "bin") }, "linux", exists), onPath);
});

test("findChrome on the PATH: folders in order, names in order within one, folders named like Chrome passed over", (t) => {
  const s = scratch(t);
  const first = join(s.dir, "first");
  const second = join(s.dir, "second");
  s.folder("first", "chrome-headless-shell");
  const chromium = s.file("first", "chromium");
  s.file("second", "google-chrome");
  assert.equal(findChrome({ PATH: [first, second].join(":") }, "linux", isFile), chromium);
  const stable = s.file("first", "google-chrome-stable");
  assert.equal(findChrome({ PATH: [first, second].join(":") }, "linux", isFile), stable);
  assert.equal(findChrome({ PATH: [second, first].join(":") }, "linux", isFile), join(second, "google-chrome"));
});

test("findChrome falls back to the usual install places, or finds nothing", () => {
  const installed = systemChromePaths("linux", {});
  const last = installed[installed.length - 1];
  assert.equal(findChrome({ PATH: "" }, "linux", (p) => p === last), last);
  assert.equal(findChrome({ PATH: "" }, "linux", () => false), null);
  const mac = systemChromePaths("darwin", { HOME: "/Users/someone" });
  assert.equal(findChrome({ HOME: "/Users/someone", PATH: "" }, "darwin", (p) => p === mac[mac.length - 1]), mac[mac.length - 1]);
});
