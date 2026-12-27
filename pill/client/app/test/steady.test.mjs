// What a new workspace's Home says waits for its reason to have held a moment (`useSteady`, shell/hub.ts): "Set up
// Pill", what stands under it, the setup guide opening by itself. The same answer said again is no new start, or all of
// it goes from the page for that moment each time the hub is heard from.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const { createEffect, createMemo, createRoot, createSignal, flush } = await import(import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js"));
const hub = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/shell/hub.ts"), "utf8");
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const HELD = 60;

test("steady once it has held; still steady however often the same is said; not the moment it is no longer so", async () => {
  const code = ts.transpileModule(hub.match(/export (function useSteady\([\s\S]*?\n\})\n/)[1], { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const useSteady = new Function("createSignal", "createEffect", "createMemo", "STEADY_MS", `${code}\nreturn useSteady;`)(createSignal, createEffect, createMemo, HELD);
  const [status, setStatus] = createSignal({ known: true });
  const [threads, setThreads] = createSignal([]);
  let steady;
  const stop = createRoot((dispose) => ((steady = useSteady(() => status().known && threads().length === 0)), dispose));
  flush();
  assert.equal(steady(), false, "not before it has held");
  await wait(HELD * 2);
  flush();
  assert.equal(steady(), true);
  for (let i = 0; i < 5; i++) {
    setStatus({ known: true });
    flush();
    assert.equal(steady(), true, "a new status that says the same");
    setThreads([]);
    flush();
    assert.equal(steady(), true, "a new list that says the same");
  }
  setThreads(["one"]);
  flush();
  assert.equal(steady(), false, "at once");
  setThreads([]);
  flush();
  assert.equal(steady(), false, "from the start again");
  await wait(HELD * 2);
  flush();
  assert.equal(steady(), true);
  stop();
});
