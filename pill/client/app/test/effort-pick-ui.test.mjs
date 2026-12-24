// A built-in role's fallback and Dictation's cleanup, picked with their effort in the shared model picker (the kit's,
// spec 5.4), against a real hub (demo/run.mjs): a row offers the model's efforts as its bars, low to high; one press on
// a bar picks the model with that effort and closes; the effort chosen is what the hub keeps, the fallback's tag and
// the cleanup's chip say it, and a model picked with no effort goes back to its own default. No mid-dot and no raw
// names on screen.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { MP, allRows, chipEffort, chipName, closePicker, isOpen, openPicker, pickRow, pickWithEffort, rowOf, search, shownRows } from "./model-picker-ui.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const settle = async (ok, ms = 30_000) => {
  for (let i = 0; i < ms / 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
  return ok();
};
const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
  } catch (e) {
    return JSON.parse(String(e.stdout || "{}") || "{}");
  }
};
const J = JSON.stringify;
/** Gives `model` these efforts (the demo's catalog may list none), and waits for the row to say so. */
const withEfforts = async (hub, model, efforts) => {
  const got = cmd(hub, "model.update", { model, efforts });
  assert.ok(await settle(() => J(rows(hub, "model").find((m) => m.name === model)?.efforts ?? []) === J(efforts)), `${model}: ${J(got)}`);
};
const step = (what) => console.log(`step: ${what}`);
/** An effort as the picker says it: the model's word with a capital first letter. */
const word = (e) => e[0].toUpperCase() + e.slice(1);
/** A row's efforts as its bars name them, low to high, in lower case. */
const barsOf = (name) => `[...(${rowOf(name)}?.querySelectorAll('.u-mp-bar') ?? [])].map((b) => b.getAttribute('aria-label').split(': ')[1].toLowerCase())`;
/**
 * Opens the picker from `chip` on `name`'s row with exactly `efforts` as its bars. The picker keeps the rows it opened
 * on, so efforts the hub gave the model just now are read by opening it again until the page has them.
 */
const openAt = async (app, chip, name, efforts) => {
  const has = `!!${rowOf(name)} && JSON.stringify(${barsOf(name)}) === ${J(J(efforts))}`;
  for (let i = 0; ; i++) {
    await openPicker(app, chip);
    await search(app, name);
    if (await app.until(has, 2_000).then(() => true, () => false)) return;
    if (i >= 9) assert.fail(`${name}: not the bars ${J(efforts)}: ${J(await app.run(barsOf(name)))}`);
    await closePicker(app);
    await new Promise((r) => setTimeout(r, 300));
  }
};
const leaks = (within) => `(() => { const t = ${within}?.innerText ?? ''; const out = []; if (t.includes('·')) out.push('a mid-dot'); const raw = t.match(/\\b(rol|prj|thr)_[0-9A-Z]{6,}|role\\.update|set_cleanup|\\beffortless\\b/); if (raw) out.push(raw[0]); return out; })()`;

/** The models the picker offers under Claude Code (on, named by it), with the efforts each offers. */
const offered = (hub) =>
  rows(hub, "model")
    .filter((m) => (m.state?.state ?? m.state) !== "off" && (m.names?.harnesses ?? []).some((n) => n.harness === "claude-code"))
    .map((m) => ({ name: m.name, efforts: (m.efforts ?? []).filter(Boolean) }));

test("a fallback is added at the effort picked, and its tag says it", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const naming = () => rows(app.hub, "role").find((r) => r.built_in === "titles");
    assert.ok(naming(), "the hub has its Naming role");
    // A model the picker offers that Naming does not fall back on yet, given efforts of its own.
    const name = offered(app.hub).find((m) => m.name !== naming().model && !(naming().fallbacks ?? []).some((f) => f.model === m.name))?.name;
    assert.ok(name, `a model to pick: ${J(offered(app.hub))}`);
    await withEfforts(app.hub, name, ["low", "medium", "high"]);
    const pick = { name, efforts: ["low", "medium", "high"] };
    const effort = "high";

    step("Settings, Models, Naming threads: Add fallback, a model with efforts");
    await app.run(`(location.hash = '#/settings/models/naming', true)`);
    const page = `document.querySelector('.us-page .u-set-models')`;
    const add = `${page}?.querySelector('[aria-label="Add fallback"]')`;
    await app.until(`!!${add}`, 20_000);

    step("the row offers the model's efforts as its bars, in its order; one press on a bar is the fallback, at that effort");
    await openAt(app, add, pick.name, pick.efforts);
    await pickWithEffort(app, pick.name, undefined, word(effort));
    assert.ok(
      await settle(() => (naming().fallbacks ?? []).filter((f) => f.model === pick.name).length === 1 && naming().fallbacks.find((f) => f.model === pick.name).effort === effort),
      J(naming().fallbacks),
    );
    await app.until(`!${isOpen}`, 10_000);
    // Its close reached the screen (`onClose`): the fallback picker's own pick is cleared, its chip says "Add fallback" again.
    await app.until(`${chipName(add)} === 'Add fallback'`, 5_000);
    // Its row in the list of fallbacks: "<n>. <model>", its effort on the second line.
    const tag = `[...(${page}?.querySelectorAll('ol[aria-label="Fallbacks"] > li') ?? [])].find((li) => /^\\d+\\. /.test(li.querySelector('.u-row-n')?.textContent ?? '') && li.querySelector('.u-row-n').textContent.replace(/^\\d+\\. /, '') === ${J(pick.name)})`;
    await app.until(`${tag}?.querySelector('.u-row-s')?.textContent.trim().toLowerCase() === ${J(effort.toLowerCase())}`, 10_000);
    assert.deepEqual(await app.run(leaks(page)), []);

    step("removed: the role keeps no fallback of it");
    await app.run(`${tag}.querySelector('button[aria-label^="Stop falling back to "]').click()`);
    assert.ok(await settle(() => !(naming().fallbacks ?? []).some((f) => f.model === pick.name)), J(naming().fallbacks));
  } finally {
    await app.close();
  }
});

test("cleanup's model is picked with its effort, kept by the hub and shown on its chip", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    await app.run(`__pill.openSystem("Dictation", null, true)`);
    const part = `document.querySelector('.us-page .u-set-voice')`;
    const cleanup = `[...${part}.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === 'Cleanup')`;
    await app.until(`!!${cleanup}?.querySelector('.u-mp-chip')`, 20_000);
    const trigger = `${cleanup}.querySelector('.u-mp-chip')`;
    await openPicker(app, trigger);
    // Of the models it offers (those an account serves), every harness's view walked: the first given efforts of its
    // own, a second given none.
    const listed = [...new Set((await allRows(app)).map(([name]) => name))];
    assert.ok(listed.length > 0, "cleanup offers the demo's served models");
    await closePicker(app);
    const pick = listed[0];
    await withEfforts(app.hub, pick, ["low", "medium", "high"]);
    if (listed[1]) await withEfforts(app.hub, listed[1], []);
    const efforts = { [pick]: ["low", "medium", "high"], ...(listed[1] ? { [listed[1]]: [] } : {}) };
    const effort = "low";
    const kept = () => rows(app.hub, "dictation")[0]?.cleanup ?? {};

    step("turned on, then a model and an effort picked: the hub keeps both");
    await openAt(app, trigger, pick, efforts[pick]);
    await pickWithEffort(app, pick, undefined, word(effort));
    await app.until(`!${isOpen}`, 10_000);
    if (await app.run(`${cleanup}.querySelector('[role=switch]').getAttribute('aria-checked') !== 'true'`)) {
      await app.run(`${cleanup}.querySelector('[role=switch]').click()`);
    }
    assert.ok(await settle(() => kept().enabled === true && kept().model === pick && kept().effort === effort), J(kept()));
    await app.until(`${chipEffort(trigger)}.toLowerCase() === ${J(effort.toLowerCase())}`, 10_000);
    // The switch reads on once the hub's row has come back.
    await app.until(`${cleanup}.querySelector('[role=switch]').getAttribute('aria-checked') === 'true'`, 10_000);

    step("another effort on the same model: the hub's changes with it");
    const other = efforts[pick][efforts[pick].length - 1];
    await openAt(app, trigger, pick, efforts[pick]);
    await pickWithEffort(app, pick, undefined, word(other));
    assert.ok(
      await settle(() => kept().model === pick && kept().effort === other),
      J({ kept: kept(), why: await app.run(`${cleanup}.querySelector('.why')?.textContent ?? ''`), efforts: rows(app.hub, "model").find((m) => m.name === pick)?.efforts, open: await app.run(isOpen), chip: await app.run(`${trigger}.textContent`) }),
    );

    step("a model with no efforts: back to its own default");
    const plain = listed[1];
    if (plain) {
      await openAt(app, trigger, plain, efforts[plain]);
      // A model with no effort: one press picks it and closes.
      await pickRow(app, plain);
      await app.until(`!${isOpen}`, 10_000);
      assert.ok(await settle(() => kept().model === plain && !kept().effort), J(kept()));
      await app.until(`!${trigger}.querySelector('.u-mp-chip-e')`, 10_000);
    }
    assert.deepEqual(await app.run(leaks(cleanup)), []);
  } finally {
    await app.close();
  }
});

test("cleanup's saved effort is shown after a reload and kept through turning it off and on", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const part = `document.querySelector('.us-page .u-set-voice')`;
    const cleanup = `[...${part}.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === 'Cleanup')`;
    const trigger = `${cleanup}.querySelector('.u-mp-chip')`;
    const sw = `${cleanup}.querySelector('[role=switch]')`;
    const kept = () => rows(app.hub, "dictation")[0]?.cleanup ?? {};
    const open = async () => {
      await app.run(`__pill.openSystem("Dictation", null, true)`);
      await app.until(`!!${cleanup}?.querySelector('.u-mp-chip')`, 20_000);
    };
    /** Picks `name` (which offers low, medium and high) at `effort` with one press on its bar: the picker closes. */
    const pickAt = async (name, effort) => {
      await openAt(app, trigger, name, ["low", "medium", "high"]);
      await pickWithEffort(app, name, undefined, word(effort));
      await app.until(`!${isOpen}`, 10_000);
    };
    await open();
    await openPicker(app, trigger);
    await app.until(`!!document.querySelector('${MP} .u-mp-row .u-mp-n')`, 10_000);
    // The first row's model as the hub names it (its key), never its words.
    const [[pick]] = await app.run(shownRows);
    await closePicker(app);
    await withEfforts(app.hub, pick, ["low", "medium", "high"]);

    step("on, at an effort picked here");
    await pickAt(pick, "medium");
    if (await app.run(`${sw}.getAttribute('aria-checked') !== 'true'`)) await app.run(`${sw}.click()`);
    assert.ok(await settle(() => kept().enabled === true && kept().model === pick && kept().effort === "medium"), J(kept()));
    await app.until(`${sw}.getAttribute('aria-checked') === 'true'`, 10_000);

    step("changed elsewhere: the open card follows the hub");
    const set = cmd(app.hub, "dictation.set_cleanup", { effort: "high" });
    assert.ok(await settle(() => kept().effort === "high"), `${J(set)} ${J(kept())}`);
    await app.until(`${chipEffort(trigger)}.toLowerCase() === 'high'`, 10_000);

    step("reloaded: the saved effort is on the chip");
    await app.run(`window.__beforeReload = true`);
    await app.send("Page.reload", { ignoreCache: true });
    await app.until(`!window.__beforeReload && typeof __pill !== 'undefined'`, 30_000);
    await open();
    await app.until(`${sw}.getAttribute('aria-checked') === 'true'`, 10_000);
    await app.until(`${chipEffort(trigger)}.toLowerCase() === 'high'`, 10_000);
    assert.match(await app.run(`${trigger}.getAttribute('aria-label')`), /high effort/);

    step("off and on again: the hub keeps the effort");
    await app.run(`${sw}.click()`);
    assert.ok(await settle(() => kept().enabled === false), J(kept()));
    assert.equal(kept().effort, "high", J(kept()));
    await app.until(`${sw}.getAttribute('aria-checked') === 'false' && !${sw}.disabled`, 10_000);
    await app.run(`${sw}.click()`);
    assert.ok(await settle(() => kept().enabled === true), J(kept()));
    assert.deepEqual([kept().model, kept().effort], [pick, "high"], J(kept()));
    await app.until(`${chipEffort(trigger)}.toLowerCase() === 'high'`, 10_000);

    step("turned off though the model stopped offering the saved effort: off says nothing of it");
    // The switch is held while the last save's status is read again: wait until it takes a press.
    await app.until(`${sw}.getAttribute('aria-checked') === 'true' && !${sw}.disabled`, 10_000);
    await withEfforts(app.hub, pick, ["low", "medium"]);
    assert.deepEqual([kept().enabled, kept().effort], [true, "high"], J(kept()));
    await app.run(`${sw}.click()`);
    assert.ok(await settle(() => kept().enabled === false, 10_000), J({ kept: kept(), why: await app.run(`${cleanup}.querySelector('.why')?.textContent ?? ''`) }));
    assert.deepEqual([kept().model, kept().effort], [pick, "high"], J(kept()));
    await app.until(`${sw}.getAttribute('aria-checked') === 'false' && !${sw}.disabled`, 10_000);
    assert.equal(await app.run(`${cleanup}.querySelector('.why')?.textContent ?? ''`), "");
    await withEfforts(app.hub, pick, ["low", "medium", "high"]);

    // Wave D2 follow-up (#2715 R2): a save the hub refuses leaves its row as it was, so nothing else brings the card
    // back; it goes back to what the hub keeps at once.
    step("a refused save: the card goes back to what the hub keeps");
    // Off, a pick is the card's alone until it is turned on.
    await pickAt(pick, "medium");
    await app.until(`${chipEffort(trigger)}.toLowerCase() === 'medium'`, 10_000);
    assert.equal(kept().effort, "high", J(kept()));
    // The hub's row comes again with the same choice (a term added elsewhere): the pick not yet sent stays. The same as
    // the late echo of turning it off, which may come before or after the pick.
    const terms = `[...${part}.querySelectorAll('li')].find((li) => li.textContent.includes('Names and terms'))?.querySelector('.u-set-v')?.textContent`;
    const before = await app.run(terms);
    const added = cmd(app.hub, "dictation.vocab_add", { term: "Effortpickword" });
    await app.until(`${terms} !== ${J(before)}`, 10_000).catch((e) => assert.fail(`${e.message}: ${J(added)}`));
    assert.equal((await app.run(chipEffort(trigger))).toLowerCase(), "medium", "a pick not yet sent is kept over the same row again");
    // The model stops offering that effort: turning cleanup on asks one it no longer offers, and is refused.
    await withEfforts(app.hub, pick, ["low", "high"]);
    await app.run(`${sw}.click()`);
    await app.until(`${chipEffort(trigger)}.toLowerCase() === 'high'`, 10_000);
    assert.match(await app.run(`${trigger}.getAttribute('aria-label')`), /high effort/);
    assert.deepEqual([kept().enabled, kept().model, kept().effort], [false, pick, "high"], J(kept()));
    await app.until(`${sw}.getAttribute('aria-checked') === 'false' && !${sw}.disabled`, 10_000);

    step("an effort picked just after turning it on, before the hub's row says so: it is sent too");
    await openAt(app, trigger, pick, ["low", "high"]);
    // Both presses in one task of the page's, so no row can come between them.
    const readsOn = await app.run(`(() => {
      const bar = ${rowOf(pick)}.querySelector('.u-mp-bar[aria-label$=": Low"]');
      ${sw}.click();
      const on = ${sw}.getAttribute('aria-checked');
      bar.click();
      return on;
    })()`);
    assert.equal(readsOn, "false", "the switch still reads off as the pick is made");
    assert.ok(await settle(() => kept().enabled === true && kept().effort === "low", 10_000), J(kept()));
    await app.until(`${sw}.getAttribute('aria-checked') === 'true' && !${sw}.disabled`, 10_000);
    assert.equal(kept().model, pick, J(kept()));
    await app.until(`${chipEffort(trigger)}.toLowerCase() === 'low'`, 10_000);
  } finally {
    await app.close();
  }
});
