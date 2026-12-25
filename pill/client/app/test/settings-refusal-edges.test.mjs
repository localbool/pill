// Where Settings' refusals stand and how long they last, in the real app on the demo's hub:
//   Auto-settle's sheet: its title, Amount, Unit, its refusal and Save on the same edges at every size, the rows on no
//   surface of their own on the phone.
//   A refusal under a section's buttons (Add plugin; Fit to this machine on a machine's Isolated VM): 8 under them. Fit
//   to this machine answers a fault said over it: 8 under that too on the desktop and the tablet. A machine's Storage,
//   whose last cleanup failed, keeps the room its own sheet gives it over Run cleanup and Refresh.
//   Transcription: a refused Turn off said under Turn off on both tabs, cleared by what is pressed next; it and the Cloud
//   form's own refusal clear each other.
//   A voice model's page: a refused Cancel goes with its Runner row, a refused Remove with Remove, a refused Use with Use,
//   none back with them; and what says the model is in use is one status line, on the page before it has words.
// The states the demo does not hold are stand-ins (settings-refusal-world.mjs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { rows } from "./deliverables-seed.mjs";
import { IN_USE, INSTALLED, RUNNER_COMING, failedCleanup, overcommitted, pluginWorld, voiceWorld } from "./settings-refusal-world.mjs";

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const DIALOG = "[role=alertdialog]";
const SIZES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];

let loads = 0;
/** `hash` in a load of its own, at `size`: no stand-in of the last state is left. */
async function open(app, size, hash, ready) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 0, mobile: size.width <= 600 });
  await app.send("Emulation.setTouchEmulationEnabled", size.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?load=${++loads}${hash}` });
  await app.until(`new URLSearchParams(location.search).get('load') === '${loads}' && typeof __pill !== 'undefined' && !!__pill.the().status?.device && ${ready}`, 30_000);
  await wait(400);
}
const VOICE = ["#/settings/voice/transcription", `!!document.querySelector('.us-page ul[aria-label=Models] > li')`];

async function press(app, words, root = ".us-page") {
  const find = `[...document.querySelectorAll(${J(`${root} button`)})].find((b) => b.getClientRects().length && !b.disabled && b.textContent.trim() === ${J(words)})`;
  await app.until(`!!${find}`, 8_000);
  await app.run(`(${find}.click(), true)`);
}
/** The refusals drawn on the page, each with what it stands under and its room below that. */
const whys = (app) =>
  app.run(`[...document.querySelectorAll('.us-page .why')].filter((e) => e.getClientRects().length && e.textContent.trim()).map((w) => {
    const up = w.previousElementSibling;
    const ink = document.createElement('i'); ink.style.color = 'var(--u-fault)'; w.parentElement.append(ink); const fault = getComputedStyle(ink).color; ink.remove();
    return { words: w.textContent.trim(), role: w.getAttribute('role'), over: up?.textContent.trim() ?? '', gap: Math.round((w.getBoundingClientRect().top - (up?.getBoundingClientRect().bottom ?? NaN)) * 10) / 10, fault: getComputedStyle(w).color === fault };
  })`);
const until = async (app, n) => {
  await app.until(`[...document.querySelectorAll('.us-page .why')].filter((e) => e.getClientRects().length && e.textContent.trim()).length === ${n}`, 8_000);
  await wait(150);
  return whys(app);
};
const change = (app, next) => app.run(`window.__voice.set(${J(next)})`);

test("Auto-settle's sheet: the title, Amount, Unit, the refusal and Save stand on the same edges at every size", { timeout: 240_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    for (const size of SIZES) {
      await open(app, size, "#/settings/general", `[...document.querySelectorAll('.us-page select')].some((s) => [...s.options].some((o) => o.value === 'custom'))`);
      const set = (root, sel, value) =>
        app.run(`(() => { const s = [...document.querySelectorAll(${J(`${root} ${sel}`)})].find((e) => e.tagName !== 'SELECT' || [...e.options].some((o) => o.value === ${J(value)})); s.value = ${J(value)}; for (const e of ['input', 'change']) s.dispatchEvent(new Event(e, { bubbles: true })); return true; })()`);
      await set(".us-page", "select", "custom");
      await app.until(`!!document.querySelector('.us-sheet .us-step-n')`, 8_000);
      await set(".us-sheet", "select", "days");
      await set(".us-sheet", ".us-step-n", "999");
      await press(app, "Save", ".us-sheet");
      await app.until(`!!document.querySelector('.us-sheet .why')?.textContent.trim()`, 8_000);
      await wait(500);
      const at = await app.run(`(() => {
        const sheet = document.querySelector('.us-sheet');
        const r1 = (n) => Math.round(n * 10) / 10;
        const words = (e) => { const g = document.createRange(); g.selectNodeContents(e); return r1(g.getBoundingClientRect().left); };
        const list = sheet.querySelector('.us-rows');
        const ends = [...list.querySelectorAll('.us-row')].map((r) => r1(r.getBoundingClientRect().right));
        const save = [...sheet.querySelectorAll('.u-sheet-f button')].find((b) => b.textContent.trim() === 'Save').getBoundingClientRect();
        const c = getComputedStyle(list);
        return {
          starts: { title: words(sheet.querySelector('h2')), ...Object.fromEntries([...list.querySelectorAll('.us-row-n')].map((n) => [n.textContent.trim(), words(n)])), refusal: words(sheet.querySelector('.why')) },
          ends, save: { left: r1(save.left), right: r1(save.right) },
          list: { ground: c.backgroundColor, radius: c.borderTopLeftRadius, border: c.borderTopWidth },
          refusal: sheet.querySelector('.why').textContent.trim(),
        };
      })()`);
      const say = `${size.name}: ${J(at)}`;
      assert.equal(at.refusal, "From 1 minute to 365 days", say);
      assert.deepEqual(Object.keys(at.starts), ["title", "Amount", "Unit", "refusal"], say);
      const starts = Object.values(at.starts);
      assert.ok(Math.max(...starts) - Math.min(...starts) <= 1, `one start edge, ${say}`);
      // Save fills the phone's sheet, and ends where the rows do at every size.
      assert.ok(at.ends.every((e) => Math.abs(e - at.save.right) <= 1), `one end edge, ${say}`);
      if (size.name === "phone") assert.ok(Math.abs(at.save.left - starts[0]) <= 1, `Save on the same start edge, ${say}`);
      assert.deepEqual(at.list, { ground: "rgba(0, 0, 0, 0)", radius: "0px", border: "0px" }, `no surface of the rows' own, ${say}`);
    }
  } finally {
    await app.close();
  }
});

test("a refusal under a section's buttons stands 8 under them, in the fault colour, at every size", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const node = rows(app.hub, "node").find((n) => n.microvm?.available === true && n.vm?.enabled !== false)?.id;
    assert.ok(node, "a machine that runs Isolated VMs");
    for (const size of SIZES) {
      await open(app, size, "#/settings/models", `!!document.querySelector('.us-page .u-set-col')`);
      await pluginWorld(app);
      await press(app, "Add plugin", ".us-page .um-int-add-out");
      const [plugin, ...more] = await until(app, 1);
      assert.equal(more.length, 0);
      assert.equal(plugin.over, "Add plugin", J(plugin));

      await open(app, size, "#/settings/models", `!!document.querySelector('.us-page .u-set-col')`);
      await overcommitted(app, node);
      await press(app, "Fit to this machine");
      const [fit] = await until(app, 1);
      assert.equal(fit.over, "Fit to this machine", J(fit));
      // From the fault said over the button (its words' box, less any room it keeps under them) to the button's row.
      const above = await app.run(`(() => { const p = document.querySelector('.us-page [data-vm] > .us-none.fault'); const a = p.nextElementSibling; return { next: a.className, room: Math.round((a.getBoundingClientRect().top - p.getBoundingClientRect().bottom + parseFloat(getComputedStyle(p).paddingBottom)) * 10) / 10 }; })()`);
      assert.equal(above.next, "us-acts");
      if (size.name === "phone") assert.ok(above.room > 8, `phone: the sentence keeps its own room over the button: ${above.room}`);
      else assert.ok(Math.abs(above.room - 8) <= 0.5, `${size.name}: ${above.room} over Fit to this machine, not 8`);

      for (const w of [plugin, fit]) {
        assert.equal(w.role, "alert", J(w));
        assert.ok(Math.abs(w.gap - 8) <= 0.5, `${size.name}: ${w.gap} under ${w.over}, not 8`);
        assert.ok(w.fault, `${size.name}: the refusal under ${w.over} in the fault colour`);
      }
    }
  } finally {
    await app.close();
  }
});

test("a machine's Storage keeps its own room under a failed cleanup, and a refused Reset defaults stands 8 under it", { timeout: 240_000 }, async (t) => {
  const env = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "disk_retention_ui" });
  let app;
  try {
    app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
    const node = rows(app.hub, "node").find((n) => n.microvm?.available === true && n.vm?.enabled !== false)?.id;
    assert.ok(node, "a machine");
    for (const size of SIZES) {
      await open(app, size, "#/settings/models", `!!document.querySelector('.us-page .u-set-col')`);
      await failedCleanup(app, node);
      const at = await app.run(`(() => { const p = document.querySelector('.us-page .nsto > .us-none.fault'), a = p.nextElementSibling; return { under: getComputedStyle(p).paddingBottom, over: getComputedStyle(a).marginTop, room: Math.round((a.getBoundingClientRect().top - p.getBoundingClientRect().bottom) * 10) / 10 }; })()`);
      // Its 12 under the words (node-storage.css) and the 2 every section's sentence has over its buttons (settings2.css).
      assert.deepEqual(at, { under: "12px", over: "2px", room: 2 }, size.name);
      await press(app, "Reset defaults", ".us-page .nsto");
      const [reset, ...more] = await until(app, 1);
      assert.equal(more.length, 0);
      assert.equal(reset.over, "Reset defaults", J(reset));
      assert.ok(Math.abs(reset.gap - 8) <= 0.5 && reset.fault, `${size.name}: ${J(reset)}`);
    }
  } finally {
    if (env === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = env;
    await app?.close();
  }
});

test("Transcription: a refused Turn off is said under Turn off on both tabs, and what is pressed next clears it", { timeout: 240_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    for (const size of [SIZES[0], SIZES[2]]) {
      await open(app, size, ...VOICE);
      await voiceWorld(app, { inUse: true, page: "transcription" });
      await press(app, "Cloud");
      await app.until(`!!document.querySelector('.us-page form[aria-label="Cloud transcription"]')`, 8_000);
      await press(app, "Turn off");
      let said = await until(app, 1);
      assert.equal(said[0].words, "Not changed", J(said));
      assert.equal(said[0].over, "Turn off", `${size.name}: under what was pressed: ${J(said)}`);
      assert.equal(said[0].role, "alert");
      assert.ok(Math.abs(said[0].gap - 8) <= 0.5 && said[0].fault, `${size.name}: ${J(said)}`);
      // The same on the other tab: Turn off is one button, under both.
      await press(app, "On this hub");
      await app.until(`!!document.querySelector('.us-page ul[aria-label=Models]')`, 8_000);
      said = await whys(app);
      assert.deepEqual(said.map((w) => [w.words, w.over]), [["Not changed", "Turn off"]], size.name);
      // A model's own button next: its refusal alone.
      const get = await app.run(`[...document.querySelectorAll('.us-page ul[aria-label=Models] > li button.u-btn')].find((b) => /^(Download|Install and use)$/.test(b.textContent.trim()))?.textContent.trim() ?? null`);
      assert.ok(get, "a model the hub lacks");
      await press(app, get, ".us-page ul[aria-label=Models]");
      await app.until(`window.__voice.sent === 2`, 8_000);
      said = await until(app, 1);
      assert.notEqual(said[0].over, "Turn off", `one refusal, the model's: ${J(said)}`);
      // And Turn off clears that one.
      await press(app, "Turn off");
      await app.until(`window.__voice.sent === 3`, 8_000);
      said = await until(app, 1);
      assert.equal(said[0].over, "Turn off", J(said));
    }
  } finally {
    await app.close();
  }
});

test("Transcription's Cloud tab: a refused save and a refused Turn off clear each other, and a save's goes with the tab", { timeout: 240_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const form = `document.querySelector('.us-page form[aria-label="Cloud transcription"]')`;
    const fill = () => app.run(`(() => { for (const i of ${form}.querySelectorAll('input')) if (!i.value) { i.value = 'example-1'; i.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
    let sent = 0;
    /** Presses `words`, and what the page says once that is refused. */
    const refused = async (words) => {
      await press(app, words);
      sent++;
      await app.until(`window.__voice.sent === ${sent}`, 8_000);
      return (await until(app, 1)).map((w) => w.words);
    };
    for (const size of [SIZES[0], SIZES[2]]) {
      sent = 0;
      await open(app, size, ...VOICE);
      await voiceWorld(app, { inUse: true, page: "transcription" });
      await press(app, "Cloud");
      await app.until(`!!${form}`, 8_000);
      await fill();
      assert.deepEqual(await refused("Turn off"), ["Not changed"], size.name);
      assert.deepEqual(await refused("Use this provider"), ["Not saved"], `${size.name}: a save clears Turn off's`);
      assert.deepEqual(await refused("Turn off"), ["Not changed"], `${size.name}: Turn off clears a save's`);
      assert.deepEqual(await refused("Use this provider"), ["Not saved"], `${size.name}: and is cleared again`);
      await press(app, "On this hub");
      await app.until(`!${form}`, 8_000);
      await press(app, "Cloud");
      await app.until(`!!${form}`, 8_000);
      await wait(200);
      assert.deepEqual(await whys(app), [], `${size.name}: a save's refusal goes with its tab`);
    }
  } finally {
    await app.close();
  }
});

test("a voice model's page: a refused Use goes with Use, and does not come back with it", { timeout: 240_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const use = `[...document.querySelectorAll('.us-page .u-set-foot button')].some((b) => b.textContent.trim() === 'Use')`;
    // Put in use elsewhere after the refusal, then as Use is sent, its refusal landing after.
    for (const taken of [null, { inUse: true }]) {
      await open(app, SIZES[0], ...VOICE);
      await voiceWorld(app, { inUse: false, taken });
      await press(app, "Use");
      if (!taken) {
        const [said] = await until(app, 1);
        assert.deepEqual([said.words, said.over], ["Not changed", "Use"]);
        await change(app, { inUse: true });
      }
      await app.until(`!${use}`, 8_000);
      await wait(600);
      assert.deepEqual(await whys(app), [], "nothing left once the model is in use");
      await change(app, { inUse: false });
      await app.until(use, 8_000);
      await wait(200);
      assert.deepEqual(await whys(app), [], "nor back with Use");
    }
  } finally {
    await app.close();
  }
});

test("a voice model's page: a refused Cancel goes with its Runner row, and does not come back with it", { timeout: 240_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const runnerRow = `[...document.querySelectorAll('.us-page .u-set-col .u-row-n')].some((n) => n.textContent.trim() === 'Runner')`;
    await open(app, SIZES[0], ...VOICE);
    await voiceWorld(app, { model: RUNNER_COMING, inUse: false });
    await press(app, "Cancel");
    const [said] = await until(app, 1);
    assert.equal(said.words, "Not changed");
    assert.match(said.over, /Runner/, "under the row it answers");
    // The download ends: the row goes, and what it was refused with.
    await change(app, { model: INSTALLED });
    await app.until(`!${runnerRow}`, 8_000);
    assert.deepEqual(await whys(app), [], "nothing left under Details");
    // Another runner on its way later: a row that was refused nothing.
    await change(app, { model: RUNNER_COMING });
    await app.until(runnerRow, 8_000);
    await wait(200);
    assert.deepEqual(await whys(app), [], "no old refusal back with the row");

    // The refusal landing after the row has gone.
    await open(app, SIZES[0], ...VOICE);
    await voiceWorld(app, { model: RUNNER_COMING, inUse: false, taken: { model: INSTALLED } });
    await press(app, "Cancel");
    await app.until(`!${runnerRow}`, 8_000);
    await wait(600);
    assert.deepEqual(await whys(app), [], "a late refusal is not said under Details");
    await change(app, { model: RUNNER_COMING });
    await app.until(runnerRow, 8_000);
    await wait(200);
    assert.deepEqual(await whys(app), [], "nor once the row is back");
  } finally {
    await app.close();
  }
});

test("a voice model put in use elsewhere: said by one status line that was there all along, and its Remove refusal is gone for good", { timeout: 240_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const WORDS = "In use. To remove it, choose another model first.";
    const status = `[...document.querySelectorAll('.us-page .u-set-col > [role=status]')]`;
    const line = () => app.run(`${status}.map((e) => { const b = e.getBoundingClientRect(); return { words: e.textContent.trim(), drawn: b.width > 1 && b.height > 1, first: e.dataset.first ?? '', live: getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[aria-hidden=true]') }; })`);
    await open(app, SIZES[2], ...VOICE);
    await voiceWorld(app, { inUse: false, taken: { inUse: true }, reason: IN_USE });
    // The line is there, empty and not drawn, before there is anything to say.
    await app.run(`(${status}[0].dataset.first = 'yes', true)`);
    assert.deepEqual(await line(), [{ words: "", drawn: false, first: "yes", live: true }]);

    const remove = `[...document.querySelectorAll('.us-page .u-set-danger button')].find((b) => /^Remove /.test(b.textContent.trim()))`;
    await app.run(`(${remove}.click(), true)`);
    await press(app, "Remove", DIALOG);
    await app.until(`${status}[0]?.textContent.trim() === ${J(WORDS)} && !document.querySelector(${J(DIALOG)})`, 8_000);
    await wait(400);
    // The same element, now drawn, saying it once; nothing in red, and no Remove.
    assert.deepEqual(await line(), [{ words: WORDS, drawn: true, first: "yes", live: true }]);
    assert.equal(await app.run(`(document.querySelector('.us-page').innerText.match(/choose another model/gi) ?? []).length`), 1);
    assert.deepEqual(await whys(app), []);
    assert.equal(await app.run(`!!${remove}`), false);

    // Another model chosen on another device: Remove is back, and nothing says to choose another first.
    await change(app, { inUse: false });
    await app.until(`!!${remove}`, 8_000);
    await wait(300);
    assert.deepEqual(await whys(app), [], "the old refusal is not back with Remove");
    assert.deepEqual(await line(), [{ words: "", drawn: false, first: "yes", live: true }]);
  } finally {
    await app.close();
  }
});
