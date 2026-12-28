// The model picker opens with the chosen row in sight (#51885): the list used to open at its top at every size, so in a
// long list, and most of all in a short window (two rows), the chosen model stood out of sight below.
//
// On a desktop (mouse), a laptop's short window, an iPad upright and on its side with the keys up, and a phone's sheet,
// in Dark and Light, against a real hub with a long list under one harness:
//  - a model far down the list: its row whole inside the list as the picker opens, and takes a press; it would not have
//    shown at the list's top; only the list scrolled, never the panel (the search stays in sight) nor the page;
//  - the first row that shows is whole too, so close to the list's end (#54634);
//  - the first model: the list opens at its top.
// Then, on the desktop: the placement's room changing under an untouched picker keeps the row in sight; once a person
// has scrolled it, a new room never moves the list; another harness in the strip starts at its top; Down from the empty
// search goes to the chosen row, from a search to its first match; and the dock's harness switch, pressed or by its
// arrows, brings the chosen row into sight in the other harness's list, but leaves a search's results where they are.
//
// PICKER_SHOTS=<dir> also writes pictures (PNG, 2x), the model chip in its own row, never moved.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openApp } from "./browser.mjs";
import { stageModels } from "./speed-seed.mjs";

const SHOTS = process.env.PICKER_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const J = JSON.stringify;
const PICKER = `[...document.querySelectorAll('.u-mp')].find((e) => e.getClientRects().length)`;
const CHIP = `document.querySelector('[data-mp-probe]')`;
const VIEW = "Antigravity";
const GEMINI = ["Gemini 3.8 Pro", "Gemini 3.8 Helium", "Gemini 3.8 Helium Lite", "Gemini 3.5 Pro", "Gemini 3.5 Flash", "Gemini 3.5 Flash Lite", "Gemini 3 Pro Preview", "Gemini 3 Flash", "Gemini 3 Flash Lite", "Gemini 2.5 Pro", "Gemini 2.5 Flash", "Gemini 2.5 Flash Lite", "Gemini 2.5 Flash Image", "Gemini Neon 4"];
const SURFACES = [
  { name: "desktop-1440x900", width: 1440, height: 900 },
  { name: "desktop-short-1280x380", width: 1280, height: 380 },
  { name: "ipad-portrait-834x1194", width: 834, height: 1194, coarse: true },
  { name: "ipad-landscape-keys-1376x460", width: 1376, height: 460, coarse: true, screen: [1376, 1032] },
  { name: "phone-390x844", width: 390, height: 844, coarse: true, phone: true },
];
const THEMES = [
  ["ink", "dark"],
  ["paper", "light"],
];

const settle = (app) => app.until(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 450))))`, 5_000);

async function pointer(app, coarse) {
  if (coarse) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  const [h, p] = coarse ? ["none", "coarse"] : ["hover", "fine"];
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: h }, { name: "pointer", value: p }, { name: "any-hover", value: h }, { name: "any-pointer", value: p }] });
}

/** The demo's Antigravity sign-in serves fourteen models (as Settings → Models adds one), each with its efforts. */
const seed = (app) =>
  app.run(`(async () => {
    const p = __pill.the();
    let ok = 0;
    for (const model of ${J(GEMINI)}) {
      const id = model.toLowerCase().replaceAll(' ', '-');
      try { const m = p.send('model.add', { name: model, names: { harnesses: [{ harness: 'antigravity', name: id }] }, efforts: ['Low', 'Medium', 'High'] }); await (m.answer ?? m); } catch {}
      try { const a = p.send('account.set_model', { account: 'Antigravity Ultra', model, id, enabled: true }); const r = await (a.answer ?? a); if (!(r && r.ok === false)) ok++; } catch {}
    }
    return ok;
  })()`);

/**
 * The app in a theme on Voice's page, Cleanup's model chip marked, and (not on a phone, nor for a picture: `still`)
 * brought to `chipY`, or the window's middle.
 */
async function load(app, s, mode, still = false) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .main, .u-dock') && __pill.the().status.caughtUp && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "voice" } })`);
  const cleanup = `[...document.querySelectorAll('.us-page .u-set-voice section')].find((s) => s.querySelector('h2')?.textContent === 'Cleanup')`;
  await app.until(`!!(${cleanup})?.querySelector('.u-mp-chip')`, 20_000);
  await app.run(`(() => { (${cleanup}).querySelector('.u-mp-chip').setAttribute('data-mp-probe', ''); return true; })()`);
  if (!s.phone && !still) await app.run(`(() => { const c = ${CHIP}, r = c.getBoundingClientRect(); c.style.position = 'relative'; c.style.top = (${s.chipY ?? "innerHeight / 2"} - (r.top + r.height / 2)) + 'px'; return true; })()`);
}

async function open(app) {
  await app.run(`${CHIP}.click()`);
  await app.until(`!!(${PICKER})?.querySelector('.u-mp-row')`, 10_000);
  await settle(app);
}
async function close(app) {
  if (!(await app.run(`!!(${PICKER})`))) return;
  for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await app.until(`!(${PICKER})`, 5_000);
  await settle(app);
}
const view = (app, name) => app.run(`(() => { [...(${PICKER}).querySelectorAll('.u-mp-view')].find((b) => b.getAttribute('aria-label') === ${J(name)}).click(); return true; })()`);

/** Chooses the harness's row at `i` (from its end when negative), and shuts the picker: the model's name. */
async function choose(app, i) {
  await open(app);
  await view(app, VIEW);
  await settle(app);
  const name = await app.run(`(() => { const r = [...(${PICKER}).querySelectorAll('.u-mp-row')].at(${i}); const n = r.querySelector('.u-mp-n').textContent; r.querySelector('.u-mp-pick').click(); return n; })()`);
  await app.until(`${CHIP}.querySelector('.u-mp-chip-n').textContent === ${J(name)}`, 10_000);
  await settle(app);
  await close(app);
  return name;
}

/**
 * Everything behind the picker that is scrolled, and by how much. Not the phone sheet's own host, which holds the picker
 * and never its chip: it scrolls to bring the sheet up from the foot.
 */
const PAGE = `[document.scrollingElement, ...document.querySelectorAll('body *')].filter((e) => e && e.scrollTop > 0 && !e.closest('.u-mp') && !(e.querySelector('.u-mp') && !e.contains(${CHIP}))).map((e) => e.scrollTop)`;
const measure = (app) =>
  app.run(`(() => {
    const m = ${PICKER}, list = m.querySelector('.u-mp-list'), rows = [...m.querySelectorAll('.u-mp-row')];
    const i = rows.findIndex((r) => r.querySelector('.u-mp-pick').getAttribute('aria-current') === 'true');
    const row = rows[i], l = list.getBoundingClientRect(), r = row?.getBoundingClientRect();
    const top = rows.map((x) => x.getBoundingClientRect()).find((b) => b.bottom > l.top + 0.5);
    const hit = r && document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    return { n: rows.length, i, name: row?.querySelector('.u-mp-n').textContent ?? null, row: r && [r.top, r.bottom], list: [l.top, l.bottom], room: list.clientHeight, scroll: list.scrollTop,
      end: list.scrollHeight - list.clientHeight, whole: !!r && r.top >= l.top - 0.5 && r.bottom <= l.bottom + 0.5, pressed: !!hit && row.contains(hit), firstWhole: !!top && top.top >= l.top - 0.5, at: row ? row.offsetTop - rows[0].offsetTop : null, h: row?.offsetHeight ?? null,
      atTop: !!r && r.bottom + list.scrollTop <= l.bottom + 0.5, panel: m.querySelector('.u-mp-in').scrollTop, page: ${PAGE} };
  })()`);

function inSight(label, g, name) {
  assert.equal(g.name, name, `${label}: the chosen row: ${J(g)}`);
  assert.ok(g.whole, `${label}: the chosen row whole inside the list: ${J(g)}`);
  assert.ok(g.pressed, `${label}: the chosen row takes a press where it shows: ${J(g)}`);
  assert.equal(g.panel, 0, `${label}: the panel stays at its top, the search in sight: ${J(g)}`);
}

async function start(t, s) {
  const app = await openApp({ width: s.width, height: s.height, signal: t.signal });
  if (s.screen) await app.send("Emulation.setDeviceMetricsOverride", { width: s.width, height: s.height, deviceScaleFactor: 0, mobile: false, screenWidth: s.screen[0], screenHeight: s.screen[1] });
  await pointer(app, !!s.coarse);
  await load(app, s, "ink");
  assert.equal(await seed(app), GEMINI.length, "the long list is served");
  // Loaded again with every model in: a list still filling opens at another height, its rows in another order.
  await load(app, s, "ink");
  return app;
}

for (const s of SURFACES) {
  test(`${s.name}: the picker opens with the chosen model in sight`, async (t) => {
    const app = await start(t, s);
    try {
      for (const [mode, theme] of THEMES) {
        const label = `${s.name} ${theme}`;
        await load(app, s, mode);
        // Chosen after each load: with Cleanup off, as the demo has it, a pick is the page's own until it is turned on.
        const deep = await choose(app, -2);
        const page = await app.run(PAGE);
        await open(app);
        const g = await measure(app);
        console.log(`${label}: ${J(g)}`);
        assert.equal(await app.run(`!!document.querySelector('.u-mp-sheet')`), !!s.phone, `${label}: a sheet on the phone alone`);
        assert.equal(g.atTop, false, `${label}: at the list's top the row would be out of sight: ${J(g)}`);
        inSight(label, g, deep);
        assert.ok(g.firstWhole, `${label}: the first row that shows is whole, not cut under the strip: ${J(g)}`);
        assert.deepEqual(g.page, page, `${label}: the page behind never scrolls: ${J(g)}`);
        await close(app);
      }
      const first = await choose(app, 0);
      await open(app);
      const g = await measure(app);
      inSight(`${s.name}, the first model`, g, first);
      assert.equal(g.scroll, 0, `${s.name}: the first model leaves the list at its top: ${J(g)}`);
    } finally {
      await app.close();
    }
  });
}

test("a new room keeps the chosen row in sight until a person scrolls; then the list is theirs; another harness starts at its top", async (t) => {
  // The chip near the top, so the picker always opens under it and a shorter window always means a shorter list.
  const s = { width: 1280, height: 640, chipY: 150 };
  const app = await start(t, s);
  const size = async (height) => {
    await app.send("Emulation.setDeviceMetricsOverride", { width: s.width, height, deviceScaleFactor: 0, mobile: false });
    await settle(app);
  };
  try {
    // A row about the middle, so the list can scroll either way from it.
    const name = await choose(app, 8);
    await open(app);
    const a = await measure(app);
    inSight("at 640", a, name);
    assert.equal(a.atTop, false, `a row the list's top would not show: ${J(a)}`);
    await size(540);
    const b = await measure(app);
    assert.notEqual(b.room, a.room, `the list's room changed: ${J({ a, b })}`);
    inSight("at 540, untouched", b, name);

    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 640, y: (b.list[0] + b.list[1]) / 2 });
    const x = await app.run(`(() => { const r = (${PICKER}).querySelector('.u-mp-list').getBoundingClientRect(); return (r.left + r.right) / 2; })()`);
    await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y: (b.list[0] + b.list[1]) / 2, deltaX: 0, deltaY: -1000 });
    await settle(app);
    const c = await measure(app);
    assert.equal(c.scroll, 0, `a wheel took the list to its top: ${J(c)}`);
    await size(600);
    const d = await measure(app);
    assert.notEqual(d.room, c.room, `the list's room changed again: ${J({ c, d })}`);
    assert.equal(d.scroll, 0, `a person's scroll is left where it is: ${J(d)}`);
    await close(app);

    await open(app);
    inSight("opened again", await measure(app), name);
    const other = await app.run(`[...(${PICKER}).querySelectorAll('.u-mp-view')].map((v) => v.getAttribute('aria-label')).find((n) => n !== 'Favourites' && n !== ${J(VIEW)})`);
    await view(app, other);
    await settle(app);
    assert.equal(await app.run(`(${PICKER}).querySelector('.u-mp-list').scrollTop`), 0, `${other}'s rows start at their top`);
  } finally {
    await app.close();
  }
});

async function press(app, key, code) {
  for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code });
}
const focusedRow = `(document.activeElement?.closest('.u-mp-row')?.querySelector('.u-mp-n')?.textContent ?? null)`;

test("Down from the empty search goes to the chosen row, the list where it opened; from a search, to its first match", async (t) => {
  const s = { width: 1280, height: 640, chipY: 150 };
  const app = await start(t, s);
  try {
    const name = await choose(app, 8);
    await open(app);
    const a = await measure(app);
    assert.ok(a.scroll > 0, `the list opened on the chosen row, past its top: ${J(a)}`);
    await press(app, "ArrowDown", 40);
    await app.until(`${focusedRow} === ${J(name)}`, 5_000);
    const b = await measure(app);
    assert.equal(b.scroll, a.scroll, `the list stays where it was: ${J({ a, b })}`);
    await press(app, "ArrowDown", 40);
    await app.until(`${focusedRow} !== null && ${focusedRow} !== ${J(name)}`, 5_000);

    await app.run(`(() => { const q = (${PICKER}).querySelector('.u-mp-q'); q.focus(); q.value = 'gemini'; q.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await settle(app);
    const first = await app.run(`(${PICKER}).querySelector('.u-mp-row .u-mp-n').textContent`);
    assert.notEqual(first, name, "the first match is another model");
    await press(app, "ArrowDown", 40);
    await app.until(`${focusedRow} !== null`, 5_000);
    assert.equal(await app.run(focusedRow), first, "from a search: its first match");
  } finally {
    await app.close();
  }
});

// Codex lists the GPT models alone; OpenCode the Claude ones too, so one model stands far apart in the two lists.
const pad = (i) => String(i).padStart(2, "0");
const LAB = [
  ...Array.from({ length: 14 }, (_, i) => ({ id: `gpt-7-lab-${pad(i + 1)}`, speeds: [], efforts: ["low", "high"], wires: ["openai_responses", "openai_chat"], recommended_harnesses: ["codex", "opencode"] })),
  ...Array.from({ length: 14 }, (_, i) => ({ id: `claude-lab-${pad(i + 1)}`, speeds: [], efforts: ["low", "high"], wires: ["anthropic", "openai_chat"], recommended_harnesses: ["opencode"] })),
];

test("the dock's harness switch, pressed or by its arrows, brings the chosen row into sight in the other list; a search's results stay where they are", async (t) => {
  const app = await openApp({ width: 1280, height: 560, signal: t.signal });
  let router = null;
  try {
    ({ router } = await stageModels(app.hub, LAB));
    await pointer(app, false);
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/` });
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
    await app.run(`__pill.go({ project: null, screen: { kind: "new" } })`);
    await app.until(`!!document.querySelector('.comp .u-mp-chip')`, 20_000);
    await app.run(`(() => { document.querySelector('.comp .u-mp-chip').setAttribute('data-mp-probe', ''); return true; })()`);
    const radio = (h) => `(${PICKER}).querySelector('.u-mp-hs [aria-label=${J(h)}]')`;
    const on = async (h) => {
      await app.until(`${radio(h)}?.getAttribute('aria-checked') === 'true'`, 5_000);
      await settle(app);
    };
    const listed = `(${PICKER}).querySelector('.u-mp-view[aria-checked=true]').getAttribute('aria-label')`;
    const search = (text) => app.run(`(() => { const q = (${PICKER}).querySelector('.u-mp-q'); q.value = ${J(text)}; q.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    /** The row was out of sight at the scroll the other list had, so staying put would not have passed. */
    const moved = (label, was, g) => assert.ok(g.at < was.scroll || g.at + g.h > was.scroll + g.room, `${label}: out of sight where the other list stood: ${J({ was, g })}`);

    await open(app);
    await view(app, "ChatGPT");
    await settle(app);
    // Found by its key, its name read from the row: how a picker words a model's id is not this test's to pin.
    const name = await app.run(`(() => { const row = [...(${PICKER}).querySelectorAll('.u-mp-row')].find((r) => r.dataset.k.endsWith('gpt-7-lab-07')); row.querySelector('.u-mp-pick').click(); return row.querySelector('.u-mp-n').textContent; })()`);
    assert.ok(name, "the chosen model's name");
    await app.until(`!!${radio("OpenCode")}`, 10_000);
    await settle(app);
    let was = await measure(app);

    const steps = [
      ["pressed, to OpenCode", "OpenCode", () => app.run(`(${radio("OpenCode")}.click(), true)`)],
      ["pressed, back to ChatGPT", "ChatGPT", () => app.run(`(${radio("ChatGPT")}.click(), true)`)],
      ["by an arrow, to OpenCode", "OpenCode", async () => (await app.run(`(${radio("ChatGPT")}.focus(), true)`), press(app, "ArrowRight", 39))],
      ["by an arrow, back to ChatGPT", "ChatGPT", async () => (await app.run(`(${radio("OpenCode")}.focus(), true)`), press(app, "ArrowLeft", 37))],
    ];
    for (const [label, to, go] of steps) {
      await go();
      await on(to);
      const g = await measure(app);
      console.log(`harness switch, ${label}: ${J(g)}`);
      assert.equal(await app.run(listed), to, `${label}: the list follows`);
      assert.equal(g.name, name, `${label}: the same model: ${J(g)}`);
      assert.ok(g.whole, `${label}: the chosen row whole inside the list: ${J(g)}`);
      moved(label, was, g);
      was = g;
    }

    // A search's results do not follow a switch: they stay as they are, and where they were scrolled.
    await search("lab");
    await settle(app);
    const top = await app.run(`(() => { const l = (${PICKER}).querySelector('.u-mp-list'); l.scrollTop = 96; return l.scrollTop; })()`);
    assert.equal(top, 96, "the results scroll");
    await app.run(`(${radio("OpenCode")}.click(), true)`);
    await on("OpenCode");
    assert.equal(await app.run(`(${PICKER}).querySelector('.u-mp-list').scrollTop`), 96, "a search's results are left where they were");
  } finally {
    router?.close();
    await app.close();
  }
});

// The pictures for the visual gate: the page as a person finds it, the chip in its own row (a short window's page scrolled
// to it), the last model but one chosen.
if (SHOTS) {
  for (const s of SURFACES.filter((x) => !x.screen)) {
    test(`pictures: ${s.name}`, async (t) => {
      const app = await start(t, s);
      try {
        for (const [mode, theme] of THEMES) {
          await load(app, s, mode, true);
          if (s.height < 500) await app.run(`(${CHIP}.scrollIntoView({ block: 'center' }), true)`);
          await choose(app, -2);
          await open(app);
          console.log(`picture ${s.name} ${theme}: ${J(await measure(app))}`);
          writeFileSync(join(SHOTS, `model-picker-${s.name}-${theme}.png`), Buffer.from((await app.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
          await close(app);
        }
      } finally {
        await app.close();
      }
    });
  }
}
