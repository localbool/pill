// The cross-harness composer against a real hub (NH-4, waves/active #26853 m8): while a turn runs, a queued message
// aimed at another model shows its switch and no Send now (a steer would run it on the turn's own model), a plain one
// keeps Send now; a model picked in the picker is staged, Send becomes Queue, and what is sent is queued stamped with
// the pick (`execution_target`), never steered; and once the turn ends with nothing queued, the thread is handed off to
// the staged pick.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { chipOf, closePicker, isOpen, openPicker, pickRow } from "./model-picker-ui.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const eventually = async (read, what, ms = 20_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await wait(150);
  }
};
// demo/seed.mjs: a turn of live work held open for 20s.
const LIVE_ASK = "show me live work";

test("a staged pick queues stamped, a row for another model offers no Send now, and the turn's end hands off", async (t) => {
  const app = await openApp({ hover: true, signal: t.signal });
  try {
    const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Handoff composer", harness: "claude-code" }).answer`);
    assert.ok(made.ok, J(made));
    const id = made.output.row.id;
    const row = () => rows(app.hub, "thread").find((r) => r.id === id);
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
    await app.run(`__pill.the().send("thread.send", { thread: ${J(id)}, text: ${J(LIVE_ASK)} }).answer`);
    await app.until(`__pill.the().row('thread', ${J(id)})?.state === 'running'`, 20_000);

    // One plain, one for another model of the same harness.
    for (const a of [{ text: "plain follow-up" }, { text: "for sonnet", execution_target: { harness: "claude-code", model: "Sonnet 5.5" } }]) {
      const sent = await app.run(`__pill.the().send("thread.send", ${J({ thread: id, ...a })}).answer`);
      assert.ok(sent.ok, J(sent));
    }
    await app.until(`!!document.querySelector('.cmp .qs .qh')`, 10_000);
    await app.run(`(document.querySelector('.cmp .qs .qh[aria-expanded=false]')?.click(), true)`);
    const rowOf = (words) => `[...document.querySelectorAll('.cmp .ql > .qr')].find((r) => r.querySelector('.qt')?.textContent.includes(${J(words)}))`;
    await app.until(`!!${rowOf("for sonnet")} && !!${rowOf("plain follow-up")}`, 10_000);
    // Drawn queued for its target from the first frame (the device's own copy carries it, sync/src/predict.ts).
    await app.until(`!!${rowOf("for sonnet")}.querySelector('.qx')`, 5_000);
    const sendNow = (words) => app.run(`[...(${rowOf(words)}?.querySelectorAll('button') ?? [])].some((b) => /Send now/.test(b.textContent))`);
    assert.equal(await sendNow("plain follow-up"), true, "a plain row is sent now into the turn");
    const facts = async () => J(await app.run(`(() => { const r = __pill.the().row('thread', ${J(id)}); return { model: r?.model, harness: r?.harness, effort: r?.effort, role: r?.role, queued: (r?.queued ?? []).map((m) => ({ text: m.text, target: m.execution_target ?? null })) }; })()`));
    assert.equal(await sendNow("for sonnet"), false, `a row for another model waits for its own turn: ${await facts()}`);
    assert.match(await app.run(`${rowOf("for sonnet")}.querySelector('.qx')?.getAttribute('title') ?? ''`), /^Switches to Claude Code · Sonnet 5\.5$/);
    assert.equal(await app.run(`${rowOf("for sonnet")}.querySelector('.qx .qxl')?.textContent`), "Sonnet 5.5", "the chip says only what changes");
    const starts = await app.run(`[...document.querySelectorAll('.cmp .ql > .qr .qt')].map((t) => t.getBoundingClientRect().left)`);
    assert.equal(new Set(starts).size, 1, `every message starts on one edge, its switch after it: ${J(starts)}`);

    // A model picked while the turn runs is staged: Send becomes Queue, and the words go queued, stamped.
    await openPicker(app, chipOf(".cmp"));
    await pickRow(app, "Haiku 5.5", "Claude Code");
    await wait(200);
    if (await app.run(isOpen)) await closePicker(app);
    await app.until(`document.querySelector('.cmp .snd-q')?.textContent.trim() === 'Queue'`, 5_000);
    assert.equal(await app.run(`!!document.querySelector('.cmp button.snd')`), false, "no Send that would steer");
    assert.notEqual(row().model, "Haiku 5.5", "nothing handed off under the running turn");
    // A staged switch draws no strip above the composer: a condensed history is said only by the seam in the thread.
    assert.equal(await app.run(`!!document.querySelector('.cmp .hho')`), false, "no hint strip while a switch is staged");
    await app.run(`(() => { const t = document.querySelector('.comp #msg'); t.focus(); t.value = 'staged words'; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
    await app.run(`(document.querySelector('.cmp .snd-q').click(), true)`);
    const staged = await eventually(() => (row()?.queued ?? []).find((m) => m.text === "staged words"), "the staged words queued");
    assert.equal(staged.execution_target?.model, "Haiku 5.5", J(staged));
    assert.equal(staged.execution_target?.harness, "claude-code", J(staged));

    // Nothing left queued when the turn ends: the staged pick is the thread's from its next turn.
    for (const m of row().queued ?? []) cmd(app.hub, "thread.queued_cancel", { thread: id, message: m.id });
    await eventually(() => (row()?.queued ?? []).length === 0, "the queue emptied");
    await eventually(() => row()?.state !== "running", "the live turn's end", 40_000);
    await eventually(() => row()?.model === "Haiku 5.5", "the thread handed off to the staged pick", 20_000).catch(async (e) => {
      throw new Error(`${e.message}: ${J({ model: row()?.model, why: await app.run(`document.querySelector('.cmp .cmpw')?.textContent ?? null`) })}`);
    });
    await app.until(`!document.querySelector('.cmp .snd-q')`, 10_000);
  } finally {
    await app.close();
  }
});
