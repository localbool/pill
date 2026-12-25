// Unified UX Wave E, Places' page itself (a hub and a headless browser; the markup and the stylesheet read as text are
// uux-wave-e-places-static, which CI runs). On a desk (1440x900, a mouse), a tablet (834x1194, a finger) and a phone
// (390x844, a finger), plus a tablet held wide (1194x834, a finger), each in ink and in paper: no `.sec` card left on
// Places; "Where new runs start" and "Machines" are flat ledger sections, the machines' table and its rows have no
// fill and no rounding (stacked rows on the phone, never a card in a card); the sections stand apart by the ledger's
// seam; nothing runs wider than the screen and no retired word shows. The picker changes and changes back; the
// Machines help opens inside the screen and clear of the phone's dock; every row's name and quick action takes a press
// at its centre, a finger's 44px on a coarse pointer; a machine's page is flat ledger sections too, and Add machine
// opens its page from the desk's head button or the phone's last row. @2x screenshots of each go to PILL_SHOTS
// (default /tmp/uux-qa-shots/wave-e).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const FAKE = resolve(here, "fixtures/pill-sandbox-fake");
const SHOTS = process.env.PILL_WAVE_E_SHOTS || process.env.PILL_SHOTS || "/tmp/uux-qa-shots/wave-e";
const J = JSON.stringify;
const live = !!process.env.CHROME;
const step = (what) => console.log(`step: ${what}`);

const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  } catch (e) {
    return JSON.parse(String(e.stdout || "{}") || "{}");
  }
};

const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const target = (hub) => rows(hub, "workspace")[0]?.default_target ?? null;
const settle = async (ok, ms = 10_000) => {
  for (let i = 0; i < ms / 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
  return ok();
};

const CLEAR = "rgba(0, 0, 0, 0)";
const TITLE = `(document.querySelector('.us-page #us-t')?.textContent ?? '')`;
const ROWS = `[...document.querySelectorAll('.us-page #pl-nodes ul.nds > li.ndr')]`;

const VIEWS = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "tablet-wide", width: 1194, height: 834, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  { name: "dark", mode: "ink" },
  { name: "light", mode: "paper" },
];

/** The frame, the pointer and the theme: Chrome emulates the finger, the page loads afresh in the mode. */
async function at(app, v, mode, height = v.height) {
  await app.send("Emulation.setTouchEmulationEnabled", v.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: v.finger ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
  await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height, deviceScaleFactor: 2, mobile: v.width <= 600 });
  if (mode) {
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
    await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  }
}

async function openPlaces(app, ...path) {
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "places"${path.length ? `, path: ${J(path)}` : ""} } })`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 15_000);
}

/** A screenshot of the whole page: the frame made as tall as what it scrolls, shot, then put back. */
async function tall(app, v, file, reach = "") {
  const need = await app.run(`(() => {
    // The element that scrolls the page: the nearest scrolling box over the page's column (the page's own, or the
    // shell's around it).
    let s = document.querySelector('.us-page .us-col');
    while (s && !(['auto', 'scroll'].includes(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight + 1)) s = s.parentElement;
    const extra = s ? s.scrollHeight - s.clientHeight : document.documentElement.scrollHeight - innerHeight;
    if (s) s.scrollTop = 0;
    scrollTo(0, 0);
    return Math.ceil(innerHeight + Math.max(0, extra));
  })()`);
  const h = Math.min(Math.max(v.height, need), 6000);
  if (h > v.height) await at(app, v, null, h);
  await new Promise((r) => setTimeout(r, 300));
  if (reach) {
    const seen = await app.run(`(() => { const e = document.querySelector(${J(reach)}); if (!e) return null; const r = e.getBoundingClientRect(); return { bottom: Math.round(r.bottom), h: innerHeight }; })()`);
    assert.ok(seen && seen.bottom <= seen.h + 1, `${file}: the whole page is in the shot, down to ${reach}: ${J(seen)} (frame ${h}, need ${need})`);
  }
  await app.shot(join(SHOTS, file));
  if (h > v.height) await at(app, v, null);
  await new Promise((r) => setTimeout(r, 200));
}

/** What the page is: its `.sec` boxes, its two sections' surfaces, each table cell and row's, the seams, the width. */
const MEASURE = `(() => {
  const page = document.querySelector('.us-page');
  const shown = (e) => e.getClientRects().length > 0;
  const box = (e) => { const c = getComputedStyle(e); return { bg: c.backgroundColor, radius: c.borderTopLeftRadius + ' ' + c.borderTopRightRadius + ' ' + c.borderBottomLeftRadius + ' ' + c.borderBottomRightRadius }; };
  const secs = [...page.querySelectorAll('.sec')].filter(shown).map((e) => e.className);
  const own = ['pl-def', 'pl-nodes'].map((id) => { const e = document.getElementById(id); return e ? { id, us: e.classList.contains('us-sec'), ...box(e) } : { id, missing: true }; });
  const cells = [...page.querySelectorAll('#pl-nodes ul.nds :is(li.ndr, .pnm, .ndf, .pac)')].filter(shown).map((e) => ({ tag: e.tagName, ...box(e) })).filter((b) => b.bg !== 'rgba(0, 0, 0, 0)' || b.radius !== '0px 0px 0px 0px');
  const col = page.querySelector('.us-col');
  const order = [...col.children].filter((e) => e.tagName === 'SECTION' && shown(e)).map((e) => ({ id: e.id || e.getAttribute('aria-labelledby'), name: e.dataset.secName ?? '', top: e.getBoundingClientRect().top, bottom: e.getBoundingClientRect().bottom }));
  const seams = order.slice(1).map((s, i) => [order[i].name + ' > ' + s.name, Math.round(s.top - order[i].bottom)]);
  const wide = [col, ...page.querySelectorAll('#pl-def, #pl-def *, #pl-nodes, #pl-nodes *')].filter(shown).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1) && getComputedStyle(e).position !== 'absolute' && !e.closest('.sr, [hidden], thead'); }).map((e) => e.tagName + '.' + [...e.classList].join('.')).slice(0, 8);
  const text = page.innerText;
  const words = (text.match(/\\bNodes\\b|\\bAdd node\\b|\\bDefault\\b/g) ?? []);
  const clipped = [...page.querySelectorAll('#pl-def, #pl-nodes')].flatMap((s) => [...s.querySelectorAll('.one, h2, .us-row-n, .pst-w, .pmeta')]).filter(shown).filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow !== 'ellipsis').map((e) => e.textContent.trim().slice(0, 40));
  return { secs, own, cells, order: order.map((o) => o.name), seams, docWide: document.documentElement.scrollWidth > innerWidth, wide, words, clipped };
})()`;

/** Each shown target: its height and whether a press at its centre lands on it. */
const targets = (sel) => `(async () => {
  const out = [];
  for (const e of document.querySelectorAll(${J(sel)})) {
    if (!e.getClientRects().length || getComputedStyle(e).visibility === 'hidden') continue;
    e.scrollIntoView({ block: 'center' });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const r = e.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    out.push({ label: e.getAttribute('aria-label') || e.textContent.trim().slice(0, 30), h: Math.round(r.height), hit: !!hit && (hit === e || e.contains(hit)) });
  }
  return out;
})()`;

function checkPage(m, v, what) {
  const tag = `${what} [${v.name}]`;
  assert.deepEqual(m.secs, [], `${tag}: a .sec card left: ${J(m.secs)}`);
  for (const o of m.own) {
    assert.ok(!o.missing, `${tag}: #${o.id} drawn`);
    // Where new runs start is a row of the hub's section on the desktop and the tablet, a section of its own on the phone.
    assert.equal(o.us, o.id !== "pl-def" || v.name === "phone", `${tag}: #${o.id} is a ledger section`);
    assert.equal(o.bg, CLEAR, `${tag}: #${o.id} has no fill`);
    assert.equal(o.radius, "0px 0px 0px 0px", `${tag}: #${o.id} has no rounding`);
  }
  assert.deepEqual(m.cells, [], `${tag}: a filled or rounded machine row or cell: ${J(m.cells)}`);
  const want = v.name === "phone" ? ["Hub", "Where new runs start", "Machines"] : ["Hub", "Machines"];
  assert.deepEqual(m.order.slice(0, want.length), want, `${tag}: order ${J(m.order)}`);
  assert.ok(m.order.includes("Cloud sandboxes"), `${tag}: Cloud sandboxes: ${J(m.order)}`);
  const floor = v.name === "phone" ? 24 : 28;
  for (const [s, gap] of m.seams) assert.ok(gap >= floor, `${tag}: the seam ${s} is ${gap}px, under ${floor}px`);
  assert.equal(m.docWide, false, `${tag}: the page runs wider than the screen`);
  assert.deepEqual(m.wide, [], `${tag}: wider than the screen`);
  assert.deepEqual(m.words, [], `${tag}: retired words`);
  assert.deepEqual(m.clipped, [], `${tag}: clipped words`);
}

for (const v of VIEWS) {
  test(`Places (${v.name}, ${v.width}x${v.height}${v.finger ? ", a finger" : ", a mouse"}): flat ledger sections, the picker, the Machines help, the rows' presses, a machine's page and Add machine; dark and light`, { skip: !live && "CHROME is not set", timeout: 600_000 }, async (t) => {
    mkdirSync(SHOTS, { recursive: true });
    const app = await openApp({ width: v.width, height: v.height, hover: !v.finger, signal: t.signal });
    const dir = mkdtempSync(join(tmpdir(), "pill-wave-e-"));
    try {
      // A sandbox provider, so "Where new runs start" has all three groups to offer whatever the demo seeds.
      const plugin = join(dir, "pill-sandbox-fake");
      copyFileSync(FAKE, plugin);
      chmodSync(plugin, 0o755);
      const added = cmd(app.hub, "sandbox_provider.add", { kind: "custom", name: "Home Offbox", plugin });
      assert.equal(added.ok, true, `the provider is added: ${J(added)}`);

      for (const { name: theme, mode } of MODES) {
        const tag = `${v.name}-${theme}`;
        await at(app, v, mode);
        assert.equal(await app.run(`document.documentElement.dataset.uAt`), v.width <= 600 ? "phone" : "desk");

        step(`${tag}: the page`);
        await openPlaces(app);
        await app.until(`${ROWS}.length > 0 && !!document.querySelector('#pl-def select')`, 20_000);
        assert.equal(await app.run(`!!document.querySelector('.us-page section[aria-labelledby=hub-h] .us-rows > #pl-def')`), v.width > 600, "a row of the hub's section; the phone's a section under it");
        assert.equal(await app.run(`document.querySelector('#pl-def label').textContent.trim()`), "Where new runs start");
        assert.equal(await app.run(`!!document.querySelector('#pl-nodes table')`), false, "UX-06: rows, never a table");
        // The desktop's and the tablet's rows name each fact; the phone's keeps its one block (facts under the name, the
        // state at its end), as mobile-settings-live.test.mjs holds it.
        if (v.width > 600) assert.ok((await app.run(`[...${ROWS}[0].querySelectorAll('.ndf-k')].map((t) => t.textContent.trim())`)).includes("State"), "each row names its facts");
        checkPage(await app.run(MEASURE), v, `${tag} Places`);
        if (v.name === "desktop") {
          // Each fact starts on one edge down the rows (the list's subgrid; P2-1), and no machine's name is cut.
          const edges = await app.run(`(() => {
            const left = (e) => { const r = document.createRange(); r.selectNodeContents(e); const b = r.getBoundingClientRect(); return b.width ? Math.round(b.left) : null; };
            return ['threads', 'beat', 'state'].map((f) => ({ col: f, lefts: [...new Set(${ROWS}.map((li) => li.querySelector('[data-f=' + f + ']')).filter((c) => c && c.textContent.trim()).map(left))] }));
          })()`);
          for (const e of edges) assert.ok(e.lefts.length <= 1, `${tag}: ${e.col} starts on more than one edge: ${J(edges)}`);
          const cut = await app.run(`${ROWS}.map((li) => li.querySelector('.pnm .one')).filter((e) => e && e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent)`);
          assert.deepEqual(cut, [], `${tag}: a machine's name is cut`);
        }
        await tall(app, v, `places-root-${tag}.png`, '.us-page section[data-sec-name="Cloud sandboxes"]');

        step(`${tag}: Where new runs start, changed and changed back`);
        const pick = await app.run(`(() => { const s = document.querySelector('#pl-def select'); s.scrollIntoView({ block: 'center' }); const r = s.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { was: s.value, h: Math.round(r.height), hit: !!hit && (hit === s || s.contains(hit) || (!!s.closest('.ptk') && hit.closest('.ptk') === s.closest('.ptk'))), to: [...s.options].find((o) => !o.disabled && o.value && o.value !== s.value)?.value ?? null }; })()`);
        assert.ok(pick.hit, `${tag}: the picker takes a press: ${J(pick)}`);
        if (v.finger) assert.ok(pick.h >= 44, `${tag}: the picker is a finger's 44: ${J(pick)}`);
        assert.ok(pick.to, `${tag}: another place to pick`);
        const choose = (value) => `(() => { const s = document.querySelector('#pl-def select'); s.value = ${J(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`;
        await app.run(choose(pick.to));
        await app.until(`document.querySelector('#pl-def select')?.value === ${J(pick.to)} && !document.querySelector('#pl-def select').disabled`, 15_000);
        assert.ok(await settle(() => target(app.hub) === pick.to), `${tag}: the hub took it: ${J(target(app.hub))}`);
        assert.equal(await app.run(`(document.querySelector('#pl-def .why')?.textContent ?? '').trim()`), "", `${tag}: the change is taken`);
        assert.equal(await app.run(`document.documentElement.scrollWidth > innerWidth`), false);
        await app.run(choose(pick.was));
        await app.until(`document.querySelector('#pl-def select')?.value === ${J(pick.was)} && !document.querySelector('#pl-def select').disabled`, 15_000);
        assert.ok(await settle(() => (target(app.hub) ?? "") === pick.was), `${tag}: put back: ${J(target(app.hub))}`);

        step(`${tag}: the rows' names and quick actions take a press at their centre`);
        const presses = await app.run(targets("#pl-nodes .pnm .an, #pl-nodes .pac .us-more"));
        assert.ok(presses.length >= 2, `${tag}: names and actions: ${J(presses)}`);
        for (const p of presses) {
          assert.ok(p.hit, `${tag}: ${p.label} is covered at its centre`);
          if (v.finger) assert.ok(p.h >= 44, `${tag}: ${p.label} is ${p.h}px, under a finger's 44`);
        }
        step(`${tag}: each machine's system sits right under its name, inside its one button (#31766)`);
        // A finger's 44 once stretched a name-only button, leaving the system ~13px under the name: the name and its
        // facts are now one button, 2px apart, the 44 growing round both.
        const gaps = await app.run(`[...document.querySelectorAll('#pl-nodes li.ndr .pnm .an')].filter((a) => a.getClientRects().length).map((a) => {
          const one = a.querySelector('.one'), meta = a.querySelector('.pmeta');
          const n = one.getBoundingClientRect(), b = a.getBoundingClientRect();
          const m = meta && meta.getClientRects().length ? meta.getBoundingClientRect() : null;
          const inside = m ? b.left - 0.5 <= m.left && m.right <= b.right + 0.5 && b.top - 0.5 <= m.top && m.bottom <= b.bottom + 0.5 : null;
          const nested = a.querySelector('a,button,input,select,textarea,[tabindex]') !== null;
          return { name: one.textContent, h: Math.round(b.height), gap: m ? Math.round((m.top - n.bottom) * 10) / 10 : null, inside, nested };
        })`);
        console.log(`gaps ${tag}: ${J(gaps)}`);
        assert.ok(gaps.some((g) => g.gap !== null), `${tag}: a machine with a system: ${J(gaps)}`);
        for (const g of gaps) {
          assert.equal(g.nested, false, `${tag}: ${g.name}'s button holds no control of its own: ${J(gaps)}`);
          if (g.gap !== null) {
            assert.ok(g.gap >= 0 && g.gap <= 6, `${tag}: ${g.name}'s system is ${g.gap}px under its name: ${J(gaps)}`);
            assert.equal(g.inside, true, `${tag}: ${g.name}'s facts are inside its button: ${J(gaps)}`);
          }
          if (v.finger) assert.ok(g.h >= 44, `${tag}: ${g.name}'s button is ${g.h}px, under a finger's 44`);
        }

        const help = await app.run(targets("#pl-nodes .us-sec-h .inf.us-help"));
        assert.equal(help.length, 1, J(help));
        assert.ok(help[0].hit, `${tag}: the help mark takes a press`);
        if (v.finger) {
          // A finger's 44 round the Machines help mark (the tip it opens is #nds-h-t): a press 20px off its centre either
          // way still lands on it, over the first machine's row too (M2; layout-lint's touch-target).
          const reach = await app.run(`(() => {
            const b = document.querySelector('#pl-nodes .us-sec-h .inf.us-help');
            const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
            return { described: b.getAttribute('aria-label'), misses: [[0, -20], [0, 20], [-20, 0], [20, 0]].filter(([dx, dy]) => { const h = document.elementFromPoint(x + dx, y + dy); return !(h && (h === b || b.contains(h))); }) };
          })()`);
          assert.deepEqual(reach.misses, [], `${tag}: the help mark's 44px: ${J(reach)}`);
        }

        step(`${tag}: the Machines help opens inside the screen`);
        await app.run(`(() => { const s = document.getElementById('pl-nodes'); s.scrollIntoView({ block: 'start' }); return true; })()`);
        await app.run(`document.querySelector('#pl-nodes .inf.us-help').click(); true`);
        await app.until(`!!document.querySelector('.us-tip.tipp')?.getClientRects().length`, 10_000);
        await new Promise((r) => setTimeout(r, 250));
        const tip = await app.run(`(() => {
          const r = document.querySelector('.us-tip.tipp').getBoundingClientRect();
          const dock = document.querySelector('.u-dock');
          const d = dock && dock.getClientRects().length ? dock.getBoundingClientRect().top : innerHeight;
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, w: innerWidth, h: innerHeight, dock: d, text: document.querySelector('.us-tip.tipp').textContent.trim() };
        })()`);
        assert.ok(tip.left >= 0 && tip.right <= tip.w && tip.top >= 0 && tip.bottom <= tip.h, `${tag}: the help inside the screen: ${J(tip)}`);
        assert.ok(tip.bottom <= tip.dock, `${tag}: the help clear of the dock: ${J(tip)}`);
        assert.match(tip.text, /Machines that run threads and their commands\./);
        await app.shot(join(SHOTS, `places-machines-${tag}.png`));
        await app.run(`document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
        await app.until(`!document.querySelector('.us-tip.tipp')?.getClientRects().length`, 10_000).catch(async () => {
          await app.run(`document.querySelector('#pl-nodes .inf.us-help').click(); true`);
          await app.until(`!document.querySelector('.us-tip.tipp')?.getClientRects().length`, 10_000);
        });

        step(`${tag}: Add machine from the ${v.name === "phone" ? "section's last row" : "head's button"}`);
        const add = await app.run(`(() => {
          const head = document.querySelector('#pl-nodes .us-sec-h .u-btn.us-sec-a'), row = document.querySelector('#pl-nodes > .us-row.us-add');
          const on = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none';
          const r = (on(row) ? row : head)?.getBoundingClientRect();
          return { head: on(head), row: on(row), h: r ? Math.round(r.height) : 0, last: document.getElementById('pl-nodes').lastElementChild === row };
        })()`);
        assert.deepEqual([add.head, add.row, add.last], v.name === "phone" ? [false, true, true] : [true, false, true], `${tag}: ${J(add)}`);
        if (v.finger) assert.ok(add.h >= 44, `${tag}: Add machine is a finger's 44: ${J(add)}`);
        await app.run(`(${add.row ? `document.querySelector('#pl-nodes > .us-row.us-add')` : `document.querySelector('#pl-nodes .us-sec-h .us-sec-a')`}).click(); true`);
        await app.until(`${TITLE} === 'Add machine'`, 15_000);
        assert.equal(await app.run(`location.hash`), "#/settings/places/add");
        assert.equal(await app.run(`document.documentElement.scrollWidth > innerWidth`), false);

        step(`${tag}: a machine's page, opened from its name`);
        await openPlaces(app);
        // A machine with quick actions: its buttons on the desktop and the tablet, its More (…) on the phone (#19458).
        await app.until(`${ROWS}.some((tr) => tr.querySelector('.pac .u-btn, .us-more'))`, 20_000);
        const machine = await app.run(`(() => { const tr = ${ROWS}.find((tr) => tr.querySelector('.pac .u-btn, .us-more')); return { id: tr.dataset.node, name: tr.querySelector('.pnm .an .one').textContent }; })()`);
        await app.run(`${ROWS}.find((tr) => tr.dataset.node === ${J(machine.id)}).querySelector('.pnm .an').click(); true`);
        await app.until(`${TITLE} === ${J(machine.name)} && !!document.querySelector('.us-page section[data-sec-name="Machine"]')`, 15_000);
        assert.equal(await app.run(`location.hash`), `#/settings/places/${machine.id}`);
        const page = await app.run(`(() => {
          const p = document.querySelector('.us-page');
          const shown = (e) => e.getClientRects().length > 0;
          const secs = [...p.querySelectorAll('section[data-sec-name]')].filter(shown).map((s) => s.dataset.secName);
          const boxes = [...p.querySelectorAll('.sec')].filter(shown).map((e) => e.className);
          const flat = [...p.querySelectorAll('.us-col > section.us-sec')].filter(shown).filter((s) => { const c = getComputedStyle(s); return c.backgroundColor !== 'rgba(0, 0, 0, 0)' || c.borderTopLeftRadius !== '0px'; }).map((s) => s.dataset.secName);
          const acts = [...p.querySelectorAll('.phr-a .u-btn')].filter(shown).map((b) => { const r = b.getBoundingClientRect(); return { text: b.textContent.trim(), h: Math.round(r.height), inside: r.left >= 0 && r.right <= innerWidth }; });
          return { secs, boxes, flat, acts, wide: document.documentElement.scrollWidth > innerWidth };
        })()`);
        assert.ok(page.secs.includes("Machine"), `${tag}: ${J(page)}`);
        assert.deepEqual(page.boxes, [], `${tag}: a .sec card on the machine's page`);
        assert.deepEqual(page.flat, [], `${tag}: a filled or rounded section on the machine's page`);
        assert.ok(page.acts.length >= 1, `${tag}: the State row's buttons: ${J(page)}`);
        for (const a of page.acts) {
          assert.ok(a.inside, `${tag}: ${a.text} inside the screen`);
          if (v.finger) assert.ok(a.h >= 44, `${tag}: ${a.text} is ${a.h}px`);
        }
        assert.equal(page.wide, false, `${tag}: the machine's page runs wider than the screen`);
        if (v.name !== "tablet") await tall(app, v, `places-machine-detail-${tag}.png`);
      }
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
