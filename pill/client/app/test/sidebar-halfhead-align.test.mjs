// The halves' heads in the sidebar (S8, `HalfHead`), drawn: Outcomes' grip and Discussions' grip and + end on the
// column's end edge with the rest of the sidebar (a nav row's count, a thread's time, a project's menu, New thread,
// Health), and Discussions' grip stands right up against its + (the owner's iPad report, waves/active #32216). Held on
// every surface the sidebar is drawn on, Ink and Paper alike:
//
//   desktop      1440x900, a mouse that hovers: the grip takes no room at rest and opens to 24px on hover, the + never
//                moves; Outcomes' lone grip stands on the +'s middle; the grip's dots within 16px of the +.
//   iPad         1376x1032 (landscape, the report's) and 834x1194 (portrait), a finger: both 44px targets, end to end,
//                never over each other or past the column; the + and Outcomes' grip end where the rows' counts do;
//                the +'s 32px circle round the + itself.
//   phone        390x844, a finger: the same, on the phone's list.
//   Home         Threads alone (no grip), its + on the same end edge, desktop and phone.
//   edge         1024x768, a mouse (the column keeps no end padding there, and the resize strip takes its last 6px):
//                the +'s and the hovered Outcomes grip's last pixel are still theirs, never the strip's. Focused from
//                the keyboard they paint no ring (the owner's rule, design/no-focus-outline.css), so none is ever cut
//                by the scrolling column's edge: at 1024 (mouse), 834 and 390 (finger).
//
// PILL_SHOTS=<folder> writes a picture of each (`<surface>-<mode>.png`, the window, and `<surface>-<mode>-col.png`,
// the column's top at 2x). Every measure is said on a `geom:` line, so a run on the commit before says the old ones.
// PILL_MEASURE_ONLY=1 says them and asserts nothing (the commit before, measured for a comparison).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHOTS = process.env.PILL_SHOTS || "";
const MEASURE_ONLY = process.env.PILL_MEASURE_ONLY === "1";
// PILL_DIST: another build of the app to open (the commit before's, for the comparison); the usual dist otherwise.
const DIST = process.env.PILL_DIST || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const check = (ok, why) => {
  if (!MEASURE_ONLY) assert.ok(ok, why);
};

const MODES = ["ink", "paper"];
const HEAD = (h) => `document.querySelector('.col .hh[data-half="${h}"]')`;

// Every box the heads and the end edge are made of, in CSS px, from the column's content end (`end`, 0 on the edge,
// more inwards).
const GEOM = `(() => {
  const col = document.querySelector('.app > .col');
  if (!col) return null;
  const cs = getComputedStyle(col), cr = col.getBoundingClientRect();
  const edge = cr.right - parseFloat(cs.paddingRight) - parseFloat(cs.borderRightWidth);
  const end = (x) => x == null ? null : +(edge - x).toFixed(2);
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return r.width || r.height ? { left: +r.left.toFixed(2), right: +r.right.toFixed(2), top: +r.top.toFixed(2), bottom: +r.bottom.toFixed(2), width: +r.width.toFixed(2), height: +r.height.toFixed(2) } : null; };
  // A mark's ink, from its drawing in its 24-unit view (the view fills the svg's box): the grip's dots (x 9 and 15,
  // round, 2.2 across), the +'s bar (5.5 to 18.5, round ends, 2 across) and the project menu's three dots (x 6 to 18,
  // round, 2.4 across). Any other mark: its svg's box.
  const INK = { 'i-grip': [7.9, 16.1], 'i-plus': [4.5, 19.5], 'i-more': [4.8, 19.2] };
  const ink = (svg) => {
    if (!svg) return null;
    const use = svg.querySelector('use'), r = svg.getBoundingClientRect();
    if (!r.width) return null;
    const at = INK[(use && use.getAttribute('href') || '').slice(1)] || [0, 24], k = r.width / 24;
    const left = r.left + at[0] * k, right = r.left + at[1] * k;
    return { svg: { left: +r.left.toFixed(2), right: +r.right.toFixed(2) }, left: +left.toFixed(2), right: +right.toFixed(2), mid: +((left + right) / 2).toFixed(2) };
  };
  const text = (el) => { if (!el || !el.textContent.trim()) return null; const rg = document.createRange(); rg.selectNodeContents(el); const r = rg.getBoundingClientRect(); return r.width ? { left: +r.left.toFixed(2), right: +r.right.toFixed(2) } : null; };
  const head = (h) => {
    const e = document.querySelector('.col .hh[data-half="' + h + '"]');
    if (!e) return null;
    const g = e.querySelector('.hh-e > .hgr'), p = e.querySelector('.hh-e > .add');
    const gs = g && getComputedStyle(g), ps = p && getComputedStyle(p);
    const gi = g && gs.opacity !== '0' && box(g) ? ink(g.querySelector('svg')) : null, pi = p ? ink(p.querySelector('svg')) : null;
    // The +'s circle: its padding box (a clear border sets it off), as painted on a press or a hover.
    const pad = p && box(p) && { left: box(p).left + parseFloat(ps.borderLeftWidth), right: box(p).right - parseFloat(ps.borderRightWidth), top: box(p).top + parseFloat(ps.borderTopWidth), bottom: box(p).bottom - parseFloat(ps.borderBottomWidth) };
    return {
      head: box(e), padRight: parseFloat(getComputedStyle(e).paddingRight), gap: parseFloat(getComputedStyle(e.querySelector('.hh-e')).columnGap) || 0,
      grip: g ? { box: box(g), ink: gi, inkEnd: gi && end(gi.right), boxEnd: box(g) && end(box(g).right), opacity: +gs.opacity } : null,
      plus: p ? { box: box(p), ink: pi, inkEnd: pi && end(pi.right), boxEnd: end(box(p).right), clip: ps.backgroundClip, circle: pad && { width: +(pad.right - pad.left).toFixed(2), height: +(pad.bottom - pad.top).toFixed(2), mid: +((pad.left + pad.right) / 2).toFixed(2) } } : null,
      inkGap: gi && pi ? +(pi.left - gi.right).toFixed(2) : null,
    };
  };
  // The rest of the end edge, for the rhythm: a nav row's count (Routines, the Wiki; the Inbox's own badge is drawn on
  // its own edge), a thread's time, the project's menu, New thread, Health (their boxes, for the record).
  const counts = [...col.querySelectorAll(':scope > ul > li > .row > .rc')].map(text).filter(Boolean).map((t) => end(t.right));
  const times = [...col.querySelectorAll('li.trw > .tr-at')].slice(0, 3).map(text).filter(Boolean).map((t) => end(t.right));
  const pjm = ink(col.querySelector('.pj .ib svg'));
  const sh = document.querySelector('.app > .sh'), sft = document.querySelector('.app > .sft');
  const nt = sh && [...sh.querySelectorAll('.ib')].pop(), hm = sft && sft.querySelector('.hm');
  return {
    edge: +edge.toFixed(2), colRight: +cr.right.toFixed(2), padRight: parseFloat(cs.paddingRight), split: box(document.querySelector('.app > .sb-split')),
    outcomes: head('outcomes'), discussions: head('discussions'),
    rhythm: { counts, times, projectMenu: pjm && end(pjm.right), newThread: nt && ink(nt.querySelector('svg')) ? end(ink(nt.querySelector('svg')).right) : null, health: hm && box(hm) ? end(box(hm).right) : null },
    pointer: ['(any-hover: hover)', '(any-hover: none)', '(pointer: fine)', '(pointer: coarse)'].filter((q) => matchMedia(q).matches).join(' '),
    phone: !!document.querySelector('.app.phn'),
  };
})()`;

const overlap = (a, b) => !!a && !!b && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;

async function shoot(app, name, g) {
  if (!SHOTS) return;
  const full = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(full.data, "base64"));
  // The column's top, from the project's name to below Discussions' head: the heads' end edge, up close.
  const col = await app.run(`(() => { const c = document.querySelector('.app > .col'), r = c.getBoundingClientRect(); const d = document.querySelector('.col .hh[data-half="discussions"]'); const b = d ? d.getBoundingClientRect().bottom + 160 : r.top + 520; return { x: Math.max(0, r.left - 8), y: Math.max(0, r.top - 8), width: Math.min(r.width + 28, innerWidth - Math.max(0, r.left - 8)), height: Math.min(b, innerHeight) - Math.max(0, r.top - 8) }; })()`);
  const crop = await app.send("Page.captureScreenshot", { format: "png", clip: { ...col, scale: 1 } });
  writeFileSync(join(SHOTS, `${name}-col.png`), Buffer.from(crop.data, "base64"));
  void g;
}

async function open(app, { project = true, mode = "ink" } = {}) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.until(`__pill.the().status.caughtUp && !document.querySelector('.scr.app.isync')`, 30_000);
  if (project) {
    await app.run(`__pill.go({ project: ${J(app.world.projects[0])}, screen: { kind: "none" } })`);
    await app.until(`!!${HEAD("outcomes")} && !!${HEAD("discussions")}?.querySelector('.hh-e > .add')`, 15_000);
  } else {
    await app.run(`__pill.go({ screen: { kind: "none" } })`);
    await app.until(`!!${HEAD("discussions")}?.querySelector('.hh-e > .add') && !${HEAD("outcomes")}`, 15_000);
  }
  await sleep(400);
}

const say = (name, g) => console.log(`geom: ${name} ${J(g)}`);

/** The finger's rules, on any width the finger measures: both targets 44px, side by side, inside the column. */
function fingerHolds(name, g, { home = false } = {}) {
  check(/\(pointer: coarse\)/.test(g.pointer), `${name}: a finger (${g.pointer})`);
  const d = g.discussions, o = g.outcomes;
  for (const [what, b] of [["Discussions' +", d.plus.box], ...(home ? [] : [["Discussions' grip", d.grip.box], ["Outcomes' grip", o.grip.box]])]) {
    check(Math.abs(b.width - 44) <= 0.5 && Math.abs(b.height - 44) <= 0.5, `${name}: ${what} is a 44px target: ${J(b)}`);
    check(b.right <= g.colRight + 0.5, `${name}: ${what} stays inside the column (${b.right} past ${g.colRight})`);
    if (g.split) check(!overlap(b, g.split), `${name}: ${what} never enters the sidebar's edge strip: ${J({ b, split: g.split })}`);
  }
  if (!home) check(!overlap(d.grip.box, d.plus.box), `${name}: Discussions' grip and + never overlap: ${J({ grip: d.grip.box, plus: d.plus.box })}`);
  check(d.gap === 0 && d.padRight === 0, `${name}: the head keeps no end inset and no gap of its own: ${J({ gap: d.gap, padRight: d.padRight })}`);
  // The + ends about 16px in from the column's end, on the times' edge (its 32px circle 4px in from the end).
  check(d.plus.inkEnd >= 14.5 && d.plus.inkEnd <= 17, `${name}: the + ends about 16px in from the column's end: ${d.plus.inkEnd}`);
  check(d.plus.box.right >= g.edge - 0.5, `${name}: the +'s target reaches the column's end: ${d.plus.box.right} vs ${g.edge}`);
  // The project's menu ends there too (the phone's own head keeps its 4px).
  if (!g.phone) check(Math.abs(g.rhythm.projectMenu - 16) <= 2, `${name}: the project's menu ends about 16px in, on the same edge: ${g.rhythm.projectMenu}`);
  // The +'s circle, 32px, round the + itself.
  check(Math.abs(d.plus.circle.width - 32) <= 0.5 && Math.abs(d.plus.circle.height - 32) <= 0.5, `${name}: the +'s circle is 32px: ${J(d.plus.circle)}`);
  check(Math.abs(d.plus.circle.mid - d.plus.ink.mid) <= 0.75, `${name}: the +'s circle is round the +: ${d.plus.circle.mid} vs ${d.plus.ink.mid}`);
  check(d.plus.clip === "padding-box", `${name}: the circle painted in the padding box: ${d.plus.clip}`);
  if (home) return;
  check(Math.abs(o.grip.inkEnd - d.plus.inkEnd) <= 0.5, `${name}: Outcomes' grip ends where the + does: ${o.grip.inkEnd} vs ${d.plus.inkEnd}`);
  check(d.inkGap <= 24.5, `${name}: Discussions' grip right up against its +: ${d.inkGap}px between them (39.5 before)`);
}

/** What a press at a tool's last pixel (its right edge less 1, its middle) lands on: the tool itself, or what covers it. */
const HIT = (h, sel) => `(() => {
  const el = ${HEAD(h)}?.querySelector('.hh-e > ${sel}');
  if (!el) return null;
  const b = el.getBoundingClientRect(), at = document.elementFromPoint(b.right - 1, b.top + b.height / 2);
  return { right: +b.right.toFixed(2), width: +b.width.toFixed(2), it: !!at && at.closest('.hh-e > ${sel}') === el, strip: !!at && !!at.closest('.sb-split'), at: at ? at.tagName.toLowerCase() + (at.className && typeof at.className === 'string' ? '.' + at.className.trim().split(/\\s+/).join('.') : '') : null };
})()`;

/** A tool's focus ring, once focused from the keyboard: its outline, and where it would reach against the column's clip (its
 *  padding box, less a scrollbar). */
const RING = (h, sel) => `(() => {
  const el = ${HEAD(h)}?.querySelector('.hh-e > ${sel}'), col = document.querySelector('.app > .col');
  if (!el || !col) return null;
  const cs = getComputedStyle(el), b = el.getBoundingClientRect(), c = col.getBoundingClientRect();
  const out = Math.max(0, (parseFloat(cs.outlineOffset) || 0) + (parseFloat(cs.outlineWidth) || 0));
  return { focused: document.activeElement === el, visible: el.matches(':focus-visible'), style: cs.outlineStyle, offset: cs.outlineOffset, width: cs.outlineWidth, ringRight: +(b.right + out).toFixed(2), ringLeft: +(b.left - out).toFixed(2), clipRight: +(c.left + col.clientLeft + col.clientWidth).toFixed(2), clipLeft: +(c.left + col.clientLeft).toFixed(2) };
})()`;

/** Focuses a head's tool as a keyboard would (a key pressed first, so it is :focus-visible), Tab if need be. */
async function keyFocus(app, h, sel) {
  const key = async (k, code, vk) => {
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
  };
  await key("Shift", "ShiftLeft", 16);
  await app.run(`${HEAD(h)}?.querySelector('.hh-e > ${sel}')?.focus()`);
  await sleep(300);
  for (let i = 0; i < 120 && !(await app.run(`${HEAD(h)}?.querySelector('.hh-e > ${sel}')?.matches(':focus-visible') ?? false`)); i++) await key("Tab", "Tab", 9);
  await sleep(300);
}

for (const mode of MODES) {
  test(`desktop 1440 (${mode}): at rest the grip takes no room and the + ends on the rows' end edge; hovered, the grip opens to 24px beside it and the + never moves`, async (t) => {
    const app = await openApp({ width: 1440, height: 900, hover: true, dist: DIST, signal: t.signal });
    try {
      await open(app, { mode });
      check(await app.run(`matchMedia('(any-hover: hover) and (pointer: fine)').matches`), "a mouse that hovers");
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1420, y: 880 });
      await sleep(300);
      const rest = await app.run(GEOM);
      say(`desktop-${mode}-rest`, rest);
      await shoot(app, `desktop-1440-${mode}-rest`, rest);
      const d0 = rest.discussions;
      check(d0.grip.box === null || d0.grip.box.width <= 0.5, `the grip takes no room at rest: ${J(d0.grip.box)}`);
      check(d0.padRight === 0 && d0.gap === 0, `no end inset and no gap of the head's own: ${J({ padRight: d0.padRight, gap: d0.gap })}`);
      check(Math.abs(rest.edge - d0.plus.box.right - 4) <= 0.5, `the +'s 32px box ends 4px in from the column's end: ${d0.plus.box.right} vs ${rest.edge}`);
      check(d0.plus.inkEnd >= 14.5 && d0.plus.inkEnd <= 17, `the + ends about 16px in, on the counts' and times' edge: ${d0.plus.inkEnd}`);
      check(Math.abs(rest.rhythm.projectMenu - 16) <= 2, `the project's menu ends about 16px in, on the same edge: ${rest.rhythm.projectMenu}`);
      for (const c of rest.rhythm.counts) check(Math.abs(c - d0.plus.inkEnd) <= 1, `the + on the counts' end edge: ${d0.plus.inkEnd} vs ${c}`);

      for (const h of ["discussions", "outcomes"]) {
        const hb = (await app.run(GEOM))[h].head;
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: hb.left + 20, y: hb.top + hb.height / 2 });
        await sleep(400);
        check(await app.run(`${HEAD(h)}.matches(':hover')`), `${h}' head is hovered`);
        const on = await app.run(GEOM);
        say(`desktop-${mode}-hover-${h}`, on);
        await shoot(app, `desktop-1440-${mode}-hover-${h}`, on);
        const x = on[h];
        check(Math.abs(x.grip.box.width - 24) <= 0.5, `${h}: the grip opens to 24px: ${x.grip.box.width}`);
        if (h === "discussions") {
          const p0 = d0.plus.box, p1 = x.plus.box;
          check(Math.max(Math.abs(p0.left - p1.left), Math.abs(p0.right - p1.right), Math.abs(p0.top - p1.top)) <= 0.5, `the + never moves on hover: ${J({ p0, p1 })}`);
          check(!overlap(x.grip.box, x.plus.box), `the grip and the + never overlap: ${J({ grip: x.grip.box, plus: x.plus.box })}`);
          check(x.inkGap <= 16.5, `the grip's dots within 16px of the +: ${x.inkGap} (about 23 before)`);
        } else {
          // Alone, the grip stands on the +'s middle (16px in): the + is in the other head.
          const plusMid = d0.plus.ink.mid;
          check(Math.abs(x.grip.ink.mid - plusMid) <= 0.75, `Outcomes' grip on the +'s middle: ${x.grip.ink.mid} vs ${plusMid}`);
          check(x.grip.box.right <= on.edge + 0.5, `inside the column: ${x.grip.box.right} vs ${on.edge}`);
        }
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1420, y: 880 });
        await sleep(300);
      }
    } finally {
      await app.close();
    }
  });

  for (const [surface, width, height] of [["ipad-landscape", 1376, 1032], ["ipad-portrait", 834, 1194], ["phone", 390, 844]]) {
    test(`${surface} ${width}x${height} (${mode}), a finger: both 44px targets end to end inside the column, the + and Outcomes' grip on the counts' end edge, the grip against the +`, async (t) => {
      const app = await openApp({ width, height, dist: DIST, signal: t.signal });
      try {
        await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await sleep(200);
        await open(app, { mode });
        const g = await app.run(GEOM);
        say(`${surface}-${mode}`, g);
        await shoot(app, `${surface}-${width}x${height}-${mode}`, g);
        check(g.phone === (surface === "phone"), `${surface}: the ${surface === "phone" ? "phone's" : "desktop's"} frame`);
        fingerHolds(`${surface} ${mode}`, g);
      } finally {
        await app.close();
      }
    });
  }

  test(`Home (${mode}): Threads alone, no grip, its + on the same end edge (desktop and phone)`, async (t) => {
    for (const [surface, width, height] of [["desktop", 1440, 900], ["phone", 390, 844]]) {
      const app = await openApp({ width, height, hover: surface === "desktop", dist: DIST, signal: t.signal });
      try {
        if (surface === "phone") {
          await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
          await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
          await sleep(200);
        }
        await open(app, { project: false, mode });
        const g = await app.run(GEOM);
        say(`home-${surface}-${mode}`, g);
        await shoot(app, `home-${surface}-${width}x${height}-${mode}`, g);
        check(g.discussions.grip === null, `Home: no grip with one half: ${J(g.discussions.grip)}`);
        if (surface === "phone") fingerHolds(`Home phone ${mode}`, g, { home: true });
        else {
          check(Math.abs(g.edge - g.discussions.plus.box.right - 4) <= 0.5, `Home: the + ends 4px in from the column's end: ${g.discussions.plus.box.right} vs ${g.edge}`);
          check(g.discussions.plus.inkEnd >= 14.5 && g.discussions.plus.inkEnd <= 17, `Home: the + ends about 16px in: ${g.discussions.plus.inkEnd}`);
        }
      } finally {
        await app.close();
      }
    }
  });

  test(`edge (${mode}): a mouse at 1024x768 presses the + and Outcomes' grip to their last pixel, over the resize strip; focused from the keyboard they paint no ring (none to cut) at 1024, 834 and 390`, async (t) => {
    for (const [surface, width, height, finger] of [["desktop-1024", 1024, 768, false], ["ipad-portrait", 834, 1194, true], ["phone", 390, 844, true]]) {
      const app = await openApp({ width, height, hover: !finger, dist: DIST, signal: t.signal });
      try {
        if (finger) {
          await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
          await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
          await sleep(200);
        }
        await open(app, { mode });
        if (!finger) {
          check(await app.run(`matchMedia('(any-hover: hover) and (pointer: fine)').matches`), `${surface}: a mouse that hovers`);
          check(await app.run(`!!document.querySelector('.app > .sb-split')`), `${surface}: the resize strip is there`);
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: width - 20, y: height - 20 });
          await sleep(300);
          const plus = await app.run(HIT("discussions", ".add"));
          console.log(`hit: ${surface}-${mode} plus ${J(plus)}`);
          check(plus && plus.it && !plus.strip, `${surface}: the +'s last pixel is the +'s, not the strip's: ${J(plus)}`);
          const hb = (await app.run(GEOM)).outcomes.head;
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: hb.left + 20, y: hb.top + hb.height / 2 });
          await app.until(`(${HEAD("outcomes")}?.querySelector('.hh-e > .hgr')?.getBoundingClientRect().width ?? 0) >= 23.5`, 5_000).catch(() => {});
          const grip = await app.run(HIT("outcomes", ".hgr"));
          console.log(`hit: ${surface}-${mode} outcomes-grip ${J(grip)}`);
          check(grip && Math.abs(grip.width - 24) <= 0.5 && grip.it && !grip.strip, `${surface}: the hovered Outcomes grip's last pixel is the grip's, not the strip's: ${J(grip)}`);
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: width - 20, y: height - 20 });
          await sleep(300);
        }
        for (const [h, sel] of [["discussions", ".add"], ["outcomes", ".hgr"]]) {
          await keyFocus(app, h, sel);
          const r = await app.run(RING(h, sel));
          console.log(`ring: ${surface}-${mode} ${h} ${J(r)}`);
          check(r && r.focused && r.visible, `${surface}: ${h}' ${sel} focused from the keyboard (:focus-visible): ${J(r)}`);
          // No focus outlines anywhere in the app (owner, 2026-12-15; design/no-focus-outline.css): nothing painted,
          // so nothing for the column's edge to cut. Were one ever put back, it must stay whole inside the column.
          check(r.style === "none" || (r.ringRight <= r.clipRight + 0.5 && r.ringLeft >= r.clipLeft - 0.5), `${surface}: ${h}' focus paints no ring, or one whole inside the column: ${J(r)}`);
        }
      } finally {
        await app.close();
      }
    }
  });
}
