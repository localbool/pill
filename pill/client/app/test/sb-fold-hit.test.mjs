// A fold's head in the column (Working, Snoozed, Settled under Threads or Discussions; Settled under Outcomes) under a
// finger on the desktop frame. Its button is the finger's 44 there (sidebar-ux.css), and its row (`.tfl>.cl`) is too, as
// on the phone: at the desktop's 32 the 44px button stood 6px out of its row above and below, over the head's New
// discussion and its fold button when the list was empty, under the list's last row when it was not (that row is
// positioned, so it painted over the button's top), and over the next fold's head (folds sit 4px apart). Every fold head
// is now wholly the finger's, and every control beside one is wholly its own: an iPad's portrait (834x1194) with a
// finger, empty and populated, Outcomes and Discussions, Ink and Paper. A mouse at 1440 keeps the 32px row and button,
// a phone (390) its 44s. The gap from Discussions to its first fold stays 0 and from fold to fold 4px, at every frame.
// FOLD_SHOTS=<folder>: pictures of each scene too (UI Quality Gate L2), `<device>-<theme>-<scene>.png`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const made = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.FOLD_SHOTS ? resolve(process.env.FOLD_SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

/**
 * Threads at Home (one in play, one snoozed, one settled); a busy project (an open outcome and a settled one, a
 * discussion in play, one snoozed, one settled); a quiet one (its only outcome settled, its only discussions snoozed and
 * settled: both lists empty, each head followed straight by its folds). Each project's own Project setup discussion is
 * settled too: the hub opens one in every new project, so the quiet list would never be empty, and its turn could start
 * mid-test and add a Working fold.
 */
function seed(hub) {
  const id = (name, args) => {
    const out = cmd(hub, name, args);
    const got = made(out);
    assert.ok(got, `${name}: ${J(out).slice(0, 400)}`);
    return got;
  };
  const later = Date.now() + 7 * 86_400_000;
  const project = (name) => {
    const got = id("project.create", { name });
    const setup = rows(hub, "project").find((p) => p.id === got)?.setup_thread;
    assert.ok(setup, `${name} names its Project setup discussion`);
    const out = cmd(hub, "thread.archive", { thread: setup });
    assert.ok(out.ok !== false, `${name}'s Project setup settled: ${J(out).slice(0, 400)}`);
    return got;
  };
  const threads = (project, tag, live) => {
    const t = (title) => id("thread.create", { ...(project ? { project } : {}), title: `Fold ${title} ${tag}`, harness: "claude-code" });
    if (live) t("live");
    cmd(hub, "thread.snooze", { thread: t("nap"), until: later });
    cmd(hub, "thread.archive", { thread: t("done") });
  };
  threads(null, "home", true);
  const busy = project("Fold busy");
  id("outcome.create", { project: busy, title: "Fold goal open" });
  cmd(hub, "outcome.close", { outcome: id("outcome.create", { project: busy, title: "Fold goal done" }) });
  threads(busy, "busy", true);
  const quiet = project("Fold quiet");
  cmd(hub, "outcome.close", { outcome: id("outcome.create", { project: quiet, title: "Fold goal only" }) });
  threads(quiet, "quiet", false);
  return { busy, quiet };
}

/**
 * Each fold head in the column, scrolled to the middle of the column's scroller in turn: its row's and button's
 * heights; whether the button lies within its row; the gaps from Discussions (or Threads) to its first fold and from fold
 * to fold; every point of the button that a finger meets elsewhere; every point of a control beside a fold (within 12px
 * of its row: a head's fold button, New discussion and grip, the list's last row, the next fold's head) that a fold
 * took; and every point just above a fold's row that the fold took.
 */
const PROBE = `(async () => {
  const col = document.querySelector('.app.r27 > .col');
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const scroller = (el) => { let s = el.parentElement; while (s && s !== document.body && !/(auto|scroll)/.test(getComputedStyle(s).overflowY)) s = s.parentElement; return s; };
  const shown = (el) => { const b = el.getBoundingClientRect(); return b.width >= 8 && b.height >= 8 && getComputedStyle(el).visibility !== 'hidden'; };
  const name = (el) => el.getAttribute('aria-label') || el.textContent.trim().replace(/\\s+/g, ' ').slice(0, 32) || el.tagName.toLowerCase() + '.' + el.className;
  const at = (hit) => hit ? hit.tagName.toLowerCase() + '.' + String(hit.className).slice(0, 40) : null;
  const folds = [...col.querySelectorAll('.tfl')].filter(shown);
  const out = { folds: [], gaps: { first: [], next: [] }, fh: [], beside: [], above: [], checked: [] };
  // With rows above it the first fold keeps the hairline's 8px; under an empty list it sits flush, with no line (#37062).
  for (const f of col.querySelectorAll(':scope > section:not(.tfl) + .tfl')) out.gaps.first.push(Math.round(f.getBoundingClientRect().top - f.previousElementSibling.getBoundingClientRect().bottom) - (f.previousElementSibling.querySelector('li') ? 8 : 0));
  for (const f of col.querySelectorAll(':scope > .tfl + .tfl')) out.gaps.next.push(Math.round(f.getBoundingClientRect().top - f.previousElementSibling.getBoundingClientRect().bottom));
  const controls = [...col.querySelectorAll('button, a[href], [role=button]')].filter((el) => !el.closest('.tfl'));
  // A control's box, the top and bottom lines between its rounded ends (hit-testing follows the radius) and its middle,
  // every 2px; points outside the column's scroller or the window are left out.
  const points = (el, view) => {
    const b = el.getBoundingClientRect();
    const r = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, b.height / 2);
    const list = [];
    for (let x = Math.ceil(b.left) + 1; x < b.right - 1; x += 2) {
      for (const y of x >= b.left + r && x <= b.right - r ? [b.top + 1, b.top + b.height / 2, b.bottom - 1] : [b.top + b.height / 2]) {
        if (y > view.top && y < view.bottom && x > view.left && x < view.right && y < innerHeight && x < innerWidth) list.push([x, y]);
      }
    }
    return list;
  };
  for (const f of folds) {
    const cl = f.querySelector(':scope > .cl');
    const fh = cl.querySelector('.fh');
    const s = scroller(f);
    if (s) { const r = f.getBoundingClientRect(), v = s.getBoundingClientRect(); s.scrollTop += r.top - v.top - v.height / 2; }
    await frame();
    const view = s ? s.getBoundingClientRect() : { top: 0, bottom: innerHeight, left: 0, right: innerWidth };
    const c = cl.getBoundingClientRect(), h = fh.getBoundingClientRect();
    const label = f.getAttribute('aria-label') || name(fh);
    out.folds.push({ name: label, cl: Math.round(c.height), fh: Math.round(h.height), inside: h.top >= c.top - 0.5 && h.bottom <= c.bottom + 0.5 });
    const own = points(fh, view);
    out.checked.push(label + ' (' + own.length + ')');
    for (const [x, y] of own) { const hit = document.elementFromPoint(x, y); if (!hit || !fh.contains(hit)) out.fh.push([label, x, Math.round(y), at(hit)]); }
    // Just above its row a fold has only its quiet hairline's room (Option A, #37062), never a control of its own: a head
    // button taller than its row would poke up into what stands above it.
    for (let x = Math.ceil(h.left) + 1; x < h.right - 1; x += 2) { const hit = document.elementFromPoint(x, c.top - 1); const ctl = hit && hit.closest('button, a[href], [role=button]'); if (ctl && f.contains(ctl)) out.above.push([label, x, Math.round(c.top - 1), at(hit)]); }
    for (const el of controls) {
      if (!shown(el)) continue;
      const b = el.getBoundingClientRect();
      if (b.bottom < c.top - 12 || b.top > c.bottom + 12 || controls.some((o) => o !== el && el.contains(o))) continue;
      const pts = points(el, view);
      out.checked.push('beside ' + label + ': ' + name(el) + ' (' + pts.length + ')');
      for (const [x, y] of pts) { const hit = document.elementFromPoint(x, y); if (hit && !el.contains(hit) && hit.closest('.tfl')) out.beside.push([label, name(el), x, Math.round(y), at(hit)]); }
    }
    // The next fold's head, beside this one, is checked as its own fold's button.
  }
  return out;
})()`;

async function coarse(app) {
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
}

const DEVICES = [
  // device, width, height, finger, the row's and button's height
  ["desktop", 1440, 900, false, 32],
  ["tablet", 834, 1194, true, 44],
  ["phone", 390, 844, true, 44],
];

for (const [device, width, height, finger, size] of DEVICES) {
  test(`${device} ${width}x${height} (${finger ? "finger" : "mouse"}): every fold head is ${size}px and wholly the finger's, and nothing beside one is taken`, async (t) => {
    const app = await openApp({ width, height, hover: !finger, signal: t.signal });
    try {
      const s = seed(app.hub);
      const scenes = [
        ["home", null, ["Snoozed", "Settled"], true],
        ["busy", s.busy, ["Settled", "Snoozed", "Settled"], true],
        ["quiet", s.quiet, ["Settled", "Snoozed", "Settled"], false],
      ];
      for (const [mode, theme] of [["ink", "dark"], ["paper", "light"]]) {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.app.r27') && __pill.the().status.caughtUp`, 30_000);
        if (finger) await coarse(app);
        assert.equal(await app.run(`matchMedia('(pointer:coarse)').matches`), finger, "the pointer this frame is measured with");
        assert.equal(await app.run(`document.querySelector('.app.r27').classList.contains('phn')`), device === "phone", "the phone's frame only on the phone");
        await app.run(`__pill.the().until((s) => !!s.member)`);
        assert.equal(await app.run(`__pill.the().setMemberUiPrefs({ hide_settled_outcomes: false, hide_settled_threads: false, hide_settled_discussions: false }).answer.then((a) => a.ok)`), true);
        for (const [scene, project, names, populated] of scenes) {
          const what = `${device} ${theme} ${scene}`;
          await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
          await app.until(`(() => { const f = [...document.querySelectorAll('.app.r27 > .col .tfl')].map((t) => t.getAttribute('aria-label') || t.querySelector('.fh')?.textContent.replace(/[0-9\\s]+$/, '').trim()); return ${J(names)}.every((n) => f.includes(n)) && document.querySelectorAll('.app.r27 > .col .tfl').length === ${names.length}; })()`, 20_000);
          const rows = await app.run(`document.querySelectorAll('.app.r27 > .col > section:not(.tfl) li.trw').length`);
          if (populated) assert.ok(rows > 0, `${what}: the list has rows above its folds`);
          else assert.equal(rows, 0, `${what}: Discussions is empty, its head followed by its folds`);
          if (!populated) assert.equal(await app.run(`document.querySelectorAll('.app.r27 > .col section[aria-label="Outcomes"] ol.ord li.og').length`), 0, `${what}: Outcomes shows only its Settled fold`);
          await sleep(300);
          const p = await app.run(PROBE);
          const at = J({ folds: p.folds, gaps: p.gaps });
          assert.equal(p.folds.length, names.length, `${what}: every fold measured: ${at}`);
          for (const f of p.folds) {
            assert.equal(f.cl, size, `${what}: ${f.name}'s row is ${size}px: ${at}`);
            assert.equal(f.fh, size, `${what}: ${f.name}'s button is ${size}px: ${at}`);
            assert.ok(f.inside, `${what}: ${f.name}'s button lies within its row: ${at}`);
          }
          // Option A (waves/active #37062): with rows above it the first fold stands 8px under the list, its 1px hairline
          // at its top and 8px more to its head (17px in all); folds that follow stand 2px apart, with no line between.
          // (`gaps.first` is read less the hairline's 8px where the list has rows, so 0 either way.)
          assert.ok(p.gaps.first.length > 0 && p.gaps.first.every((g) => g === 0), `${what}: 8px from a list with rows to its first fold's hairline, flush under an empty one: ${at}`);
          assert.ok(p.gaps.next.length > 0 && p.gaps.next.every((g) => g === 2), `${what}: 2px from fold to fold: ${at}`);
          assert.deepEqual(p.fh.slice(0, 12), [], `${what}: points of a fold head that a finger meets elsewhere (${p.fh.length} in all; checked ${J(p.checked)})`);
          assert.deepEqual(p.above.slice(0, 12), [], `${what}: points just above a fold's row that the fold took (${p.above.length} in all)`);
          assert.deepEqual(p.beside.slice(0, 12), [], `${what}: points of a control beside a fold that the fold took (${p.beside.length} in all; checked ${J(p.checked)})`);
          if (!populated) {
            for (const half of ["Discussions", "Outcomes"]) {
              assert.ok(p.checked.some((c) => c.startsWith("beside ") && c.includes(`: ${half}`)), `${what}: ${half}' fold button is checked beside its fold: ${J(p.checked)}`);
            }
            assert.ok(p.checked.some((c) => c.includes(": New discussion (")), `${what}: New discussion is checked beside its fold: ${J(p.checked)}`);
          }
          if (SHOTS) {
            await app.run(`(() => { const t = document.querySelector('.app.r27 > .col .tfl'); let s = t.parentElement; while (s && !/(auto|scroll)/.test(getComputedStyle(s).overflowY)) s = s.parentElement; if (s) s.scrollTop += t.getBoundingClientRect().top - s.getBoundingClientRect().top - 160; return true; })()`);
            await sleep(400);
            await app.shot(join(SHOTS, `${device}-${theme}-${scene}.png`));
          }
        }
      }
    } finally {
      await app.close();
    }
  });
}
