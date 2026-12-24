// The sidebar's frame right to left, in the real app (itm_01MABWK50YHF71B67JRMC12ECK, waves/active #42685), for the UI
// Quality Gate's Step 3 audit and the owner's sign-off. Desktop 1440x900 (a mouse), an iPad held both ways (1366x1024
// and 834x1194, a finger), an iPad with a Magic Keyboard's trackpad (1366x1024) and a phone (390x844), each in Ink
// (dark) and Paper (light), left to right and right to left:
//   - open: the rail on the start edge, the column after it, the pane's 1px rule on its start edge; the column's start
//     inset (E), its end inset, the head's and the foot's insets and the edge strip's reach past the column the same
//     in both directions, measured from the column's own start and end;
//   - its edge: a drag toward the column's end widens it (leftward, right to left), and the arrow key that way too;
//   - folded (`.sb-off`): the pull strip and its tab on the window's start edge, its chevron pointing in, the pane past
//     the strip; a pull inward opens the column as wide as the pull, and the tab follows a short pull inward;
//   - the phone: the drawer, and a row in an open fold swiped toward its start, its tray on the row's end with no outer
//     gap and its 6px inside, the row's face giving way from its own start edge (`--swf`).
// What each measured goes to notes.json, a contact sheet per view and theme (both directions) to sheet-*.png; it exits
// 1 when a reading is wrong.
//
//   CHROME=… node test/sidebar-rtl-frame-shots.mjs <folder>

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const made = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const root = resolve(process.argv[2] ?? "sidebar-rtl-frame-shots");
mkdirSync(root, { recursive: true });

const VIEWS = [
  { view: "desktop", width: 1440, height: 900, finger: false },
  { view: "ipad-landscape", width: 1366, height: 1024, finger: true },
  { view: "ipad-trackpad", width: 1366, height: 1024, finger: false, trackpad: true },
  { view: "ipad-portrait", width: 834, height: 1194, finger: true },
  { view: "phone", width: 390, height: 844, finger: true },
];
const TRACKPAD = "--blink-settings=primaryHoverType=1,availableHoverTypes=2,primaryPointerType=2,availablePointerTypes=6";

const APP = `document.querySelector('.app.r27')`;
const SPLIT = `document.querySelector('.app.r27 > .sb-split')`;
const PULL = `document.querySelector('.app.r27 > .sb-pull')`;
const COL = `document.querySelector('.app.r27 > .col')`;
const OFF = `${APP}.classList.contains('sb-off')`;
const COLW = `Math.round(${COL}.getBoundingClientRect().width)`;
const frames = (n = 3) => `new Promise((r) => { let i = ${n}; const f = () => (--i ? requestAnimationFrame(f) : r(true)); requestAnimationFrame(f); })`;
const near = (a, b, d = 1) => a !== null && b !== null && Math.abs(a - b) <= d;

/** Home's Threads given a Settled fold to open on the phone, and enough rows to swipe. */
function seed(app) {
  const hub = app.hub;
  const id = (name, args) => made(cmd(hub, name, args));
  const home = ["Plan the offsite", "Book flights to Tallinn", "Renew the domain", "Tax documents", "Gym schedule", "Read the RFC draft"].map((title) => id("thread.create", { title, harness: "claude-code" }));
  for (const t of home.slice(0, 3)) cmd(hub, "thread.archive", { thread: t });
}

/** The open frame as drawn: every inset measured from the column's own start and end, in the words' direction. */
const OPEN = `(() => {
  const r2 = (n) => Math.round(n * 2) / 2;
  const a = ${APP}, col = ${COL}, rail = a.querySelector(':scope > .rail'), main = a.querySelector(':scope > :is(.main,.th)'), sh = a.querySelector(':scope > .sh'), sft = a.querySelector(':scope > .sft'), split = ${SPLIT};
  if (!col || !rail || !main) return null;
  const rtl = getComputedStyle(a).direction === 'rtl';
  const b = (e) => e.getBoundingClientRect();
  const cb = b(col), rb = b(rail), mb = b(main);
  const W = innerWidth;
  // From the window's start edge (right, right to left) and the column's.
  const fromStart = (x) => r2(rtl ? W - x : x);
  const cs = (e) => getComputedStyle(e);
  const words = [...col.querySelectorAll('section:not(.tfl) li.trw > .row > .one')].find((o) => o.checkVisibility());
  let E = null;
  if (words) { const rg = document.createRange(); rg.selectNodeContents(words); const wb = rg.getBoundingClientRect(); E = r2(rtl ? cb.right - wb.right : wb.left - cb.left); }
  const sb = split ? b(split) : null;
  return {
    rtl,
    rail: { start: fromStart(rtl ? rb.right : rb.left), end: fromStart(rtl ? rb.left : rb.right) },
    col: { start: fromStart(rtl ? cb.right : cb.left), end: fromStart(rtl ? cb.left : cb.right), padS: parseFloat(cs(col).paddingInlineStart), padE: parseFloat(cs(col).paddingInlineEnd), padL: parseFloat(cs(col).paddingLeft), padR: parseFloat(cs(col).paddingRight) },
    main: { start: fromStart(rtl ? mb.right : mb.left), ruleStart: parseFloat(cs(main).borderInlineStartWidth), ruleL: parseFloat(cs(main).borderLeftWidth), ruleR: parseFloat(cs(main).borderRightWidth) },
    sh: sh ? { padS: parseFloat(cs(sh).paddingInlineStart), padE: parseFloat(cs(sh).paddingInlineEnd) } : null,
    sft: sft ? { padS: parseFloat(cs(sft).paddingInlineStart), padE: parseFloat(cs(sft).paddingInlineEnd) } : null,
    E,
    // How far the edge strip reaches past the column's end edge, and where its line is drawn from the column's end.
    split: sb ? { past: r2(rtl ? cb.left - sb.left : sb.right - cb.right), w: r2(sb.width) } : null,
    frame: { padS: parseFloat(cs(a).paddingInlineStart), padE: parseFloat(cs(a).paddingInlineEnd) },
    textAlign: cs(col).textAlign,
    overflowX: document.documentElement.scrollWidth - W,
  };
})()`;

/** Folded: the strip, its tab and its chevron on the window's start edge, the pane past it. */
const FOLDED = `(() => {
  const r2 = (n) => Math.round(n * 2) / 2;
  const a = ${APP}, p = ${PULL};
  if (!p) return null;
  const g = p.querySelector('.sb-grip'), svg = g.querySelector('svg'), main = a.querySelector(':scope > :is(.main,.th)');
  const rtl = getComputedStyle(a).direction === 'rtl';
  const W = innerWidth;
  const pb = p.getBoundingClientRect(), gb = g.getBoundingClientRect(), mb = main.getBoundingClientRect();
  const gs = getComputedStyle(g);
  const t = getComputedStyle(svg).transform;
  return {
    rtl,
    strip: { start: r2(rtl ? W - pb.right : pb.left), w: r2(pb.width) },
    tab: { start: r2(rtl ? pb.right - gb.right : gb.left - pb.left), w: r2(gb.width), h: r2(gb.height), openSide: rtl ? parseFloat(gs.borderRightWidth) : parseFloat(gs.borderLeftWidth), farSide: rtl ? parseFloat(gs.borderLeftWidth) : parseFloat(gs.borderRightWidth), roundFar: rtl ? gs.borderTopLeftRadius : gs.borderTopRightRadius, squareNear: rtl ? gs.borderTopRightRadius : gs.borderTopLeftRadius },
    chevron: t === 'none' ? 'none' : t,
    main: { start: r2(rtl ? W - mb.right : mb.left) },
    clear: r2(rtl ? gb.left - mb.right : mb.left - gb.right),
  };
})()`;

/** One pointer's events on `el`, in one task, each `[type, dx]` from the element's middle. */
const PT = (el, steps, kind) => `(() => { const t = ${el}; const r = t.getBoundingClientRect(); const x0 = r.left + r.width / 2, y = r.top + r.height / 2;
  for (const [type, dx] of ${J(steps)}) t.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 7, pointerType: '${kind}', isPrimary: true, clientX: x0 + dx, clientY: y }));
  return x0; })()`;
const key = (k) => `(${SPLIT}.focus(), ${SPLIT}.dispatchEvent(new KeyboardEvent('keydown', { key: ${J(k)}, bubbles: true, cancelable: true })), true)`;

async function at(app, v, mode, dir) {
  await app.send("Emulation.setTouchEmulationEnabled", v.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  const media = (hover, pointer) => ["hover", "any-hover"].map((name) => ({ name, value: hover })).concat(["pointer", "any-pointer"].map((name) => ({ name, value: pointer })));
  if (!v.trackpad) await app.send("Emulation.setEmulatedMedia", { features: v.finger ? media("none", "coarse") : media("hover", "fine") });
  await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 2, mobile: v.width <= 600 });
  // No width chosen and nothing folded, read as the page loads: forgotten before it does.
  await app.run(`(() => { try { localStorage.removeItem('pill.sidebar.width.v1'); localStorage.removeItem('pill.sidebar.collapsed.v1'); } catch {} return true; })()`);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}&load=${++loads}#/` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  if (dir === "rtl") await app.run(`(document.documentElement.dir = 'rtl', true)`);
  await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
}
let loads = 0;

const taken = [];
const wrong = [];
const notes = [];
const sheets = [];
async function shot(app, name) {
  await app.run(`document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 350))).then(() => true)`);
  const { data } = await app.send("Page.captureScreenshot", { format: "png" });
  const file = join(root, `${name}.png`);
  writeFileSync(file, Buffer.from(data, "base64"));
  taken.push(file);
  return file;
}
const tagOf = (v) => `${v.width}x${v.height}${v.trackpad ? "-coarse-trackpad" : v.finger ? "-coarse" : "-fine"}`;

for (const v of VIEWS) {
  const app = await openApp(v.trackpad ? { width: v.width, height: v.height, chrome: [TRACKPAD] } : { width: v.width, height: v.height, hover: !v.finger });
  const phone = v.view === "phone";
  try {
    seed(app);
    for (const mode of ["ink", "paper"]) {
      const theme = mode === "ink" ? "dark" : "light";
      const pics = [];
      const read = {};
      for (const dir of ["ltr", "rtl"]) {
        const tag = (what) => `${v.view}-${tagOf(v)}-${theme}-${dir}-${what}`;
        const fail = (what, x) => wrong.push(`${tag(what)}: ${x}`);
        const rtl = dir === "rtl";
        try {
          await at(app, v, mode, dir);
          if (!phone) {
            await app.until(`!!${COL} && !!${SPLIT} && document.querySelectorAll('.app.r27 > .col section:not(.tfl) li.trw').length >= 2`, 20_000);
            await wait(500);
            // Open.
            const o = await app.run(OPEN);
            read[dir] = { open: o };
            notes.push({ shot: tag("open"), reading: o });
            if (!o) fail("open", "no frame");
            else {
              if (o.rtl !== rtl) fail("open", `direction ${o.rtl ? "rtl" : "ltr"}`);
              if (!near(o.rail.start, 0)) fail("open", `the rail ${o.rail.start}px from the window's start edge`);
              if (!(o.col.start >= o.rail.end - 0.5)) fail("open", `the column (${o.col.start}) over the rail (${o.rail.end})`);
              if (!(o.main.start >= o.col.end - 0.5)) fail("open", `the pane (${o.main.start}) over the column (${o.col.end})`);
              if (o.main.ruleStart !== 1) fail("open", `the pane's start rule ${o.main.ruleStart}px`);
              if ((rtl ? o.main.ruleR : o.main.ruleL) !== 1 || (rtl ? o.main.ruleL : o.main.ruleR) !== 0) fail("open", `the pane's rule on the wrong side: left ${o.main.ruleL}, right ${o.main.ruleR}`);
              if (o.textAlign !== "start") fail("open", `the column's words align ${o.textAlign}`);
              if (o.overflowX > 0) fail("open", `the page ${o.overflowX}px wider than the window`);
            }
            pics.push({ label: `${dir.toUpperCase()} · open`, file: await shot(app, tag("open")) });
            // Its edge: the arrow toward the column's end widens it; a drag that way too.
            const w0 = await app.run(COLW);
            await app.run(key(rtl ? "ArrowLeft" : "ArrowRight"));
            await app.run(frames());
            const w1 = await app.run(COLW);
            notes.push({ shot: tag("key"), reading: { w0, w1 } });
            if (w1 - w0 !== 16) fail("key", `the arrow toward the end made it ${w1 - w0}px wider (want 16)`);
            await app.run(key("0"));
            await app.until(`${COLW} === ${w0}`, 5_000).catch(() => {});
            const kind = v.finger ? "touch" : "mouse";
            const out = rtl ? -40 : 40;
            await app.run(PT(SPLIT, [["pointerdown", 0], ["pointermove", out / 4], ["pointermove", out]], kind));
            await app.run(frames());
            const mid = await app.run(COLW);
            // The edge has moved with the column; the release is read where the last move left it.
            await app.run(PT(SPLIT, [["pointerup", 0]], kind));
            await app.run(frames());
            const w2 = await app.run(COLW);
            notes.push({ shot: tag("drag"), reading: { w0, mid, w2 } });
            if (!near(w2 - w0, 40)) fail("drag", `a 40px drag toward the column's end made it ${w2 - w0}px wider (mid-drag ${mid - w0})`);
            await app.run(key("0"));
            await app.until(`${COLW} === ${w0}`, 5_000).catch(() => {});
            await app.run(`(${SPLIT}?.blur(), true)`);
            // Folded.
            await app.run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\\\', ctrlKey: true, bubbles: true }))`);
            await app.until(`${OFF} && !!${PULL} && !document.documentElement.dataset.resizing`, 5_000);
            await wait(400);
            const f = await app.run(FOLDED);
            read[dir].folded = f;
            notes.push({ shot: tag("folded"), reading: f });
            if (!f) fail("folded", "no strip");
            else {
              if (!near(f.strip.start, 0)) fail("folded", `the strip ${f.strip.start}px from the window's start edge`);
              if (!near(f.tab.start, 0)) fail("folded", `the tab ${f.tab.start}px off the strip's start`);
              if (f.tab.openSide !== 0 || f.tab.farSide !== 1) fail("folded", `the tab's open side ${f.tab.openSide}px, its far side ${f.tab.farSide}px`);
              if (f.tab.squareNear !== "0px" || f.tab.roundFar === "0px") fail("folded", `the tab's corners: near ${f.tab.squareNear}, far ${f.tab.roundFar}`);
              if (rtl ? !/^matrix\(-1, 0, 0, 1,/.test(f.chevron) : f.chevron !== "none") fail("folded", `its chevron ${f.chevron}`);
              const want = v.finger || v.trackpad ? 44 : 16;
              if (!near(f.main.start, want)) fail("folded", `the pane ${f.main.start}px from the window's start edge (want ${want})`);
              if (!(f.clear >= 1)) fail("folded", `the tab ${-f.clear}px over the pane`);
            }
            pics.push({ label: `${dir.toUpperCase()} · folded`, file: await shot(app, tag("folded")) });
            // A short pull inward: the tab follows it, into the window.
            const pin = rtl ? -30 : 30;
            await app.run(PT(PULL, [["pointerdown", 0], ["pointermove", pin / 2], ["pointermove", pin]], kind));
            await app.run(frames());
            const nudge = await app.run(`({ dx: parseFloat(${PULL}.style.getPropertyValue('--pull-dx')) || 0, moved: (() => { const p = ${PULL}.getBoundingClientRect(), g = ${PULL}.querySelector('.sb-grip').getBoundingClientRect(); return Math.round(${rtl ? "p.right - g.right" : "g.left - p.left"}); })() })`);
            notes.push({ shot: tag("pull-nudge"), reading: nudge });
            if (!((rtl ? -nudge.dx : nudge.dx) > 4) || !(nudge.moved > 0)) fail("pull-nudge", `the tab follows ${J(nudge)} (want it moved inward)`);
            pics.push({ label: `${dir.toUpperCase()} · folded, pulled 30px`, file: await shot(app, tag("pull-nudge")) });
            await app.run(`(${PULL}.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 7, pointerType: '${kind}' })), true)`);
            await app.run(frames());
            // A pull 300px in opens the column as wide as the pull, past the rail and the gap.
            const geo = await app.run(`(() => { const r = ${PULL}.getBoundingClientRect(); return { left: r.left, right: r.right, mid: r.left + r.width / 2 }; })()`);
            const far = rtl ? -300 : 300;
            await app.run(PT(PULL, [["pointerdown", 0], ["pointermove", far / 3], ["pointermove", far], ["pointerup", far]], kind));
            await app.until(`!${OFF} && !!${SPLIT}`, 5_000).catch(() => {});
            await app.run(frames());
            const inward = rtl ? geo.right - (geo.mid + far) : geo.mid + far - Math.max(0, geo.left);
            const gap = v.width >= 768 && v.width <= 1199 ? 20 : 0;
            const pulled = await app.run(`({ off: ${OFF}, w: ${COLW} })`);
            notes.push({ shot: tag("pull-open"), reading: { ...pulled, inward, want: Math.round(inward - 52 - gap) } });
            if (pulled.off || !near(pulled.w, Math.round(inward - 52 - gap), 1.5)) fail("pull-open", `a 300px pull inward: ${J(pulled)} (want open, ${Math.round(inward - 52 - gap)}px)`);
            await app.run(key("0"));
            await app.run(`(${SPLIT}?.blur(), true)`);
          } else {
            // The phone: its drawer, then a row in an open fold swiped toward its start.
            const BACK = `document.querySelector('.main .pgh button[aria-label="Back"], .main .u-bar button[aria-label="Back"]')`;
            await app.until(`!!document.querySelector('.app.side .col li.trw') || !!${BACK}`, 20_000);
            await app.run(`(document.querySelector('.app.side') || ${BACK}?.click(), true)`);
            await app.until(`document.querySelectorAll('.app.r27 > .col section:not(.tfl) li.trw').length >= 2`, 20_000);
            await wait(500);
            const d = await app.run(`(() => { const col = ${COL}, cb = col.getBoundingClientRect(), o = [...col.querySelectorAll('section:not(.tfl) li.trw > .row > .one')].find((x) => x.checkVisibility()); const rg = document.createRange(); rg.selectNodeContents(o); const wb = rg.getBoundingClientRect(); const rtl = getComputedStyle(col).direction === 'rtl'; return { rtl, E: Math.round((rtl ? innerWidth - wb.right : wb.left) * 2) / 2, textAlign: getComputedStyle(col).textAlign, overflowX: document.documentElement.scrollWidth - innerWidth }; })()`);
            read[dir] = { drawer: d };
            notes.push({ shot: tag("drawer"), reading: d });
            if (d.textAlign !== "start") fail("drawer", `the column's words align ${d.textAlign}`);
            if (d.overflowX > 0) fail("drawer", `the page ${d.overflowX}px wider than the window`);
            pics.push({ label: `${dir.toUpperCase()} · drawer`, file: await shot(app, tag("drawer")) });
            await app.run(`(() => { for (const b of document.querySelectorAll('.app.r27 > .col .tfl > .cl > .fh[aria-expanded=false]')) b.click(); return true; })()`);
            await app.until(`!!document.querySelector('.app.r27 > .col .tfl-body li.trw')`, 10_000);
            const ROW = `document.querySelector('.app.r27 > .col .tfl-body li.trw')`;
            await app.run(`(${ROW}.scrollIntoView({ block: 'center' }), true)`);
            await wait(300);
            // Toward its start: leftward, rightward right to left; past half its tray, so it stays open.
            const way = rtl ? 1 : -1;
            await app.run(PT(`${ROW}.querySelector(':scope > .row')`, [["pointerdown", 0], ["pointermove", way * 14], ["pointermove", way * 80], ["pointermove", way * 150], ["pointerup", way * 150]], "touch"));
            await app.until(`${ROW}.dataset.sw === 'open'`, 5_000).catch(() => {});
            await wait(400);
            const s = await app.run(`(() => { const li = ${ROW}, ra = li.querySelector(':scope > .ra'), face = li.querySelector(':scope > .row'); const lb = li.getBoundingClientRect(), tb = ra.getBoundingClientRect(), fb = face.getBoundingClientRect(), cs = getComputedStyle(ra); const rtl = getComputedStyle(li).direction === 'rtl'; const r2 = (n) => Math.round(n * 2) / 2;
              return { sw: li.dataset.sw ?? null, rtl, trayToEnd: r2(rtl ? tb.left - lb.left : lb.right - tb.right), outer: parseFloat(rtl ? cs.paddingLeft : cs.paddingRight), inner: parseFloat(rtl ? cs.paddingRight : cs.paddingLeft), padE: parseFloat(cs.paddingInlineEnd), padS: parseFloat(cs.paddingInlineStart), swf: parseFloat(li.style.getPropertyValue('--swf')) || null, faceRoom: Math.round(rtl ? fb.right - lb.left : lb.right - fb.left), overlap: r2(rtl ? tb.right - fb.left : fb.right - tb.left) }; })()`);
            read[dir].swipe = s;
            notes.push({ shot: tag("swipe"), reading: s });
            if (s.sw !== "open") fail("swipe", `the row did not stay open: ${J(s)}`);
            if (!near(s.trayToEnd, 0)) fail("swipe", `the tray ${s.trayToEnd}px short of the row's end`);
            if (s.outer !== 0 || s.inner !== 6 || s.padE !== 0 || s.padS !== 6) fail("swipe", `the tray's outer ${s.outer}px, inner ${s.inner}px (want 0 and 6)`);
            if (s.swf === null) fail("swipe", "no --swf");
            if (s.overlap > 1) fail("swipe", `the face ${s.overlap}px under the tray`);
            pics.push({ label: `${dir.toUpperCase()} · open fold, row swiped`, file: await shot(app, tag("swipe")) });
          }
        } catch (e) {
          wrong.push(`${tag("run")}: ${String(e.stack ?? e).slice(0, 400)}`);
          console.log(`missed ${tag("run")}: ${String(e.message ?? e).slice(0, 300)}`);
        }
      }
      // Right to left as left to right, measured from the column's own start and end.
      const L = read.ltr, R = read.rtl;
      const tag = `${v.view}-${tagOf(v)}-${theme}`;
      if (L?.open && R?.open) {
        const pairs = [
          ["E", L.open.E, R.open.E],
          ["column's start inset", L.open.col.padS, R.open.col.padS],
          ["column's end inset", L.open.col.padE, R.open.col.padE],
          ["column's start", L.open.col.start, R.open.col.start],
          ["column's end", L.open.col.end, R.open.col.end],
          ["pane's start", L.open.main.start, R.open.main.start],
          ["head's start inset", L.open.sh?.padS ?? null, R.open.sh?.padS ?? null],
          ["head's end inset", L.open.sh?.padE ?? null, R.open.sh?.padE ?? null],
          ["foot's start inset", L.open.sft?.padS ?? null, R.open.sft?.padS ?? null],
          ["foot's end inset", L.open.sft?.padE ?? null, R.open.sft?.padE ?? null],
          ["edge's reach past the column", L.open.split?.past ?? null, R.open.split?.past ?? null],
        ];
        for (const [what, l, r] of pairs) if (!near(l, r)) wrong.push(`${tag}: ${what} ${l} left to right, ${r} right to left`);
      }
      if (L?.folded && R?.folded) {
        for (const [what, l, r] of [["strip", L.folded.strip.w, R.folded.strip.w], ["tab", L.folded.tab.w, R.folded.tab.w], ["pane's start", L.folded.main.start, R.folded.main.start]]) if (!near(l, r)) wrong.push(`${tag} folded: ${what} ${l} left to right, ${r} right to left`);
      }
      if (L?.drawer && R?.drawer && !near(L.drawer.E, R.drawer.E)) wrong.push(`${tag}: the drawer's E ${L.drawer.E} left to right, ${R.drawer.E} right to left`);
      if (L?.swipe && R?.swipe) for (const k of ["trayToEnd", "outer", "inner", "faceRoom"]) if (!near(L.swipe[k], R.swipe[k])) wrong.push(`${tag} swipe: ${k} ${L.swipe[k]} left to right, ${R.swipe[k]} right to left`);
      sheets.push({ name: `sheet-rtl-frame-${v.view}-${theme}`, v, pics });
    }
  } catch (e) {
    wrong.push(`${v.view}: ${String(e.stack ?? e).slice(0, 400)}`);
    console.log(`missed ${v.view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

// A contact sheet per view and theme: each picture under its state's name, both directions side by side.
if (sheets.some((s) => s.pics.length)) {
  const app = await openApp({ width: 1600, height: 1000, bare: true });
  try {
    for (const s of sheets) {
      if (!s.pics.length) continue;
      const per = s.v.width <= 600 ? 4 : s.v.width < 1000 ? 4 : 3;
      const w = Math.round(1560 / per) - 16;
      const html = `<!doctype html><body style="margin:0;padding:20px;background:#888;font:600 15px system-ui;color:#111"><h1 style="margin:0 0 12px;font-size:20px">${s.name} · ${s.v.width}×${s.v.height}${s.v.trackpad ? " trackpad" : s.v.finger ? " coarse" : " fine"}</h1><div style="display:grid;grid-template-columns:repeat(${per},${w}px);gap:16px">${s.pics.map((p) => `<figure style="margin:0"><figcaption style="margin:0 0 6px">${p.label}</figcaption><img style="display:block;width:100%" src="data:image/png;base64,${readFileSync(p.file).toString("base64")}"></figure>`).join("")}</div></body>`;
      await app.send("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
      await app.send("Page.navigate", { url: "about:blank" });
      await wait(300);
      const { frameTree } = await app.send("Page.getFrameTree", {});
      await app.send("Page.setDocumentContent", { frameId: frameTree.frame.id, html });
      await app.run(`Promise.all([...document.images].map((i) => i.decode())).then(() => true)`);
      const h = await app.run(`Math.ceil(document.documentElement.scrollHeight)`);
      const { data } = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1600, height: h, scale: 1 } });
      writeFileSync(join(root, `${s.name}.png`), Buffer.from(data, "base64"));
    }
  } catch (e) {
    notes.push({ sheet: String(e.message ?? e).slice(0, 300) });
  } finally {
    await app.close();
  }
}

writeFileSync(join(root, "notes.json"), J({ taken: taken.length, wrong, notes }, null, 2));
for (const w of wrong) console.log(`FAIL ${w}`);
console.log(`shots: ${taken.length} taken, ${wrong.length} wrong`);
process.exit(taken.length && !wrong.length ? 0 : 1);
