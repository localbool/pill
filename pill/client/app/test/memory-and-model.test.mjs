// A project's memory filters and the Assistant's one model, against a real hub: Filter out by default and Memory
// interests on a project's page in Settings (the project itself always in, every other project by its name, never its
// id), and the Assistant model picker in its one home, the Assistant's header, the workspace's model until one is
// chosen. Read at 1440 and 390, dark and light, for a mid-dot or an internal id. And the New thread
// picker, which never lists a model that is off or a harness whose provider is switched off.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { MP, allRows, chipName, chipOf, closePicker, emptyWords, openPicker, pickRow, search } from "./model-picker-ui.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
  } catch (e) {
    return JSON.parse(String(e.stdout || "{}") || "{}");
  }
};
const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const settle = async (ok, ms = 30_000) => {
  for (let i = 0; i < ms / 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
  return ok();
};
const memoryOf = (hub, id) => rows(hub, "project").find((p) => p.id === id)?.settings?.memory ?? {};
const workspace = (hub) => rows(hub, "workspace")[0];
/** The app again in dark (ink) or light (paper), at the address it was on. */
async function reload(app, mode) {
  const ink = mode === "dark" ? "ink" : "paper";
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${ink === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(ink)}`, 30_000);
}
/** What a part of the page says that it must not: a mid-dot or an id. */
const leaks = (within) => `(() => { const t = ${within}?.innerText ?? ''; const out = []; if (t.includes('·')) out.push('a mid-dot'); const id = t.match(/\\b(prj|thr|ctc|nod|plc)_[0-9A-Z]{6,}/); if (id) out.push(id[0]); return out; })()`;

test("a project's memory filters: Filter out by default, and its interests by name with itself always in", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const project = app.world.projects[0];
    const name = rows(app.hub, "project").find((p) => p.id === project).name;
    const other = cmd(app.hub, "project.create", { name: "Spring books" });
    assert.ok(await settle(() => rows(app.hub, "project").some((p) => p.name === "Spring books")), J(other));
    const books = rows(app.hub, "project").find((p) => p.name === "Spring books").id;
    // A project's settings are its page in Settings (UNIFIED_SPEC 7.12, Projects; Settings 13): `#/settings/projects/<id>`.
    const openPage = async () => {
      await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "projects", path: [${J(project)}] } })`);
      await app.until(`document.querySelector('.main .pjp .u-bar-t')?.textContent === ${J(name)} && !!document.querySelector('.main .pjp #pj-mx')`, 20_000);
    };
    await openPage();
    const section = `document.querySelector('.main .pjp section[aria-labelledby=pj-m]')`;
    const labels = await app.run(`[...${section}.querySelectorAll('.pjr-n > span[id]')].map((s) => s.textContent)`);
    assert.deepEqual(labels, ["Memory", "Filter out by default", "Memory interests"], J(labels));

    step("Filter out by default: a switch, set at once");
    const sw = `(() => { const e = ${section}.querySelector('[aria-label="Filter out by default"]'); return e?.closest('[role=switch]') ?? e?.querySelector('[role=switch]') ?? e; })()`;
    assert.equal(await app.run(`${sw}.getAttribute('aria-checked')`), "false");
    await app.run(`${sw}.click()`);
    assert.ok(await settle(() => memoryOf(app.hub, project).default_excluded === true), J(memoryOf(app.hub, project)));
    await app.until(`${sw}.getAttribute('aria-checked') === 'true'`);
    assert.equal(memoryOf(app.hub, project).on, true, "memory stays on");
    assert.equal(rows(app.hub, "ask").filter((a) => a.state === "open" && J(a).includes('"memory"')).length, 0, "no memory ask");

    step("Memory interests: All projects, then Only selected, the project itself always in");
    const modes = `${section}.querySelector('select[aria-label="Memory interests"]')`;
    const pickMode = (words) => `(() => { const s = ${modes}; const o = [...s.options].find((o) => o.textContent.trim() === ${J(words)}); s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`;
    assert.deepEqual(await app.run(`[...${modes}.options].map((o) => o.textContent.trim())`), ["All projects", "Only selected", "All except selected"]);
    // Some of a list is a row that opens a sheet (Settings 2): none while every project is looked in.
    const listRow = `${section}.querySelector('button.pjb')`;
    assert.equal(await app.run(`!!${listRow}`), false, "no list for all");
    await app.run(pickMode("Only selected"));
    assert.ok(await settle(() => memoryOf(app.hub, project).interests?.mode === "only"), J(memoryOf(app.hub, project)));
    await app.until(`${listRow}?.querySelector('.pjr-n')?.textContent === 'Interested in'`);
    const sheet = `document.querySelector('.u-sheet .pjpick')`;
    const openList = async () => {
      await app.run(`${listRow}.click()`);
      await app.until(`!!${sheet}`);
    };
    const boxes = `[...${sheet}.querySelectorAll('li label')].map((l) => [l.textContent.trim(), l.querySelector('input').checked, l.querySelector('input').disabled])`;
    const box = (words) => `[...${sheet}.querySelectorAll('li label')].find((l) => l.textContent.trim() === ${J(words)})?.querySelector('input')`;
    const done = async () => {
      await app.run(`[...document.querySelectorAll('.u-sheet .u-sheet-f button')].find((b) => b.textContent.trim() === 'Done').click()`);
      await app.until(`!${sheet}`);
    };
    await openList();
    const ticks = await app.run(boxes);
    assert.deepEqual(ticks[0], [name, true, true], "itself first, ticked, never changed");
    assert.ok(ticks.some(([n]) => n === "Spring books") && ticks.at(-1)[0] === "Personal & Home", J(ticks));
    assert.deepEqual(await app.run(leaks(`document.querySelector('.main .pjp')`)), []);
    assert.deepEqual(await app.run(leaks(`document.querySelector('.u-sheet')`)), []);
    await app.run(`${box(name)}.click()`);
    assert.equal(await app.run(`${box(name)}.checked`), true, "itself stays ticked");

    step("two ticked at once: both kept");
    await app.run(`(${box("Spring books")}.click(), ${box("Personal & Home")}.click(), true)`);
    await done();
    assert.ok(
      await settle(() => (memoryOf(app.hub, project).interests?.projects ?? []).includes(books) && memoryOf(app.hub, project).interests?.projectless === true),
      `two ticked: ${J(memoryOf(app.hub, project))} books=${books}`,
    );
    assert.ok(!(memoryOf(app.hub, project).interests?.projects ?? []).includes(project), "itself is never named");
    await app.until(`${listRow}.querySelector('.pjv')?.textContent === 'Spring books and Personal & Home'`);

    step("an archived project leaves the list and the interests");
    cmd(app.hub, "project.create", { name: "Old shelf" });
    assert.ok(await settle(() => rows(app.hub, "project").some((p) => p.name === "Old shelf")));
    const old = rows(app.hub, "project").find((p) => p.name === "Old shelf").id;
    await openList();
    await app.until(`!!${box("Old shelf")}`);
    await app.run(`${box("Old shelf")}.click()`);
    await app.until(`${box("Old shelf")}?.checked === true && ${box("Spring books")}?.checked === true`);
    await done();
    assert.ok(await settle(() => (memoryOf(app.hub, project).interests?.projects ?? []).includes(old)), `Old shelf ticked: ${J(memoryOf(app.hub, project))} books=${books} old=${old}`);
    cmd(app.hub, "project.archive", { project: old });
    await openList();
    await app.until(`!${box("Old shelf")} && ${box("Spring books")}?.checked === true`);
    await app.run(`${box("Spring books")}.click()`);
    await done();
    assert.ok(
      await settle(() => {
        const i = memoryOf(app.hub, project).interests ?? {};
        return !(i.projects ?? []).includes(old) && !(i.projects ?? []).includes(books) && i.projectless === true;
      }),
      `archived and unticked: ${J(memoryOf(app.hub, project))} books=${books} old=${old}`,
    );

    step("All except selected: nothing ticked carried over, itself never among what is left out");
    await app.run(pickMode("All except selected"));
    assert.ok(
      await settle(() => {
        const i = memoryOf(app.hub, project).interests ?? {};
        return i.mode === "except" && (i.projects ?? []).length === 0 && !i.projectless;
      }),
      `All except selected: ${J(memoryOf(app.hub, project))} books=${books}`,
    );
    await app.until(`${listRow}?.querySelector('.pjr-n')?.textContent === 'Not interested in' && ${listRow}.querySelector('.pjv')?.textContent === 'None'`);
    await openList();
    await app.until(`!${box(name)} && ${box("Spring books")}?.checked === false`);
    await app.run(`document.querySelector('.u-sheet .u-sheet-x').click()`);
    await app.until(`!${sheet}`);

    step("All projects: the list goes");
    await app.run(pickMode("All projects"));
    assert.ok(await settle(() => (memoryOf(app.hub, project).interests?.mode ?? "all") === "all"), J(memoryOf(app.hub, project)));
    await app.until(`!${listRow}`);
    await app.until(`${modes}.value === 'all'`);

    step("on a phone, dark and light: nothing past the screen's edge");
    for (const mode of ["dark", "light"]) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      await reload(app, mode);
      await openPage();
      await app.until(`!!${modes}`, 20_000);
      await app.run(pickMode("Only selected"));
      await app.until(`!!${listRow}`);
      const over = (within) => `[...document.querySelectorAll('${within}, ${within} *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5).map((e) => e.className || e.tagName)`;
      assert.deepEqual(await app.run(over(".main .pjp section[aria-labelledby=pj-m]")), [], `${mode}: past the edge`);
      await openList();
      assert.deepEqual(await app.run(over(".u-sheet")), [], `${mode}: the sheet past the edge`);
      assert.deepEqual(await app.run(leaks(`document.querySelector('.main')`)), [], mode);
      await app.run(`document.querySelector('.u-sheet .u-sheet-x').click()`);
      await app.until(`!${sheet}`);
    }
  } finally {
    await app.close();
  }
});

test("one Assistant model: in the Assistant's header, the workspace's model until one is chosen", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    // A model the picker offers: one that is on, that Claude Code (signed in) names. An off one is never listed.
    const models = rows(app.hub, "model")
      .filter((m) => (m.state?.state ?? m.state) !== "off" && (m.names?.harnesses ?? []).some((n) => n.harness === "claude-code"))
      .map((m) => m.name);
    assert.ok(models.length > 0, "the demo has models");
    const pick = models[0];

    // The Assistant's model has one home now, the Assistant's header (R2; UNIFIED_SPEC 7.12 lists "Assistant model"
    // among the rows moved out of Settings): Settings has no Assistant tab to read it in, so both steps read it there.
    step("the Assistant's header: Runs on, the workspace's model chosen to start, never a Default label");
    await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "requests" } })`);
    const trigger = chipOf(".asx .amh .amm");
    await app.until(`!!${trigger}`, 20_000);
    const ws = workspace(app.hub);
    const shown = await app.run(chipName(trigger));
    if (ws.default_model?.model) assert.equal(shown, ws.default_model.model, "the workspace's model, auto-selected");
    assert.doesNotMatch(await app.run(`document.querySelector('.asx .amh .amm').innerText`), /\bdefault\b/i);

    step("a model chosen: the workspace keeps it, and the assistant thread runs on it");
    await openPicker(app, trigger);
    // No first row that picks none: the Assistant always runs on a model (no `clear`).
    assert.equal(await app.run(`!!document.querySelector('${MP} .u-mp-row[data-k=""]')`), false, "no Same as default");
    assert.equal((await allRows(app)).some(([n]) => /default/i.test(n)), false, "no Same as default");
    await pickRow(app, pick);
    assert.ok(await settle(() => workspace(app.hub).assistant_model?.model === pick), J(workspace(app.hub)));
    const home = workspace(app.hub).assistant_thread;
    if (home) assert.ok(await settle(() => rows(app.hub, "thread").find((t) => t.id === home)?.model === pick), "the live assistant thread moved");
    await app.until(`${chipName(trigger)} === ${J(pick)}`);
    await closePicker(app);

    step("the Assistant's header: the same picker, opened downwards");
    for (const [width, height, mobile] of [[1440, 900, false], [390, 844, true]]) {
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile });
      for (const mode of ["dark", "light"]) {
        await reload(app, mode);
        await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "requests" } })`);
        const head = chipOf(".asx .amh .amm");
        await app.until(`!!${head}`, 20_000);
        const g = await app.run(`(() => { const h = document.querySelector('.asx .amh').getBoundingClientRect(); const p = ${head}.getBoundingClientRect(); const t = document.querySelector('.asx .amh h1').getBoundingClientRect(); return { right: p.right, vw: innerWidth, top: p.top, hTop: h.top, hBottom: h.bottom, bottom: p.bottom, overlap: p.left < t.right }; })()`);
        assert.ok(g.right <= g.vw && g.top >= g.hTop - 1 && g.bottom <= g.hBottom + 1 && !g.overlap, `${width} ${mode}: ${J(g)}`);
        assert.deepEqual(await app.run(leaks(`document.querySelector('.asx .amh')`)), [], `${width} ${mode}`);
      }
    }
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false });
    await reload(app, "dark");
    await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "requests" } })`);
    const head = chipOf(".asx .amh .amm");
    await app.until(`!!${head}`, 20_000);
    await openPicker(app, head);
    // On the desktop a popover, not a modal (spec 5.4): the focus stays inside it, the page behind stays live (no inert walk).
    assert.equal(await app.run(`!!${head}.closest('[inert]')`), false, "the page behind the desktop picker is live");
    assert.ok(await app.run(`document.querySelector('${MP}').getBoundingClientRect().top >= ${head}.getBoundingClientRect().bottom - 1`), "opened downwards, under its chip");
    await pickRow(app, pick);
    assert.ok(await settle(() => workspace(app.hub).assistant_model?.model === pick));
    await app.until(`${chipName(head)} === ${J(pick)}`);
  } finally {
    await app.close();
  }
});

test("the New thread model picker hides what is off: no Off word, no off model even searched for, no harness on a switched-off provider", async (t) => {
  const app = await openApp({ signal: t.signal });
  const shots = process.env.PILL_PICKER_SHOTS || null;
  try {
    // The demo keeps one model off (Opus 5.5: no account serves it) and one provider switched off (OpenRouter, which
    // Codex runs on).
    const state = (m) => m?.state?.state ?? m?.state;
    assert.equal(state(rows(app.hub, "model").find((m) => m.name === "Opus 5.5")), "off", "the demo's off model");
    assert.equal(rows(app.hub, "account").find((a) => a.name === "OpenRouter")?.state, "off", "the demo's switched-off provider");
    // One harness's rows show at a time: a search looks across every harness (spec 5.4), so "the list" is read view by
    // view (`allRows`), and a search reads the rows it shows.
    const names = `[...document.querySelectorAll('${MP} .u-mp-row .u-mp-n')].map((n) => n.textContent)`;
    const open = async () => {
      await app.run(`__pill.go({ project: null, screen: { kind: "new" } })`);
      await openPicker(app, chipOf(".comp"), 20_000);
    };
    // Opens the picker until its strip offers Codex (or no longer does), closing it after each look.
    const offering = async (want) => {
      const end = Date.now() + 15_000;
      for (;;) {
        await openPicker(app, chipOf(".comp"));
        const has = await app.run(`!!document.querySelector('${MP} .u-mp-view[aria-label=ChatGPT]')`);
        await closePicker(app);
        if (has === want) return;
        if (Date.now() > end) throw new Error(`ChatGPT ${want ? "never offered" : "still offered"}`);
        await new Promise((r) => setTimeout(r, 300));
      }
    };

    step("the list: models that run, never one off, never Codex's (its provider is off), never an Off word");
    await open();
    const every = await allRows(app);
    const shown = every.map(([n]) => n);
    assert.ok(shown.includes("Sonnet 5.5"), J(every));
    assert.ok(!shown.includes("Opus 5.5"), J(every));
    assert.ok(!shown.some((n) => n.startsWith("GPT")), J(every));
    assert.ok(!every.some(([, h]) => h === "ChatGPT"), `no ChatGPT row: ${J(every)}`);
    assert.equal(await app.run(`!!document.querySelector('${MP} .u-mp-view[aria-label=ChatGPT]')`), false, "no ChatGPT in the strip");
    assert.doesNotMatch(await app.run(`document.querySelector('${MP}').innerText`), /\bOff\b/);

    step("searching for the off model finds nothing; searching for one that runs finds it");
    await search(app, "Opus");
    await app.until(`${emptyWords} === 'No model called Opus'`, 10_000);
    assert.equal(await app.run(`document.querySelectorAll('${MP} .u-mp-row').length`), 0, "no row, only the empty state");
    await search(app, "Sonnet");
    await app.until(`(${names}).join() === 'Sonnet 5.5'`, 10_000);

    step("OpenRouter on: Codex runs on it, so its models are offered once the picker opens again; Opus 5.5 stays hidden");
    // The catalogue is the one the picker opened on (a row never moves under the pointer): opened again, it is new.
    await closePicker(app);
    await app.run(`__pill.the().send('account.turn_on', { account: 'OpenRouter' }).answer.then(() => true)`);
    await offering(true);
    await openPicker(app, chipOf(".comp"));
    await search(app, "GPT-6 Sol");
    await app.until(`(${names}).includes('GPT-6 Sol')`, 15_000).catch(async (e) => {
      throw new Error(`${e.message}: ${J(await app.run(names))}`);
    });
    await search(app, "Opus");
    await app.until(`${emptyWords} === 'No model called Opus'`, 10_000);
    await closePicker(app);
    await app.run(`__pill.the().send('account.turn_off', { account: 'OpenRouter' }).answer.then(() => true)`);
    await offering(false);

    if (shots) {
      step(`pictures of the picker at 390, dark and light, in ${shots}`);
      mkdirSync(shots, { recursive: true });
      await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
      for (const mode of ["dark", "light"]) {
        await reload(app, mode);
        await open();
        await new Promise((r) => setTimeout(r, 400));
        await app.shot(resolve(shots, `picker-390-${mode}.png`));
        await search(app, "Opus");
        await app.until(`!!(${emptyWords})`, 10_000);
        await app.shot(resolve(shots, `picker-390-${mode}-search-off.png`));
      }
    }
  } finally {
    await app.close();
  }
});
