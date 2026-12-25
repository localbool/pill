// Search's project pick (`All projects ⌄`), its kinds (`All` … `Outcomes`) and the sub-mode's chip (`Move thread to ×`)
// paint the mouse's 28px pill under a finger too, never a 44px face that meets the field's top and its line (owner's
// iPadOS report, waves/active #42427: "All projects selector is touching"). In the real app (the demo hub, the app built
// by Vite, a headless Chrome), on a desktop (1440 by 900, a mouse), an iPad on its side and upright (1194 by 834 and
// 834 by 1194, a finger) and a phone (390 by 844, a finger), in Dark and in Light, words typed (the field's ×):
//
//   - each face (the box less its transparent borders, when the fill is clipped to the padding box) is 28px (±1);
//     under a finger each press is at least 44 by 44 and its fill clipped to its padding box, checked, hovered (a
//     forced :hover) and on the phone included: a state's `background` shorthand would reset the clip and paint a
//     44px blob again (#42427 Review 1);
//   - the project pick's and the chip's faces sit at least 8px under the row's top and 8px over its line (the field's
//     row on a desktop and an iPad, the filter row on a phone), the kinds' likewise in the filter row;
//   - under a finger the filter row is the desktop's 44px (the presses bring their own 8px), the switch centred on it;
//   - the project pick meets neither the field nor its ×, a long project name (cut by an ellipsis) and right to left
//     included; its list opens 4px (±1) under the face, never over it;
//   - on the phone the chip sits 8px (±1) in from the field's start, right to left included;
//   - the empty field (`.pf.nilq`, no words yet) holds the same.
//
//   CHROME=… node --test test/search-selector-geometry.test.mjs
//   CHROME=… SEARCH_SELECTOR_SHOTS=<folder> node --test test/search-selector-geometry.test.mjs   (and the pictures)

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.SEARCH_SELECTOR_SHOTS ? resolve(process.env.SEARCH_SELECTOR_SHOTS) : null;
const LONG = "Northwind Quarterly Infrastructure Migration Programme";

const VIEWS = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "ipad-landscape", width: 1194, height: 834, finger: true },
  { name: "ipad-portrait", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];

const OPEN = `!!document.querySelector('.srw .pcm')`;
const FIELD = `document.querySelector('.srw .pcm input')`;

async function key(app, k, { code = k, keyCode = 0, modifiers = 0, text } = {}) {
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
  if (text) await app.send("Input.dispatchKeyEvent", { type: "char", key: k, text, modifiers });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
}
const escape = (app) => key(app, "Escape", { code: "Escape", keyCode: 27 });
async function openSearch(app) {
  await key(app, "k", { code: "KeyK", keyCode: 75, modifiers: 2 });
  await app.until(OPEN, 10_000);
  await wait(250);
  await app.run(`(${FIELD}?.focus(), true)`);
}
async function type(app, words) {
  await app.run(`(${FIELD}?.focus(), true)`);
  await app.send("Input.insertText", { text: words });
  await app.until(`${FIELD}?.value === ${J(words)}`, 5_000);
  await wait(300);
}
async function closeSearch(app) {
  for (let i = 0; i < 4 && (await app.run(OPEN).catch(() => false)); i++) {
    await app.run(`(${FIELD}?.focus(), true)`).catch(() => {});
    await escape(app);
    await wait(250);
  }
}

/** Runs `fn` with `selector` held in :hover (CDP's forced pseudo-state: a finger's sticky :hover, or a mouse's). */
async function hovered(app, selector, fn) {
  await app.send("DOM.enable");
  await app.send("CSS.enable");
  const { root } = await app.send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await app.send("DOM.querySelector", { nodeId: root.nodeId, selector });
  if (!nodeId) throw new Error(`nothing to hover: ${selector}`);
  await app.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
  try {
    await wait(120);
    return await fn();
  } finally {
    await app.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] }).catch(() => {});
  }
}

/** Every measured control: its box, its face (the box less its transparent borders), the row it sits in and that row's
 *  inner edges (less the row's own borders), and what it must not meet. */
const MEASURE = `(() => {
  const R = (e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const clear = (c) => /rgba\\(0, 0, 0, 0\\)|transparent/.test(c);
  const face = (e) => {
    const s = getComputedStyle(e);
    // A transparent border is off the face only when the fill stops at the padding box; clipped to the border box
    // (the default, and what a \`background\` shorthand resets it to) the fill runs under the border.
    const off = s.backgroundClip !== 'border-box';
    const bt = off && clear(s.borderTopColor) ? parseFloat(s.borderTopWidth) : 0;
    const bb = off && clear(s.borderBottomColor) ? parseFloat(s.borderBottomWidth) : 0;
    const box = R(e);
    const row = e.closest('.pf, .sfr');
    const rs = row && getComputedStyle(row);
    const rr = row && R(row);
    const inner = row && { t: rr.t + parseFloat(rs.borderTopWidth), b: rr.b - parseFloat(rs.borderBottomWidth), l: rr.l, r: rr.r };
    return {
      box, face: { t: box.t + bt, b: box.b - bb, h: box.h - bt - bb },
      row: row ? (row.classList.contains('pf') ? 'pf' : 'sfr') : null, inner,
      above: inner ? box.t + bt - inner.t : null, below: inner ? inner.b - (box.b - bb) : null,
      radius: s.borderRadius, dir: s.direction, clip: s.backgroundClip, hover: e.matches(':hover'),
    };
  };
  const one = (sel) => { const e = document.querySelector(sel); return e && e.getClientRects().length ? e : null; };
  const pick = one('.srw .spj-b');
  const chip = one('.srw .psub');
  const sfr = one('.srw .sfr');
  const stx = one('.srw .sfr > .stx');
  const kinds = [...document.querySelectorAll('.srw .skd-k')].filter((e) => e.getClientRects().length);
  const list = one('.srw .spj-l');
  const input = one('.srw .pcm .pf input');
  const clr = one('.srw .pcm .pf .clr');
  const label = pick?.querySelector('.one');
  const meets = (a, b) => !!(a && b) && a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
  const pf = one('.srw .pcm .pf');
  const pfs = pf && getComputedStyle(pf);
  return {
    pointer: ['(any-hover: none)', '(pointer: coarse)', '(pointer: fine)'].filter((q) => matchMedia(q).matches).join(' '),
    mode: document.documentElement.dataset.mode,
    dir: document.documentElement.dir || 'ltr',
    phone: !!document.querySelector('.srw .srp'),
    pick: pick && { ...face(pick), name: label?.textContent.trim(), cut: !!label && label.scrollWidth > label.clientWidth + 0.5, meetsInput: meets(R(pick), input && R(input)), meetsClear: meets(R(pick), clr && R(clr)) },
    chip: chip && { ...face(chip), start: pf && (pfs.direction === 'rtl' ? R(pf).r - R(chip).r : R(chip).l - R(pf).l), shadow: getComputedStyle(chip).boxShadow, fill: getComputedStyle(chip).backgroundColor, field: pfs.backgroundColor, meetsInput: meets(R(chip), input && R(input)) },
    kinds: kinds.map((k) => ({ name: k.textContent.trim(), checked: k.getAttribute('aria-checked') === 'true', ...face(k) })),
    nilq: !!document.querySelector('.srw .pcm .pf.nilq'),
    sfr: sfr && (() => { const s = getComputedStyle(sfr); const r = R(sfr); return { h: r.h, inner: r.h - parseFloat(s.borderTopWidth) - parseFloat(s.borderBottomWidth), mid: (r.t + r.b) / 2 }; })(),
    stx: stx && (() => { const r = R(stx); return { mid: (r.t + r.b) / 2, h: r.h }; })(),
    list: list && R(list),
    clear: !!clr,
  };
})()`;

test("#42427: Search's project pick, kinds and chip paint a 28px face in a 44px press, 8px clear of the rows' edges", { timeout: 900_000 }, async (t) => {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const missed = [];
  const notes = [];
  const check = (ok, what) => void (ok || missed.push(what));
  const near = (v, want, tol = 1) => typeof v === "number" && Math.abs(v - want) <= tol;

  /** The face, the press and the clearance of each control measured; said once per view. */
  const hold = (m, where, { finger }) => {
    const parts = [["project pick", m.pick], ["chip", m.chip], ...m.kinds.map((k) => [`kind ${k.name}`, k])].filter(([, p]) => p);
    for (const [name, p] of parts) {
      check(near(p.face.h, 28), `${where}: ${name}'s face ${p.face.h}px, not 28`);
      if (finger) check(p.box.h >= 44 - 0.5 && p.box.w >= 44 - 0.5, `${where}: ${name}'s press ${p.box.w}x${p.box.h}, under 44x44`);
      if (finger) check(p.clip === "padding-box", `${where}: ${name}'s fill clipped to ${p.clip}, not the padding box${p.hover ? " (hovered)" : ""}${p.checked ? " (checked)" : ""}`);
      check(p.above >= 8 - 0.5, `${where}: ${name}'s face ${p.above}px under its row's top (${p.row}), under 8`);
      check(p.below >= 8 - 0.5, `${where}: ${name}'s face ${p.below}px over its row's line (${p.row}), under 8`);
    }
    if (m.pick) {
      check(!m.pick.meetsInput, `${where}: the project pick meets the field`);
      check(!m.pick.meetsClear, `${where}: the project pick meets the field's ×`);
    }
    if (m.chip) check(!m.chip.meetsInput, `${where}: the chip meets the field`);
    if (finger && m.sfr) check(m.sfr.inner >= 44 - 0.5 && m.sfr.inner <= 44 + 0.5, `${where}: the filter row ${m.sfr.inner}px inside, not the desktop's 44`);
    if (m.stx && m.kinds[0]) check(Math.abs(m.stx.mid - (m.kinds[0].box.t + m.kinds[0].box.b) / 2) <= 1, `${where}: the switch off the kinds' middle (${m.stx.mid} vs ${(m.kinds[0].box.t + m.kinds[0].box.b) / 2})`);
  };

  for (const v of VIEWS) {
    const app = await openApp({ width: v.width, height: v.height, hover: !v.finger, signal: t.signal });
    try {
      if (v.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const media = v.finger ? ["none", "coarse"] : ["hover", "fine"];
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: media[0] }, { name: "pointer", value: media[1] }, { name: "any-hover", value: media[0] }, { name: "any-pointer", value: media[1] }] });
      await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 2, mobile: v.name === "phone" });
      const [project, other] = app.world.projects;
      // A thread to stand on, for "Move thread to…"; another project under a long name, for the pick's ellipsis.
      cmd(app.hub, "thread.create", { project, title: `Launch plan (${v.name})`, harness: "claude-code" });
      const here = rows(app.hub, "thread").find((t) => t.project === project && t.title === `Launch plan (${v.name})`).id;
      cmd(app.hub, "project.rename", { project: other, name: LONG });
      const tag = (what, mode) => `search-selector-${v.name}-${v.width}x${v.height}${v.finger ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}-${what}`;
      const shoot = async (name) => SHOTS && (await app.shot(join(SHOTS, `${name}.png`)));
      const measure = async (name, where) => {
        const m = await app.run(MEASURE);
        notes.push({ shot: name, ...m });
        hold(m, where, v);
        return m;
      };

      for (const mode of ["ink", "paper"]) {
        const where = `${v.name} ${mode === "ink" ? "dark" : "light"}`;
        await app.send("Page.navigate", { url: "about:blank" });
        await wait(150);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/p/${project}/t/${here}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.scr')`, 45_000);
        await app.run(`document.fonts.ready.then(() => true)`);
        await wait(600);
        check(await app.run(`matchMedia(${J(v.finger ? "(pointer: coarse)" : "(pointer: fine)")}).matches`), `${where}: the pointer is not ${v.finger ? "coarse" : "fine"}`);

        // ---- 0. the empty field: no words yet (`.pf.nilq`, its line over the filter row)
        try {
          await openSearch(app);
          await wait(200);
          const name = tag("empty", mode);
          await shoot(name);
          const m = await measure(name, `${where} empty`);
          if (v.name !== "phone") check(m.nilq, `${where}: the empty field is not .nilq`);
          check(!!m.pick && m.kinds.length === 5, `${where} empty: the project pick and five kinds shown`);
        } catch (e) {
          missed.push(`${where} empty: ${String(e.message ?? e).slice(0, 300)}`);
        }

        // ---- 1. words typed: the field's ×, the project pick, the kinds
        try {
          await type(app, "launch");
          await app.until(`!!document.querySelector('.srw .clr')`, 5_000);
          await wait(200);
          const name = tag("query", mode);
          await shoot(name);
          const m = await measure(name, `${where} query`);
          check(!!m.pick && m.kinds.length === 5, `${where}: the project pick and five kinds shown (${J({ pick: !!m.pick, kinds: m.kinds.length })})`);
          check(m.pick?.row === (v.name === "phone" ? "sfr" : "pf"), `${where}: the project pick in the ${v.name === "phone" ? "filter row" : "field's row"} (${m.pick?.row})`);
          check(m.clear, `${where}: the field's × shown`);
          check(m.kinds.some((k) => k.checked), `${where}: a kind is checked`);
          // Hovered (a finger's sticky :hover): the fill stays on the 28px face.
          if (v.finger)
            for (const sel of [".srw .spj-b", ".srw .skd-k[aria-checked=true]", ".srw .skd-k[aria-checked=false]"]) {
              const h = await hovered(app, sel, () => app.run(MEASURE));
              notes.push({ shot: `${name} :hover ${sel}`, ...h });
              hold(h, `${where} query :hover ${sel}`, v);
              const held = sel.includes("spj-b") ? h.pick : h.kinds.find((k) => k.hover);
              check(held?.hover, `${where}: ${sel} not held in :hover`);
            }
        } catch (e) {
          missed.push(`${where} query: ${String(e.message ?? e).slice(0, 300)}`);
        }

        // ---- 2. the project list open: 4px under the face, never over it
        try {
          await app.run(`(document.querySelector('.srw .spj-b')?.click(), true)`);
          await app.until(`!!document.querySelector('.srw .spj-l')`, 5_000);
          await wait(250);
          const name = tag("projects-open", mode);
          await shoot(name);
          const m = await app.run(MEASURE);
          notes.push({ shot: name, ...m });
          const gap = m.list && m.pick ? m.list.t - m.pick.face.b : null;
          // In the window's capsule the list clears the capsule (8px under the face) and 4px more; on the phone, 4px.
          const want = v.name === "phone" ? 4 : 12;
          check(near(gap, want), `${where}: the list ${gap}px under the project pick's face, not ${want}`);
          if (v.finger) {
            const h = await hovered(app, ".srw .spj-b", () => app.run(MEASURE));
            notes.push({ shot: `${name} :hover .spj-b`, ...h });
            check(h.pick?.hover && h.pick.clip === "padding-box" && near(h.pick.face.h, 28), `${where}: the open pick hovered: ${J({ clip: h.pick?.clip, face: h.pick?.face.h })}`);
            check(h.list && h.pick && h.list.t >= h.pick.face.b - 0.5, `${where}: the list over the hovered pick's face`);
          }
          await escape(app);
          await wait(250);
        } catch (e) {
          missed.push(`${where} list: ${String(e.message ?? e).slice(0, 300)}`);
        }
        await closeSearch(app);

        // ---- 3. "Move thread to…": the chip in the field's row
        try {
          await openSearch(app);
          await type(app, "move");
          await app.until(`[...document.querySelectorAll('.srw .rn')].some((n) => n.textContent.trim() === 'Move thread to…')`, 10_000);
          await app.run(`(() => { const row = [...document.querySelectorAll('.srw .res .rr')].find((r) => r.querySelector('.rn')?.childNodes[0]?.textContent.trim() === 'Move thread to…'); row?.click(); return !!row; })()`);
          await app.until(`!!document.querySelector('.srw .psub')`, 5_000);
          await wait(250);
          const name = tag("move-chip", mode);
          await shoot(name);
          const m = await measure(name, `${where} chip`);
          check(!!m.chip, `${where}: the chip shown`);
          check(m.chip?.shadow === "none", `${where}: the chip draws a ring (${m.chip?.shadow})`);
          check(m.chip?.fill && m.chip.fill !== m.chip.field, `${where}: the chip's fill is its field's own (${m.chip?.fill})`);
          if (v.name === "phone") check(near(m.chip?.start, 8), `${where}: the chip ${m.chip?.start}px in from the field's start, not 8`);
          if (v.finger) {
            const h = await hovered(app, ".srw .psub", () => app.run(MEASURE));
            notes.push({ shot: `${name} :hover .psub`, ...h });
            hold(h, `${where} chip :hover`, v);
            check(h.chip?.hover, `${where}: the chip not held in :hover`);
          }
        } catch (e) {
          missed.push(`${where} chip: ${String(e.message ?? e).slice(0, 300)}`);
        }
        await closeSearch(app);
      }

      // ---- 4. Dark only: a long project name (cut, clear of the field), then right to left
      const where = `${v.name} dark`;
      await app.send("Page.navigate", { url: "about:blank" });
      await wait(150);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/p/${project}/t/${here}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === 'ink' && !!document.querySelector('.scr')`, 45_000);
      await wait(600);
      try {
        await openSearch(app);
        await type(app, "launch");
        await app.run(`(document.querySelector('.srw .spj-b')?.click(), true)`);
        await app.until(`[...document.querySelectorAll('.srw .spj-o')].some((o) => o.textContent.trim() === ${J(LONG)})`, 10_000);
        await app.run(`([...document.querySelectorAll('.srw .spj-o')].find((o) => o.textContent.trim() === ${J(LONG)})?.click(), true)`);
        await app.until(`document.querySelector('.srw .spj-b')?.getAttribute('aria-label') === ${J(`Project: ${LONG}`)}`, 5_000);
        await wait(250);
        let name = tag("long-name", "ink");
        await shoot(name);
        let m = await measure(name, `${where} long name`);
        check(m.pick?.cut, `${where}: the long name is not cut by its ellipsis`);
        check((m.pick?.box.w ?? 999) <= 200.5, `${where}: the project pick ${m.pick?.box.w}px wide, past its 200`);

        await app.run(`(document.documentElement.dir = 'rtl', true)`);
        await wait(300);
        name = tag("rtl-long-name", "ink");
        await shoot(name);
        m = await measure(name, `${where} rtl`);
        check(m.pick?.dir === "rtl", `${where}: the pick is not right to left`);
      } catch (e) {
        missed.push(`${where} long/rtl: ${String(e.message ?? e).slice(0, 300)}`);
      }
      await closeSearch(app);
      try {
        await openSearch(app);
        await type(app, "move");
        await app.until(`[...document.querySelectorAll('.srw .rn')].some((n) => n.textContent.trim() === 'Move thread to…')`, 10_000);
        await app.run(`(() => { const row = [...document.querySelectorAll('.srw .res .rr')].find((r) => r.querySelector('.rn')?.childNodes[0]?.textContent.trim() === 'Move thread to…'); row?.click(); return !!row; })()`);
        await app.until(`!!document.querySelector('.srw .psub')`, 5_000);
        await wait(250);
        const name = tag("rtl-move-chip", "ink");
        await shoot(name);
        const m = await measure(name, `${where} rtl chip`);
        if (v.name === "phone") check(near(m.chip?.start, 8), `${where} rtl: the chip ${m.chip?.start}px in from the field's start, not 8`);
      } catch (e) {
        missed.push(`${where} rtl chip: ${String(e.message ?? e).slice(0, 300)}`);
      }
      await closeSearch(app);
    } catch (e) {
      missed.push(`${v.name}: ${String(e.stack ?? e).slice(0, 400)}`);
    } finally {
      await app.close();
    }
  }

  if (SHOTS) writeFileSync(join(SHOTS, "notes.json"), J({ missed, notes }, null, 2));
  assert.deepEqual(missed, [], `missed:\n${missed.join("\n")}`);
});
