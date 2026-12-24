// playwright-launch.mjs's choices, with no browser: which engine the environment asks for and the Chrome path handed
// to Playwright. (The playwright-core it imports: playwright-core-pin.test.mjs.)

import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { browserFrom, chromeExecutable } from "./playwright-launch.mjs";

test("BROWSER is read only with PLAYWRIGHT_DIR: a stray one (xdg-utils, gh, a VS Code helper) leaves Chromium", () => {
  const said = [];
  const warn = (line) => said.push(line);
  for (const stray of ["/vscode/bin/helpers/browser.sh", "xdg-open", "chromium", ""]) {
    assert.equal(browserFrom({ BROWSER: stray }, warn), "chromium", stray);
  }
  assert.equal(browserFrom({}, warn), "chromium");
  assert.deepEqual(said, [], "a BROWSER that names no other engine is someone else's: nothing said");
  // An engine asked for without PLAYWRIGHT_DIR: still Chromium (xdg may set BROWSER=firefox), but said once, so a
  // run meant for WebKit is not read as one.
  for (const engine of ["firefox", "webkit", " WebKit "]) {
    said.length = 0;
    assert.equal(browserFrom({ BROWSER: engine }, warn), "chromium", engine);
    assert.deepEqual(said, [`BROWSER=${engine} is ignored without PLAYWRIGHT_DIR: running Chromium`], engine);
  }
  said.length = 0;
  assert.equal(browserFrom({ PLAYWRIGHT_DIR: "/pw" }, warn), "chromium");
  for (const engine of ["chromium", "webkit", "firefox"]) assert.equal(browserFrom({ PLAYWRIGHT_DIR: "/pw", BROWSER: engine }, warn), engine);
  assert.deepEqual(said, []);
  assert.throws(() => browserFrom({ PLAYWRIGHT_DIR: "/pw", BROWSER: "safari" }, warn), /BROWSER \(with PLAYWRIGHT_DIR\) is chromium, webkit, firefox, not safari/);
});

test("CHROME reaches Playwright as an absolute path: a bare name is found on PATH, a relative path resolved", (t) => {
  // Real paths: process.cwd() after chdir is one (macOS's /var and /tmp, a symlinked TMPDIR), so "./x" resolves there.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pw-launch-")));
  const empty = realpathSync(mkdtempSync(join(tmpdir(), "pw-launch-empty-")));
  const path = process.env.PATH;
  const cwd = process.cwd();
  t.after(() => {
    process.env.PATH = path;
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
    rmSync(empty, { recursive: true, force: true });
  });
  const chrome = join(dir, "fake-headless-shell");
  writeFileSync(chrome, "#!/bin/sh\n");
  chmodSync(chrome, 0o755);
  // Not executable, earlier on PATH: skipped, as chromeAt skips it.
  writeFileSync(join(empty, "fake-headless-shell"), "");
  chmodSync(join(empty, "fake-headless-shell"), 0o644);

  process.env.PATH = [empty, dir].join(delimiter);
  assert.equal(chromeExecutable("fake-headless-shell"), chrome);
  assert.equal(chromeExecutable(chrome), chrome);
  process.chdir(dir);
  assert.equal(chromeExecutable("./fake-headless-shell"), chrome);
  assert.throws(() => chromeExecutable("no-such-chrome"), /CHROME=no-such-chrome: no executable file of that name on PATH/);
  assert.throws(() => chromeExecutable(""), /CHROME is not set/);
});
