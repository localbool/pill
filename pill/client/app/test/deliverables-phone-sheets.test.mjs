// The Deliverable Surface's two sheets on a phone, under a real finger in Chrome (touch over CDP) on the demo hub with
// the File Format Showcase seeded: they are the kit's sheets (kit/sheetDrag.ts), as every sheet from the foot is.
//
//   - Notes stands at half or whole. It follows the finger: let go short of the kit's threshold it comes back; pulled
//     down past it, it goes from whole to half and from half away; pulled up by its grab it grows with the finger and
//     carries on to whole; held by its grab it goes both ways under the one finger. A press on its grab steps it
//     between the two, and put away it opens again at half. Whatever way it was moved, nothing the drag put on it is
//     left, and whole is whole on a phone (all of the body but 8px), not the phone's taller half. Whole, the 8px it
//     leaves and its corners show the surface's ground: the file is cut to under them once the sheet is there, and is
//     whole again under a finger.
//   - A note that comes in while a finger holds it (the record read again under it) never takes it from that finger.
//   - A note resolved while a finger pulls the sheet by its card takes the card, and that finger's lift, from the page: the
//     next finger's tap presses what it was aimed at (the grab, a note's Resolve or Reply; less motion asked for, too), the
//     sheet still under it, and springs the sheet back to its height; its pull takes the sheet on from where it was left.
//   - Taken while it is still on its way (a press on its grab still easing it up, a short lift still springing back),
//     it stays where it is under the finger, and its other height is counted from where it rests: mid-press it goes on
//     down to half, exactly; mid-spring-back, pulled down, it is put away (Review 1 #30808 P2-2). With less motion
//     asked for the drag lets go of the sheet at once, and the press a browser may send after that touch still never
//     steps it as well, however late a busy page gets to either (N4); a press of its own right after a drag steps it.
//   - Through Compare and back (Compare keeps Notes' open state but draws no panel and reserves no column), it comes
//     back at half and rises with the file whole, and the drag is on the sheet that is drawn (#30808 M1). A tablet
//     turned on its side while its sheet is whole and upright again: at half too.
//   - A note being written: on a phone the keys hold the sheet whole, and a pull down lets go of them and leaves it at
//     half; on a tablet upright the sheet is whole by its own height, and its note is still being written at half
//     (#30808 M2).
//   - On a tablet upright the surface is under 720px beside the threads, so Notes is that same sheet at its own half
//     (56%); on its side Notes is a rail beside the file, and no finger moves a rail.
//   - A workbook's filter list has the kit's grab and corners, rises from the foot, and pulled down by its top is
//     dismissed as Escape dismisses it; a pull that starts under its grab is the list's own. Pulled away and another
//     column's filter opened at once, it rises again as it first was (#30808 N5). On a tablet it is a box by its
//     column, with no grab.
//
// What the drag itself does with a finger's moves (thresholds, a flick, a second finger, less motion) is run with no
// page in `sheet-drag.test.mjs`; where a sheet's other height is, in `deliverables-surface.test.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { seedShowcase } from "../demo/deliverables-showcase.mjs";
import { cmd } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (what) => console.log(`step: ${what}`);
const SURFACE = "section.dlv:not([data-placement=inline])";
const NOTES = `${SURFACE} .dlv-notes`;
const FILTER = ".dlv-filter-pop";
/** The filter list that shows: one still in the page on its way out, or kept there closed, is not it. */
const SHOWN = `[...document.querySelectorAll(${JSON.stringify(FILTER)})].find((p) => p.getClientRects().length > 0 && !p.closest("[data-ending-style], [data-closed]"))`;

/** A finger from (x, y) by `dy` in `steps` moves `ms` apart; lifted there unless `held`. `id`: the finger's own. */
async function finger(app, x, y, dy, { steps = 12, ms = 16, held = false, id = 1 } = {}) {
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id }] });
  for (let i = 1; i <= steps; i++) {
    await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: Math.round(y + (dy * i) / steps), id }] });
    await sleep(ms);
  }
  if (!held) await lift(app);
}
const lift = (app) => app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
/** The finger already down at (x, from) drawn on to (x, to), `ms` between its moves; still held. */
async function draw(app, x, from, to, { steps = 12, ms = 30 } = {}) {
  for (let i = 1; i <= steps; i++) {
    await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: Math.round(from + ((to - from) * i) / steps), id: 1 }] });
    await sleep(ms);
  }
}
/** A press and its lift `hold` ms later at one place: a tap. `id`: the finger's own. */
async function tap(app, x, y, { id = 1, hold = 40 } = {}) {
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id }] });
  await sleep(hold);
  await lift(app);
}
/** Neither sheet is still moving by itself (its way in, its way to another height, the spring back). */
const still = (app) =>
  app.until(`document.getAnimations().every((a) => { const t = a.effect?.target; return a.playState !== "running" || !(t instanceof Element) || !t.matches(".dlv-notes, .dlv-filter-pop"); })`, 5_000);

/** The Notes sheet as it stands: its height against its body's, and what a drag may have left on it. */
const SHEET = `(() => {
  const s = document.querySelector(${J(SURFACE)});
  const a = s?.querySelector(".dlv-notes");
  if (!a) return { notes: s?.dataset.notes ?? null, sheet: s?.dataset.sheet ?? null, gone: true };
  const body = a.offsetParent.getBoundingClientRect();
  const r = a.getBoundingClientRect();
  const g = a.querySelector(".dlv-sheet-handle").getBoundingClientRect();
  const cs = getComputedStyle(a);
  const file = a.offsetParent.querySelector(":scope > .dlv-main");
  // Above the sheet, at three places across the body: whether what is met there is part of the file.
  const gap = r.top - body.top;
  const inGap = gap >= 2 ? [0.1, 0.5, 0.9].map((part) => { const at = document.elementFromPoint(body.left + body.width * part, body.top + gap / 2); return !!at && file.contains(at); }) : [];
  return {
    notes: s.dataset.notes,
    sheet: s.dataset.sheet,
    detent: a.dataset.detent,
    h: Math.round(r.height),
    top: Math.round(r.top - body.top),
    foot: Math.round(body.bottom - r.bottom),
    body: Math.round(body.height),
    grab: { x: Math.round(g.left + g.width / 2), y: Math.round(g.top + 10), h: Math.round(g.height), label: a.querySelector(".dlv-sheet-handle").getAttribute("aria-label") },
    corner: cs.borderTopLeftRadius,
    position: cs.position,
    cut: getComputedStyle(file).clipPath,
    fileInGap: inGap.some(Boolean),
    // Outside the curve of each top corner, 2px in from the sheet's side and under its top edge: the file, or not.
    fileInCorner: [r.left + 2, r.right - 2].some((x) => { const at = document.elementFromPoint(x, r.top + 2); return !!at && file.contains(at); }),
    settled: a.hasAttribute("data-settled"),
    pulled: Number.parseFloat(a.style.translate.split(" ")[1] ?? "") || 0,
    lifted: Number.parseFloat(a.style.getPropertyValue("--u-lift")) || 0,
    left: [a.style.translate, a.style.getPropertyValue("--u-lift"), a.style.transition].filter(Boolean).join(" | "),
  };
})()`;
/** Let go of: the drag's way back, or on to another height, is run and all it put on the sheet is off. */
const rested = async (app) => {
  await app.until(`(() => { const a = document.querySelector(${J(NOTES)}); return !a || (!a.hasAttribute("data-settled") && !a.hasAttribute("data-rising") && !a.style.translate && !a.style.transition && !a.style.getPropertyValue("--u-lift")); })()`, 4_000);
  await still(app);
};
const whole = (s) => s.body - 8;
const near = (a, b, by = 2) => Math.abs(a - b) <= by;
/**
 * A sheet held under a finger that went `travel` px has gone with it from where its drag began: Chrome hands a page a
 * finger's first move only once it is past the browser's own slop (about 15px), so that much of the way is not the
 * sheet's. More than half of it is, and never more than all.
 */
const followed = (moved, travel) => moved > travel / 2 && moved <= travel;
/** At rest at one of its heights (half is `part` of the body: 60% on a phone, 56% elsewhere), nothing of a drag left on it. */
function assertAt(s, which, what, part = 0.6) {
  assert.equal(s.notes, "open", `${what}: Notes is open (${J(s)})`);
  assert.equal(s.sheet, which, `${what}: the surface says ${which} (${J(s)})`);
  assert.ok(near(s.h, which === "half" ? Math.round(s.body * part) : whole(s)), `${what}: ${which} is ${which === "half" ? `${part * 100}% of the body` : "all of the body but 8px"} (${J(s)})`);
  assert.ok(near(s.foot, 0, 1), `${what}: it stands on the body's foot (${J(s)})`);
  assert.equal(s.settled, false, `${what}: no finger holds it (${J(s)})`);
  assert.equal(s.left, "", `${what}: nothing the drag put on it is left (${J(s)})`);
  // Whole, the 8px it leaves at the body's top and its two corners show the surface's ground: the file is cut to under
  // those corners (8px and their 20px), and no part of it is met in the gap or in a corner. At half the file is whole.
  if (which === "full") {
    assert.match(s.cut, /^inset\(28px 0(px)?( 0(px)?){1,2}\)$/, `${what}: the file is cut to under the sheet's corners (${J(s)})`);
    assert.equal(s.fileInGap, false, `${what}: no part of the file shows over a whole sheet (${J(s)})`);
    assert.equal(s.fileInCorner, false, `${what}: nor through its corners (${J(s)})`);
  } else assert.equal(s.cut, "none", `${what}: at half the file is whole (${J(s)})`);
}

/**
 * From now on, what each move of a finger found and left of the Notes sheet (`window.__moves`): where its top stood in
 * its body, its height, whether it was the finger's and what the drag had on it, read as the move reached the page
 * (`before`) and once the sheet's own listener had run (`after`); `mine` says the drag took that move. And each
 * `translate` the drag put on it (`window.__puts`).
 */
const WATCH = `(() => {
  window.__watch?.abort();
  const c = (window.__watch = new AbortController());
  window.__moves = [];
  window.__puts = [];
  const read = () => {
    const a = document.querySelector(${J(NOTES)});
    if (!a) return null;
    const r = a.getBoundingClientRect();
    return { top: Math.round((r.top - a.offsetParent.getBoundingClientRect().top) * 10) / 10, h: Math.round(r.height * 10) / 10, settled: a.hasAttribute("data-settled"), pulled: Number.parseFloat(a.style.translate.split(" ")[1] ?? "") || 0, lifted: Number.parseFloat(a.style.getPropertyValue("--u-lift")) || 0 };
  };
  let before = null;
  document.addEventListener("touchmove", () => (before = read()), { capture: true, passive: true, signal: c.signal });
  document.addEventListener("touchmove", (e) => window.__moves.push({ before, after: read(), mine: e.defaultPrevented }), { passive: true, signal: c.signal });
  const a = document.querySelector(${J(NOTES)});
  const mo = new MutationObserver(() => window.__puts.push(a.style.translate));
  mo.observe(a, { attributes: true, attributeFilter: ["style"] });
  c.signal.addEventListener("abort", () => mo.disconnect());
  return true;
})()`;
/** Every motion in the page at `rate` of its speed (a press's 320ms easing, a 240ms spring back): slow enough to be taken on its way. */
const speed = async (app, rate) => {
  await app.send("Animation.enable");
  await app.send("Animation.setPlaybackRate", { playbackRate: rate });
};
/**
 * The Notes sheet's own motion (its height eased by a press, or a short lift springing back) held `part` of its way
 * along, still running at a thousandth of its speed: where the finger then takes it is that point, not a race between a
 * slowed page clock and a busy page (a stalled renderer's time still passes on that clock, and the motion is
 * front-loaded, so the finger used to find it all but there). It is never paused: with it paused the drag never took
 * the finger (seen 5 times of 5). Why is not confirmed: perhaps a page drawing nothing new keeps the compositor's idea
 * of where the sheet's touch handlers are from the last frame it drew, or that try only lacked what follows here. Two
 * frames are drawn with it held before the finger comes, and where it stands is read after them.
 */
async function hold(app, part) {
  const held = await app.until(`(() => {
    const t = document.querySelector(${J(NOTES)})?.getAnimations().find((x) => x.transitionProperty === "height" && x.playState === "running");
    if (!t) return false;
    t.playbackRate = 0.001;
    t.currentTime = t.effect.getComputedTiming().duration * ${part};
    return { at: Math.round(t.currentTime), of: t.effect.getComputedTiming().duration };
  })()`, 3_000);
  await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
  await sleep(100);
  return held;
}
/**
 * From now on, what a finger, a press and the page's menu did (the last 60, `window.__trace`), as each reached the
 * window on its way out of the page: when (ms), what, where (y), whether it could be cancelled and was, what it was
 * on, and whether the Notes sheet was a finger's (`S`) or not (`-`, `x`: none). A failing step says it.
 */
const TRACE = `(() => {
  if (window.__trace) return true;
  window.__trace = [];
  const keep = (row) => (window.__trace.push(row), window.__trace.length > 60 && window.__trace.shift());
  const note = (e) => {
    const t = e.target instanceof Element ? e.target : null;
    const p = e.changedTouches?.[0] ?? e.touches?.[0];
    const a = document.querySelector(${J(NOTES)});
    keep([Math.round(e.timeStamp), e.type, Math.round(p ? p.clientY : (e.clientY ?? -1)), e.cancelable ? "c" : "u", e.defaultPrevented ? "P" : "", t ? String(t.className || t.tagName).slice(0, 20) : "", a ? (a.hasAttribute("data-settled") ? "S" : "-") : "x"]);
  };
  for (const type of ["touchstart", "touchmove", "touchend", "touchcancel", "pointercancel", "contextmenu", "click"]) addEventListener(type, note, { passive: true });
  document.addEventListener("selectionchange", () => { const s = getSelection(); if (s && !s.isCollapsed) keep([Math.round(performance.now()), "selection", String(s).slice(0, 20)]); });
  return true;
})()`;
/**
 * A failing step, with what the fingers did up to it: in its message and in its stack, as the `spec` reporter prints
 * an assertion's failure from the stack, written with the message as it was when it was thrown.
 */
async function traced(app, e) {
  const trace = await app.run(`window.__trace ?? null`).catch(() => null);
  if (!trace || !(e instanceof Error)) return e;
  const was = e.message;
  const add = `\n  trace: ${J(trace)}`;
  const stack = String(e.stack ?? "");
  const at = stack.indexOf(was);
  const end = at < 0 ? stack.length : at + was.length;
  e.message = was + add;
  e.stack = stack.slice(0, end) + add + stack.slice(end);
  return e;
}
/** The keys up as iOS has them (the visual viewport `h` tall), and down again: said with its resize. */
const keysUp = (h) => `(Object.defineProperty(visualViewport, "height", { configurable: true, get: () => ${h} }), Object.defineProperty(visualViewport, "offsetTop", { configurable: true, get: () => 0 }), visualViewport.dispatchEvent(new Event("resize")), true)`;
const KEYS_DOWN = `(delete visualViewport.height, delete visualViewport.offsetTop, visualViewport.dispatchEvent(new Event("resize")), true)`;
const KEYS = `document.documentElement.hasAttribute("data-u-kb")`;
const FIELD = `${NOTES} .dlv-notes-field textarea`;
/** The keyboard's own slides ended: each foot where the keys put it. */
const slid = (app) => app.run(`(document.getAnimations().forEach((a) => a.id === "pill-kb" && a.finish()), new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))`);

async function phone(app) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await app.run(TRACE);
  await sleep(300);
}
async function open(app, project, deliverable, ready) {
  await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
  await app.until(`!document.querySelector(${J(SURFACE)})`, 15_000);
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "deliverable", id: ${J(deliverable)} } })`);
  await app.until(`!!document.querySelector(${J(`${SURFACE} ${ready}`)})`, 45_000);
  await sleep(600);
}
/**
 * Iter 1.6: Expanded folds the app's sidebar for focus, so a tablet upright's surface is ~818px (a rail). These tests
 * are of the sheet under 720px, as the surface was beside the sidebar: the bar's toggle peeks it out (never kept).
 */
async function besideSidebar(app) {
  if (await app.run(`!!document.querySelector(".app.r27.sb-off") && !!document.querySelector(${J(`${SURFACE} .dlv-sb-toggle`)})`)) {
    await app.run(`(document.querySelector(${J(`${SURFACE} .dlv-sb-toggle`)}).click(), true)`);
    await app.until(`!document.querySelector(".app.r27.sb-off")`, 3_000);
    await sleep(400);
  }
}
async function openNotes(app) {
  if (!(await app.run(`document.querySelector(${J(SURFACE)})?.dataset.notes === "open"`))) await app.run(`(document.querySelector(${J(`${SURFACE} .dlv-notes-btn`)}).click(), true)`);
  await app.until(`!!document.querySelector(${J(NOTES)})`, 5_000);
  await still(app);
}

test("the phone's Notes sheet under a finger: it follows, comes back, steps between half and whole, and is pulled away", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const w = await seedShowcase(app.hub, { log: () => {} });
    await sleep(600);
    await phone(app);
    await open(app, w.project, w.files.xlsx.deliverable, ".dlv-grid td");
    assert.equal(await app.run(`document.querySelector(${J(SURFACE)}).dataset.placement`), "mobile");
    await openNotes(app);
    let s = await app.run(SHEET);
    step(`opened: ${J(s)}`);
    assertAt(s, "half", "opened");
    assert.equal(s.corner, "20px", `the kit's sheet corner (${J(s)})`);
    assert.ok(s.grab.h >= 44, `its grab takes a finger (${J(s)})`);
    assert.equal(s.grab.label, "Expand notes");

    // It follows the finger: 60px down, slowly, held there.
    await finger(app, s.grab.x, s.grab.y, 60, { steps: 10, ms: 30, held: true });
    let held = await app.run(SHEET);
    step(`held 60px down: ${J(held)}`);
    assert.equal(held.settled, true, `under a finger it is the finger's (${J(held)})`);
    assert.ok(followed(held.pulled, 60), `moved with the finger from where its drag began (${J(held)})`);
    assert.ok(near(held.top - s.top, held.pulled, 1) && near(held.h, s.h, 1), `its top went down with the finger, its height its own (${J(held)})`);
    // Let go short of the threshold: back where it stood.
    await lift(app);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "half", "let go short of the threshold");

    // Pulled up by its grab, slowly, held: it grows by as much, its foot where it was.
    await finger(app, s.grab.x, s.grab.y, -48, { steps: 10, ms: 30, held: true });
    held = await app.run(SHEET);
    step(`held 48px up: ${J(held)}`);
    assert.ok(followed(held.lifted, 48), `lifted with the finger from where its drag began (${J(held)})`);
    assert.ok(near(held.h - s.h, held.lifted, 1) && near(held.foot, 0, 1) && held.pulled === 0, `it grew, it did not move (${J(held)})`);
    await lift(app);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "half", "let go short of whole");

    // Held by its grab it goes both ways under the one finger: up it grows, and drawn on down past where it was taken
    // it is its own height again and pulled by as much as the finger is under where the drag began.
    await finger(app, s.grab.x, s.grab.y, -60, { steps: 10, ms: 30, held: true });
    held = await app.run(SHEET);
    assert.ok(followed(held.lifted, 60) && held.pulled === 0, `up: it grows (${J(held)})`);
    await draw(app, s.grab.x, s.grab.y - 60, s.grab.y + 50, { steps: 11, ms: 30 });
    const turned = await app.run(SHEET);
    step(`then 50px under where it was taken: ${J(turned)}`);
    assert.ok(turned.settled && turned.lifted === 0 && near(turned.h, s.h, 1), `under where it stood it is its own height (${J(turned)})`);
    assert.ok(near(turned.pulled, 50 + 60 - held.lifted, 2) && near(turned.top - s.top, turned.pulled, 1), `and pulled, by the same finger (${J(turned)})`);
    await lift(app);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "half", "let go short of its threshold");

    // Pulled up past the threshold: on to whole, which on a phone is all of the body but 8px.
    await finger(app, s.grab.x, s.grab.y, -200);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "full"`, 3_000);
    await rested(app);
    s = await app.run(SHEET);
    step(`pulled up: ${J(s)}`);
    assertAt(s, "full", "pulled up");
    assert.equal(s.grab.label, "Shrink notes");
    // Taken by a finger from whole, the file under it is whole again at once (what the sheet uncovers as it comes
    // down); let go short of the threshold, the sheet is back whole and the gap is the ground's again.
    await finger(app, s.grab.x, s.grab.y, 40, { steps: 10, ms: 30, held: true });
    held = await app.run(SHEET);
    step(`held 40px down from whole: ${J(held)}`);
    assert.ok(held.settled && followed(held.pulled, 40), `it follows the finger (${J(held)})`);
    assert.equal(held.cut, "none", `under a finger the file is drawn whole (${J(held)})`);
    await lift(app);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "full", "let go short of half");

    // Put away while whole (its Hide), it opens again at half: never whole, rising with the file already cut for it.
    await app.run(`(document.querySelector(${J(`${NOTES} .dlv-notes-hide`)}).click(), true)`);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.notes !== "open"`, 3_000);
    await sleep(200);
    await openNotes(app);
    await rested(app);
    s = await app.run(SHEET);
    step(`put away whole, opened again: ${J(s)}`);
    assertAt(s, "half", "put away whole, opened again");
    assert.equal(s.grab.label, "Expand notes");
    // Whole again, for the way down from it.
    await finger(app, s.grab.x, s.grab.y, -200);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "full"`, 3_000);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "full", "pulled up again");

    // Pulled down from whole: to half, never away.
    await finger(app, s.grab.x, s.grab.y, 200);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "half"`, 3_000);
    await rested(app);
    s = await app.run(SHEET);
    step(`pulled down from whole: ${J(s)}`);
    assertAt(s, "half", "pulled down from whole");

    // A press on the grab steps it, there and back, by its own easing. What the sheet says of itself each time it
    // changes is kept: eased up, the file is cut only once the sheet is there, never while its top is on its way.
    await app.run(`(() => {
      const a = document.querySelector(${J(NOTES)});
      const file = a.offsetParent.querySelector(":scope > .dlv-main");
      window.__steps = [];
      new MutationObserver(() => window.__steps.push([a.dataset.detent, a.hasAttribute("data-rising"), getComputedStyle(file).clipPath === "none", a.getAnimations().some((x) => x.transitionProperty === "height" && x.playState === "running")]))
        .observe(a, { attributes: true, attributeFilter: ["data-detent", "data-rising"] });
      return true;
    })()`);
    await tap(app, s.grab.x, s.grab.y);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "full"`, 3_000);
    await sleep(120);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "full", "pressed");
    await tap(app, s.grab.x, s.grab.y);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "half"`, 3_000);
    await sleep(120);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "half", "pressed again");
    const steps = await app.run(`window.__steps`);
    step(`pressed, as the sheet said it: [its height, on its way, the file whole, easing] ${J(steps)}`);
    assert.deepEqual(
      steps,
      [
        ["full", true, true, true],
        ["full", false, false, false],
        ["half", false, true, true],
      ],
      "eased up: on its way with the file whole, then there with the file cut; eased down: the file whole at once",
    );

    // Pulled down from half: away, as Hide puts it away, and the file has the body again.
    await finger(app, s.grab.x, s.grab.y, 240);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.notes !== "open"`, 3_000);
    await sleep(200);
    const gone = await app.run(SHEET);
    step(`pulled away: ${J(gone)}`);
    assert.equal(gone.gone, true, `the sheet is gone (${J(gone)})`);
    assert.equal(gone.sheet, null, "no sheet said on the surface");
    // And it opens again at half, by its button.
    await openNotes(app);
    assertAt(await app.run(SHEET), "half", "opened again");
  } catch (e) {
    throw await traced(app, e);
  } finally {
    await app.close();
  }
});

// The drag was wired again each time the deliverable's record was read again, the same sheet or not: a note, a revision or
// a new address coming in under a finger let go of the sheet there, and the rest of that finger's way did nothing.
test("a note that comes in while a finger holds the phone's Notes sheet leaves it with the finger", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const w = await seedShowcase(app.hub, { log: () => {} });
    await sleep(600);
    await phone(app);
    await open(app, w.project, w.files.xlsx.deliverable, ".dlv-grid td");
    await openNotes(app);
    await rested(app);
    let s = await app.run(SHEET);
    assertAt(s, "half", "opened");
    await finger(app, s.grab.x, s.grab.y, -200);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "full"`, 3_000);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "full", "pulled up");

    await finger(app, s.grab.x, s.grab.y, 40, { steps: 10, ms: 30, held: true });
    const held = await app.run(SHEET);
    assert.ok(held.settled && followed(held.pulled, 40), `held by the finger (${J(held)})`);
    const words = "Come in under a finger.";
    cmd(app.hub, "deliverable.note_add", { deliverable: w.files.xlsx.deliverable, revision: w.files.xlsx.head, selector: { kind: "whole" }, body: words, send: true }, w.thread);
    await app.until(`document.querySelector(${J(NOTES)})?.textContent.includes(${J(words)})`, 15_000);
    await sleep(200);
    const after = await app.run(SHEET);
    step(`a note came in under the finger: ${J(after)}`);
    assert.ok(after.settled && after.pulled === held.pulled, `still the finger's, where it held it (${J({ held, after })})`);
    // And the same finger takes it on: down past the threshold, to half.
    await draw(app, s.grab.x, s.grab.y + 40, s.grab.y + 200);
    await lift(app);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "half"`, 3_000);
    await rested(app);
    assertAt(await app.run(SHEET), "half", "drawn on down by the same finger");
  } catch (e) {
    throw await traced(app, e);
  } finally {
    await app.close();
  }
});

// The browser sends the rest of a touch where it began: to a card no longer in the page, never to the sheet. The next
// finger has an identifier of its own, as each touch has on iOS: with the last one's it would pass for the finger lost.
test("a note resolved while a finger pulls the phone's Notes sheet by its card: the next finger's tap presses what it is on and springs the sheet back, its pull takes it on", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const w = await seedShowcase(app.hub, { log: () => {} });
    // Each round below takes a note or two.
    for (let i = 1; i <= 7; i++) cmd(app.hub, "deliverable.note_add", { deliverable: w.files.xlsx.deliverable, revision: w.files.xlsx.head, selector: { kind: "whole" }, body: `Note ${i} to resolve.`, send: true }, w.thread);
    await sleep(600);
    await phone(app);
    await open(app, w.project, w.files.xlsx.deliverable, ".dlv-grid td");
    await openNotes(app);
    await rested(app);
    await app.until(`document.querySelectorAll(${J(`${NOTES} li.dlv-note[data-note]`)}).length === 8`, 15_000);

    await app.run(`(() => {
      window.__ids = [];
      addEventListener("touchstart", (e) => window.__ids.push(e.changedTouches[0].identifier), { capture: true, passive: true });
      addEventListener("click", (e) => window.__clicks?.push(e.target), { capture: true });
      return true;
    })()`);
    /** The finger that came last is another than the one before it, as the page was told. */
    const another = async (what) => {
      const ids = await app.run(`window.__ids.slice(-2)`);
      assert.ok(ids.length === 2 && ids[0] !== ids[1], `${what}: a new finger to the page (${J(ids)})`);
    };
    /** Pulls the sheet 150px by its first open note's card, resolves that note under the finger, and lifts it. */
    const lose = async (what) => {
      const card = await app.run(
        `(() => { const n = (window.__card = document.querySelector(${J(`${NOTES} li.dlv-note[data-note]`)})); const r = n.getBoundingClientRect(); return { id: n.dataset.note, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`,
      );
      await finger(app, card.x, card.y, 150, { steps: 15, ms: 30, held: true });
      const held = await app.run(SHEET);
      assert.ok(held.settled && held.pulled >= 120 && held.pulled <= 150, `${what}: pulled by the card (${J(held)})`);
      cmd(app.hub, "deliverable.note_update", { note: card.id, status: "resolved" });
      await app.until(`!window.__card.isConnected`, 15_000);
      await lift(app);
      await sleep(400);
      const left = await app.run(SHEET);
      step(`${what}: the card gone from under the finger, and the finger lifted: ${J(left)}`);
      assert.ok(left.settled && left.pulled === held.pulled, `${what}: the lift never came to the sheet (${J({ held, left })})`);
      return left;
    };
    /** Loses a finger, then taps `find` (an element) for 100ms with the next one: that is what is clicked, and the sheet is back at half. */
    const press = async (what, find) => {
      await lose(what);
      const at = await app.run(`(() => {
        const b = (window.__aim = ${find});
        if (!b) return null;
        const r = b.getBoundingClientRect();
        const at = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), note: b.closest("[data-note]")?.dataset.note ?? null };
        window.__clicks = [];
        return { ...at, met: b.contains(document.elementFromPoint(at.x, at.y)) };
      })()`);
      assert.ok(at?.met, `${what}: it is there to be pressed (${J(at)})`);
      await tap(app, at.x, at.y, { id: 2, hold: 100 });
      await another(what);
      await app.until(`window.__clicks.length > 0`, 3_000);
      const hit = await app.run(`window.__clicks.map((c) => ({ aim: window.__aim.contains(c), on: String(c.className || c.tagName), words: (c.textContent ?? "").trim().slice(0, 40), note: c.closest?.("[data-note]")?.dataset.note ?? null }))`);
      step(`${what}: pressed ${J(at)}, clicked ${J(hit)}`);
      assert.deepEqual(hit.map((h) => h.aim), [true], `${what}: the click is on what was pressed, and nothing else (${J({ at, hit })})`);
      await rested(app);
      assertAt(await app.run(SHEET), "half", `${what}: sprung back`);
      return at;
    };
    const act = (words) => `[...document.querySelectorAll(${J(`${NOTES} li.dlv-note[data-note] .dlv-note-acts button`)})].find((b) => b.textContent.trim() === ${J(words)})`;
    const listed = (id) => `!!document.querySelector(${J(NOTES)}).querySelector('li.dlv-note[data-note="${id}"]')`;

    await press("the grab", `document.querySelector(${J(`${NOTES} .dlv-sheet-handle`)})`);
    assert.equal(await app.run(`document.querySelector(${J(NOTES)}).style.animationName`), "none", "its way in is not run again");
    let on = await press("Resolve", act("Resolve"));
    await app.until(`!${listed(on.note)}`, 15_000);
    // Less motion asked for: the sheet is back in a frame, once the click has landed.
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    on = await press("Resolve, less motion", act("Resolve"));
    await app.until(`!${listed(on.note)}`, 15_000);
    await app.send("Emulation.setEmulatedMedia", { features: [] });
    assert.equal(await app.run(`document.querySelectorAll(${J(`${NOTES} li.dlv-note[data-note]`)}).length`), 3, "the notes resolved are the three pulled by and the two pressed");

    const s = await lose("pulled");
    await app.run(WATCH);
    await finger(app, s.grab.x, s.grab.y, 200, { id: 2 });
    await another("pulled");
    const took = await app.run(`window.__moves.find((m) => m.mine) ?? null`);
    assert.ok(took && took.before.pulled === s.pulled && near(took.after.top, took.before.top, 1.5), `pulled: taken from where it was left, with no jump (${J({ s, took })})`);
    await app.until(`!document.querySelector(${J(NOTES)})`, 3_000);
    assert.equal((await app.run(SHEET)).notes, "closed", "pulled on down by the next finger: away");

    await openNotes(app);
    await rested(app);
    on = await press("Reply", act("Reply"));
    assert.deepEqual(await app.run(`[...document.querySelectorAll(${J(`${NOTES} .dlv-reply-compose`)})].map((f) => f.closest("li.dlv-note")?.dataset.note ?? null)`), [on.note], "the reply field open is that note's own");
  } catch (e) {
    throw await traced(app, e);
  } finally {
    await app.close();
  }
});

// FU3 R3: Notes opened at mount (`?note=`, which opens Notes with that note picked) is the same sheet from its first
// frame: at half, the note selected, and it goes with a finger to whole, back to half and away, as one opened by hand.
test("the phone's Notes opened at a note (`?note=`): the sheet at half from the start, and it follows the finger", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const w = await seedShowcase(app.hub, { log: () => {} });
    await sleep(600);
    await phone(app);
    // The seeded note's id, read once from the open Notes, then the file opened afresh at it.
    await open(app, w.project, w.files.xlsx.deliverable, ".dlv-grid td");
    await openNotes(app);
    const note = await app.run(`document.querySelector(${J(`${NOTES} .dlv-note[data-note]:not(.is-draft):not(.is-reply)`)})?.dataset.note ?? null`);
    assert.ok(note, "the workbook's seeded note is listed");
    await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
    await app.until(`!document.querySelector(${J(SURFACE)})`, 15_000);
    await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.files.xlsx.deliverable)}, note: ${J(note)} } })`);
    await app.until(`!!document.querySelector(${J(`${SURFACE} .dlv-grid td`)}) && !!document.querySelector(${J(NOTES)})`, 45_000);
    assert.equal(await app.run(`document.querySelector(${J(SURFACE)}).dataset.placement`), "mobile");
    assert.match(await app.run(`location.hash`), new RegExp(`[?&]note=${note}\\b`), "the address keeps the note");
    await still(app);
    await rested(app);
    let s = await app.run(SHEET);
    step(`opened at a note: ${J(s)}`);
    assertAt(s, "half", "opened at a note");
    assert.equal(await app.run(`document.querySelector(${J(`${NOTES} .dlv-note.is-selected`)})?.dataset.note ?? null`), note, "the note asked for is picked");
    assert.ok(s.grab.h >= 44, `its grab takes a finger (${J(s)})`);

    // It follows the finger from the first: held 60px down it is the finger's, let go short it comes back.
    await finger(app, s.grab.x, s.grab.y, 60, { steps: 10, ms: 30, held: true });
    const held = await app.run(SHEET);
    step(`opened at a note, held 60px down: ${J(held)}`);
    assert.equal(held.settled, true, `under a finger it is the finger's (${J(held)})`);
    assert.ok(followed(held.pulled, 60), `moved with the finger (${J(held)})`);
    await lift(app);
    await rested(app);
    assertAt(await app.run(SHEET), "half", "opened at a note, let go short");
    // Up to whole, down to half, and away.
    s = await app.run(SHEET);
    await finger(app, s.grab.x, s.grab.y, -200);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "full"`, 3_000);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "full", "opened at a note, pulled up");
    await finger(app, s.grab.x, s.grab.y, 200);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "half"`, 3_000);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "half", "opened at a note, pulled down from whole");
    await finger(app, s.grab.x, s.grab.y, 240);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.notes !== "open"`, 3_000);
    step("opened at a note: up to whole, down to half, and away");
  } catch (e) {
    throw await traced(app, e);
  } finally {
    await app.close();
  }
});

test("a tablet's Notes: upright the same sheet at its own half, on its side a rail no finger moves", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const w = await seedShowcase(app.hub, { log: () => {} });
    await sleep(600);
    await app.send("Emulation.setDeviceMetricsOverride", { width: 834, height: 1194, deviceScaleFactor: 2, mobile: false });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.run(TRACE);
    await sleep(300);
    await open(app, w.project, w.files.xlsx.deliverable, ".dlv-grid td");
    assert.equal(await app.run(`document.querySelector(${J(SURFACE)}).dataset.placement`), "fullpage");
    await besideSidebar(app);
    await openNotes(app);
    let s = await app.run(SHEET);
    step(`tablet upright, opened: ${J(s)}`);
    assert.equal(s.position, "absolute", `a sheet over the body's foot (${J(s)})`);
    assertAt(s, "half", "tablet upright, opened", 0.56);
    assert.equal(s.corner, "20px", `the kit's sheet corner (${J(s)})`);

    await finger(app, s.grab.x, s.grab.y, -240);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "full"`, 3_000);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "full", "tablet upright, pulled up", 0.56);
    // Turned on its side while whole, Notes is a rail (no height of the sheet's); upright again it is a sheet at half,
    // never whole and rising from the foot with the file already cut for it.
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1376, height: 1032, deviceScaleFactor: 2, mobile: false });
    await app.until(`(() => { const a = document.querySelector(${J(NOTES)}); return !!a && getComputedStyle(a).position !== "absolute"; })()`, 5_000);
    await sleep(300);
    await app.send("Emulation.setDeviceMetricsOverride", { width: 834, height: 1194, deviceScaleFactor: 2, mobile: false });
    await app.until(`(() => { const a = document.querySelector(${J(NOTES)}); return !!a && getComputedStyle(a).position === "absolute"; })()`, 5_000);
    await rested(app);
    s = await app.run(SHEET);
    step(`tablet: on its side while whole, upright again: ${J(s)}`);
    assertAt(s, "half", "turned on its side and upright again", 0.56);
    await finger(app, s.grab.x, s.grab.y, -240);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "full"`, 3_000);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "full", "tablet upright, pulled up again", 0.56);
    await finger(app, s.grab.x, s.grab.y, 240);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "half"`, 3_000);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "half", "tablet upright, pulled down from whole", 0.56);
    await finger(app, s.grab.x, s.grab.y, 320);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.notes !== "open"`, 3_000);
    step("tablet upright: up to whole, down to half, and away");

    // On its side there is room beside the file: Notes is a rail there, and a finger drawn down it moves nothing.
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1376, height: 1032, deviceScaleFactor: 2, mobile: false });
    await sleep(300);
    await open(app, w.project, w.files.xlsx.deliverable, ".dlv-grid td");
    await openNotes(app);
    const RAIL = `(() => {
      const s = document.querySelector(${J(SURFACE)});
      const a = s.querySelector(".dlv-notes");
      if (!a) return { notes: s.dataset.notes ?? null, gone: true };
      const r = a.getBoundingClientRect();
      const head = a.querySelector(".dlv-notes-head").getBoundingClientRect();
      return { notes: s.dataset.notes, position: getComputedStyle(a).position, grab: getComputedStyle(a.querySelector(".dlv-sheet-handle")).display, box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], x: Math.round(head.left + 24), y: Math.round(head.top + head.height / 2), settled: a.hasAttribute("data-settled"), left: [a.style.translate, a.style.getPropertyValue("--u-lift"), a.style.transition].filter(Boolean).join(" | ") };
    })()`;
    const rail = await app.run(RAIL);
    step(`tablet on its side: ${J(rail)}`);
    assert.notEqual(rail.position, "absolute", `beside the file, in the body's own grid (${J(rail)})`);
    assert.equal(rail.grab, "none", `a rail has no grab (${J(rail)})`);
    await finger(app, rail.x, rail.y, 260, { steps: 10, ms: 30, held: true });
    const held = await app.run(RAIL);
    step(`a finger drawn 260px down it, held: ${J(held)}`);
    assert.deepEqual([held.settled, held.left, held.box], [false, "", rail.box], `the rail is not the finger's (${J(held)})`);
    await lift(app);
    await sleep(400);
    const after = await app.run(RAIL);
    assert.deepEqual([after.notes, after.settled, after.left, after.box], ["open", false, "", rail.box], `let go: Notes is where it stood, open (${J(after)})`);
  } catch (e) {
    throw await traced(app, e);
  } finally {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
    await app.close();
  }
});

test("a workbook's filter list: the kit's sheet on a phone, pulled down by its top and dismissed; a box by its column on a tablet", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const w = await seedShowcase(app.hub, { log: () => {} });
    await sleep(600);
    await phone(app);
    await open(app, w.project, w.files.xlsx.deliverable, ".dlv-filter-btn");
    /** The list as it stands: where it is on the screen, its grab, and what a drag may have left on it. */
    const LIST = `(() => {
      const p = ${SHOWN};
      if (!p) return { gone: true };
      const r = p.getBoundingClientRect();
      const g = getComputedStyle(p, "::before");
      const cs = getComputedStyle(p);
      return { sheet: p.classList.contains("pksh"), top: Math.round(r.top), bottom: Math.round(r.bottom), w: Math.round(r.width), view: [innerWidth, innerHeight], grab: [g.content, g.width, g.height], corner: cs.borderTopLeftRadius, rows: p.querySelectorAll(".dlv-filter-item").length, left: p.style.translate || "", pulled: Number.parseFloat(p.style.translate.split(" ")[1] ?? "") || 0, settled: p.hasAttribute("data-settled") };
    })()`;
    const openList = async (column = 0, settle = true) => {
      await app.run(`(document.querySelectorAll(${J(`${SURFACE} .dlv-filter-btn`)})[${column}].click(), true)`);
      await app.until(`!!(${SHOWN})?.querySelector(".dlv-filter-item")`, 10_000);
      if (!settle) return;
      await still(app);
      await sleep(80);
    };
    await openList();
    let l = await app.run(LIST);
    step(`phone: ${J(l)}`);
    assert.equal(l.sheet, true, "a sheet from the foot on a phone");
    assert.ok(l.w === l.view[0] && near(l.bottom, l.view[1], 1), `the screen's width, on its foot (${J(l)})`);
    assert.deepEqual(l.grab, ['""', "36px", "4px"], `the kit's grab at its top (${J(l)})`);
    assert.equal(l.corner, "20px", `the kit's sheet corner (${J(l)})`);
    assert.ok(l.rows > 0);

    // A short, slow pull by its top: it follows, and comes back.
    await finger(app, 195, l.top + 14, 40, { steps: 10, ms: 30, held: true });
    const held = await app.run(LIST);
    step(`held 40px down: ${J(held)}`);
    assert.equal(held.settled, true, `under a finger it is the finger's (${J(held)})`);
    assert.ok(followed(held.pulled, 40), `it follows the finger (${J(held)})`);
    await lift(app);
    await sleep(400);
    l = await app.run(LIST);
    assert.ok(!l.gone && l.left === "" && !l.settled, `let go short of the threshold: back, with nothing left on it (${J(l)})`);

    // A pull that starts under its grab is the list's own: the sheet stays.
    await finger(app, 195, l.top + 160, 220);
    await sleep(400);
    l = await app.run(LIST);
    assert.ok(!l.gone && l.left === "", `pulled by its list: not the sheet's drag (${J(l)})`);

    // Pulled down by its top past the threshold: dismissed, as Escape dismisses it. (The list is marked: whether the
    // one that opens next is this same one, kept in the page, is said with the step.)
    await app.run(`(((${SHOWN}).dataset.first = ""), true)`);
    await finger(app, 195, l.top + 14, 240);
    await app.until(`!(${SHOWN})`, 3_000);
    step("phone: pulled down and dismissed");
    // Another column's filter, at once (inside the 600ms the drag waits on the list's way out): the list rises from
    // the foot as it first did, with nothing of that pull on it, never left under the screen or with its way in off.
    assert.ok((await app.run(`document.querySelectorAll(${J(`${SURFACE} .dlv-filter-btn`)}).length`)) > 1, "the workbook has a second column to filter");
    await openList(1, false);
    const again = await app.run(`(() => { const p = ${SHOWN}; return { same: "first" in p.dataset, settled: p.hasAttribute("data-settled"), left: [p.style.translate, p.style.transition, p.style.animation].filter(Boolean).join(" | "), way: getComputedStyle(p).animationName }; })()`);
    step(`phone: another column's filter at once (same: the list the library kept in the page): ${J(again)}`);
    assert.deepEqual([again.settled, again.left, again.way], [false, "", "u-up"], `opened again at once: as it first was, rising from the foot (${J(again)})`);
    await still(app);
    await sleep(80);
    l = await app.run(LIST);
    assert.ok(!l.gone && l.left === "" && !l.settled && near(l.bottom, l.view[1], 1), `and it stands on the screen's foot (${J(l)})`);
    // It is the next finger's: a short pull by its top follows and comes back; a long one dismisses it.
    await finger(app, 195, l.top + 14, 40, { steps: 10, ms: 30, held: true });
    const heldAgain = await app.run(LIST);
    assert.ok(heldAgain.settled && followed(heldAgain.pulled, 40), `it follows the finger again (${J(heldAgain)})`);
    await lift(app);
    await sleep(900);
    l = await app.run(LIST);
    assert.ok(!l.gone && l.left === "" && !l.settled, `and is let go of, well after the first pull's way out (${J(l)})`);
    await finger(app, 195, l.top + 14, 240);
    await app.until(`!(${SHOWN})`, 3_000);
    // It opens again later, whole, with nothing of the last drag on it.
    await sleep(900);
    await openList();
    l = await app.run(LIST);
    assert.ok(!l.gone && l.left === "" && !l.settled && near(l.bottom, l.view[1], 1), `opened again as it first was (${J(l)})`);
    await app.run(`(document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), true)`);
    await sleep(300);

    // A tablet upright: a box hung by its column, no grab, not a sheet.
    await app.send("Emulation.setDeviceMetricsOverride", { width: 834, height: 1194, deviceScaleFactor: 2, mobile: false });
    await sleep(300);
    await open(app, w.project, w.files.xlsx.deliverable, ".dlv-filter-btn");
    await openList();
    l = await app.run(LIST);
    step(`tablet: ${J(l)}`);
    assert.equal(l.sheet, false, "a box by its column on a tablet");
    assert.ok(l.grab[0] === "none" || l.grab[0] === "normal", `no grab on the box (${J(l)})`);
    assert.ok(l.w < l.view[0] && l.bottom < l.view[1], `inside the screen, not on its foot (${J(l)})`);
  } catch (e) {
    throw await traced(app, e);
  } finally {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
    await app.close();
  }
});

test("taken on its way, the phone's Notes sheet stays under the finger, and its other height is counted from where it rests", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const w = await seedShowcase(app.hub, { log: () => {} });
    await sleep(600);
    await phone(app);
    await open(app, w.project, w.files.xlsx.deliverable, ".dlv-grid td");
    await openNotes(app);
    await rested(app);
    let s = await app.run(SHEET);
    assertAt(s, "half", "opened");
    const half = s.h;
    const gap = whole(s) - half;
    /** The move the drag took the sheet at, of those since `from`: what it found, and what it left. */
    const taken = async (from = 0) => (await app.run(`window.__moves.slice(${from})`)).find((m) => m.mine);

    // A press on its grab eases it up to whole; a finger takes it on its way there (held a tenth of the way along its
    // easing, `hold`, so it is well short of whole) and draws it down. Taken, it stays where it was: the easing ends
    // under the finger and nothing jumps. Its room is whole's (half is `gap` under it), not what was left of the way up.
    // (The page's clock is slowed from the press on only so the easing is still running when it is held.)
    await app.run(WATCH);
    await speed(app, 0.05);
    await tap(app, s.grab.x, s.grab.y);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "full"`, 3_000);
    const easing = await hold(app, 0.1);
    const mid = await app.run(SHEET);
    step(`pressed, held on its way up (${J(easing)}): ${J(mid)}`);
    assert.ok(mid.detent === "full" && mid.h > half + 8 && mid.h < whole(mid) - 24, `still on its way to whole (${J(mid)})`);
    await finger(app, mid.grab.x, mid.grab.y, 40, { steps: 10, ms: 30, held: true });
    const up = await taken();
    step(`taken on its way up: ${J(up)}`);
    assert.ok(up, "the drag took a move of the finger");
    assert.ok(near(up.before.top, mid.top, 2), `taken where it was held (${J({ mid: mid.top, up })})`);
    const short = up.before.top - 8;
    assert.ok(short >= 24, `taken short of whole, ${short}px under it (${J(up)})`);
    assert.ok(near(up.after.top, up.before.top, 1.5), `it stays where it was under the finger: no jump up to whole (${J(up)})`);
    assert.ok(up.after.settled && near(up.after.h, whole(mid), 1) && near(up.after.pulled, short, 1.5), `whole, and as far under where it stands as it was (${J(up)})`);
    await speed(app, 1);
    const puts = await app.run(`window.__puts.length`);
    await draw(app, mid.grab.x, mid.grab.y + 40, mid.grab.y + 150, { steps: 11, ms: 30 });
    await lift(app);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "half"`, 3_000);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "half", "drawn down from its way up");
    const to = (await app.run(`window.__puts.slice(${puts})`)).filter(Boolean).at(-1);
    step(`let go: on to ${to}, where half is ${gap}px under whole`);
    assert.ok(near(Number.parseFloat(to.split(" ")[1]), gap, 1), `it went down by what half is under whole (${gap}px), so nothing jumps as it gets there: ${to}`);

    // Barely moved on its way up, it goes on to whole: what was left of its easing is not the finger's doing. (The
    // press that starts it comes right after a drag the kit has let go of: a press of its own, and it steps the sheet.)
    await app.run(WATCH);
    await speed(app, 0.05);
    await tap(app, s.grab.x, s.grab.y);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "full"`, 3_000);
    await hold(app, 0.1);
    const mid2 = await app.run(SHEET);
    assert.ok(mid2.detent === "full" && mid2.h < whole(mid2) - 24, `still on its way to whole again (${J(mid2)})`);
    await finger(app, mid2.grab.x, mid2.grab.y, 24, { steps: 6, ms: 30, held: true });
    const up2 = await taken();
    assert.ok(up2 && near(up2.before.top, mid2.top, 2) && up2.before.top - 8 >= 24 && near(up2.after.top, up2.before.top, 1.5), `taken on its way again (${J({ mid: mid2.top, up2 })})`);
    await speed(app, 1);
    await lift(app);
    await rested(app);
    s = await app.run(SHEET);
    step(`barely moved on its way up, let go: ${J(s)}`);
    assertAt(s, "full", "barely moved on its way up");

    // Down to half again, for the lift.
    await finger(app, s.grab.x, s.grab.y, 200);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "half"`, 3_000);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "half", "pulled down from whole");

    // A short lift springs back; a finger takes it by its grab while it does and pulls it down. Taken, it is held as
    // tall as it was (no drop to half under the finger), and pulled on down past the threshold it is put away: it is
    // at half, with nothing under it, whatever height it was passing.
    //
    // Its way back is held a twentieth of the way along (`hold`: a slowed page clock alone let a busy renderer bring it
    // to within 1.5px of half before the finger took it), and the finger comes down on its grab where it stands then.
    // Its first move is already past Chrome's slop (~15px), so no swallowed moves stand between the hold and the take.
    await app.run(WATCH);
    await finger(app, s.grab.x, s.grab.y, -60, { steps: 10, ms: 30, held: true });
    const lifted = await app.run(SHEET);
    assert.ok(lifted.lifted >= 24 && lifted.lifted < 60, `lifted short of the threshold (${J(lifted)})`);
    await speed(app, 0.02);
    const moves = await app.run(`window.__moves.length`);
    await lift(app);
    const springing = await hold(app, 0.05);
    const back = await app.run(SHEET);
    step(`let go, held on its way back (${J(springing)}): ${J(back)}`);
    assert.ok(s.top - back.top >= 8, `still on its way back to half (${J(back)})`);
    await finger(app, back.grab.x, back.grab.y, 40, { steps: 2, ms: 30, held: true });
    const down = await taken(moves);
    step(`taken as it springs back: ${J(down)}`);
    assert.ok(down, "the drag took a move of the finger");
    assert.ok(near(down.before.top, back.top, 2), `taken where it was held (${J({ back: back.top, down })})`);
    const over = s.top - down.before.top;
    assert.ok(over >= 8, `taken on its way back, still ${over}px taller than half (${J(down)})`);
    assert.ok(near(down.after.top, down.before.top, 1.5) && near(down.after.lifted, over, 1.5) && down.after.pulled === 0, `held as tall as it was: no drop under the finger (${J(down)})`);
    await speed(app, 1);
    await draw(app, back.grab.x, back.grab.y + 40, back.grab.y + 260, { steps: 11, ms: 30 });
    await lift(app);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.notes !== "open"`, 3_000);
    step("pulled down as it sprang back: put away");
    await sleep(300);

    // With less motion asked for the drag lets go of the sheet at once (1ms), before the press a browser may send
    // after that touch. That press is still the drag's own, for as long as the kit would have held the sheet with
    // motion on (240ms): it never steps the sheet as well. It is sent as a browser sends it, once the drag has let go,
    // stamped 30ms after the lift. The surface counts it the drag's within 240ms on either clock (`isPostDragPress`):
    // the two times the browser stamped (Chrome stamps that press with the touch's own time, so a page held up after
    // the lift changes nothing, as here, where CDP sets both stamps and the wire's delay never decides it), or when the
    // page got to each (WebKit stamps that press as it makes it, so a page held up before it got to the lift pushes the
    // press's stamp out). A press later on both is one of its own.
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await openNotes(app);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "half", "opened again, less motion");
    await app.run(`(() => {
      const a = document.querySelector(${J(NOTES)});
      window.__lift = null;
      window.__press = null;
      a.addEventListener("touchend", (e) => (window.__lift = { at: e.timeStamp, read: performance.now() }), { once: true, capture: true });
      a.querySelector(".dlv-sheet-handle").addEventListener("click", (e) => (window.__press = { at: e.timeStamp, read: performance.now(), settled: a.hasAttribute("data-settled"), left: a.style.translate + a.style.transition + a.style.getPropertyValue("--u-lift") }), { once: true, capture: true });
      return true;
    })()`);
    await finger(app, s.grab.x, s.grab.y, -40, { steps: 8, ms: 30, held: true });
    const liftAt = Date.now() / 1000;
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [], timestamp: liftAt });
    await app.until(`window.__lift !== null && !document.querySelector(${J(NOTES)}).hasAttribute("data-settled")`, 3_000);
    const pressAt = { x: s.grab.x, y: s.grab.y, button: "left", clickCount: 1, timestamp: liftAt + 0.03 };
    await app.send("Input.dispatchMouseEvent", { type: "mousePressed", ...pressAt });
    await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...pressAt });
    await app.until(`window.__press !== null`, 3_000);
    await sleep(150);
    const { lift: lastLift, press: sent } = await app.run(`({ lift: window.__lift, press: window.__press })`);
    step(`less motion: the press stamped ${Math.round(sent.at - lastLift.at)}ms after the lift, read ${Math.round(sent.read - lastLift.read)}ms after it: ${J(sent)}`);
    assert.deepEqual({ settled: sent.settled, left: sent.left }, { settled: false, left: "" }, `less motion: the drag had let go of the sheet before the press (${J(sent)})`);
    assert.ok(near(sent.at - lastLift.at, 30, 5), `the press is stamped 30ms after the lift, as it was sent (${J({ lastLift, sent })})`);
    s = await app.run(SHEET);
    assertAt(s, "half", "the press right after a drag, less motion");
    await sleep(300);
    await app.run(`(document.querySelector(${J(`${NOTES} .dlv-sheet-handle`)}).click(), true)`);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "full"`, 3_000);
    await rested(app);
    assertAt(await app.run(SHEET), "full", "a press of its own, later");
  } catch (e) {
    throw await traced(app, e);
  } finally {
    await app.send("Animation.setPlaybackRate", { playbackRate: 1 }).catch(() => {});
    await app.send("Emulation.setEmulatedMedia", { features: [] }).catch(() => {});
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
    await app.close();
  }
});

test("through Compare and back, Notes comes back at half with the file whole, and the drag is on the sheet that is drawn", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const w = await seedShowcase(app.hub, { log: () => {} });
    await sleep(600);
    await phone(app);
    await open(app, w.project, w.files.xlsx.deliverable, ".dlv-grid td");
    await openNotes(app);
    await rested(app);
    let s = await app.run(SHEET);
    await finger(app, s.grab.x, s.grab.y, -200);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "full"`, 3_000);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "full", "pulled up");

    // Compare keeps Notes' open state for the way back, but draws no panel and reserves no column: the surface says
    // Notes closed (`data-notes` follows what is drawn) and no sheet there.
    await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.files.xlsx.deliverable)}, view: "compare" } })`);
    await app.until(`document.querySelector(${J(SURFACE)})?.dataset.placement === "compare"`, 15_000);
    await sleep(400);
    const compare = await app.run(SHEET);
    step(`in Compare: ${J(compare)}`);
    assert.deepEqual([compare.gone, compare.notes, compare.sheet], [true, "closed", null], `Notes is not drawn and holds no column (${J(compare)})`);
    // Back: every frame of the sheet's rise is kept, as the sheet says it and as the file is drawn under it.
    await app.run(`(() => {
      window.__rise = [];
      const tick = () => {
        const a = document.querySelector(${J(NOTES)});
        const file = a?.offsetParent?.querySelector(":scope > .dlv-main");
        if (a && file) window.__rise.push([a.dataset.detent, getComputedStyle(file).clipPath, a.getAnimations().some((x) => x.animationName === "u-up" && x.playState === "running")]);
        if (window.__rise.length < 600) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      return true;
    })()`);
    await app.run(`__pill.go({ project: ${J(w.project)}, screen: { kind: "deliverable", id: ${J(w.files.xlsx.deliverable)} } })`);
    await app.until(`document.querySelector(${J(SURFACE)})?.dataset.placement === "mobile" && !!document.querySelector(${J(NOTES)})`, 15_000);
    await rested(app);
    s = await app.run(SHEET);
    step(`back from Compare: ${J(s)}`);
    assertAt(s, "half", "back from Compare");
    assert.equal(s.grab.label, "Expand notes");
    const rise = await app.run(`window.__rise.splice(0, Infinity, ...Array(600))`);
    const rising = rise.filter(([, , on]) => on);
    step(`its rise, frame by frame: ${rise.length} read, ${rising.length} of them rising`);
    assert.ok(rising.length > 0, "it rose from the foot as it came back");
    assert.deepEqual([...new Set(rise.map(([detent, cut]) => `${detent} ${cut}`))], ["half none"], "at half from its first frame, the file under it whole all the way");
    // The drag is on the sheet that is drawn now, not on the one Compare took away.
    await finger(app, s.grab.x, s.grab.y, 60, { steps: 10, ms: 30, held: true });
    const held = await app.run(SHEET);
    assert.ok(held.settled && followed(held.pulled, 60), `it follows the finger (${J(held)})`);
    await lift(app);
    await rested(app);
    await finger(app, s.grab.x, s.grab.y, -200);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "full"`, 3_000);
    await rested(app);
    assertAt(await app.run(SHEET), "full", "pulled up again");
  } catch (e) {
    throw await traced(app, e);
  } finally {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
    await app.close();
  }
});

test("a note being written: a phone's keys hold the sheet whole and a pull down lets go of them; a tablet's note is still being written at half", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const w = await seedShowcase(app.hub, { log: () => {} });
    await sleep(600);
    await phone(app);
    await open(app, w.project, w.files.xlsx.deliverable, ".dlv-grid td");
    await openNotes(app);
    await rested(app);
    let s = await app.run(SHEET);
    assertAt(s, "half", "opened");
    await app.until(`!!document.querySelector(${J(FIELD)})`, 5_000);
    const writing = `document.activeElement === document.querySelector(${J(FIELD)})`;

    // Its field takes the focus and the keys come up: the sheet takes what is left above them, at half all the same.
    await app.run(`(document.querySelector(${J(FIELD)}).focus({ preventScroll: true }), true)`);
    await app.run(keysUp(508));
    await app.until(KEYS, 3_000);
    await slid(app);
    let k = await app.run(SHEET);
    step(`a note being written, the keys up: ${J(k)}`);
    assert.ok(k.body < s.body - 100, `the body is what the keys leave (${J(k)})`);
    assert.ok(k.detent === "half" && near(k.h, whole(k)) && near(k.foot, 0, 1), `held whole by the keys, at half all the same (${J(k)})`);
    assert.equal(await app.run(writing), true);
    // Pulled down by its grab past the threshold: its field lets go of the keys, and it is at half.
    await finger(app, k.grab.x, k.grab.y, 200);
    await app.until(`!(${writing})`, 3_000);
    step("pulled down: the field let go of the keys");
    await app.run(KEYS_DOWN);
    await app.until(`!(${KEYS})`, 5_000);
    await slid(app);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "half", "pulled down from the height the keys held it at");
    // Let go short of the threshold, the note is still being written and the sheet still whole above the keys.
    await app.run(`(document.querySelector(${J(FIELD)}).focus({ preventScroll: true }), true)`);
    await app.run(keysUp(508));
    await app.until(KEYS, 3_000);
    await slid(app);
    k = await app.run(SHEET);
    await finger(app, k.grab.x, k.grab.y, 28, { steps: 7, ms: 30 });
    await rested(app);
    k = await app.run(SHEET);
    assert.ok((await app.run(writing)) && (await app.run(KEYS)) && near(k.h, whole(k)), `a short pull: still written, still whole (${J(k)})`);
    await app.run(`(document.activeElement?.blur?.(), true)`);
    await app.run(KEYS_DOWN);
    await app.until(`!(${KEYS})`, 5_000);

    // A tablet upright, its keys up: the sheet is whole by its own height (pulled up), not by the keys. Drawn down to
    // half, its note is still being written and the keys are still up.
    await app.send("Emulation.setDeviceMetricsOverride", { width: 834, height: 1194, deviceScaleFactor: 2, mobile: false });
    await sleep(300);
    await open(app, w.project, w.files.xlsx.deliverable, ".dlv-grid td");
    assert.equal(await app.run(`document.querySelector(${J(SURFACE)}).dataset.placement`), "fullpage");
    await besideSidebar(app);
    await openNotes(app);
    await rested(app);
    s = await app.run(SHEET);
    assertAt(s, "half", "tablet upright, opened", 0.56);
    await finger(app, s.grab.x, s.grab.y, -240);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "full"`, 3_000);
    await rested(app);
    await app.run(`(document.querySelector(${J(FIELD)}).focus({ preventScroll: true }), true)`);
    await app.run(keysUp(860));
    await app.until(KEYS, 3_000);
    await slid(app);
    await rested(app);
    let t = await app.run(SHEET);
    step(`tablet upright, whole, a note being written with the keys up: ${J(t)}`);
    assert.ok(t.detent === "full" && near(t.h, whole(t)), `whole by its own height (${J(t)})`);
    assert.equal(await app.run(writing), true);
    await finger(app, t.grab.x, t.grab.y, 260);
    await app.until(`document.querySelector(${J(SURFACE)}).dataset.sheet === "half"`, 3_000);
    await rested(app);
    t = await app.run(SHEET);
    step(`drawn down to half: ${J(t)}`);
    assertAt(t, "half", "tablet upright, drawn down while writing", 0.56);
    assert.equal(await app.run(writing), true, "its note is still being written");
    assert.equal(await app.run(KEYS), true, "and the keys are still up");
  } catch (e) {
    throw await traced(app, e);
  } finally {
    await app.run(`(document.activeElement?.blur?.(), true)`).catch(() => {});
    await app.run(KEYS_DOWN).catch(() => {});
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
    await app.close();
  }
});
