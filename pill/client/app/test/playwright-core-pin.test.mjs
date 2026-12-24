// The playwright-core playwright-launch.mjs drives Chrome with is the app's own devDependency, at the revision
// @anomaly/tear-browser pins (tear-browser.sh resolves it through that package): one copy, which npm installs. A bump of
// either alone fails here, in CI's no-browser step, before it merges. This file imports neither playwright-launch.mjs
// nor browser.mjs, so tools/list-unit-tests.mjs keeps it in that step.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const APP = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("playwright-core is the app's own devDependency, the revision @anomaly/tear-browser pins and npm installs", () => {
  const pkg = JSON.parse(readFileSync(join(APP, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(APP, "package-lock.json"), "utf8"));
  const declared = pkg.devDependencies["playwright-core"];
  assert.match(declared ?? "", /^\d+\.\d+\.\d+$/, "an exact version, as every other dependency here");
  assert.equal(lock.packages[""].devDependencies["playwright-core"], declared);
  assert.equal(lock.packages["node_modules/@anomaly/tear-browser"].dependencies["playwright-core"], declared, "one playwright-core for tear-browser.sh and playwright-launch.mjs");
  assert.equal(lock.packages["node_modules/playwright-core"].version, declared);
  const require = createRequire(join(APP, "package.json"));
  assert.equal(JSON.parse(readFileSync(require.resolve("playwright-core/package.json"), "utf8")).version, declared);
});
