// The environment names a routine's program is never given are listed twice: where the hub refuses them
// (`ROUTINE_ENV_DENIED` and `ROUTINE_ENV_DENIED_PREFIXES`, crates/proto/src/routine_script.rs) and where the form does,
// before it is sent (`ENV_DENIED` and `ENV_DENIED_PREFIXES`, `runs/target`). A name in one alone is a form that takes what
// the hub then refuses, or refuses what the hub takes. Browser-free: CI's selection runs it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const RUST = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../crates/proto/src/routine_script.rs"), "utf8");
const T = await load("runs/target");

const OWN = /^pub const ROUTINE_ENV_OWN_PREFIX: &str = "([A-Z_]+)";$/m.exec(RUST)?.[1];

/** The strings of a `&[&str]` in `routine_script.rs`. Anything in it that is not read here fails, so none is passed over. */
function rustList(name) {
  const body = new RegExp(`^pub const ${name}: &\\[&str\\] = &\\[([^\\]]*)\\];$`, "m").exec(RUST)?.[1];
  assert.ok(body !== undefined, `${name} is a list in routine_script.rs`);
  const items = body.replace(/\/\/.*$/gm, "").split(",").map((item) => item.trim()).filter(Boolean);
  return items.map((item) => {
    if (item === "ROUTINE_ENV_OWN_PREFIX") return OWN;
    const text = /^"([A-Z0-9_]+)"$/.exec(item)?.[1];
    assert.ok(text, `${name}: ${item} is a string this test reads`);
    return text;
  });
}

/** `list` in order, once it is known to name nothing twice. */
function sorted(list, what) {
  assert.equal(new Set(list).size, list.length, `${what} names nothing twice`);
  return [...list].sort();
}

test("the form refuses the environment names the hub does, and no other", () => {
  const hub = rustList("ROUTINE_ENV_DENIED");
  assert.ok(hub.includes("PATH") && hub.includes("BASH_VERSINFO"), "the list is read to its end");
  assert.deepEqual(sorted([...T.ENV_DENIED], "ENV_DENIED"), sorted(hub, "ROUTINE_ENV_DENIED"));
});

test("the form refuses the prefixes the hub does; pill.dev's own in words of its own", () => {
  assert.equal(OWN, "PILL_");
  const hub = rustList("ROUTINE_ENV_DENIED_PREFIXES");
  assert.ok(hub.includes(OWN));
  assert.deepEqual(sorted(T.ENV_DENIED_PREFIXES, "ENV_DENIED_PREFIXES"), sorted(hub.filter((prefix) => prefix !== OWN), "ROUTINE_ENV_DENIED_PREFIXES"));
});
