// A run's fold line (`.th .wkh > .fold.wk`, rendered by Thread.tsx `Work` for a turn's run and `RunView` for a
// sub-agent's steps): its chevron close to its words. A 14px track holding the 14px chevron with no dead pixel, then a
// 4px gap, so the words start 18px in. Measured on the real app against a real hub, on a turn of work that ended
// (demo/seed.mjs `liveWork`) and on a sub-agent's run screen (`actionLanguageWork`, run `run_al1`), folded and opened,
// Dark and Light, left to right and right to left, at a desk (fine pointer), an iPad either way round and a phone
// (coarse pointer): the chevron sits at the fold's start edge and mirrors right to left, the time stays at the line's end
// on its words' first baseline, nothing spills from the line, a desk's fold keeps its 32px line and a finger's (an
// iPad's as well as a phone's) is a 44px target. A phone's summary that wraps keeps its chevron and its time on its first
// line. `PILL_SHOTS=<dir>` writes a picture of every frame for review.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LIVE_ASK = "Show me live work";
const ACTION_LANGUAGE_ASK = "show me the action language";
const RUN = "run_al1";

const FRAMES = [
  { name: "desktop-1440x900", width: 1440, height: 900, finger: false, phone: false },
  { name: "ipad-landscape-1366x1024", width: 1366, height: 1024, finger: true, phone: false },
  { name: "ipad-portrait-834x1194", width: 834, height: 1194, finger: true, phone: false },
  { name: "phone-390x844", width: 390, height: 844, finger: true, phone: true },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];
const DIRS = ["ltr", "rtl"];

const lastAgent = `[...document.querySelectorAll('.th article.ag')].at(-1)`;
/** The turn's run fold (Work) and its opened list. */
const WORK = { fold: `${lastAgent}?.querySelector('.btw:not(.sab):not(.btw-one) > .wkh > .fold.wk')`, list: `${lastAgent}?.querySelector('.btw:not(.sab):not(.btw-one) > .wl')`, timed: true };
/** The sub-agent run screen's steps fold (RunView) and its opened list. */
const RUNVIEW = { fold: `document.querySelector('.th-run-flow .btw:not(.btw-one) > .wkh > .fold.wk')`, list: `document.querySelector('.th-run-flow .btw:not(.btw-one) > .wl#run-steps')`, timed: false };
const settle = (app) => app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);

/**
 * The fold line laid out, in its own direction: its grid, the chevron's box and turn, where the words start, the time's
 * level and end, its target, whether the line spills (the line and its run, +1px, as timestamps.test.mjs `overflow`).
 */
const geometry = (fold) => `(() => {
  const f = ${fold}; const h = f.closest('.wkh'); const btw = h.closest('.btw'); const ic = f.querySelector(':scope > .ic'); const w = f.querySelector(':scope > .wkt'); const t = h.querySelector(':scope > .rt');
  const cs = getComputedStyle(f); const hs = getComputedStyle(h); const rtl = hs.direction === 'rtl';
  const fr = f.getBoundingClientRect(); const ir = ic.getBoundingClientRect(); const wr = w.getBoundingClientRect(); const hr = h.getBoundingClientRect();
  const pane = h.closest('.msgs') ?? document.querySelector('.th .msgs'); const pr = pane.getBoundingClientRect();
  const first = (e) => { const g = document.createRange(); g.selectNodeContents(e); return g.getClientRects()[0] ?? null; };
  const wf = first(w); const tr = t ? t.getBoundingClientRect() : null; const tf = t ? first(t) : null;
  const x = (v) => Math.round(v * 100) / 100;
  // The fold's start edge and the line's end edge, inline: right to left they are on the other side.
  const start = rtl ? fr.right - parseFloat(cs.paddingRight) : fr.left + parseFloat(cs.paddingLeft);
  const end = rtl ? hr.left + parseFloat(hs.paddingLeft) : hr.right - parseFloat(hs.paddingRight);
  const tm = getComputedStyle(ic).transform;
  const turn = tm === 'none' ? [1, 0, 0, 1] : tm.slice(tm.indexOf('(') + 1, -1).split(',').slice(0, 4).map((v) => Math.round(parseFloat(v) * 1000) / 1000 + 0);
  return {
    pointer: matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine',
    phone: !!document.querySelector('.app.phn'),
    mode: document.documentElement.dataset.mode ?? null,
    dir: rtl ? 'rtl' : 'ltr',
    expanded: f.getAttribute('aria-expanded'),
    gap: cs.columnGap,
    track: cs.gridTemplateColumns.split(' ')[0],
    icon: [x(ir.width), x(ir.height)],
    iconAt: x(rtl ? start - ir.right : ir.left - start),
    caretToText: x(rtl ? ir.left - wr.right : wr.left - ir.right),
    textAt: x(rtl ? start - wr.right : wr.left - start),
    // The chevron on the words' first line: their centres level (the 14px chevron 3px down a 20px line).
    iconLine: wf ? x((ir.top + ir.bottom) / 2 - (wf.top + wf.bottom) / 2) : null,
    turn,
    target: x(fr.height),
    timed: !!tf,
    level: tf && wf ? x(wf.bottom - tf.bottom) : null,
    atEnd: tr ? Math.abs((rtl ? tr.left : tr.right) - end) <= 1 : null,
    apart: tr ? (rtl ? tr.right <= fr.left + 0.5 : tr.left >= fr.right - 0.5) : null,
    spill: [h, btw].some((e) => e.scrollWidth > e.clientWidth + 1) || hr.left < pr.left - 1 || hr.right > pr.right + 1,
    wraps: wf ? wr.height > wf.height * 1.5 : false,
    lines: wf ? Math.round(wr.height / parseFloat(getComputedStyle(w).lineHeight)) : 0,
  };
})()`;

/** The chevron's turn as a 2x2 matrix [a, b, c, d]: folded it points along the words, opened it points down. */
const TURNS = {
  ltr: { false: [1, 0, 0, 1], true: [0, 1, -1, 0] }, // none; rotate(90deg)
  rtl: { false: [-1, 0, 0, 1], true: [0, 1, 1, 0] }, // scaleX(-1); rotate(-90deg) scaleX(-1)
};

/** Everything one frame of the fold must hold, Work or RunView. */
function check(g, f, mode, dir, want, where, timed) {
  assert.equal(g.pointer, f.finger ? "coarse" : "fine", `${where}: the pointer asked for`);
  assert.equal(g.phone, f.phone, `${where}: the layout asked for (phone frame or not)`);
  assert.equal(g.mode, mode, `${where}: the theme asked for`);
  assert.equal(g.dir, dir, `${where}: the direction asked for`);
  assert.equal(g.expanded, want, `${where}: the fold's state`);
  assert.equal(g.gap, "4px", `${where}: a 4px gap`);
  assert.equal(g.track, "14px", `${where}: a 14px track`);
  assert.deepEqual(g.icon, [14, 14], `${where}: the chevron 14px wide, no dead pixel in its track`);
  assert.ok(Math.abs(g.iconAt) <= 0.5, `${where}: the chevron at the fold's start edge: ${g.iconAt}`);
  assert.ok(Math.abs(g.caretToText - 4) <= 0.5, `${where}: 4px from chevron to words: ${g.caretToText}`);
  assert.ok(Math.abs(g.textAt - 18) <= 0.5, `${where}: the words 18px in: ${g.textAt}`);
  assert.ok(g.iconLine !== null && Math.abs(g.iconLine) <= 2.5, `${where}: the chevron level with the words' first line: ${g.iconLine}`);
  assert.deepEqual(g.turn, TURNS[dir][want], `${where}: the chevron's turn ${dir} ${want === "true" ? "opened" : "folded"}`);
  assert.equal(g.spill, false, `${where}: nothing spills from the line: ${J(g)}`);
  if (f.finger) assert.ok(g.target >= 44 - 0.5, `${where}: a finger's fold a 44px target: ${g.target}`);
  else assert.ok(Math.abs(g.target - 32) <= 0.5, `${where}: a desk's fold keeps its 32px line: ${g.target}`);
  if (timed) {
    assert.ok(g.timed, `${where}: the ended run is timed`);
    assert.ok(g.level !== null && Math.abs(g.level) <= 0.5, `${where}: its time on its words' first baseline: ${g.level}`);
    assert.ok(g.atEnd && g.apart, `${where}: its time at the line's end, apart from its words: ${J(g)}`);
  }
}

test("the work fold's track, gap, coarse target and right-to-left turn are in the design CSS, in logical properties", () => {
  const css = readFileSync(resolve(here, "../src/design/thread-tools.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = css.match(/\.th \.wkh>\.fold\.wk\{([^}]*)\}/);
  assert.ok(rule, "the fold line's rule is there");
  assert.match(rule[1], /grid-template-columns:14px minmax\(0,1fr\)/);
  assert.match(rule[1], /column-gap:4px/);
  assert.match(css, /\.th \.wkh>\.fold\.wk>\.ic\{width:14px\}/);
  assert.match(css, /@media \(pointer:coarse\)\{\.th \.wkh>\.fold\.wk\{min-height:44px\}\}/, "a finger's fold is 44px tall");
  assert.match(css, /\.th \.wkh>\.fold\.wk>\.chv:is\(\[dir=rtl\],\[dir=rtl\] \*\)\{transform:rotate\(0deg\) scaleX\(-1\)\}/);
  assert.match(css, /\.th \.wkh>\.fold\.wk\[aria-expanded=true\]>\.chv:is\(\[dir=rtl\],\[dir=rtl\] \*\)\{transform:rotate\(-90deg\) scaleX\(-1\)\}/);
  // No physical side on the line: right to left its edges are the other way round.
  const wkh = [...css.matchAll(/([^{}]*\.wkh[^{}]*)\{([^}]*)\}/g)];
  assert.ok(wkh.length >= 4, "the line's rules are there");
  for (const [, sel, body] of wkh) assert.doesNotMatch(body, /(?:^|;)\s*(?:padding|margin|border)-(?:left|right)\s*:|(?:^|;)\s*(?:left|right)\s*:|text-align:(?:left|right)/, `${sel.trim()}: logical sides only`);
});

/** Opens the app on a new thread that asks `text`, waits for its turn to end; the thread's id. */
async function endedTurn(app, title, text, ready) {
  const made = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(title)}, harness: "claude-code" }).answer`);
  assert.equal(made.ok, true, J(made));
  const thread = made.output.row.id;
  await app.until(`!!__pill.the().row('thread', ${J(thread)})`);
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!document.querySelector('#th-title')`, 15_000);
  const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(thread)}, text: ${J(text)} }).answer`);
  assert.equal(sent.ok, true, J(sent));
  await app.until(ready, 45_000);
  await app.until(`!__pill.the().row('thread', ${J(thread)})?.turn && __pill.the().row('thread', ${J(thread)})?.state !== 'running'`, 60_000);
  return thread;
}

/** Every frame, theme, direction and state of one fold: measured, checked, pictured. */
async function sweep(app, thread, run, at, label, extra) {
  const OUT = process.env.PILL_SHOTS || "";
  if (OUT) await mkdir(OUT, { recursive: true });
  const base = `http://127.0.0.1:${app.port}/`;
  const screen = `{ kind: "thread", id: ${J(thread)}${run ? `, run: ${J(run)}` : ""} }`;
  const seen = [];
  // Desks first: Chrome headless keeps a touch screen's pointer once touch emulation is on.
  for (const f of FRAMES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: app.scale, mobile: f.finger });
    if (f.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const [mode, theme] of MODES) {
      await app.send("Page.navigate", { url: `${base}?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      await app.run(`__pill.go({ project: null, screen: ${screen} }, { replace: true })`);
      await app.until(`!!${at.fold}`, 20_000);
      for (const dir of DIRS) {
        await app.run(`(${dir === "rtl" ? `document.documentElement.dir = "rtl"` : `document.documentElement.removeAttribute("dir")`}, true)`);
        for (const state of ["collapsed", "expanded"]) {
          const want = state === "expanded" ? "true" : "false";
          if ((await app.run(`${at.fold}.getAttribute('aria-expanded')`)) !== want) {
            await app.run(`${at.fold}.click()`);
            await app.until(`${at.fold}.getAttribute('aria-expanded') === ${J(want)} && ${want === "true" ? "!!" : "!"}${at.list}`, 10_000);
          }
          await app.run(`(${at.fold}.scrollIntoView({ block: 'center' }), true)`);
          await settle(app);
          await sleep(300);
          const g = await app.run(geometry(at.fold));
          const where = `${label} ${f.name} ${theme} ${dir} ${state}`;
          seen.push({ where, ...g });
          console.log(`${where}: ${J(g)}`);
          check(g, f, mode, dir, want, where, at.timed);
          if (OUT) await app.shot(join(OUT, `${label}-${f.name}-${theme}-${dir}-${state}.png`));
        }
        if (extra) await extra(app, f, mode, theme, dir, OUT);
      }
      await app.run(`(document.documentElement.removeAttribute("dir"), true)`);
    }
  }
  assert.ok(seen.some((g) => g.phone), "the phone frame drew the phone's layout");
  assert.ok(seen.some((g) => g.dir === "rtl"), "right to left was drawn");
  return seen;
}

test("the work fold: chevron 4px from its words, a finger's 44px target, mirrored right to left, every size, Dark and Light", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const thread = await endedTurn(app, "Work fold gap", LIVE_ASK, `!!${WORK.fold}`);
    let wrapped = 0;
    // A phone's summary long enough to wrap (spec §4): the run's own words, lengthened in place for the measure and put
    // back, so the check never rests on how long the seed's summary happens to be.
    const wrap = async (app, f, mode, theme, dir, OUT) => {
      if (!f.phone) return;
      if ((await app.run(`${WORK.fold}.getAttribute('aria-expanded')`)) !== "false") {
        await app.run(`${WORK.fold}.click()`);
        await app.until(`${WORK.fold}.getAttribute('aria-expanded') === 'false'`, 10_000);
      }
      const put = await app.run(`(() => { const n = [...${WORK.fold}.querySelector(':scope > .wkt').childNodes].find((n) => n.nodeType === 3); if (!n) return false; window.__wkWords = n.data; n.data = n.data + ', then read every file the build touched and ran the whole suite again'; return true; })()`);
      assert.ok(put, "the summary's words are a text node");
      try {
        await app.run(`(${WORK.fold}.scrollIntoView({ block: 'center' }), true)`);
        await settle(app);
        await sleep(150);
        const g = await app.run(geometry(WORK.fold));
        const where = `work-fold phone wrapped ${theme} ${dir}`;
        console.log(`${where}: ${J(g)}`);
        assert.ok(g.wraps && g.lines >= 2, `${where}: the summary wraps: ${J(g)}`);
        check(g, f, mode, dir, "false", where, true);
        wrapped++;
        if (OUT) await app.shot(join(OUT, `work-fold-${f.name}-${theme}-${dir}-wrapped.png`));
      } finally {
        await app.run(`(() => { const n = [...${WORK.fold}.querySelector(':scope > .wkt').childNodes].find((n) => n.nodeType === 3); if (n && window.__wkWords != null) n.data = window.__wkWords; return true; })()`);
      }
    };
    await sweep(app, thread, null, WORK, "work-fold", wrap);
    assert.equal(wrapped, MODES.length * DIRS.length, "the wrapped phone summary measured in every theme and direction");
  } finally {
    await app.close();
  }
});

test("the run screen's steps fold (RunView): the same chevron, gap, targets and turn as the work fold", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const thread = await endedTurn(app, "Run fold gap", ACTION_LANGUAGE_ASK, `!!${lastAgent}?.querySelector('.mc[data-kind=subagent]')`);
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)}, run: ${J(RUN)} } })`);
    await app.until(`!!${RUNVIEW.fold}`, 20_000);
    await sweep(app, thread, RUN, RUNVIEW, "run-fold");
  } finally {
    await app.close();
  }
});
