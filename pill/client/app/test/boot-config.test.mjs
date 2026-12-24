// A start that never strands "Connecting…" (itm_01MACRDDR8JYGK0AKM3ZZND03Z): a kept `pill.hub` written corrupt (cut
// short, edited by hand, not an object naming a hub) reads as no config (`keptConfig`), so `config()` goes on to a
// pairing link or the sign-in page instead of throwing before anything is drawn; and whatever `main` throws reaches
// `bootFailed` ("Pill couldn't start" with a Reload).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const L = await load("shell/link");
const here = dirname(fileURLToPath(import.meta.url));
const main = readFileSync(resolve(here, "../src/main.tsx"), "utf8");

test("a kept config that names a hub is read as it was", () => {
  const kept = { url: "wss://mbp.tail1234.ts.net/", token: "pd_tok", device: "dev_1", v: 2, routes: [] };
  assert.deepEqual(L.keptConfig(JSON.stringify(kept)), kept);
});

test("a kept config written corrupt reads as none, and throws nothing", () => {
  for (const raw of [null, "", "{", '{"url":"wss://a/"', "not json", "null", "42", '"wss://a/"', "[]", '["wss://a/"]', "{}", '{"url":""}', '{"url":5,"token":"t"}', '{"token":"t"}']) {
    assert.equal(L.keptConfig(raw), null, `${JSON.stringify(raw)} reads as none`);
  }
});

test("config() reads the kept config through keptConfig, never a bare JSON.parse", () => {
  const body = main.slice(main.indexOf("async function config()"), main.indexOf("async function main()"));
  assert.ok(body.length > 0);
  assert.match(body, /keptConfig\(await openHub\(/);
  assert.doesNotMatch(body, /JSON\.parse\(/);
});

test("whatever main throws reaches bootFailed, never a Connecting… left for good", () => {
  assert.match(main, /\nvoid main\(\)\.catch\(bootFailed\);\s*$/);
  assert.doesNotMatch(main, /\nvoid main\(\);/);
});
