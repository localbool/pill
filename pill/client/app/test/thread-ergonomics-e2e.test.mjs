// Long-thread ergonomics in a real Chromium on the real demo hub (Wave N13, waves/active #38323): a long thread whose
// turns the virtual list draws only near the screen. Ctrl+↑ / Ctrl+↓ (⌘ on a Mac; this browser runs on Linux) hop
// landmark to landmark, walking the list to turns it had not drawn, each landing under the pane's top and the end let
// go of; at either end they stay. The Turn Scrubber's capsule marks where the reader is (its name says of how many), steps, peeks
// under a hover and runs through the rows under a drag; its Turn Outline opens beside it, filters by kind and jumps. The head's
// Deliverables and files opens in the one side region, filters, jumps to a chart and opens a deliverable beside the
// thread (the drawer stepping aside); the Lineage control takes the region back. An upright tablet has no rail: More
// offers Turn outline over the pane, and the drawer lies over it with a scrim; Escape closes each and the focus goes
// back. A phone has both as sheets from the foot, a finger's 44px throughout. The pure rules are
// thread-ergonomics.test.mjs; the pictures are thread-ergonomics-shots.mjs. Follow-up 3: the side region over the pane
// (the lineage, a file, Find's linked results, the drawer's sheet) has the keys with the focus on <body>, and of two
// panes side by side only the active one hops. The mark itself, which draws no number: through forty turns, at both
// ends, with less motion, in High Contrast and right to left.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { FACTS, MARK, PLACE, PROMPTS, PNG_BASE64, checkGrid, checkMark, checkPainted, checkRest, checkRtl, hop, paintedMark, seedLongThread, seedPrompts } from "./thread-ergonomics-shots.mjs";
import { TALL_ASK, newThread, told } from "./deliverables-inline-seed.mjs";

// The stand-in node says it runs computer use, so a hold can put its preview in the thread (the Tile test): set before
// any demo starts, which hands its environment on (as cua-big-bounds.test.mjs does).
process.env.PILL_STAND_IN_CUA = "1";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const held = (id) => `__pill.the().thread(${J(id)})`;
const menuOpen = `document.querySelector('[data-slot=menu-content]:popover-open')`;
const RAW_ID = /\b(del|ask|att|thr|itm)_[0-9A-HJKMNP-TV-Z]{26}\b/;

/** Where the reader landed: the element marked as just arrived at, its top against the pane's, and what it is. */
const LANDED = `(() => {
  const m = document.querySelector('.th .msgs');
  const el = m.querySelector('[data-te-landed]');
  if (!el) return null;
  const top = Math.round(el.getBoundingClientRect().top - m.getBoundingClientRect().top);
  // At the thread's end a landmark near it can go no higher than the end lets it.
  return { top, atEnd: m.scrollHeight - m.scrollTop - m.clientHeight < 2, label: el.getAttribute('aria-label'), k: el.dataset.k ?? null, ask: el.dataset.mcKey ?? null, deliverable: el.dataset.deliverable ?? null, text: el.textContent.replace(/\\s+/g, ' ').trim().slice(0, 80), scrollTop: Math.round(m.scrollTop) };
})()`;

async function openThread(app, project, thread) {
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!document.querySelector('.th .msgs > article.ag') && ${held(thread)} && !${held(thread)}.loading`, 30_000);
  await app.until(`!!document.querySelector('.thh .te-ab')`, 15_000);
  await sleep(1_200);
}

async function reload(app) {
  await app.send("Page.reload", { ignoreCache: false });
  await sleep(500);
  await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
}

/** One hop, and what it landed on (null when nothing moved). */
async function hopped(app, dir) {
  await app.run(`(document.querySelector('.th .msgs [data-te-landed]')?.removeAttribute('data-te-landed'), true)`);
  await hop(app, dir);
  return app.until(LANDED, 6_000).catch(() => null);
}

/** A fill's alpha as the page computed it (`rgba(…, a)`, `color(srgb … / a)`), 0 for transparent. */
const ALPHA_OF = `(c) => { if (!c || c === 'transparent') return 0; const s = /\\/\\s*([\\d.]+)\\s*\\)$/.exec(c) ?? /^rgba\\([^,]+,[^,]+,[^,]+,\\s*([\\d.]+)\\)$/.exec(c); return s ? Number(s[1]) : 1; }`;

/** A pill keyboard-focused (forced :focus-visible on the real focus, as a Tab would leave it) and its fill's alpha. */
async function focusedFill(app, selector) {
  await app.run(`(document.querySelector(${J(selector)})?.focus({ preventScroll: true }), true)`);
  await app.send("DOM.enable");
  await app.send("CSS.enable");
  const { root } = await app.send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await app.send("DOM.querySelector", { nodeId: root.nodeId, selector });
  assert.ok(nodeId, `found: ${selector}`);
  await app.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["focus", "focus-visible"] });
  try {
    await sleep(350);
    return await app.run(`(() => { const el = document.querySelector(${J(selector)}); const cs = getComputedStyle(el, '::before'); return { pressed: el.getAttribute('aria-pressed'), visible: el.matches(':focus-visible'), bg: cs.backgroundColor, alpha: (${ALPHA_OF})(cs.backgroundColor), outline: cs.outlineStyle }; })()`);
  } finally {
    await app.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] }).catch(() => {});
  }
}

/** Waits until the pane has stopped moving (Find going to its matches, the list measuring), 15s at most. */
async function settled(app, pane = ".th") {
  const read = `Math.round(document.querySelector(${J(`${pane} .msgs`)}).scrollTop)`;
  let last = await app.run(read);
  for (let still = 0, n = 0; still < 4 && n < 40; n++) {
    await sleep(400);
    const now = await app.run(read);
    still = now === last ? still + 1 : 0;
    last = now;
  }
}

/** Ctrl+↑ and Ctrl+↓ pressed with the focus on <body>: neither lands in the pane, and the pane stays (2px). */
async function heldBehind(app, what, pane = ".th") {
  const msgs = `${pane} .msgs`;
  await app.run(`(document.querySelector(${J(msgs)} + ' [data-te-landed]')?.removeAttribute('data-te-landed'), document.activeElement?.blur?.(), true)`);
  assert.equal(await app.run(`document.activeElement === document.body`), true, `the focus on <body> (${what})`);
  const top = await app.run(`Math.round(document.querySelector(${J(msgs)}).scrollTop)`);
  for (const dir of [-1, 1]) {
    await hop(app, dir);
    await sleep(900);
    const keys = dir < 0 ? "Ctrl+↑" : "Ctrl+↓";
    assert.equal(await app.run(`!!document.querySelector(${J(msgs)} + ' [data-te-landed]')`), false, `no landing behind ${what} (${keys})`);
    const now = await app.run(`Math.round(document.querySelector(${J(msgs)}).scrollTop)`);
    assert.ok(Math.abs(now - top) <= 2, `the pane stayed behind ${what} (${keys}): ${J({ top, now })}`);
  }
}

async function more(app) {
  await app.run(`document.querySelector('.thh [aria-label=More]').click()`);
  await app.until(`!!${menuOpen}`);
}

/** Each of the browser's own runs seeds a long thread first, then walks it: minutes, past the 180s a test has by default. */
const LONG = { timeout: 900_000 };

let world;
const seeded = async (app) => {
  // Seeded once per hub: each test opens its own demo, so the long thread is made again in each.
  const project = app.world.projects[0];
  world = await seedLongThread(app.hub, project);
  console.log(`seeded ${J(world)}`);
  return world;
};

/** The capsule's place and its mark, read together once the mark has rolled to rest: a step's walk may take a while to set
 * off, so a wait by the clock alone can end in the middle of the roll. (A roll done still holds its last frame, `finished`.) */
const RESTED = `(() => { const t = document.querySelector('.th > .te-rail .te-trg'); return !!t && t.getAnimations({ subtree: true }).every((a) => a.playState === 'finished') && { place: ${PLACE}, mark: ${MARK} }; })()`;
const rested = (app) => app.until(RESTED, 5_000);

/** The mark where the reader is, whole, on its middle and seen as painted, or what is wrong with it. */
async function misdrawn(app, coarse, least = 3) {
  const { place, mark } = await rested(app);
  const ink = await paintedMark(app);
  return { place, mark, ink, bad: [...checkMark(mark, place, coarse), ...checkPainted(ink, place, least)] };
}

// The owner chose no numbers: the reader's turn a pill between the two beside it. What the ruler must not let by.
test("the capsule's ruler fails a number, a menu's three lines, a mark off its middle, an end that does not dim and a part not painted", () => {
  const drawn = (more = {}, now = {}) => ({ words: "", marks: 1, moving: [], way: null, now: { x: 0, y: 0, left: 9, top: 36, w: 10, h: 4, ...now }, by: [{ w: 6, h: 1, dim: 1 }, { w: 6, h: 1, dim: 1 }], clear: [3, 3], ...more });
  const mid = { at: 3, of: 40 };
  assert.deepEqual(checkMark(drawn(), mid, false), []);
  assert.equal(checkMark(drawn({ words: "3" }), mid, false).length, 1);
  assert.equal(checkMark(drawn({ now: null }), mid, false).length, 1);
  assert.equal(checkMark(drawn({}, { w: 6, h: 1 }), mid, false).length, 1);
  assert.equal(checkMark(drawn({}, { x: 1 }), mid, false).length, 1);
  assert.equal(checkMark(drawn({ clear: [3, 4] }), mid, false).length, 1);
  const dim = (...d) => ({ by: d.map((o) => ({ w: 6, h: 1, dim: o })) });
  assert.deepEqual(checkMark(drawn(dim(0.45, 1)), { at: 1, of: 40 }, false), []);
  assert.deepEqual(checkMark(drawn(dim(1, 0.45)), { at: 40, of: 40 }, false), []);
  assert.equal(checkMark(drawn(), { at: 1, of: 40 }, false).length, 1, "the first turn's end not dimmed");
  assert.equal(checkMark(drawn(dim(0.45, 1)), mid, false).length, 1, "an end dimmed in the middle");
  assert.equal(checkMark(drawn(dim(0, 1)), { at: 1, of: 40 }, false).length, 1, "gone, not dimmed");
  assert.deepEqual(checkPainted({ before: 2.1, now: 12, after: 5 }, { at: 1, of: 40 }), []);
  assert.equal(checkPainted({ before: 1, now: 1, after: 21 }, mid, 7).length, 2, "the pill and a line vanished, as High Contrast once drew it");
});

// #44531 M3: the folded-rest picture is held to rest, not only to the head's checks.
test("the folded-rest shot fails an open Outline or a mark left on", () => {
  const rest = { rail: { w: 44 }, trigger: { w: 44, h: 60 }, outline: null, triggerOn: false, triggerExpanded: "false" };
  assert.deepEqual(checkRest(rest), []);
  assert.equal(checkRest({ ...rest, outline: { mode: "pop" } }).length, 1);
  assert.equal(checkRest({ ...rest, triggerOn: true, triggerExpanded: "true" }).length, 2);
  assert.equal(checkRest({ ...rest, rail: null, trigger: null, triggerOn: null, triggerExpanded: null }).length, 4);
});

test("a computer: Ctrl+↑ / Ctrl+↓ hop the landmarks of a virtualized long thread; the rail's Outline; Deliverables and files beside", LONG, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    await app.listen();
    // Follow-up 3 N2's second thread, three prompts (each a landmark), seeded beside the long one: the stand-in node
    // runs each thread's turns at once, so it costs the test nothing; it is waited on only at the split.
    const light = (async () => {
      const project = app.world.projects[0];
      const thread = await newThread(app.hub, project, `Harbor follow-up ${Date.now().toString(36)}`);
      for (const p of PROMPTS.slice(4, 7)) await told(app.hub, thread, p);
      return { project, thread };
    })();
    light.catch(() => {});
    // Step 4's: eight prompts, then runs of work long enough that they are not read in as it opens, then more rows than
    // the Outline is tall.
    const deep = (async () => {
      const project = app.world.projects[0];
      const thread = await newThread(app.hub, project, `Harbor season ${Date.now().toString(36)}`);
      for (let i = 0; i < 8; i++) await told(app.hub, thread, `Season note ${i + 1}`);
      for (let i = 0; i < 3; i++) await told(app.hub, thread, TALL_ASK, 120, 240_000);
      for (let i = 0; i < 16; i++) await told(app.hub, thread, `Week ${i + 1} update`);
      return { project, thread };
    })();
    deep.catch(() => {});
    const w = await seeded(app);

    const mouse = (type, x, y, more = {}) => app.send("Input.dispatchMouseEvent", { type, x, y, ...more });
    const part = (sel) => app.run(`(() => { const b = document.querySelector('.th > .te-rail ${sel}').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    const place = () => app.run(PLACE);
    const key = async (k, vk, text) => {
      await app.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: k, code: k, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
      await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: vk });
    };
    /** The Outline opened by the keys. */
    const openByKeys = async () => {
      await app.run(`(document.querySelector('.th > .te-rail .te-trg').focus(), true)`);
      await key("Enter", 13, "\r");
      await app.until(`!!document.querySelector('.th > .te-ol .te-earlier')`, 5_000);
      await sleep(500);
    };
    /** Its list at the top, Show earlier pressed: what came, and what stayed put. */
    const readEarlier = async () => {
      await app.until(`document.querySelector('.th > .te-ol .te-earlier')?.getAttribute('aria-disabled') === null`, 10_000);
      const was = await app.run(`(() => { const l = document.querySelector('.th > .te-ol .te-ol-list'); l.scrollTop = 0; const r = globalThis.__first = l.querySelector('.te-row'); return { no: Number(r.querySelector('.te-no').textContent), y: r.getBoundingClientRect().top - l.getBoundingClientRect().top, rows: l.querySelectorAll('.te-row').length, head: l.firstElementChild.textContent.trim() }; })()`);
      assert.equal(was.no, 1);
      assert.equal(was.head, "Show earlier");
      await app.run(`(document.querySelector('.th > .te-ol .te-earlier').focus({ preventScroll: true }), true)`);
      // A page may hold a part of one long run of work, and so no row of its own: asked again.
      let came = false;
      for (let n = 0; n < 8 && !came; n++) {
        await app.until(`document.querySelector('.th > .te-ol .te-earlier')?.getAttribute('aria-disabled') === null`, 10_000);
        await key("Enter", 13, "\r");
        came = await app.until(`Number(__first.querySelector('.te-no').textContent) > 1`, 4_000).then(() => true, () => false);
      }
      assert.ok(came, "earlier rows read in");
      await sleep(150);
      const now = await app.run(`(() => { const l = document.querySelector('.th > .te-ol .te-ol-list'); const top = l.getBoundingClientRect().top; const h = l.querySelector('.te-here'), c = l.querySelector('.te-row[aria-current=location]'); return { no: Number(__first.querySelector('.te-no').textContent), y: __first.getBoundingClientRect().top - top, scrolled: l.scrollTop, rows: l.querySelectorAll('.te-row').length, here: h && c ? h.getBoundingClientRect().top - c.getBoundingClientRect().top : null, way: document.querySelector('.th > .te-rail .te-rows').dataset.way ?? null, over: !!l.querySelector('.te-earlier'), held: document.activeElement === __first }; })()`);
      console.log(`earlier ${J({ was, now })}`);
      assert.ok(now.rows > was.rows, `earlier rows came: ${J({ was, now })}`);
      assert.ok(Math.abs(now.y - was.y) <= 1.5, `the row that was first stays where it was: ${J({ was, now })}`);
      assert.ok(now.here !== null && Math.abs(now.here) <= 1, `the mark on its row at once, never gliding after it: ${J(now)}`);
      assert.equal(now.way, null, "the mark counted anew, never rolled");
      return { ...now, came: now.rows - was.rows };
    };

    step("Step 4: a short thread open at its end is at its last landmark: 3 of 3, nothing after it; back to its own top, back to the one before, and on");
    const l = await light;
    const says = () => app.run(`(() => { const r = document.querySelector('.th > .te-rail'); return r && { name: r.querySelector('.te-trg').getAttribute('aria-label'), off: [...r.querySelectorAll('.te-step')].map((b) => b.getAttribute('aria-disabled')) }; })()`);
    const pressStep = (dir) => app.run(`(document.querySelector('.th > .te-rail .te-step[data-dir="${dir}"]').click(), true)`);
    await app.run(`__pill.go({ project: ${J(l.project)}, screen: { kind: "thread", id: ${J(l.thread)} } })`);
    await app.until(`document.querySelectorAll('.th .msgs > article.me').length >= 3 && !!document.querySelector('.th > .te-rail')`, 30_000);
    await sleep(1_200);
    assert.deepEqual(await says(), { name: "Turn outline, 3 of 3", off: [null, "true"] });
    const shortTop = await app.run(`Math.round(document.querySelector('.th .msgs').scrollTop)`);
    await pressStep("on");
    await sleep(500);
    assert.equal(await app.run(`!!document.querySelector('.th .msgs [data-te-landed]')`), false, "a step with nowhere to go lands nowhere");
    assert.ok(Math.abs((await app.run(`Math.round(document.querySelector('.th .msgs').scrollTop)`)) - shortTop) <= 2, "and moves nothing");
    // Read past its top, back goes to the last prompt's own top first, as ⌘↑ does; then to the one before; then on.
    await pressStep("back");
    const own = await app.until(LANDED, 6_000);
    assert.ok(own.text.includes(PROMPTS[6]) && own.scrollTop < shortTop, `the last prompt's own top: ${J(own)}`);
    assert.deepEqual(await says(), { name: "Turn outline, 3 of 3", off: [null, "true"] });
    await sleep(1_600);
    await pressStep("back");
    const before = await app.until(LANDED, 6_000);
    assert.ok(before.text.includes(PROMPTS[5]), `the one before: ${J(before)}`);
    assert.deepEqual(await says(), { name: "Turn outline, 2 of 3", off: [null, null] });
    await sleep(1_600);
    await pressStep("on");
    await app.until(LANDED, 6_000);
    assert.deepEqual(await says(), { name: "Turn outline, 3 of 3", off: [null, "true"] });

    step("Step 4: Show earlier heads the Outline's rows; many read in above, the row that was first stays where it was, the mark never rolls");
    const d0 = await deep;
    await app.run(`__pill.go({ project: ${J(d0.project)}, screen: { kind: "thread", id: ${J(d0.thread)} } })`);
    await app.until(`[...document.querySelectorAll('.th .msgs > article.me')].some((a) => a.textContent.includes('Week 16 update')) && !!document.querySelector('.th > .te-rail')`, 30_000);
    await sleep(1_500);
    await openByKeys();
    /** The list's ends as drawn: more past either, and the fade there (#50942). */
    const ends = () => app.run(`(() => { const l = document.querySelector('.th > .te-ol .te-ol-list'); const cs = getComputedStyle(l); return { past: l.scrollHeight - l.clientHeight, above: l.hasAttribute('data-above'), below: l.hasAttribute('data-below'), up: cs.getPropertyValue('--_up').trim(), dn: cs.getPropertyValue('--_dn').trim() }; })()`);
    const atFoot = await ends();
    assert.ok(atFoot.past > 0 && atFoot.above && !atFoot.below && atFoot.up === "16px" && atFoot.dn === "8px", `opened at its last row, more above alone: ${J(atFoot)}`);
    await app.run(`(document.querySelector('.th > .te-ol .te-ol-list').scrollTop = 0, true)`);
    await app.until(`!document.querySelector('.th > .te-ol .te-ol-list').hasAttribute('data-above')`, 2_000);
    const atHead = await ends();
    assert.ok(atHead.below && atHead.up === "8px" && atHead.dn === "16px", `at its first row, more below alone: ${J(atHead)}`);
    // Up from the first row is Show earlier, Home too; Down from it the first row again.
    const focused = () => app.run(`(() => { const e = document.activeElement; return e?.classList.contains('te-earlier') ? 'Show earlier' : Number(e?.querySelector?.('.te-no')?.textContent ?? 0); })()`);
    await app.run(`(document.querySelector('.th > .te-ol .te-row').focus({ preventScroll: true }), true)`);
    await key("ArrowUp", 38);
    assert.equal(await focused(), "Show earlier", "Up from the first row");
    await key("ArrowUp", 38);
    assert.equal(await focused(), "Show earlier", "and no further");
    await key("ArrowDown", 40);
    assert.equal(await focused(), 1, "Down from it");
    await key("End", 35);
    assert.ok((await focused()) > 1, "End: the last row");
    await key("Home", 36);
    assert.equal(await focused(), "Show earlier", "Home: the first of the list");
    // A page may hold one long run of work and no more: on, until one brings several rows at once.
    let many = await readEarlier();
    for (let n = 0; n < 8 && many.came < 3 && many.over; n++) many = await readEarlier();
    assert.ok(many.came >= 3 && many.scrolled > 60, `several rows came in above, the list scrolled by them: ${J(many)}`);
    await key("Escape", 27);
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);

    await openThread(app, w.project, w.thread);

    step("the head: one compact Deliverables and files control with its count, before Lineage and More");
    const tools = await app.run(`[...document.querySelectorAll('.thh > :is(button, [role=button]):not(.bk)')].map((b) => b.getAttribute('aria-label'))`);
    const label = tools.find((t) => /^Deliverables and files, \d+$/.test(t ?? ""));
    assert.ok(label, J(tools));
    assert.ok(Number(label.split(", ")[1]) >= 8, `every deliverable, chart, table, view and file: ${label}`);
    assert.ok(tools.indexOf(label) < tools.indexOf("More"), J(tools));

    step("the rail in the end gutter: clear of the reading column and the pane's edge");
    const f0 = await app.run(FACTS);
    assert.ok(f0.rail, `a rail: ${J(f0)}`);
    assert.ok(f0.place?.of >= 6 && f0.place.at >= 1, `named for where the reader is, of how many: ${J(f0.place)}`);
    assert.ok(f0.column && f0.rail.left >= f0.column.right + 8, `clear of the column: ${J({ rail: f0.rail, column: f0.column })}`);
    assert.ok(f0.rail.right <= f0.pane.right - 8, `clear of the pane's edge: ${J({ rail: f0.rail, pane: f0.pane })}`);
    assert.equal(f0.rawId, null);
    assert.equal(f0.midDot, false);

    const fig = await part(".te-trg");
    const back = await part('.te-step[data-dir="back"]');

    step("Step 4: opened at its live end the thread is at its last landmark; the mark whole on the capsule's middle, no number drawn");
    const end0 = await place();
    assert.equal(end0.at, end0.of, `at the end: ${J(end0)}`);
    const clear = await misdrawn(app, false);
    console.log(`the mark ${J(clear)}`);
    assert.deepEqual(clear.bad, []);

    step("Step 4: the last of the earlier turns read in, Show earlier goes and the focus in it goes to the row that was first");
    await openByKeys();
    // Owner: "Remove the + from turn scrubber". Turns not read in are the Outline's to say, by Show earlier.
    const unread = await app.run(`(() => { const t = document.querySelector('.th > .te-rail .te-trg'); return { drawn: t.textContent.trim(), name: t.getAttribute('aria-label'), plus: !!document.querySelector('.te-plus'), earlier: document.querySelector('.th > .te-ol .te-earlier')?.textContent.trim() ?? null }; })()`);
    assert.equal(unread.earlier, "Show earlier", `the long thread opens with earlier turns not read in: ${J(unread)}`);
    assert.ok(!unread.plus && unread.drawn === "" && !unread.name.includes("+"), `and the capsule draws no word and says no plus: ${J(unread)}`);
    const whole = await ends();
    assert.ok(whole.past <= 0 && !whole.above && !whole.below, `fourteen rows and Show earlier stand whole at 1440 by 900, none cut: ${J(whole)}`);
    const last = await readEarlier();
    assert.equal(last.over, false, `nothing more to read in: ${J(last)}`);
    assert.ok(last.held, `the focus on the row that was first: ${J(last)}`);
    const end1 = await place();
    assert.ok(end1.at === end1.of && end1.of > end0.of, `still at the end, of more: ${J({ end0, end1 })}`);

    step("Step 4: Home and End go to the first row and the last; the unseen Close closes it and gives the focus back");
    await app.run(`(document.querySelector('.th > .te-ol .te-row[aria-current=location]').focus({ preventScroll: true }), true)`);
    const focusNo = () => app.run(`Number(document.activeElement?.querySelector?.('.te-no')?.textContent ?? 0)`);
    await key("Home", 36);
    assert.equal(await focusNo(), 1, "Home: the first row");
    await key("End", 35);
    assert.equal(await focusNo(), end1.of, "End: the last");
    const unseen = await app.run(`(() => { const b = document.querySelector('.th > .te-ol .te-hd > button.sr'); if (!b) return null; const r = b.getBoundingClientRect(); return { name: b.textContent.trim(), tab: b.tabIndex, w: r.width, h: r.height }; })()`);
    assert.ok(unseen && unseen.name === "Close turn outline" && unseen.tab === -1 && unseen.w <= 1 && unseen.h <= 1, J(unseen));
    await app.run(`(document.querySelector('.th > .te-ol .te-hd > button.sr').click(), true)`);
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);
    await app.until(`document.activeElement?.classList.contains('te-trg')`, 2_000);
    await app.run(`(document.activeElement?.blur?.(), true)`);

    step("Step 4: a hover on back alone opens nothing over the turn it goes to; from the mark's peek it lights its row");
    await mouse("mouseMoved", back.x, back.y);
    await sleep(600);
    assert.equal(await app.run(`!!document.querySelector('.th > .te-ol')`), false, "no peek from back");
    await mouse("mouseMoved", fig.x, fig.y);
    await app.until(`document.querySelector('.th > .te-ol')?.dataset.mode === 'pop'`, 3_000);
    await mouse("mouseMoved", back.x, back.y);
    await app.until(`!!document.querySelector('.th > .te-ol .te-row[data-lit]')`, 3_000);
    await sleep(500);
    const lit = await app.run(`(() => { const alpha = ${ALPHA_OF}; const r = document.querySelector('.th > .te-ol .te-row[data-lit]'); const c = document.querySelector('.th > .te-ol .te-row[aria-current=location]'); return { lit: Number(r?.querySelector('.te-no').textContent), here: Number(c?.querySelector('.te-no').textContent), focus: document.querySelector('.th > .te-ol').contains(document.activeElement), fill: alpha(getComputedStyle(r, '::before').backgroundColor), mark: alpha(getComputedStyle(document.querySelector('.th > .te-ol .te-here')).backgroundColor) }; })()`);
    const p0 = await place();
    assert.equal(lit.here, p0.at, `the Outline's numbers are the capsule's: ${J({ lit, p0 })}`);
    assert.ok(lit.lit === p0.at || lit.lit === p0.at - 1, `lit: the one it goes to: ${J({ lit, p0 })}`);
    assert.equal(lit.focus, false, "a peek takes no focus");
    assert.ok(Math.abs(lit.fill - 0.12) < 0.015 && Math.abs(lit.mark - 0.04) < 0.015, `one row lit, the reader's own stepped back: ${J(lit)}`);

    step("#49480: a step back goes where it was lit, its mark moved at once, and the peek goes with it");
    await app.run(`(document.querySelector('.th .msgs [data-te-landed]')?.removeAttribute('data-te-landed'), true)`);
    await mouse("mousePressed", back.x, back.y, { button: "left", buttons: 1, clickCount: 1 });
    await mouse("mouseReleased", back.x, back.y, { button: "left", clickCount: 1 });
    await app.until(`(${PLACE})?.at === ${lit.lit}`, 1_500);
    await app.until(LANDED, 6_000);
    assert.equal((await place()).at, lit.lit, "and still once it lands");
    assert.equal(await app.run(`!!document.querySelector('.th > .te-ol')`), false, "the peek closes on a step");
    // Off the live end now, Jump to latest's band come in: the capsule stands where it stood, back still under the pointer.
    assert.equal(await app.run(`!!document.querySelector('.desk-dn')`), true, "Jump to latest offered");
    assert.deepEqual(await part('.te-step[data-dir="back"]'), back, "the capsule never moves from under the pointer");
    await sleep(500);
    assert.equal(await app.run(`!!document.querySelector('.th > .te-ol')`), false, "and stays closed under the resting pointer");
    // Pressed again where it is, it steps again.
    await mouse("mousePressed", back.x, back.y, { button: "left", buttons: 1, clickCount: 1 });
    await mouse("mouseReleased", back.x, back.y, { button: "left", clickCount: 1 });
    await app.until(`(${PLACE})?.at === ${lit.lit - 1}`, 3_000);
    await sleep(900);
    assert.equal(await app.run(`!!document.querySelector('.th > .te-ol')`), false, "a second press on back is no press on the mark");

    step("Step 4: kept open by a press, the Outline stays through a step");
    await mouse("mouseMoved", fig.x, fig.y);
    await mouse("mousePressed", fig.x, fig.y, { button: "left", buttons: 1, clickCount: 1 });
    await mouse("mouseReleased", fig.x, fig.y, { button: "left", clickCount: 1 });
    await app.until(`document.querySelector('.th > .te-rail .te-trg').classList.contains('on')`, 3_000);
    await mouse("mouseMoved", back.x, back.y);
    await app.until(`!!document.querySelector('.th > .te-ol .te-row[data-lit]')`, 3_000);
    await app.run(`(document.querySelector('.th .msgs [data-te-landed]')?.removeAttribute('data-te-landed'), true)`);
    await mouse("mousePressed", back.x, back.y, { button: "left", buttons: 1, clickCount: 1 });
    await mouse("mouseReleased", back.x, back.y, { button: "left", clickCount: 1 });
    await app.until(LANDED, 6_000);
    await sleep(500);
    assert.ok(await app.run(`!!document.querySelector('.th > .te-ol')`), "kept");
    await mouse("mouseMoved", fig.x, fig.y);
    await mouse("mousePressed", fig.x, fig.y, { button: "left", buttons: 1, clickCount: 1 });
    await mouse("mouseReleased", fig.x, fig.y, { button: "left", clickCount: 1 });
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);
    await mouse("mouseMoved", 5, 5);
    await sleep(400);

    step("#49480: a drag from the mark runs through the rows; the thread waits, then goes to the one let go on");
    await mouse("mouseMoved", fig.x, fig.y);
    await sleep(900);
    const topD = await app.run(`Math.round(document.querySelector('.th .msgs').scrollTop)`);
    const from = (await place()).at;
    await mouse("mousePressed", fig.x, fig.y, { button: "left", buttons: 1, clickCount: 1 });
    for (const dy of [-10, -26, -44, -56]) {
      await mouse("mouseMoved", fig.x, fig.y + dy, { button: "left", buttons: 1 });
      await sleep(40);
    }
    // The hand's last move said, not one before it: 56px up, less a mouse's 5px slop, is three rows of 18px (or 17).
    await app.until(`!!document.querySelector('.th > .te-rail[data-scrub]') && (${PLACE})?.at === ${from - 3}`, 2_000);
    const mid = await app.run(`({ at: (${PLACE}).at, lit: Number(document.querySelector('.th > .te-ol .te-row[data-lit] .te-no').textContent), top: Math.round(document.querySelector('.th .msgs').scrollTop) })`);
    assert.ok(mid.at < from && mid.at === mid.lit, `the capsule's name and the lit row go with the hand: ${J({ from, mid })}`);
    assert.ok(Math.abs(mid.top - topD) <= 2, `the thread waits: ${J({ topD, mid })}`);
    await app.run(`(document.querySelector('.th .msgs [data-te-landed]')?.removeAttribute('data-te-landed'), true)`);
    await mouse("mouseReleased", fig.x, fig.y - 56, { button: "left", clickCount: 1 });
    await app.until(LANDED, 6_000);
    assert.equal((await place()).at, mid.at, "landed on the one let go on");
    await mouse("mouseMoved", 5, 5);
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);
    // Only the click a drag ends in is spent: the keys' press after it opens the Outline, and again closes it.
    await app.run(`(document.querySelector('.th > .te-rail .te-trg').focus(), true)`);
    await key("Enter", 13, "\r");
    await app.until(`document.querySelector('.th > .te-rail .te-trg').classList.contains('on')`, 3_000);
    await key("Escape", 27);
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);

    step("#49480: Escape gives a drag up: nothing moves");
    const stay = await app.run(`Math.round(document.querySelector('.th .msgs').scrollTop)`);
    await mouse("mouseMoved", fig.x, fig.y);
    await mouse("mousePressed", fig.x, fig.y, { button: "left", buttons: 1, clickCount: 1 });
    await mouse("mouseMoved", fig.x, fig.y + 40, { button: "left", buttons: 1 });
    await app.until(`!!document.querySelector('.th > .te-rail[data-scrub]')`, 2_000);
    await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.until(`!document.querySelector('.th > .te-rail[data-scrub]')`, 2_000);
    await mouse("mouseMoved", 5, 5, { button: "left", buttons: 1 });
    await mouse("mouseReleased", 5, 5, { button: "left", clickCount: 1 });
    await sleep(500);
    assert.ok(Math.abs((await app.run(`Math.round(document.querySelector('.th .msgs').scrollTop)`)) - stay) <= 2, "the thread stayed");
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);
    // Back at the live end, as it opened.
    await app.run(`(() => { const d = document.querySelector('.desk-dn'); if (d) d.click(); return true; })()`);
    await app.until(`!document.querySelector('.desk-dn')`, 8_000);
    await sleep(900);

    step("Step 4 P2-1: the capsule gone mid-drag (a narrower window) leaves no drag behind: back, it says where the reader is");
    const was = await place();
    assert.equal(was.at, was.of, `at the live end: ${J(was)}`);
    await mouse("mouseMoved", fig.x, fig.y);
    await mouse("mousePressed", fig.x, fig.y, { button: "left", buttons: 1, clickCount: 1 });
    for (const dy of [-20, -44, -60]) {
      await mouse("mouseMoved", fig.x, fig.y + dy, { button: "left", buttons: 1 });
      await sleep(40);
    }
    await app.until(`!!document.querySelector('.th > .te-rail[data-scrub]')`, 2_000);
    assert.ok((await place()).at < was.at, "dragged off the last");
    await app.send("Emulation.setDeviceMetricsOverride", { width: 834, height: 900, deviceScaleFactor: 0, mobile: false });
    await app.until(`!document.querySelector('.th > .te-rail')`, 5_000);
    await sleep(300);
    assert.equal(await app.run(`!!document.querySelector('.th > .te-ol, .th > .te-ol-scrim')`), false, "what the drag opened never stays as a cover over the pane");
    await mouse("mouseReleased", 5, 5, { button: "left", clickCount: 1 });
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false });
    await app.until(`!!document.querySelector('.th > .te-rail')`, 5_000);
    await sleep(900);
    assert.equal(await app.run(`!!document.querySelector('.th > .te-rail[data-scrub]')`), false, "no drag left");
    assert.deepEqual(await place(), was, "the capsule is at the reader's own landmark");
    await mouse("mouseMoved", fig.x, fig.y);
    await app.until(`document.querySelector('.th > .te-ol')?.dataset.mode === 'pop'`, 3_000);
    assert.equal(await app.run(`document.querySelector('.th > .te-ol .te-row[data-lit]') === null`), true, "no row lit by a drag that is over");
    await mouse("mouseMoved", 5, 5);
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);

    step("P2-2: held at the live end, a jump to the last ask already in sight lets go of nothing (no Jump to latest)");
    assert.equal(await app.run(`!!document.querySelector('.desk-dn')`), false, "held at the end as it opens");
    await app.run(`document.querySelector('.th > .te-rail .te-trg').click()`);
    await app.until(`!!document.querySelector('.th > .te-ol')`, 5_000);
    await app.run(`[...document.querySelectorAll('.th > .te-ol .te-pill')].find((p) => p.textContent.startsWith('Asks')).click()`);
    await sleep(200);
    await app.run(`(document.querySelector('.th .msgs [data-te-landed]')?.removeAttribute('data-te-landed'), [...document.querySelectorAll('.th > .te-ol .te-row')].pop().click(), true)`);
    const atEnd = await app.until(LANDED, 6_000);
    assert.ok(atEnd.ask?.startsWith("ask:") && atEnd.atEnd, `the last ask, at the end: ${J(atEnd)}`);
    await sleep(400);
    assert.equal(await app.run(`!!document.querySelector('.desk-dn')`), false, "still held at the live end");
    await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);

    step("from the thread's end, Ctrl+↑ hops up landmark by landmark, each landing under the pane's top");
    await app.run(`(document.activeElement?.blur?.(), true)`);
    const firstPrompt = PROMPTS[0];
    const drawnAtEnd = await app.run(`[...document.querySelectorAll('.th .msgs > article.me')].some((a) => a.textContent.includes(${J(firstPrompt)}))`);
    console.log(`the first prompt drawn at the end: ${drawnAtEnd} (virtual.ts draws only the turns near the screen)`);
    const landings = [];
    for (let i = 0; i < 40; i++) {
      const at = await hopped(app, -1);
      if (!at) break;
      landings.push(at);
      assert.ok((at.top >= -2 && at.top <= 140) || at.atEnd, `landed under the pane's top: ${J(at)}`);
      if (at.text.includes(firstPrompt)) break;
      await sleep(150);
    }
    console.log(`landed ${landings.length} times: ${J(landings.map((l) => l.k ?? l.ask ?? l.deliverable))}`);
    assert.ok(landings.length >= 6, `hopped through the landmarks: ${J(landings)}`);
    assert.ok(landings.some((l) => l.ask) || landings.some((l) => l.deliverable), `asks and deliverables are landmarks too: ${J(landings)}`);
    assert.ok(landings.at(-1).text.includes(firstPrompt), `reached the first prompt: ${J(landings.at(-1))}`);

    step("at the first landmark Ctrl+↑ stays: no wrap to the end");
    const top0 = await app.run(`Math.round(document.querySelector('.th .msgs').scrollTop)`);
    assert.equal(await hopped(app, -1), null, "nothing landed");
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.th > .te-rail .te-step')].map((b) => b.getAttribute('aria-disabled'))`), ["true", null], "the capsule's step back has nowhere to go");
    assert.equal((await place()).at, 1);
    const first = await misdrawn(app, false);
    assert.deepEqual(first.bad, [], `the line before the first dims: ${J(first)}`);
    assert.ok(Math.abs((await app.run(`Math.round(document.querySelector('.th .msgs').scrollTop)`)) - top0) <= 2, "the pane stayed");

    step("Ctrl+↓ goes on to the next one");
    const down = await hopped(app, 1);
    assert.ok(down && !down.text.includes(firstPrompt), `the next landmark: ${J(down)}`);
    assert.ok(down.scrollTop > top0, "further down");
    // R2-1: a landing down is held under the pane's top as a landing up is, or rests at the live end.
    assert.ok((down.top >= -2 && down.top <= 140) || down.atEnd, `⌘↓ lands under the pane's top: ${J(down)}`);

    step("the rail's trigger opens the Turn Outline beside it; Asks filters; a row jumps to its ask");
    await app.run(`document.querySelector('.th > .te-rail .te-trg').click()`);
    await app.until(`(() => { const o = document.querySelector('.th > .te-ol'); return o?.dataset.mode === 'pop' && o.getAnimations().every((a) => a.playState === 'finished'); })()`, 5_000);
    const ol = await app.run(`(() => { const o = document.querySelector('.th > .te-ol'); const r = o.getBoundingClientRect(); const rail = document.querySelector('.th > .te-rail').getBoundingClientRect(); return { right: Math.round(r.right), railLeft: Math.round(rail.left), rows: o.querySelectorAll('.te-row').length, current: o.querySelector('.te-row[aria-current=location]')?.textContent ?? null, pills: [...o.querySelectorAll('.te-pill')].map((p) => [...p.children].map((c) => c.textContent.trim()).join(' ')), focus: document.activeElement?.classList.contains('te-row') ?? false, text: o.innerText }; })()`);
    console.log(`outline ${J({ ...ol, text: undefined })}`);
    // itm_01MAE6DC: every kind and its count in one row, nothing cut and no fade over the last count. Then the same row
    // with two 3-digit counts (a thread of 120 prompts), on a copy beside it (the live pills left untouched).
    const strip = await app.run(`(() => { const o = document.querySelector('.th > .te-ol'); const s = o.querySelector('.te-fl'); const at = (x) => ({ stripX: x.scrollWidth - x.clientWidth, client: x.clientWidth, scroll: x.scrollWidth }); const now = { ...at(s), w: Math.round(o.getBoundingClientRect().width), mask: getComputedStyle(s).maskImage }; const c = s.cloneNode(true); c.setAttribute('aria-hidden', 'true'); const n = ['150', '120', '15', '15']; c.querySelectorAll('.te-pill-n').forEach((x, i) => { x.textContent = n[i] ?? '18'; }); s.after(c); const big = { ...at(c), labels: [...c.querySelectorAll('.te-pill')].map((p) => p.innerText.replace(/\\s+/g, ' ').trim()) }; c.remove(); return { now, big }; })()`);
    console.log(`outline filter ${J(strip)}`);
    assert.equal(strip.now.stripX, 0, `the filter's row cut: ${J(strip.now)}`);
    assert.ok(strip.now.mask === "none" || strip.now.mask === "", `no fade over the last count: ${J(strip.now)}`);
    assert.equal(strip.big.stripX, 0, `two 3-digit counts cut the row: ${J(strip.big)}`);
    // #49627: the reader's row off the list's foot. Round 2: one grid, every edge of it.
    const popF = await app.run(FACTS);
    console.log(`outline grid pop ${J({ curGap: popF.outline.curGap, grid: popF.outline.grid })}`);
    assert.ok(popF.outline.curGap === null || popF.outline.curGap >= 8, `the reader's row off the foot: ${J(popF.outline.curGap)}`);
    assert.deepEqual(checkGrid(popF), []);
    assert.equal(popF.drawn.left - popF.outline.right, 8, "8px from the capsule as drawn");
    assert.ok(ol.right <= ol.railLeft, `at the rail's inline start: ${J(ol)}`);
    assert.ok(ol.rows >= 8, J(ol));
    assert.ok(ol.current, "the row where the reader is");
    assert.ok(ol.focus, "the focus on a row");
    assert.ok(ol.pills.some((p) => /^All \d+$/.test(p)) && ol.pills.some((p) => /^Prompts \d+$/.test(p)) && ol.pills.some((p) => /^Asks \d+$/.test(p)), J(ol.pills));
    assert.doesNotMatch(ol.text, RAW_ID);
    assert.doesNotMatch(ol.text, /·/);
    await app.run(`[...document.querySelectorAll('.th > .te-ol .te-pill')].find((p) => p.textContent.startsWith('Asks')).click()`);
    await sleep(200);
    const askRows = await app.run(`[...document.querySelectorAll('.th > .te-ol .te-row')].map((r) => r.dataset.kind)`);
    assert.ok(askRows.length >= 2 && askRows.every((k) => k === "ask"), J(askRows));
    await app.run(`(document.querySelector('.th .msgs [data-te-landed]')?.removeAttribute('data-te-landed'), document.querySelector('.th > .te-ol .te-row').click(), true)`);
    const atAsk = await app.until(LANDED, 6_000);
    assert.ok(atAsk.ask?.startsWith("ask:"), `an ask's card: ${J(atAsk)}`);
    assert.ok(await app.run(`!!document.querySelector('.th > .te-ol')`), "beside the rail the Outline stays for the next");

    step("Wave N13 follow-up Fix 1: the chosen pill keyboard-focused keeps its deeper fill; one not chosen takes the faint one");
    const onPill = await focusedFill(app, `.th > .te-ol .te-pill[aria-pressed="true"]`);
    const offPill = await focusedFill(app, `.th > .te-ol .te-pill[aria-pressed="false"]`);
    console.log(`focused pills ${J({ onPill, offPill })}`);
    assert.equal(onPill.pressed, "true");
    assert.ok(onPill.visible && offPill.visible, `both :focus-visible: ${J({ onPill, offPill })}`);
    assert.ok(Math.abs(onPill.alpha - 0.09) < 0.015, `the chosen pill's 9%: ${J(onPill)}`);
    assert.ok(Math.abs(offPill.alpha - 0.05) < 0.015, `a pill not chosen, 5%: ${J(offPill)}`);
    assert.ok(onPill.alpha > offPill.alpha, `deeper when chosen: ${J({ onPill, offPill })}`);
    for (const p of [onPill, offPill]) assert.ok(p.outline === "none" || p.outline === "", `no ring: ${J(p)}`);

    step("Wave N13 follow-up Fix 3: the Outline beside the rail (pop) leaves Ctrl+↓ / Ctrl+↑ to the hop, in its filter");
    await app.run(`(document.activeElement?.blur?.(), true)`);
    const popDown = await hopped(app, 1);
    assert.ok(popDown?.ask?.startsWith("ask:"), `Ctrl+↓ hops to the next ask, the Outline open beside: ${J(popDown)}`);
    assert.notEqual(popDown.ask, atAsk.ask, "onward");
    await sleep(200);
    const popUp = await hopped(app, -1);
    assert.ok(popUp?.ask === atAsk.ask, `Ctrl+↑ back to the first ask: ${J({ popUp, atAsk })}`);
    assert.ok(await app.run(`document.querySelector('.th > .te-ol')?.dataset.mode === 'pop'`), "the Outline stays beside");

    step("Escape closes the Outline and the focus goes back to the trigger");
    await app.run(`document.querySelector('.th > .te-ol .te-row').focus()`);
    await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);
    assert.equal(await app.run(`document.activeElement?.classList.contains('te-trg')`), true);

    step("Deliverables and files: beside the pane, the lineage stepped aside, filters by kind");
    await app.run(`document.querySelector('.thh .te-ab').click()`);
    await app.until(`document.querySelector('.th > .lnp.te-assets')?.dataset.mode === 'beside'`, 5_000);
    const d = await app.run(`(() => { const a = document.querySelector('.th > .lnp.te-assets'); return { lin: document.querySelector('.th.pane').dataset.lin, rows: [...a.querySelectorAll('.te-r')].map((r) => ({ cat: r.dataset.category, name: r.querySelector('.te-rn').textContent, meta: r.querySelector('.te-rm').textContent })), pills: [...a.querySelectorAll('.te-pill')].map((p) => [...p.children].map((c) => c.textContent.trim()).join(' ')), field: !!a.querySelector('.te-q'), pressed: document.querySelector('.thh .te-ab').getAttribute('aria-pressed'), focus: document.activeElement?.classList.contains('te-t') ?? false, text: a.innerText, labels: [...a.querySelectorAll('[aria-label]')].map((x) => x.getAttribute('aria-label')).join(' ') }; })()`);
    console.log(`drawer ${J({ ...d, text: undefined, labels: undefined })}`);
    assert.equal(d.lin, "beside");
    assert.equal(d.pressed, "true");
    assert.ok(d.focus, "the focus on the drawer's title");
    for (const cat of ["deliverable", "chart", "pdf", "image"]) assert.ok(d.rows.some((r) => r.cat === cat), `a ${cat}: ${J(d.rows)}`);
    for (const n of ["Budget plan.md", "Launch brief.md", "Orders by day", "Slowest routes", "Venue photo.png", "Venue contract.pdf"]) assert.ok(d.rows.some((r) => r.name === n), `${n}: ${J(d.rows)}`);
    assert.ok(d.field, "a filter field from 8 items");
    assert.doesNotMatch(d.text + d.labels, RAW_ID);
    assert.doesNotMatch(d.text + d.labels, /·/);
    assert.equal(await app.run(`!!document.querySelector('.th > .lnp:not(.te-assets)')`), false, "the lineage stepped aside");
    await app.run(`[...document.querySelectorAll('.th > .te-assets .te-pill')].find((p) => p.textContent.startsWith('Charts')).click()`);
    await sleep(200);
    const charts = await app.run(`[...document.querySelectorAll('.th > .te-assets .te-r')].map((r) => r.dataset.category)`);
    assert.ok(charts.length >= 3 && charts.every((c) => c === "chart"), J(charts));

    step("a chart's row goes to the chart in its turn; the drawer stays beside");
    await app.run(`(document.querySelector('.th .msgs [data-te-landed]')?.removeAttribute('data-te-landed'), [...document.querySelectorAll('.th > .te-assets .te-rb')].find((b) => b.textContent.includes('Orders by day')).click(), true)`);
    const atChart = await app.until(`(() => { const l = ${LANDED}; return l && (l.label === 'Orders by day' || l.text.includes('Orders by day')) ? l : null; })()`, 8_000);
    assert.ok((atChart.top >= -2 && atChart.top <= 140) || atChart.atEnd, J(atChart));
    assert.ok(await app.run(`!!document.querySelector('.th > .te-assets')`), "still beside");

    step("Wave N13 follow-up 2 Fix 4: the drawer beside the pane leaves Ctrl+↑ to the hop, the focus on the page itself");
    await app.run(`(document.activeElement?.blur?.(), true)`);
    assert.equal(await app.run(`document.activeElement === document.body`), true, "the focus on <body>");
    const besideHop = await hopped(app, -1);
    assert.ok(besideHop && ((besideHop.top >= -2 && besideHop.top <= 140) || besideHop.atEnd), `Ctrl+↑ hops with the drawer beside: ${J(besideHop)}`);
    assert.ok(await app.run(`document.querySelector('.th > .lnp.te-assets')?.dataset.mode === 'beside'`), "the drawer stays beside");

    step("the Lineage control takes the region back from the drawer");
    await app.run(`document.querySelector('.thh .lnc').click()`);
    await app.until(`!document.querySelector('.th > .te-assets')`, 5_000);
    assert.equal(await app.run(`document.querySelector('.thh .te-ab').getAttribute('aria-pressed')`), "false");
    await app.run(`document.querySelector('.thh .lnc').getAttribute('aria-pressed') === 'true' && document.querySelector('.thh .lnc').click()`);
    await sleep(300);

    step("P2-3: with the focus in the side region, Ctrl+↑ is the panel's, never a hop");
    await app.run(`document.querySelector('.thh .te-ab').click()`);
    await app.until(`document.querySelector('.th > .lnp.te-assets')?.dataset.mode === 'beside'`, 5_000);
    await app.run(`(document.querySelector('.th .msgs [data-te-landed]')?.removeAttribute('data-te-landed'), document.querySelector('.th > .te-assets .te-rb').focus(), true)`);
    const scrolled = await app.run(`Math.round(document.querySelector('.th .msgs').scrollTop)`);
    await hop(app, -1);
    await sleep(900);
    assert.equal(await app.run(`!!document.querySelector('.th .msgs [data-te-landed]')`), false, "no landing");
    assert.ok(Math.abs((await app.run(`Math.round(document.querySelector('.th .msgs').scrollTop)`)) - scrolled) <= 2, "the pane stayed");

    step("a deliverable's row opens it beside the thread; the drawer steps aside");
    await app.run(`[...document.querySelectorAll('.th > .te-assets .te-rb')].find((b) => b.textContent.includes('Budget plan.md')).click()`);
    await app.until(`!!document.querySelector('.th > .dlp')`, 15_000);
    assert.equal(await app.run(`!!document.querySelector('.th > .te-assets')`), false, "stepped aside for the file");

    step("P2-4: Lineage pressed with the file beside closes the drawer for good: it never comes back once the file goes");
    await app.run(`document.querySelector('.thh .lnc').click()`);
    await app.until(`!document.querySelector('.th > .dlp')`, 15_000);
    await sleep(500);
    assert.equal(await app.run(`!!document.querySelector('.th > .te-assets')`), false, "the drawer stays closed");
    assert.equal(await app.run(`document.querySelector('.thh .te-ab').getAttribute('aria-pressed')`), "false");

    step("Wave N13 follow-up 3 N2: two threads side by side; Ctrl+↑ with the focus on <body> hops the active pane only");
    const w2 = await light;
    assert.equal(w2.project, w.project, "both threads in one project");
    console.log(`seeded the second ${J(w2)}`);
    await app.until(`!!globalThis.__pill?.split`, 10_000);
    assert.equal(await app.run(`__pill.split.open(${J(w2.thread)}, ${J(w2.project)})`), true, "the split opens");
    const PRIMARY = ".app.r27>.th.pane[data-split-role=primary]";
    const SECONDARY = ".app.r27>.th.pane[data-split-role=secondary]";
    await app.until(`!!document.querySelector(${J(PRIMARY)} + ' .msgs > article.ag') && !!document.querySelector(${J(SECONDARY)} + ' .msgs > article.ag') && ${held(w2.thread)} && !${held(w2.thread)}.loading`, 30_000);
    // The light thread has no files, so no Deliverables and files control: its head and its three prompts drawn.
    await app.until(`!!document.querySelector(${J(SECONDARY)} + ' .thh') && document.querySelectorAll(${J(SECONDARY)} + ' .msgs > article.me').length >= 3`, 15_000);
    await sleep(1_200);
    // Each at its end: a landmark above it to land on.
    for (const pane of [PRIMARY, SECONDARY]) await app.run(`(() => { const m = document.querySelector(${J(pane)} + ' .msgs'); m.scrollTop = m.scrollHeight; return true; })()`);
    await sleep(900);
    const paneTop = (pane) => app.run(`Math.round(document.querySelector(${J(pane)} + ' .msgs').scrollTop)`);
    const paneLanded = (pane) => app.run(`!!document.querySelector(${J(pane)} + ' .msgs [data-te-landed]')`);
    // A press on the pane's bar, on its project's name (never its controls: Switch thread, Swap, Detach, Close).
    const activate = async (pane, role) => {
      const at = await app.run(`(() => { const b = document.querySelector(${J(pane)} + ' .sp-bar .sp-lbl').getBoundingClientRect(); return { x: b.left + Math.min(24, b.width / 2), y: b.top + b.height / 2 }; })()`);
      await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", clickCount: 1 });
      await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button: "left", clickCount: 1 });
      await app.until(`document.querySelector('.sp-bar[data-active]')?.dataset.role === ${J(role)} && !!document.querySelector(${J(pane)} + ' .msgs')`, 5_000);
      await sleep(300);
    };
    /** What both panes hold, said when a landing does not come. */
    const splitState = () =>
      app.run(`(() => { const one = (sel) => { const p = document.querySelector(sel); if (!p) return null; const m = p.querySelector('.msgs'); return { top: m && Math.round(m.scrollTop), end: m && Math.round(m.scrollHeight - m.clientHeight), lin: p.querySelector(':scope > .lnp')?.dataset.mode ?? null, dlp: p.querySelector(':scope > .dlp')?.dataset.mode ?? null, ssp: !!p.querySelector('.ssp-big'), place: p.querySelector('.te-trg')?.getAttribute('aria-label') ?? null, w: Math.round(p.getBoundingClientRect().width) }; }; return { active: document.querySelector('.sp-bar[data-active]')?.dataset.role ?? null, focus: document.activeElement === document.body ? 'body' : (document.activeElement?.className || document.activeElement?.tagName), modal: !!document.querySelector('[data-slot=menu-content]:popover-open, [role="dialog"][aria-modal="true"], dialog[open]'), picker: !!document.querySelector('.sp-pop, .sp-pick-slot'), primary: one(${J(PRIMARY)}), secondary: one(${J(SECONDARY)}) }; })()`);
    for (const [on, off, role] of [
      [PRIMARY, SECONDARY, "primary"],
      [SECONDARY, PRIMARY, "secondary"],
    ]) {
      await activate(on, role);
      await app.run(`(document.querySelectorAll('.th .msgs [data-te-landed]').forEach((e) => e.removeAttribute('data-te-landed')), document.activeElement?.blur?.(), true)`);
      assert.equal(await app.run(`document.activeElement === document.body`), true, `the focus on <body> (${role} active)`);
      const [onTop, offTop] = [await paneTop(on), await paneTop(off)];
      await hop(app, -1);
      await app.until(`!!document.querySelector(${J(on)} + ' .msgs [data-te-landed]')`, 6_000).catch(async (e) => {
        console.log(`split state, ${role} active, no landing: ${J(await splitState())}`);
        throw e;
      });
      await sleep(600);
      const moved = (await paneTop(on)) !== onTop;
      const atEnd = await app.run(`(() => { const m = document.querySelector(${J(on)} + ' .msgs'); return m.scrollHeight - m.scrollTop - m.clientHeight < 2; })()`);
      assert.ok(moved || atEnd, `the ${role} pane hopped: ${J({ onTop, now: await paneTop(on) })}`);
      assert.equal(await paneLanded(off), false, `the idle pane never lands (${role} active)`);
      const offNow = await paneTop(off);
      assert.ok(Math.abs(offNow - offTop) <= 2, `the idle pane stays (${role} active): ${J({ offTop, offNow })}`);
    }
    await app.run(`(__pill.split.close(), true)`);
    await app.until(`!document.querySelector(${J(SECONDARY)})`, 5_000);

    const errors = app.said.filter((s) => s.level === "error").map((s) => s.text.slice(0, 300));
    if (errors.length) console.log(`the page said: ${J(errors.slice(0, 10))}`);
    assert.deepEqual(errors.filter((e) => /te-|TurnScrubber|ThreadAssets|turnScrubber|threadAssets/.test(e)), [], "no error from the new parts");
  } finally {
    await app.close();
  }
});

test("an upright tablet and a phone: no rail; More's Turn outline over the pane or from the foot; the drawer over it, 44px throughout", LONG, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    await app.listen();
    const w = await seeded(app);

    step("a narrow window under a mouse (560): the Outline from the foot on its one grid, Close's glyph too");
    await app.send("Emulation.setDeviceMetricsOverride", { width: 560, height: 900, deviceScaleFactor: 0, mobile: false });
    await reload(app);
    await openThread(app, w.project, w.thread);
    await more(app);
    await app.run(`[...${menuOpen}.querySelectorAll('[role=menuitem]')].find((m) => m.textContent.includes('Turn outline')).click()`);
    await app.until(`document.querySelector('.th > .te-ol')?.dataset.mode === 'sheet' && Math.abs(document.querySelector('.th > .te-ol').getBoundingClientRect().bottom - innerHeight) <= 1`, 5_000);
    const win = await app.run(FACTS);
    console.log(`outline narrow window ${J({ pointer: win.pointer, rows: win.outline.rows[0], grid: win.outline.grid })}`);
    assert.equal(win.pointer, "fine");
    assert.notEqual(win.outline.grid.close, null, "a Close drawn");
    assert.deepEqual(checkGrid(win), []);

    step("an iPad upright (834, a finger): no rail; the hardware keyboard still hops");
    await app.send("Emulation.setDeviceMetricsOverride", { width: 834, height: 1194, deviceScaleFactor: 2, mobile: false });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await reload(app);
    await openThread(app, w.project, w.thread);
    const t0 = await app.run(FACTS);
    assert.equal(t0.rail, null, `no rail on a narrow pane: ${J(t0.pane)}`);
    assert.ok(t0.button.w >= 44 && t0.button.h >= 44, `the head's control: ${J(t0.button)}`);
    await app.run(`(document.activeElement?.blur?.(), true)`);
    const hopT = await hopped(app, -1);
    assert.ok(hopT && ((hopT.top >= -2 && hopT.top <= 140) || hopT.atEnd), `Ctrl+↑ hops here too: ${J(hopT)}`);

    step("More offers Turn outline; it lies over the pane with a scrim, 44px rows; a row jumps and closes it");
    await more(app);
    const items = await app.run(`[...${menuOpen}.querySelectorAll('[role=menuitem]')].map((m) => m.textContent.trim())`);
    assert.ok(items.some((t) => t.startsWith("Turn outline")), J(items));
    await app.run(`[...${menuOpen}.querySelectorAll('[role=menuitem]')].find((m) => m.textContent.includes('Turn outline')).click()`);
    await app.until(`document.querySelector('.th > .te-ol')?.dataset.mode === 'over'`, 5_000);
    const tol = await app.run(FACTS);
    assert.ok(tol.outline.scrim, "a scrim");
    assert.ok(tol.outline.rows.every((h) => h >= 44), J(tol.outline.rows));
    assert.ok(tol.outline.pills.every((h) => h >= 44), J(tol.outline.pills));
    // itm_01MAE6DC: over the pane too, every kind and its count in one row (384px under a finger), no fade on the last.
    assert.equal(tol.outline.w, 384, `the Outline over the pane: ${J(tol.outline.w)}`);
    assert.equal(tol.outline.stripX, 0, `the filter's row cut over the pane: ${J({ strip: tol.outline.strip, labels: tol.outline.labels })}`);
    assert.ok(tol.outline.strip.mask === "none" || tol.outline.strip.mask === "", `no fade over the last count: ${J(tol.outline.strip)}`);
    assert.deepEqual(checkGrid(tol), []);

    step("Wave N13 follow-up Fix 3: the Outline over the pane (behind its scrim) has the keys: Ctrl+↑ lands nowhere");
    await app.run(`(document.querySelector('.th .msgs [data-te-landed]')?.removeAttribute('data-te-landed'), document.activeElement?.blur?.(), true)`);
    const overTop = await app.run(`Math.round(document.querySelector('.th .msgs').scrollTop)`);
    await hop(app, -1);
    await sleep(900);
    assert.equal(await app.run(`!!document.querySelector('.th .msgs [data-te-landed]')`), false, "no landing behind the Outline");
    assert.ok(Math.abs((await app.run(`Math.round(document.querySelector('.th .msgs').scrollTop)`)) - overTop) <= 2, "the pane stayed");
    assert.ok(await app.run(`document.querySelector('.th > .te-ol')?.dataset.mode === 'over'`), "the Outline still open");
    await app.run(`(document.querySelector('.th .msgs [data-te-landed]')?.removeAttribute('data-te-landed'), document.querySelector('.th > .te-ol .te-row').click(), true)`);
    await app.until(LANDED, 6_000);
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);

    step("the drawer over the pane with a scrim; Escape closes it, the focus back on its control");
    await app.run(`document.querySelector('.thh .te-ab').click()`);
    await app.until(`document.querySelector('.th > .te-assets')?.dataset.mode === 'over'`, 5_000);
    const ta = await app.run(FACTS);
    assert.ok(ta.assets.scrim, "a scrim");
    assert.ok(ta.assets.rows.every((h) => h >= 44), J(ta.assets.rows));
    assert.ok(ta.assets.jumps.every(([x, y]) => x >= 44 && y >= 44), J(ta.assets.jumps));
    assert.ok(ta.assets.pills.every((h) => h >= 38), J(ta.assets.pills));
    assert.equal(ta.assets.stripY, 0, "the pills never scroll up and down");

    step("Wave N13 follow-up 2 Fix 4: the drawer over the pane (behind its scrim) has the keys, the focus on <body> too");
    await app.run(`(document.querySelector('.th .msgs [data-te-landed]')?.removeAttribute('data-te-landed'), document.activeElement?.blur?.(), true)`);
    assert.equal(await app.run(`document.activeElement === document.body`), true, "the focus on <body>, as a tap that focuses nothing leaves it");
    const assetsTop = await app.run(`Math.round(document.querySelector('.th .msgs').scrollTop)`);
    for (const dir of [-1, 1]) {
      await hop(app, dir);
      await sleep(900);
      assert.equal(await app.run(`!!document.querySelector('.th .msgs [data-te-landed]')`), false, `no landing behind the drawer (${dir < 0 ? "Ctrl+↑" : "Ctrl+↓"})`);
      assert.ok(Math.abs((await app.run(`Math.round(document.querySelector('.th .msgs').scrollTop)`)) - assetsTop) <= 2, "the pane stayed");
    }
    assert.ok(await app.run(`document.querySelector('.th > .te-assets')?.dataset.mode === 'over'`), "the drawer still open");
    await app.run(`(document.querySelector('.th > .te-assets .te-t')?.focus({ preventScroll: true }), true)`);
    await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.until(`!document.querySelector('.th > .te-assets')`, 3_000);
    assert.equal(await app.run(`document.activeElement?.classList.contains('te-ab')`), true);

    step("Wave N13 follow-up 3 N1: the lineage over the pane (behind its scrim) has the keys, the focus on <body>");
    await app.run(`document.querySelector('.thh .lnc').click()`);
    await app.until(`document.querySelector('.th > .lnp:not(.te-assets):not(.tf-frame)')?.dataset.mode === 'over' && !!document.querySelector('.th > .lnp-scrim:not(.dlp-scrim):not(.tf-scrim):not(.te-scrim)')`, 5_000);
    await heldBehind(app, "the lineage over");
    assert.equal(await app.run(`document.querySelector('.th > .lnp:not(.te-assets):not(.tf-frame)')?.dataset.mode`), "over", "the lineage still open");
    await app.run(`document.querySelector('.th > .lnp-scrim:not(.dlp-scrim):not(.tf-scrim):not(.te-scrim)').click()`);
    await app.until(`!document.querySelector('.th > .lnp:not(.te-assets):not(.tf-frame)')`, 3_000);

    step("Wave N13 follow-up 3 N1: a file over the pane (behind its scrim) has the keys, the focus on <body>");
    assert.equal(await app.run(`__pill.split.beside(${J(w.thread)}, 'harbor-notes.txt', 'Harbor notes')`), true);
    await app.until(`document.querySelector('.th > .dlp')?.dataset.mode === 'over' && !!document.querySelector('.th > .dlp-scrim')`, 10_000);
    await heldBehind(app, "the file over");
    assert.equal(await app.run(`document.querySelector('.th > .dlp')?.dataset.mode`), "over", "the file still open");
    await app.run(`document.querySelector('.th > .dlp-scrim').click()`);
    await app.until(`!document.querySelector('.th > .dlp')`, 5_000);
    assert.equal(await app.run(`__pill.split.besideOf(${J(w.thread)})`), false, "the file closed");

    step("Wave N13 follow-up 3 N1: Find's linked results over the pane (behind their scrim) have the keys, the focus on <body>");
    await app.run(`(() => { const b = [...document.querySelectorAll('.th .tf-open')].find((e) => e.offsetParent !== null); if (b) b.click(); else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true })); return true; })()`);
    await app.until(`[...document.querySelectorAll('.tf-in')].some((e) => e.offsetParent !== null)`, 10_000);
    await app.run(`(() => { const i = [...document.querySelectorAll('.tf-in')].find((e) => e.offsetParent !== null); i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'launch'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await app.run(`(() => { const b = [...document.querySelectorAll('.tf-opts .tf-t[aria-pressed]')].find((e) => e.offsetParent !== null && e.textContent.trim() === 'Include linked'); if (!b) throw new Error('no Include linked'); b.click(); return true; })()`);
    await app.until(`document.querySelector('.th > .lnp.tf-frame')?.dataset.mode === 'over' && !!document.querySelector('.th > .tf-scrim')`, 10_000);
    // Find goes to its matches on its own as they come: the pane let settle before the keys are pressed.
    await settled(app);
    await heldBehind(app, "Find's linked results over");
    assert.equal(await app.run(`document.querySelector('.th > .lnp.tf-frame')?.dataset.mode`), "over", "the linked results still open");
    await app.run(`document.querySelector('.th > .tf-scrim').click()`);
    await app.until(`!document.querySelector('.th > .lnp.tf-frame')`, 5_000);
    await app.run(`(() => { const i = [...document.querySelectorAll('.tf-in')].find((e) => e.offsetParent !== null); i?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()`);
    await app.until(`![...document.querySelectorAll('.tf-in')].some((e) => e.offsetParent !== null)`, 5_000).catch(() => console.log("the Find bar stayed open; the phone's reload closes it"));

    step("#49480: an iPad on its side, the sidebar folded: the capsule under a finger, 44px each part; dragged, it goes where it is let go and the Outline with it");
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1194, height: 834, deviceScaleFactor: 2, mobile: false });
    await app.run(`(localStorage.setItem("pill.sidebar.collapsed.v1", "1"), true)`);
    await reload(app);
    await openThread(app, w.project, w.thread);
    const l0 = await app.run(FACTS);
    assert.ok(l0.rail && l0.parts.length === 3 && l0.parts.every((p) => p.w >= 44 && p.h >= 44), J(l0.parts));
    assert.deepEqual([l0.drawn.w, l0.drawn.h], [22, 72], "drawn smaller than it is pressed");
    const touch = (type, x, y) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    const tx = l0.trigger.left + l0.trigger.w / 2;
    const ty = l0.trigger.top + l0.trigger.h / 2;
    await app.run(`(document.querySelector('.th .msgs [data-te-landed]')?.removeAttribute('data-te-landed'), true)`);
    await touch("touchStart", tx, ty);
    for (const dy of [-10, -26, -44, -56]) {
      await touch("touchMove", tx, ty + dy);
      await sleep(40);
    }
    // Read once the finger's last move is said, never at the one before it: its 44px is two rows up, its 56px three (less
    // a finger's 10px slop, 18px or 17 a row). Read too soon it said 12, and the finger let go on 11 (#67506).
    const under = l0.place.at - 3;
    await app.until(`!!document.querySelector('.th > .te-rail[data-scrub]') && (${PLACE})?.at === ${under} && Number(document.querySelector('.th > .te-ol .te-row[data-lit] .te-no')?.textContent) === ${under}`, 3_000);
    const held1 = (await app.run(FACTS)).outline;
    console.log(`outline under a drag ${J({ h: held1.h, list: held1.list, cut: held1.cut })}`);
    assert.ok(held1.list.past > 0, `a list longer than it is tall: ${J(held1.list)}`);
    assert.deepEqual(held1.cut, [], "no row cut at either end of the list");
    await touch("touchEnd");
    await app.until(LANDED, 6_000);
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);
    const let1 = await app.run(PLACE);
    assert.equal(let1.at, under, `landed where the finger let go: ${J({ let1, from: l0.place })}`);
    // A tap keeps the Outline open, its rows a finger's; a tap again closes it.
    const tap = async () => { await touch("touchStart", tx, ty); await touch("touchEnd"); };
    await sleep(200);
    await tap();
    await app.until(`document.querySelector('.th > .te-ol')?.dataset.mode === 'pop'`, 3_000);
    await sleep(500);
    assert.ok((await app.run(FACTS)).outline.rows.every((h) => h >= 44));
    assert.ok(await app.run(`!!document.querySelector('.th > .te-ol')`), "kept");
    await tap();
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);

    step("Step 4 P2-2: a tap whose finger wanders 8px or 14px is still a tap: the Outline opens and stays, the thread left be");
    const topT = () => app.run(`Math.round(document.querySelector('.th .msgs').scrollTop)`);
    const stood = await topT();
    // Told to the capsule as a finger's own pointer events: the browser holds back a real finger's first 15px.
    const wander = (dys) => app.run(`(() => { const t = document.querySelector('.th > .te-rail .te-trg'); t.setPointerCapture = () => {}; const say = (type, dy) => t.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 77, pointerType: 'touch', isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1, clientX: ${tx}, clientY: ${ty} + dy })); say('pointerdown', 0); for (const dy of ${J(dys)}) say('pointermove', dy); globalThis.__up = () => say('pointerup', ${dys.at(-1)}); return true; })()`);
    await wander([-4, -8]);
    await sleep(100);
    assert.equal(await app.run(`!!document.querySelector('.th > .te-rail[data-scrub]')`), false, "8px is no drag under a finger");
    // Its click is the browser's to send: a press of the mark, as ever.
    await app.run(`(__up(), document.querySelector('.th > .te-rail .te-trg').click(), true)`);
    await app.until(`document.querySelector('.th > .te-rail .te-trg').classList.contains('on')`, 3_000);
    await tap();
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);
    await sleep(200);
    await wander([-6, -11, -14]);
    await sleep(100);
    await app.run(`(__up(), true)`);
    await app.until(`document.querySelector('.th > .te-rail .te-trg').classList.contains('on') && !document.querySelector('.th > .te-rail[data-scrub]')`, 3_000);
    await sleep(500);
    assert.ok(await app.run(`document.querySelector('.th > .te-ol')?.dataset.mode === 'pop'`), "kept open");
    assert.ok(Math.abs((await topT()) - stood) <= 2, "the thread stayed");
    await tap();
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);

    step("a finger that sets off down and turns back to where it pressed is a tap; the click it ends in is spent however late, the keys' never");
    await sleep(200);
    await wander([6, 14, 0]);
    await sleep(100);
    await app.run(`(__up(), true)`);
    await app.until(`document.querySelector('.th > .te-rail .te-trg').classList.contains('on') && !document.querySelector('.th > .te-rail[data-scrub]')`, 3_000);
    await sleep(400);
    const click = (detail) => app.run(`(document.querySelector('.th > .te-rail .te-trg').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: ${detail} })), true)`);
    await click(1);
    await sleep(400);
    assert.ok(await app.run(`document.querySelector('.th > .te-ol')?.dataset.mode === 'pop'`), "still open 400ms on");
    assert.ok(Math.abs((await topT()) - stood) <= 2, "the thread stayed");
    await tap();
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);
    await sleep(200);
    await wander([6, 14, 0]);
    await app.run(`(__up(), true)`);
    await app.until(`document.querySelector('.th > .te-rail .te-trg').classList.contains('on')`, 3_000);
    await click(0);
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);

    step("Step 4: a drag the system takes away (pointercancel) goes nowhere, and what it opened goes");
    await sleep(200);
    await app.run(`(delete document.querySelector('.th > .te-rail .te-trg').setPointerCapture, document.querySelector('.th .msgs [data-te-landed]')?.removeAttribute('data-te-landed'), true)`);
    await touch("touchStart", tx, ty);
    for (const dy of [-10, -30, -56]) {
      await touch("touchMove", tx, ty + dy);
      await sleep(40);
    }
    await app.until(`!!document.querySelector('.th > .te-rail[data-scrub]')`, 3_000);
    await app.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    await app.until(`!document.querySelector('.th > .te-rail[data-scrub]') && !document.querySelector('.th > .te-ol')`, 3_000);
    await sleep(600);
    assert.equal(await app.run(`!!document.querySelector('.th .msgs [data-te-landed]')`), false, "no landing");
    assert.ok(Math.abs((await topT()) - stood) <= 2, "the thread stayed");
    const clearT = await misdrawn(app, true);
    console.log(`the mark under a finger ${J(clearT)}`);
    assert.deepEqual(clearT.bad, []);
    await app.run(`(localStorage.removeItem("pill.sidebar.collapsed.v1"), true)`);

    step("a phone (390, a finger): no rail; both as sheets from the foot, clear of the home bar");
    await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await reload(app);
    await openThread(app, w.project, w.thread);
    const p0 = await app.run(FACTS);
    assert.equal(p0.rail, null);
    assert.ok(p0.button.w >= 44 && p0.button.h >= 44 && p0.button.right <= p0.vw, `the head's control: ${J(p0.button)}`);
    assert.ok(p0.title.w >= 40, `the title keeps its room: ${J(p0.title)}`);
    await more(app);
    await app.run(`[...${menuOpen}.querySelectorAll('[role=menuitem]')].find((m) => m.textContent.includes('Turn outline')).click()`);
    await app.until(`document.querySelector('.th > .te-ol')?.dataset.mode === 'sheet'`, 5_000);
    // It rises from the foot: measured once it has.
    await app.until(`Math.abs(document.querySelector('.th > .te-ol').getBoundingClientRect().bottom - innerHeight) <= 1`, 3_000);
    const pol = await app.run(FACTS);
    assert.ok(Math.abs(pol.outline.bottom - pol.vh) <= 1, `from the foot: ${J(pol.outline)}`);
    assert.ok(pol.outline.rows.every((h) => h >= 44), J(pol.outline.rows));
    // From the foot too: the reader's row off the list's foot, every kind in one row, one grid.
    assert.ok(pol.outline.curGap === null || pol.outline.curGap >= 8, `the reader's row off the foot: ${J(pol.outline.curGap)}`);
    assert.equal(pol.outline.stripX, 0, J(pol.outline.strip));
    assert.deepEqual(checkGrid(pol), []);
    // A 360px phone with a thread of 120 prompts (150/120/15/15, on a copy of the row): the last count read in full.
    await app.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 0, mobile: true });
    await sleep(600);
    const narrow = await app.run(`(() => { const o = document.querySelector('.th > .te-ol'); const s = o.querySelector('.te-fl'); const c = s.cloneNode(true); c.setAttribute('aria-hidden', 'true'); const n = ['150', '120', '15', '15']; c.querySelectorAll('.te-pill-n').forEach((x, i) => { x.textContent = n[i] ?? '15'; }); s.after(c); const last = [...c.querySelectorAll('.te-pill-n')].pop(); const g = document.createRange(); g.selectNodeContents(last); const out = { vw: innerWidth, mode: o.dataset.mode, stripX: c.scrollWidth - c.clientWidth, digitsRight: Math.round(g.getBoundingClientRect().right * 10) / 10, stripRight: Math.round(c.getBoundingClientRect().right * 10) / 10 }; c.remove(); return out; })()`);
    console.log(`outline 360 ${J(narrow)}`);
    assert.equal(narrow.mode, "sheet");
    assert.ok(narrow.digitsRight <= narrow.vw && narrow.digitsRight <= narrow.stripRight, `the last count read in full at 360px: ${J(narrow)}`);
    await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 0, mobile: true });
    await sleep(600);
    // #49480: pulled down by a finger, as every sheet of the kit's, it goes.
    await sleep(500);
    const gx = pol.vw / 2;
    const gy = (await app.run(FACTS)).outline.top + 14;
    await touch("touchStart", gx, gy);
    for (const dy of [20, 80, 160, 240]) {
      await touch("touchMove", gx, gy + dy);
      await sleep(30);
    }
    await touch("touchEnd");
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);
    await more(app);
    await app.run(`[...${menuOpen}.querySelectorAll('[role=menuitem]')].find((m) => m.textContent.includes('Turn outline')).click()`);
    await app.until(`document.querySelector('.th > .te-ol')?.dataset.mode === 'sheet'`, 5_000);
    await app.run(`document.querySelector('.th > .te-ol-scrim').click()`);
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);
    // Wave N13 follow-up 3 M1: before the sheet, the focus on <body>, Ctrl+↑ hops (a phone with a keyboard).
    await app.run(`(document.activeElement?.blur?.(), true)`);
    assert.equal(await app.run(`document.activeElement === document.body`), true, "the focus on <body> before the sheet");
    const phoneHop = await hopped(app, -1);
    assert.ok(phoneHop, `Ctrl+↑ hops on a phone with no sheet up: ${J(phoneHop)}`);
    await app.run(`document.querySelector('.thh .te-ab').click()`);
    await app.until(`document.querySelector('.th > .te-assets')?.dataset.mode === 'sheet'`, 5_000);
    const pa = await app.run(FACTS);
    assert.ok(Math.abs(pa.assets.bottom - pa.vh) <= 1, `from the foot: ${J(pa.assets)}`);
    assert.ok(pa.assets.rows.every((h) => h >= 44), J(pa.assets.rows));
    assert.ok(pa.assets.pills.every((h) => h >= 38), J(pa.assets.pills));
    assert.equal(pa.assets.stripY, 0);
    // Fix 4 + follow-up 3 M1: as a sheet it has both keys too (a phone with a keyboard), the focus on <body>.
    await heldBehind(app, "the Deliverables and files sheet");
    assert.equal(pa.overflowX, false);
    assert.equal(pa.rawId, null);
    assert.equal(pa.midDot, false);
    // A file's row on a phone opens it Full screen: the drawer goes.
    await app.run(`[...document.querySelectorAll('.th > .te-assets .te-rb')].find((b) => b.textContent.includes('Budget plan.md')).click()`);
    await app.until(`location.hash.includes('deliverable/')`, 15_000);
  } finally {
    await app.close();
  }
});

test("the mark, no number drawn, through forty turns: each step, both ends, a drag; less motion, High Contrast and right to left, under a mouse and a finger", LONG, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    await app.listen();
    const { project, thread } = await seedPrompts(app.hub, app.world.projects[0], "Launch desk", 40);
    const mouse = (type, x, y, more = {}) => app.send("Input.dispatchMouseEvent", { type, x, y, ...more });
    const touch = (type, x, y) => app.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    const media = (...features) => app.send("Emulation.setEmulatedMedia", { features: features.map(([name, value]) => ({ name, value })) });
    const place = () => app.run(PLACE);
    const part = (sel) => app.run(`(() => { const b = document.querySelector('.th > .te-rail ${sel}').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    const off = () => app.run(`[...document.querySelectorAll('.th > .te-rail .te-step')].map((b) => b.getAttribute('aria-disabled') === 'true')`);
    const show = async () => {
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`);
      await app.until(`!!document.querySelector('.th .msgs > article.ag') && !!document.querySelector('.th > .te-rail .te-now')`, 30_000);
      await sleep(1_500);
    };
    /** The mark at rest, held to every rule: laid out, painted, dimmed at an end alone. */
    const whole = async (what, coarse, least) => {
      const m = await misdrawn(app, coarse, least);
      assert.deepEqual(m.bad, [], `${what}: ${J(m)}`);
      return m;
    };
    /** A step pressed, and the mark in the very frame the capsule's name changes: which way it goes, and what moves of it. */
    const stepped = async (dir) => {
      const got = await app.run(`(async () => { const at = () => ${PLACE}; const was = at(); document.querySelector('.th > .te-rail .te-step[data-dir="${dir}"]').click(); for (let i = 0; i < 180 && at()?.at === was.at; i++) await new Promise(requestAnimationFrame); return { was, now: at(), mark: ${MARK} }; })()`);
      await sleep(1_100);
      return got;
    };
    /** Dragged from the mark by a mouse or a finger to `want`, held there and looked at, then let go: it lands there. */
    const drag = async (dy, want, coarse) => {
      const at = await part(".te-trg");
      const move = (y) => (coarse ? touch("touchMove", at.x, y) : mouse("mouseMoved", at.x, y, { button: "left", buttons: 1 }));
      if (coarse) await touch("touchStart", at.x, at.y);
      else {
        await mouse("mouseMoved", at.x, at.y);
        await mouse("mousePressed", at.x, at.y, { button: "left", buttons: 1, clickCount: 1 });
      }
      for (const f of [0.15, 0.4, 0.7, 1]) {
        await move(at.y + dy * f);
        await sleep(40);
      }
      const said = `!!document.querySelector('.th > .te-rail[data-scrub]') && (${PLACE})?.at === ${want}`;
      await app.until(said, 3_000).catch(async () => assert.fail(`dragged ${dy}px: ${J(await place())}, not ${want}`));
      await sleep(400);
      const lit = await app.run(`Number(document.querySelector('.th > .te-ol .te-row[data-lit] .te-no')?.textContent)`);
      assert.equal(lit, want, "the row under the hand is the one the capsule names");
      await whole(`dragged to ${want}`, coarse);
      await app.run(`(document.querySelector('.th .msgs [data-te-landed]')?.removeAttribute('data-te-landed'), true)`);
      if (coarse) await touch("touchEnd");
      else await mouse("mouseReleased", at.x, at.y + dy, { button: "left", clickCount: 1 });
      await app.until(LANDED, 8_000);
      if (!coarse) await mouse("mouseMoved", 5, 5);
      await app.until(`!document.querySelector('.th > .te-ol')`, 4_000);
      await sleep(900);
      assert.deepEqual(await place(), { at: want, of: 40 }, "landed on the turn let go on");
      await whole(`landed on ${want}`, coarse);
    };
    await show();

    step("at the live end the mark is at the last turn: the line after it dims, as On does");
    const end = await place();
    assert.equal(end.at, end.of, J(end));
    assert.deepEqual(await off(), [false, true]);
    await whole("at the last turn", false);

    step("Back, one turn at a time to the first of forty: none skipped, the name true at each, the mark never out of shape");
    let was = end;
    const ways = new Set();
    for (let i = 0; i < 90 && !(was.at === 1 && was.of === 40); i++) {
      await app.run(`(document.querySelector('.th > .te-rail .te-step[data-dir="back"]').click(), true)`);
      await sleep(420);
      const { place: now, mark } = await rested(app);
      // From the end, for earlier turns read in number every turn anew. A press inside a turn goes to its own top first.
      const gone = now.of - now.at - (was.of - was.at);
      assert.ok(gone === 0 || gone === 1, `one turn back at a time: ${J({ was, now })}`);
      assert.deepEqual(checkMark(mark, now, false), [], J({ now, mark }));
      if (gone) ways.add(mark.way);
      was = now;
    }
    assert.deepEqual(was, { at: 1, of: 40 }, "the first of all forty");
    assert.ok(ways.has("-1") && !ways.has("1"), `it rolls back, never on: ${J([...ways])}`);
    await sleep(900);
    assert.deepEqual(await off(), [true, false], "nothing before the first");
    const one = await whole("at the first turn", false);
    assert.ok(one.ink.before < one.ink.after, `the line before the first is the dim one: ${J(one.ink)}`);

    step("a drag from the first turn to the middle, past the last and back past the first: held at both ends");
    // Forty rows are 240px of the hand's: 6.15px each, past a mouse's 5px slop.
    await drag(128, 21, false);
    await drag(300, 40, false);
    await drag(-300, 1, false);
    await drag(128, 21, false);

    step("a step moves the mark's three parts, on and back; with less motion none moves, and all three are there at once");
    const moving = ["te-row-new", "te-row-now", "te-row-was"];
    for (const [dir, way, want] of [["on", "1", 22], ["back", "-1", 21]]) {
      const s = await stepped(dir);
      assert.deepEqual([s.now, s.mark.way, [...s.mark.moving].sort()], [{ at: want, of: 40 }, way, moving], J(s));
      await whole(`stepped ${dir}`, false);
    }
    await media(["prefers-reduced-motion", "reduce"]);
    assert.equal(await app.run(`matchMedia('(prefers-reduced-motion: reduce)').matches`), true);
    for (const [dir, want] of [["on", 22], ["back", 21]]) {
      const s = await stepped(dir);
      assert.deepEqual([s.now, s.mark.moving], [{ at: want, of: 40 }, []], J(s));
      assert.deepEqual(checkMark(s.mark, s.now, false), [], `whole in the frame it changes: ${J(s)}`);
      await whole(`less motion, stepped ${dir}`, false);
    }

    step("High Contrast, its light and its dark: all three parts painted, stepped too and at both ends");
    for (const scheme of ["light", "dark"]) {
      await media(["forced-colors", "active"], ["prefers-color-scheme", scheme]);
      await sleep(400);
      assert.equal(await app.run(`matchMedia('(forced-colors: active)').matches`), true);
      for (const [dir, want] of [["on", 22], ["back", 21]]) {
        const s = await stepped(dir);
        assert.deepEqual([s.now, s.mark.moving], [{ at: want, of: 40 }, []], J(s));
        const m = await whole(`forced colours, ${scheme}, stepped ${dir}`, false, 7);
        console.log(`forced colours ${scheme} ${dir}: ${J(m.ink)}`);
      }
      // A drag there and back to each end, let go where it set out: nothing moves but the mark.
      const at = await part(".te-trg");
      for (const [dy, want] of [[-300, 1], [300, 40]]) {
        await mouse("mouseMoved", at.x, at.y);
        await mouse("mousePressed", at.x, at.y, { button: "left", buttons: 1, clickCount: 1 });
        for (const y of [dy / 2, dy]) await mouse("mouseMoved", at.x, at.y + y, { button: "left", buttons: 1 });
        await app.until(`(${PLACE})?.at === ${want}`, 3_000);
        await sleep(400);
        await whole(`forced colours, ${scheme}, at ${want}`, false, 7);
        await mouse("mouseMoved", at.x, at.y, { button: "left", buttons: 1 });
        await app.until(`(${PLACE})?.at === 21`, 3_000);
        await mouse("mouseReleased", at.x, at.y, { button: "left", clickCount: 1 });
        await mouse("mouseMoved", 5, 5);
        await app.until(`!document.querySelector('.th > .te-ol')`, 4_000);
        await sleep(300);
      }
    }
    await media();
    await sleep(300);

    step("right to left: the capsule in the pane's own end gutter, its mark on its middle, the Outline 8px off on the other side");
    const turn = (dir) => app.run(`(document.documentElement.dir = ${J(dir)}, true)`).then(() => sleep(700));
    await turn("rtl");
    await whole("right to left", false);
    const fig = await part(".te-trg");
    await mouse("mouseMoved", fig.x, fig.y);
    await app.until(`document.querySelector('.th > .te-ol')?.dataset.mode === 'pop'`, 3_000);
    await sleep(500);
    const rtl = await app.run(FACTS);
    assert.deepEqual([...checkRtl(rtl), ...checkGrid(rtl)], [], J({ rail: rtl.rail, drawn: rtl.drawn, outline: rtl.outline && { left: rtl.outline.left, right: rtl.outline.right } }));
    assert.deepEqual(rtl.place, { at: 21, of: 40 }, "named the same");
    await mouse("mouseMoved", 5, 5);
    await app.until(`!document.querySelector('.th > .te-ol')`, 4_000);
    assert.deepEqual((await stepped("on")).now, { at: 22, of: 40 }, "On still goes on");
    await drag(-11, 21, false);
    await turn("ltr");

    step("an iPad on its side, a finger: the same forty turns, the mark a finger's size; to both ends, less motion, High Contrast and right to left");
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1194, height: 834, deviceScaleFactor: 2, mobile: false });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.run(`(localStorage.setItem("pill.sidebar.collapsed.v1", "1"), true)`);
    await reload(app);
    await show();
    // Its earlier turns read in as the reader comes to its top, then back to its end.
    const scrollTo = (top) => app.run(`(document.querySelector('.th .msgs').scrollTop = ${top}, true)`);
    for (let i = 0; i < 40 && (await place())?.of !== 40; i++) {
      await scrollTo("0");
      await sleep(400);
    }
    assert.equal((await place()).of, 40, "all forty read in");
    for (let i = 0; i < 20 && (await place()).at !== 40; i++) {
      await scrollTo("1e7");
      await sleep(400);
    }
    assert.equal((await place()).at, 40, "at the thread's end");
    await sleep(900);
    await whole("a finger's, at the last turn", true);
    await drag(-300, 1, true);
    assert.deepEqual(await off(), [true, false]);
    // Twenty rows of 6.15px past a finger's 10px slop.
    await drag(133, 21, true);
    await media(["prefers-reduced-motion", "reduce"]);
    const still = await stepped("on");
    assert.deepEqual([still.now, still.mark.moving], [{ at: 22, of: 40 }, []], J(still));
    await whole("a finger's, less motion", true);
    for (const scheme of ["light", "dark"]) {
      await media(["forced-colors", "active"], ["prefers-color-scheme", scheme]);
      await sleep(400);
      const s = await stepped(scheme === "light" ? "back" : "on");
      assert.deepEqual(s.mark.moving, [], J(s));
      await whole(`a finger's, forced colours, ${scheme}`, true, 7);
    }
    await media();
    await turn("rtl");
    await whole("a finger's, right to left", true);
    const tap = await part(".te-trg");
    await touch("touchStart", tap.x, tap.y);
    await touch("touchEnd");
    await app.until(`document.querySelector('.th > .te-ol')?.dataset.mode === 'pop'`, 3_000);
    await sleep(500);
    const rtlT = await app.run(FACTS);
    assert.deepEqual([...checkRtl(rtlT), ...checkGrid(rtlT)], [], J({ rail: rtlT.rail, drawn: rtlT.drawn, outline: rtlT.outline && { left: rtlT.outline.left, right: rtlT.outline.right } }));
    await touch("touchStart", tap.x, tap.y);
    await touch("touchEnd");
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);
  } finally {
    await app.close();
  }
});

test("P1-1: a computer use preview in its Tile form holds the end gutter; the rail gives way, More and the keys stay", LONG, async (t) => {
  const app = await openApp({ width: 1920, height: 1080, hover: true, signal: t.signal });
  try {
    await app.listen();
    const w = await seeded(app);
    // Full HD, the sidebar folded: wide enough for the Tile beside the 768 column (cua.ts TILE_PANE, 1264px) and the rail alike.
    await app.run(`(localStorage.setItem("pill.sidebar.collapsed.v1", "1"), true)`);
    await reload(app);
    await openThread(app, w.project, w.thread);
    assert.ok((await app.run(FACTS)).rail, "the rail before any preview");

    step("the stand-in node holds the desktop for this thread: its preview stands as a Tile");
    const hold = async (body) => {
      const r = await fetch(`http://127.0.0.1:${app.port}/__demo/cua-hold`, { method: "POST", body: J(body) });
      const out = await r.json();
      assert.ok(out.ok, `the hold: ${J(out)}`);
    };
    await hold({ thread: w.thread, png_base64: PNG_BASE64, width: 960, height: 600, every_ms: 500 });
    await app.until(`document.querySelector('.th.pane .cua-pv')?.dataset.form === 'tile'`, 30_000);
    await sleep(600);
    const f = await app.run(`(() => { const t = document.querySelector('.th.pane .cua-pv').getBoundingClientRect(); const stop = document.querySelector('.th.pane .cua-pv .cua-stop, .th.pane .cua-pv [aria-label*="Stop"]'); return { rail: !!document.querySelector('.th > .te-rail'), tile: { left: Math.round(t.left), right: Math.round(t.right) }, stop: !!stop }; })()`);
    console.log(`tile ${J(f)}`);
    assert.equal(f.rail, false, `no rail while the Tile holds the gutter: ${J(f)}`);

    step("More offers Turn outline; the keys still hop");
    await more(app);
    const items = await app.run(`[...${menuOpen}.querySelectorAll('[role=menuitem]')].map((m) => m.textContent.trim())`);
    assert.ok(items.some((t) => t.startsWith("Turn outline")), J(items));
    await app.run(`[...${menuOpen}.querySelectorAll('[role=menuitem]')].find((m) => m.textContent.includes('Turn outline')).click()`);
    await app.until(`document.querySelector('.th > .te-ol')?.dataset.mode === 'over'`, 5_000);
    await app.run(`document.querySelector('.th > .te-ol-scrim').click()`);
    await app.until(`!document.querySelector('.th > .te-ol')`, 3_000);
    await app.run(`(document.activeElement?.blur?.(), true)`);
    const landed = await hopped(app, -1);
    assert.ok(landed, "Ctrl+↑ hops with the Tile up");

    step("the hold let go: the Tile goes and the rail comes back");
    await hold({});
    await app.until(`!document.querySelector('.th.pane .cua-pv')`, 30_000);
    await app.until(`!!document.querySelector('.th > .te-rail')`, 10_000);
  } finally {
    await app.close();
  }
});
