#!/usr/bin/env node
// The Compacted divider (waves/active #45320, owner round 2: "a line break like the model switch and in the middle show
// Compacted: 472k -> 27k"; #55741: no dash while the after is not known; UI Quality Gate, layers 1 and 3): a turn whose
// context the harness compacted twice on the way (demo/seed.mjs `compactionWork`), drawn in the real app on the demo hub:
//   full     437,000 tokens brought down to 23,000 (with a trigger and a summary the divider leaves out);
//   pending  263,000 tokens brought down to a figure not known yet (`after` 0).
//
// Checked in Chrome (the mouse at Desktop, a finger at Tablet and Phone), each divider:
//   a. two dividers, their words exactly "Compacted: 437k → 23k" and "Compacted from 263k", nothing to press open (no
//      caret, no aria-expanded), both whole in the frame shot;
//   b. two 1px hairlines, equal and not empty, the divider spanning the turn's column (the last run of work's row);
//   c. the label at the centre, in tabular figures, on one line, nothing overflowing the column or the thread;
//   d. a separator named in words ("Compacted: 437k to 23k tokens", "Compacted from 263k tokens"), the exact counts and
//      the time in the label's title;
//   e. hovered (Desktop) or focused, the label stays as it is: no clock in its place;
//   f. under a finger the label takes a press 44px tall;
//   g. the keyboard's focus shows (Desktop): the label tinted, clear of both rules, no outline, nothing moved; and the
//      arrow stands further from each count than a word's space;
//   h. right to left (Desktop), the words keep their order and the counts still read left to right (437k, the arrow,
//      23k), centred between equal rules.
// Shot at Desktop (1440x900, mouse; and right to left, and focused, in Dark), Tablet (834x1194, finger) and Phone
// (390x844, finger), in Dark (ink) and Light (paper).
//
//   CHROME=/path/to/chrome node test/compaction-row-shots.mjs --out /tmp/cmp-shots [--stamp "<branch> <sha>"]
//
// Exits 1 when a check fails (its shots are written first).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openAppWithRoom as openApp } from "./browser.mjs";

const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/cmp-shots");
const STAMP = arg("--stamp", "");
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false, phone: false },
  { name: "tablet", width: 834, height: 1194, finger: true, phone: false },
  { name: "phone", width: 390, height: 844, finger: true, phone: true },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];
/** The dividers the turn draws, in order: what each one's words, name and title say. */
const DIVIDERS = [
  { name: "full", text: "Compacted: 437k \u2192 23k", lead: "Compacted: ", counts: "437k \u2192 23k", aria: "Compacted: 437k to 23k tokens", title: "437,000 \u2192 23,000 tokens \u00b7 " },
  { name: "pending", text: "Compacted from 263k", lead: "Compacted from ", counts: "263k", aria: "Compacted from 263k tokens", title: "263,000 tokens before compaction \u00b7 " },
];
const ROWS = `[...document.querySelectorAll('.th .msgs .tdiv.cmp')]`;
const row = (i) => `${ROWS}[${i}]`;
const MSGS = `document.querySelector('.th .msgs')`;
const frames = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`;
const turnOver = (id) => `(() => { const r = __pill.the().row('thread', ${J(id)}); return !!r && !r.turn && r.state !== 'running'; })()`;

const manifest = { stamp: STAMP, shots: [], checks: [] };
const check = (name, ok, detail = "") => {
  manifest.checks.push({ name, ok: !!ok, ...(detail ? { detail } : {}) });
  console.log(`${ok ? "CHECK ok" : "CHECK FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

/** The `i`th divider as drawn: its rules, its label, the last run of work's row, and what overflows. */
const measure = (i) => `(() => {
  const d = ${row(i)};
  if (!d) return null;
  const r = (e) => { if (!e) return null; const x = e.getBoundingClientRect(); return { l: Math.round(x.left * 10) / 10, r: Math.round(x.right * 10) / 10, t: Math.round(x.top * 10) / 10, w: Math.round(x.width * 10) / 10, h: Math.round(x.height * 10) / 10 }; };
  const rules = [...d.querySelectorAll(':scope>.tdiv-r')], label = d.querySelector(':scope>.tdiv-l');
  const sep = d.querySelector('[role=separator]'), work = [...document.querySelectorAll('.th .msgs .btw[data-work]')].pop();
  const drawn = label?.querySelector('[aria-hidden=true]'), msgs = ${MSGS};
  return {
    text: drawn ? drawn.textContent.replace(/\\s+/g, ' ').trim() : null,
    caret: !!d.querySelector('.chv, [aria-expanded]'),
    // Whole in the frame: inside the thread's scroller and the screen.
    seen: (() => { const x = d.getBoundingClientRect(), s = msgs.getBoundingClientRect(); return x.top >= Math.max(0, s.top) && x.bottom <= Math.min(innerHeight, s.bottom); })(),
    div: r(d), rules: rules.map(r), label: r(label), work: r(work),
    ruleBg: rules.map((x) => getComputedStyle(x).backgroundColor),
    nums: label ? getComputedStyle(label).fontVariantNumeric : null,
    // One line: the drawn words' own height (the label's scrollWidth counts a finger's wider tap area, board9a ::after).
    wraps: drawn ? (() => { const g = document.createRange(); g.selectNodeContents(drawn); return new Set([...g.getClientRects()].map((x) => Math.round(x.top))).size > 1 || r(drawn).h > 24; })() : null,
    overflow: { msgs: msgs.scrollWidth - msgs.clientWidth, page: document.documentElement.scrollWidth - innerWidth },
    sep: sep ? { aria: sep.getAttribute('aria-label') } : null,
    title: label?.getAttribute('title') ?? null, aria: label?.getAttribute('aria-label') ?? null, tab: label?.tabIndex ?? null,
    after: label ? (() => { const a = getComputedStyle(label, '::after'); return { top: a.top, bottom: a.bottom, content: a.content }; })() : null,
    opacity: drawn ? getComputedStyle(drawn).opacity : null,
  };
})()`;

/** The checks every divider passes, in either direction. */
function shape(where, m, want) {
  check(`${where}: its words "${want.text}", nothing to press open, whole in the frame`, m && m.text === want.text && !m.caret && m.seen, J({ text: m?.text, caret: m?.caret, seen: m?.seen }));
  check(`${where}: two 1px hairlines, equal and not empty`, m && m.rules.length === 2 && m.rules.every((x) => x.h === 1 && x.w >= 16) && Math.abs(m.rules[0].w - m.rules[1].w) <= 1 && m.ruleBg.every((c) => c !== "rgba(0, 0, 0, 0)"), J({ rules: m?.rules, bg: m?.ruleBg }));
  check(`${where}: the divider spans the turn's column (the run of work's row)`, m?.work && Math.abs(m.div.l - m.work.l) <= 1 && Math.abs(m.div.r - m.work.r) <= 1, J({ div: m?.div, work: m?.work }));
  check(`${where}: the label at the centre`, m && Math.abs((m.label.l + m.label.r) / 2 - (m.div.l + m.div.r) / 2) <= 1, J({ label: m?.label, div: m?.div }));
  check(`${where}: tabular figures, one line, nothing overflowing`, m && /tabular-nums/.test(m.nums) && !m.wraps && m.overflow.msgs <= 0 && m.overflow.page <= 0, J({ nums: m?.nums, wraps: m?.wraps, overflow: m?.overflow }));
}

let failed = false;
for (const f of FRAMES) {
  const where = `${f.name} ${f.width}x${f.height}${f.finger ? " finger" : ""}`;
  const app = await openApp({ width: f.width, height: f.height, hover: !f.finger });
  try {
    if (f.finger) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.phone, screenWidth: f.width, screenHeight: f.height });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.until(`screen.width === ${f.width} && matchMedia('(pointer: coarse)').matches`, 5_000);
    }
    const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Transcript paging", harness: "claude-code" }).answer`);
    if (!made?.ok) throw new Error(`thread.create: ${J(made)}`);
    const thread = made.output.row.id;
    await app.until(`!!__pill.the().row('thread', ${J(thread)})`);
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
    await app.until(`!!document.querySelector('#th-title')`, 15_000);
    const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(thread)}, text: "show me a compaction" }).answer`);
    if (!sent?.ok) throw new Error(`thread.send: ${J(sent)}`);
    await app.until(`(__pill.the().thread(${J(thread)})?.pieces ?? []).filter((p) => p.entry?.kind === 'compaction').length >= ${DIVIDERS.length} && ${turnOver(thread)}`, 60_000);
    await app.until(`${ROWS}.length >= ${DIVIDERS.length}`, 15_000);
    await app.run(`(() => { const s = ${MSGS}, a = ${row(0)}.getBoundingClientRect(), b = ${row(DIVIDERS.length - 1)}.getBoundingClientRect(); s.scrollTop += (a.top + b.bottom) / 2 - s.getBoundingClientRect().top - s.clientHeight / 2; s.dispatchEvent(new Event('scroll')); return true; })()`);
    await app.run(frames);
    await sleep(400);

    const setMode = (m) => app.run(`(() => { document.documentElement.dataset.mode = ${J(m)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(m)})); return true; })()`);

    const drawn = await app.run(`${ROWS}.length`);
    check(`${where}: ${DIVIDERS.length} dividers, one a compaction`, drawn === DIVIDERS.length, J({ drawn }));
    for (const [i, want] of DIVIDERS.entries()) {
      const at = `${where} ${want.name}`;
      const m = await app.run(measure(i));
      console.log(`measured: ${at} ${J(m)}`);
      shape(at, m, want);
      check(`${at}: a separator named in words; the exact counts, then when, in the label's title`, m?.sep?.aria === want.aria && m.aria === want.aria && (m.title ?? "").startsWith(want.title) && m.title.length > want.title.length && m.tab === 0, J({ sep: m?.sep, aria: m?.aria, title: m?.title, tab: m?.tab }));
      if (f.finger) check(`${at}: the label takes a finger's 44px press`, m && m.after?.content !== "none" && m.label.h - parseFloat(m.after.top) - parseFloat(m.after.bottom) >= 44, J({ label: m?.label, after: m?.after }));
      // Hovered (or, under a finger, focused), it stays as it is: no clock takes its place.
      if (f.finger) await app.run(`(${row(i)}.querySelector('.tdiv-l').focus({ preventScroll: true }), true)`);
      else {
        const p = await app.run(`(() => { const b = ${row(i)}.querySelector('.tdiv-l').getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
      }
      await app.run(frames);
      await sleep(250);
      const held = await app.run(measure(i));
      check(`${at}: ${f.finger ? "focused" : "hovered"}, the label stays "${want.text}"`, held?.text === want.text && held.opacity === "1", J({ text: held?.text, opacity: held?.opacity }));
    }
    await app.run(`(document.activeElement?.blur?.(), true)`);
    if (!f.finger) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
    await app.run(frames);
    await sleep(150);

    if (f.name === "desktop") {
      // The keyboard's focus is seen, though the app draws no focus outline anywhere (no-focus-outline.css).
      const look = (i) => app.run(`(() => {
        const d = ${row(i)}, l = d.querySelector('.tdiv-l'), c = getComputedStyle(l), b = l.getBoundingClientRect(), [x, y] = [...d.querySelectorAll('.tdiv-r')].map((e) => e.getBoundingClientRect());
        return { on: l.matches(':focus-visible'), color: c.color, bg: c.backgroundColor, outline: c.outlineStyle, clear: [b.left - x.right, y.left - b.right].map((n) => Math.round(n * 10) / 10), at: [b.left, b.top, b.width, b.height, d.getBoundingClientRect().height].map((n) => Math.round(n * 10) / 10) };
      })()`);
      await setMode("ink");
      await app.run(frames);
      for (const [i, want] of DIVIDERS.entries()) {
        const rest = await look(i);
        await app.run(`(${row(i)}.querySelector('.tdiv-l').focus({ preventScroll: true, focusVisible: true }), true)`);
        await app.run(frames);
        const on = await look(i);
        check(`${where} ${want.name}: the keyboard's focus shows, clear of the rules, nothing moved`, !rest.on && on.on && on.bg !== rest.bg && on.color !== rest.color && on.outline === "none" && on.clear.every((n) => n >= 4) && J(on.at) === J(rest.at), J({ rest, on }));
      }
      await app.shot(join(OUT, "compacted-desktop-dark-focus.png"));
      manifest.shots.push({ name: "compacted-desktop-dark-focus.png", frame: f.name, width: f.width, height: f.height, finger: false, theme: "dark", focus: true });
      await app.run(`(document.activeElement?.blur?.(), true)`);
      // Between a count's last letter and the arrow's box: a word's space and 2px, either side.
      const gaps = await app.run(`(() => {
        const a = ${row(0)}.querySelector('.cmp-arw'), d = ${row(0)}.querySelector('.cmp-delta'), b = a.getBoundingClientRect();
        const w = document.createTreeWalker(d, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.data.trim() && !a.contains(n) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) }), box = (n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect(); };
        const from = box(w.nextNode()), to = box(w.nextNode()), c = document.createElement('canvas').getContext('2d');
        c.font = getComputedStyle(d).font;
        return { before: Math.round((b.left - from.right) * 10) / 10, after: Math.round((to.left - b.right) * 10) / 10, space: Math.round(c.measureText(' ').width * 10) / 10 };
      })()`);
      check(`${where} full: the arrow stands clear of both counts, evenly`, gaps.before >= gaps.space + 1.5 && Math.abs(gaps.before - gaps.after) <= 0.5, J(gaps));
      await app.run(frames);
      await sleep(150);
    }

    for (const [mode, theme] of MODES) {
      await setMode(mode);
      await app.run(frames);
      await sleep(250);
      const name = `compacted-${f.name}-${theme}.png`;
      await app.shot(join(OUT, name));
      manifest.shots.push({ name, frame: f.name, width: f.width, height: f.height, finger: f.finger, theme });
    }

    if (f.name === "desktop") {
      // Right to left: the page's own direction, as a right-to-left language sets it.
      await app.run(`(document.documentElement.dir = 'rtl', true)`);
      await app.run(frames);
      await sleep(250);
      for (const [i, want] of DIVIDERS.entries()) {
        const at = `${where} rtl ${want.name}`;
        const rm = await app.run(measure(i));
        console.log(`measured: ${at} ${J(rm)}`);
        shape(at, rm, want);
        const rtl = await app.run(`(() => {
          const d = ${row(i)}.querySelector('.cmp-delta'), cs = getComputedStyle(d), a = d.querySelector('.cmp-arw')?.getBoundingClientRect();
          const text = (n, k) => { const r = document.createRange(); r.setStart(n, k); r.setEnd(n, k + 1); return Math.round(r.getBoundingClientRect().left); };
          const w = document.createTreeWalker(d, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.data.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) }), t = w.nextNode();
          const lead = ${row(i)}.querySelector('.tdiv-l>[aria-hidden=true]').firstChild;
          return { direction: cs.direction, unicodeBidi: cs.unicodeBidi, firstLeft: text(t, 0), arrowLeft: a ? Math.round(a.left) : null, text: d.textContent, lead: lead.data, leadLeft: text(lead, 0), leadEnd: text(lead, lead.data.trimEnd().length - 1), deltaLeft: Math.round(d.getBoundingClientRect().left) };
        })()`);
        console.log(`measured: ${at} delta ${J(rtl)}`);
        check(`${at}: the counts stay left to right, isolated`, rtl.direction === "ltr" && rtl.unicodeBidi === "isolate", J(rtl));
        // An arrow only between two counts: the before to its left, the after to its right.
        check(`${at}: the counts read "${want.counts}"`, rtl.text === want.counts && (want.counts.includes("\u2192") ? rtl.arrowLeft !== null && rtl.firstLeft < rtl.arrowLeft : rtl.arrowLeft === null), J(rtl));
        // English words keep their order: the lead (its colon after the word), then the counts, never the other way round.
        check(`${at}: reads "${want.text}", the lead before the counts`, rtl.lead === want.lead && rtl.leadLeft < rtl.leadEnd && rtl.leadEnd < rtl.deltaLeft, J(rtl));
      }
      await setMode("ink");
      await app.run(frames);
      await sleep(200);
      await app.shot(join(OUT, "compacted-desktop-dark-rtl.png"));
      manifest.shots.push({ name: "compacted-desktop-dark-rtl.png", frame: f.name, width: f.width, height: f.height, finger: false, theme: "dark", rtl: true });
      await app.run(`(document.documentElement.removeAttribute('dir'), true)`);
      await app.run(frames);
    }
  } catch (e) {
    failed = true;
    console.error(`${where}: ${e?.stack ?? e}`);
    await app.shot(join(OUT, `compacted-${f.name}-error.png`)).catch(() => {});
  } finally {
    await app.close();
  }
}

writeFileSync(join(OUT, "manifest.json"), J(manifest, null, 2));
const bad = manifest.checks.filter((c) => !c.ok);
console.log(`${manifest.shots.length} shots, ${manifest.checks.length} checks, ${bad.length} failed`);
process.exit(failed || bad.length ? 1 : 0);
