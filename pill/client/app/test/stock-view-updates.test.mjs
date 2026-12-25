// An update of a built-in View, as it is answered: what the member is told, and never that it failed when the line
// dropped on the way, since the hub finishes it all the same. The screens are held in Chrome
// (stock-view-updates-browser.test.mjs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./ts.mjs";

// `lineDown` as the app has it, from its own source: `../sync` itself starts the engine as it loads.
const sync = readFileSync(new URL("../src/sync.ts", import.meta.url), "utf8");
const LINE_DOWN = /const LINE_DOWN = [^\n]+/.exec(sync)[0];
const lineDown = /export function lineDown\(e: unknown\): boolean (\{[\s\S]*?\n\})/.exec(sync)[1];
const hub = (globalThis.__stockUpdates = { asked: [], answer: null });
const U = await load("views/stockUpdates", {
  "../features": "const hasFeature = () => true;",
  "../sync": `const caughtUps = () => 0; ${LINE_DOWN} function lineDown(e) ${lineDown} const read = async (name, args) => { const h = globalThis.__stockUpdates; h.asked.push([name, args]); if (h.answer instanceof Error) throw h.answer; return h.answer; };`,
});

const update = { page: "spg_a", version: 3, from: "1.0.0", to: "1.0.2" };
/** The toast of an update answered so. */
async function said(answer) {
  hub.asked = [];
  hub.answer = answer;
  const toast = U.stockUpdateToast(update, await U.takeUpdate(update));
  assert.deepEqual(hub.asked, [["view_offer.update", { page: "spg_a", expected_version: 3 }]], "asked once, on the version it was read at");
  return toast;
}

test("an update taken says its new version, and is no fault", async () => {
  assert.deepEqual(await said({ ok: true, to: "1.0.2" }), { text: "Updated to 1.0.2" });
});

test("a refused update is a fault, in plain words", async () => {
  assert.deepEqual(await said({ ok: false, code: "conflict", message: "the View changed since: read it again" }), { text: "This view just changed. Try again.", tone: "fault" });
  for (const code of ["not_found", "invalid", undefined]) assert.deepEqual(await said({ ok: false, code, message: "no such View here" }), { text: "Could not update this view. Try again.", tone: "fault" });
  assert.deepEqual(await said(new Error("the store failed: `spg_x` json")), { text: "Could not update this view. Try again.", tone: "fault" });
});

test("a line that dropped never says the update failed, nor in the engine's own words", async () => {
  for (const why of ["the line dropped", "offline"]) {
    const toast = await said(new Error(why));
    assert.deepEqual(toast, { text: "Connection lost. The update may not have finished.", tone: "fault" }, why);
  }
});

test("the View's bar and All views both say it with that one toast", () => {
  for (const file of ["ViewScreen", "ViewsIndex"]) {
    const src = readFileSync(new URL(`../src/views/${file}.tsx`, import.meta.url), "utf8");
    assert.equal(src.split("toast(stockUpdateToast(to, ").length, 2, file);
    assert.equal(src.split("takeUpdate(to)").length, 2, `${file}: taken in one place`);
  }
});
