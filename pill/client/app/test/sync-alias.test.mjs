// The test harnesses' own Vite builds resolve `@pill/sync` as the app's bundler does (`vite.config.ts` `SYNC_ALIAS`),
// through the one shared `test/sync-alias.mjs`. A lone string alias for `@pill/sync` also prefix-matches
// `@pill/sync/<module>` (`dictation/VoiceButton.tsx` imports `@pill/sync/vault`) and sends it to `index.ts/vault`,
// which Vite can't load (`UNLOADABLE_DEPENDENCY`), so none may be left under `test/`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SYNC_ALIAS } from "./sync-alias.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const APP = resolve(here, "..");
const VITE_CONFIG = join(APP, "vite.config.ts");

/** What Vite's alias plugin does with `id`: the first entry whose `find` matches rewrites it, the rest are not asked. */
function aliased(alias, id) {
  const hit = alias.find(({ find }) => (find instanceof RegExp ? find.test(id) : id === find || id.startsWith(`${find}/`)));
  return hit ? id.replace(hit.find, hit.replacement) : id;
}

test("SYNC_ALIAS is the app bundler's: one module of the package first, then the whole of it", () => {
  assert.equal(SYNC_ALIAS.length, 2);
  assert.ok(SYNC_ALIAS.every(({ find }) => find instanceof RegExp), "both rules are anchored patterns, not prefix strings");
  assert.equal(SYNC_ALIAS[0].find.source, "^@pill\\/sync\\/(.+)$");
  assert.equal(SYNC_ALIAS[1].find.source, "^@pill\\/sync$");

  // The app's own rules, read from `vite.config.ts` (a TypeScript module that pulls in the build's plugins): the same
  // patterns in the same order, and the same folders once its `new URL(..., import.meta.url)` is taken from its own place.
  const config = readFileSync(VITE_CONFIG, "utf8");
  const block = config.match(/export const SYNC_ALIAS = \[([\s\S]*?)\];/);
  assert.ok(block, "vite.config.ts still exports SYNC_ALIAS");
  const rules = [...block[1].matchAll(/find: \/(.+?)\/, replacement: (`\$\{)?fileURLToPath\(new URL\("([^"]+)", import\.meta\.url\)\)(\}\$1\.ts`)?/g)];
  assert.deepEqual(
    rules.map(([, find]) => find),
    SYNC_ALIAS.map(({ find }) => find.source),
  );
  const appSide = rules.map(([, , sub, path, tail]) => `${fileURLToPath(new URL(path, `file://${VITE_CONFIG}`))}${sub ? tail.slice(1, -1) : ""}`);
  assert.deepEqual(
    appSide,
    SYNC_ALIAS.map(({ replacement }) => replacement),
  );
});

test("SYNC_ALIAS sends the package and each of its modules to a source file that is there", () => {
  const SYNC = resolve(APP, "../sync/src");
  const cases = [
    ["@pill/sync", "index.ts"],
    ["@pill/sync/vault", "vault.ts"],
    ["@pill/sync/secretIntake", "secretIntake.ts"],
    ["@pill/sync/frames", "frames.ts"],
  ];
  for (const [id, file] of cases) {
    const to = aliased(SYNC_ALIAS, id);
    assert.equal(to, join(SYNC, file), id);
    assert.ok(existsSync(to), `${id} -> ${to}`);
  }
  assert.equal(aliased(SYNC_ALIAS, "@pill/syncs"), "@pill/syncs", "a package whose name only starts with it is not touched");
});

test("no harness under test/ gives @pill/sync a lone string alias", () => {
  const files = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.name.startsWith(".") || e.name === "node_modules" ? [] : e.isDirectory() ? files(join(dir, e.name)) : /\.(mjs|ts|tsx)$/.test(e.name) ? [join(dir, e.name)] : [],
    );
  // `{ "@pill/sync": <the package's index.ts> }` and `{ find: "@pill/sync", ... }`; the pure-module loader's string stubs
  // (`ts.mjs`, `{ "@pill/sync": 'import { ... } from ".../sync/src/<module>"' }`) stand in source text, not a path.
  const objectForm = /["']@pill\/sync["']\s*:[^\n]*?sync\/src\/index\.ts/;
  const arrayForm = /find:\s*["']@pill\/sync["']/;
  const stale = [];
  for (const f of files(here)) {
    if (f === fileURLToPath(import.meta.url)) continue;
    readFileSync(f, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (objectForm.test(line) || arrayForm.test(line)) stale.push(`${relative(APP, f)}:${i + 1}`);
      });
  }
  assert.deepEqual(stale, [], "use SYNC_ALIAS from test/sync-alias.mjs");
});
