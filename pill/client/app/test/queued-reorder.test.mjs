// The composer's queued strip, moved in line as a person does it (`thread.queued_move`):
// - a mouse drags a row by its grip, or by the row itself: the row follows the pointer, the others open a slot where
//   it would land, and on release the strip draws the new order at once and the hub ends the same;
// - Escape lets a drag go and moves nothing, the release after it neither;
// - dropped, the row stays where it landed in every frame until the queue draws it, the sync worker's answer late;
// - Up and Down on a grip move its row a place, quickly pressed twice two places, the focus staying on that grip and
//   a screen reader told where it went, a second move to the same place told too;
// - a press whose release was lost, or that a menu took, drags nothing and leaves the keyboard free;
// - a long queue scrolls in its list: a drag near the list's edge scrolls it, and the list scrolled under a held row
//   keeps the row under the pointer; another pointer's cancel leaves the drag alone;
// - the row being edited in the composer does not move, and a row alone has nowhere to go;
// - on a phone a finger drags by the grip, a finger on the row scrolls the list and drags nothing, and a touch the
//   browser takes back (touchcancel) moves nothing; a long queue scrolls under a finger on a row.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WORDS = ["Queue one", "Queue two", "Queue three", "Queue four"];
const MORE = ["Queue five", "Queue six", "Queue seven"];

async function eventually(f, what, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`not in time: ${what}`);
    await sleep(150);
  }
}

/** The thread that waits for a slot (the demo's load test): what is sent to it waits in its queue. */
async function queuedThread(app) {
  const t = await eventually(() => rows(app.hub, "thread").find((r) => r.title === "Build queue load test" && r.state === "queued"), "the load test queued behind its model", 30_000);
  // Only these four wait: what the demo queued first (the load test's own opening) is taken off.
  for (const m of t.queued ?? []) cmd(app.hub, "thread.queued_cancel", { thread: t.id, message: m.id });
  for (const text of WORDS) cmd(app.hub, "thread.send", { thread: t.id, text });
  await app.run(`__pill.go({ project: ${J(app.world.projects[0])}, screen: { kind: "thread", id: ${J(t.id)} } })`);
  try {
    // The strip starts folded (T5): opened, as a member would, before its rows are read.
    await app.until(`!!document.querySelector('.th .qs .qh')`, 20_000);
    await app.run(`(() => { const h = document.querySelector('.th .qs .qh'); if (h.getAttribute('aria-expanded') !== 'true') h.click(); })()`);
    await app.until(`document.querySelectorAll('.th .qs .qr').length === ${WORDS.length}`, 20_000);
  } catch (e) {
    const page = await app.run(`JSON.stringify({ hash: location.hash, title: document.querySelector('#th-title')?.textContent, strip: [...document.querySelectorAll('.qs .qt')].map((q) => q.textContent), me: [...document.querySelectorAll('.th .me')].map((m) => m.textContent.slice(0, 60)), comp: !!document.querySelector('.comp') })`);
    const row = rows(app.hub, "thread").find((r) => r.id === t.id);
    throw new Error(`${e.message}: page ${page}; hub ${J({ state: row?.state, queued: row?.queued?.map((m) => [m.text, m.by]) })}`);
  }
  return t.id;
}

/** The strip's words, in the order it draws them (top to bottom on the screen). */
const drawn = `[...document.querySelectorAll('.th .qs .qr:not(.drag)')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((r) => r.querySelector('.qt').textContent.trim())`;
/** The hub's queue, its words in order. */
const hubOrder = (app, id) => (rows(app.hub, "thread").find((r) => r.id === id)?.queued ?? []).map((m) => m.text);
/** The centre of a part (`.qg` the grip, `.qt` the words) of the row with these words. */
const at = (app, words, part = ".qg") =>
  app.run(`(() => { const r = [...document.querySelectorAll('.th .qs .qr')].find((r) => r.querySelector('.qt').textContent.trim() === ${J(words)}); const b = r.querySelector(${J(part)}).getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, h: r.getBoundingClientRect().height }; })()`);
const rowOf = (words) => `[...document.querySelectorAll('.th .qs .qr')].find((r) => r.querySelector('.qt').textContent.trim() === ${J(words)})`;

async function mouse(app, type, x, y, buttons) {
  await app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
}
/** Pressed at `from`, moved `dy` down in steps; released unless `hold`. */
async function mouseDrag(app, from, dy, { hold = false } = {}) {
  await mouse(app, "mouseMoved", from.x, from.y, 0);
  await mouse(app, "mousePressed", from.x, from.y, 1);
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    await mouse(app, "mouseMoved", from.x, from.y + (dy * i) / steps, 1);
    await sleep(16);
  }
  if (!hold) await mouse(app, "mouseReleased", from.x, from.y + dy, 0);
}
async function key(app, k, code = k) {
  const keyCode = { Escape: 27, ArrowUp: 38, ArrowDown: 40 }[k] ?? 0;
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
}
async function touchDrag(app, from, dy, end = "touchEnd") {
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x, y: from.y + (dy * i) / steps, id: 1 }] });
    await sleep(16);
  }
  await app.send("Input.dispatchTouchEvent", { type: end, touchPoints: [] });
}
/** Three more messages in the queue: seven rows, more than the list shows at once. */
async function longQueue(app, id) {
  for (const text of MORE) cmd(app.hub, "thread.send", { thread: id, text });
  await app.until(`document.querySelectorAll('.th .qs .qr').length === ${WORDS.length + MORE.length}`, 20_000);
  const list = await app.run(`(() => { const l = document.querySelector('.th .qs .ql'); l.scrollTop = 0; return { scroll: l.scrollHeight, client: l.clientHeight }; })()`);
  assert.ok(list.scroll > list.client, `the list overflows: ${J(list)}`);
}
/** Counts the moves asked of the hub from now on (`window.__moves`). */
const countMoves = `(() => { window.__moves = 0; const t = __pill.the(); const s = t.send.bind(t); t.send = (n, a, o) => (n === 'thread.queued_move' && window.__moves++, s(n, a, o)); return true; })()`;
const lifted = `document.querySelector('.th .qs .qr.drag')`;
/**
 * The device's own copy draws `order`: the rows in that order in the page, none held in place by the strip (a move's
 * held order is grid `order` on each row, until the queue the sync worker answers draws it). The hub keeping an order
 * (`hubOrder`) comes before this: under load (working-set pages read in the background) the copy draws it later.
 */
const copyDraws = (order) =>
  `(() => { const rs = [...document.querySelectorAll('.th .qs .qr')]; return rs.every((r) => !r.style.order) && rs.map((r) => r.querySelector('.qt').textContent.trim()).join('|') === ${J(order.join("|"))}; })()`;
/**
 * A keyboard move done with: the device's copy draws it, then two frames more. Until its copy draws the move, the strip
 * keeps the focus on the grip it moved (`Composer`'s refocus, frame by frame), and takes it back from another grip the
 * test focuses next: the next key would move that grip's row instead.
 */
async function drawnByCopy(app, order) {
  await app.until(copyDraws(order), 15_000).catch(async (e) => {
    throw new Error(`${e.message}; drawn ${J(await app.run(`[...document.querySelectorAll('.th .qs .qr')].map((r) => [r.querySelector('.qt').textContent.trim(), r.style.order])`))}`);
  });
  await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
}

test("a mouse and a keyboard move queued messages in line, drawn at once and kept by the hub", async (t) => {
  const app = await openApp({ hover: true, signal: t.signal });
  try {
    const id = await queuedThread(app);
    assert.deepEqual(await app.run(drawn), WORDS);
    const grips = await app.run(`[...document.querySelectorAll('.th .qs .qg')].map((g) => [g.tagName, g.getAttribute('aria-label'), g.getAttribute('aria-disabled')])`);
    assert.deepEqual(grips[0], ["BUTTON", "Move in the queue: Queue one", null], J(grips));

    step("a mouse drags a row by its grip: it follows, the others make room, and it lands where it was let go");
    const one = await at(app, "Queue one");
    await mouseDrag(app, one, one.h * 2.2, { hold: true });
    const mid = await app.run(`(() => { const d = document.querySelector('.th .qs .qr.drag'); const slot = document.querySelector('.th .qs .qsl'); return { lifted: d?.querySelector('.qt').textContent.trim(), slot: !!slot, slotOrder: slot && getComputedStyle(slot).order, dragging: document.querySelector('.th .qs .ql').classList.contains('drg'), cursor: getComputedStyle(document.querySelector('.th .qs .ql')).cursor, select: getComputedStyle(document.querySelector('.th .qs .ql')).userSelect, buttonCursor: getComputedStyle(document.querySelector('.th .qs .qr:not(.drag) .qb')).cursor, top: d && Math.round(d.getBoundingClientRect().top - document.querySelector('.th .qs .ql').getBoundingClientRect().top) }; })()`);
    assert.deepEqual({ ...mid, top: undefined }, { lifted: "Queue one", slot: true, slotOrder: "2", dragging: true, cursor: "grabbing", select: "none", buttonCursor: "grabbing", top: undefined }, J(mid));
    assert.ok(Math.abs(mid.top - one.h * 2.2) <= 2, `the row follows the pointer: ${J(mid)}`);
    // The slot it opens: the rows in their places around it, the lifted one out of the order.
    assert.deepEqual(await app.run(drawn), ["Queue two", "Queue three", "Queue four"]);
    await mouse(app, "mouseReleased", one.x, one.y + one.h * 2.2, 0);
    await app.until(`${drawn}.join('|') === ${J(["Queue two", "Queue three", "Queue one", "Queue four"].join("|"))} && !document.querySelector('.th .qs .qr.drag, .th .qs .qsl')`, 2_000);
    await eventually(() => hubOrder(app, id).join("|") === ["Queue two", "Queue three", "Queue one", "Queue four"].join("|"), "the hub keeps the new order");

    step("Escape lets a drag go: nothing moves, nor on the release after");
    const four = await at(app, "Queue four");
    await mouseDrag(app, four, -four.h * 3, { hold: true });
    await app.until(`!!document.querySelector('.th .qs .qr.drag')`, 2_000);
    await key(app, "Escape");
    await app.until(`!document.querySelector('.th .qs .qr.drag, .th .qs .qsl')`, 2_000);
    await mouse(app, "mouseReleased", four.x, four.y - four.h * 3, 0);
    await sleep(600);
    assert.deepEqual(await app.run(drawn), ["Queue two", "Queue three", "Queue one", "Queue four"]);
    assert.deepEqual(hubOrder(app, id), ["Queue two", "Queue three", "Queue one", "Queue four"]);

    step("a mouse drags a row by its words too");
    const words = await at(app, "Queue four", ".qt");
    await mouseDrag(app, words, -words.h * 3);
    await app.until(`${drawn}.join('|') === ${J(["Queue four", "Queue two", "Queue three", "Queue one"].join("|"))}`, 2_000);
    await eventually(() => hubOrder(app, id)[0] === "Queue four", "the hub has it first");
    assert.equal(await app.run(`window.getSelection().toString()`), "", "no words selected by the drag");

    step("Up and Down on a grip move its row, the focus staying on it; pressed twice in one go, two places");
    await app.run(`${rowOf("Queue two")}.querySelector('.qg').focus()`);
    const two = await app.run(`${rowOf("Queue two")}.querySelector('.qg').dataset.id`);
    // Both presses in one task: the second comes before the first is drawn, so it builds on the order the first sent.
    await app.run(`(() => { const g = document.activeElement; for (let i = 0; i < 2; i++) g.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true, cancelable: true })); return true; })()`);
    await app.until(`${drawn}.join('|') === ${J(["Queue four", "Queue three", "Queue one", "Queue two"].join("|"))}`, 2_000);
    await eventually(() => hubOrder(app, id).join("|") === ["Queue four", "Queue three", "Queue one", "Queue two"].join("|"), "the hub has both steps");
    await drawnByCopy(app, ["Queue four", "Queue three", "Queue one", "Queue two"]);
    await app.until(`document.activeElement?.dataset?.id === ${J(two)}`, 2_000);
    assert.equal(await app.run(`document.querySelector('[data-announcer=polite]').textContent.trim()`), "Moved to 4 of 4");
    // At the end: nothing further.
    await key(app, "ArrowDown");
    await sleep(300);
    assert.deepEqual(await app.run(drawn), ["Queue four", "Queue three", "Queue one", "Queue two"]);
    await key(app, "ArrowUp");
    await app.until(`${drawn}.join('|') === ${J(["Queue four", "Queue three", "Queue two", "Queue one"].join("|"))}`, 2_000);
    await eventually(() => hubOrder(app, id).join("|") === ["Queue four", "Queue three", "Queue two", "Queue one"].join("|"), "the hub keeps the keyboard's order");
    assert.equal(await app.run(`document.querySelector('[data-announcer=polite]').textContent.trim()`), "Moved to 3 of 4");
    // Drawn by the device's copy before another grip takes the focus (else the strip takes it back to Queue two's).
    await drawnByCopy(app, ["Queue four", "Queue three", "Queue two", "Queue one"]);

    step("a second move to the same place is told too: the announcer draws it anew");
    const said = await app.run(`(() => { const el = document.querySelector('[data-announcer=polite]'); window.__said = []; window.__saidWas = el.textContent; new MutationObserver(() => window.__said.push(el.textContent)).observe(el, { childList: true, characterData: true, subtree: true }); return el.textContent; })()`);
    await app.run(`${rowOf("Queue one")}.querySelector('.qg').focus()`);
    await key(app, "ArrowUp");
    await app.until(`${drawn}.join('|') === ${J(["Queue four", "Queue three", "Queue one", "Queue two"].join("|"))}`, 2_000);
    await app.until(`window.__said.length > 0`, 2_000);
    const now = await app.run(`document.querySelector('[data-announcer=polite]').textContent`);
    assert.equal(now.trim(), "Moved to 3 of 4");
    assert.equal(now.trim(), said.trim(), "the same words");
    assert.ok(await app.run(`window.__said.length > 0`), "drawn anew in the announcer, so they are read again");
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.th .qs [aria-live], .th .qs [role=status], .th .qs [role=alert]')].length`), 0, "the strip holds no live region");
    await eventually(() => hubOrder(app, id).join("|") === ["Queue four", "Queue three", "Queue one", "Queue two"].join("|"), "the hub keeps it");
    await drawnByCopy(app, ["Queue four", "Queue three", "Queue one", "Queue two"]);

    step("the row being edited does not move");
    await app.run(`${rowOf("Queue three")}.querySelector('button[aria-label="Edit in the composer"]').click()`);
    await app.until(`${rowOf("Queue three")}.classList.contains('ed') && ${rowOf("Queue three")}.querySelector('.qg').getAttribute('aria-disabled') === 'true'`, 2_000);
    // Its grip dimmed as a disabled button, with no hint to drag it; the others keep theirs.
    const locked = await app.run(`(() => { const g = ${rowOf("Queue three")}.querySelector('.qg'); const s = getComputedStyle(g); return { title: g.getAttribute('title'), opacity: s.opacity, cursor: s.cursor, other: ${rowOf("Queue one")}.querySelector('.qg').getAttribute('title') }; })()`);
    assert.deepEqual(locked, { title: null, opacity: "0.4", cursor: "default", other: "Drag, or press Up or Down, to move" }, J(locked));
    const three = await at(app, "Queue three");
    await mouseDrag(app, three, three.h * 2, { hold: true });
    assert.equal(await app.run(`!!document.querySelector('.th .qs .qr.drag')`), false, "no drag of the row being edited");
    await mouse(app, "mouseReleased", three.x, three.y + three.h * 2, 0);
    await app.run(`${rowOf("Queue three")}.querySelector('.qg').focus()`);
    await key(app, "ArrowDown");
    await sleep(400);
    assert.deepEqual(await app.run(drawn), ["Queue four", "Queue three", "Queue one", "Queue two"]);
    // The others still move while it is edited.
    assert.equal(await app.run(`${rowOf("Queue one")}.querySelector('.qg').getAttribute('aria-disabled')`), null);

    step("a row alone has nowhere to go");
    const queue = rows(app.hub, "thread").find((r) => r.id === id).queued;
    for (const m of queue.filter((m) => m.text !== "Queue one")) cmd(app.hub, "thread.queued_cancel", { thread: id, message: m.id });
    await app.until(`document.querySelectorAll('.th .qs .qr').length === 1`, 10_000);
    assert.equal(await app.run(`document.querySelector('.th .qs .qg').getAttribute('aria-disabled')`), "true");
    assert.ok(await app.run(countMoves));
    await app.run(`document.querySelector('.th .qs .qg').focus()`);
    await key(app, "ArrowUp");
    const alone = await at(app, "Queue one");
    await mouseDrag(app, alone, alone.h);
    await sleep(300);
    assert.equal(await app.run(`window.__moves`), 0, "no move asked of the hub");
    assert.equal(await app.run(`!!document.querySelector('.th .qs .qr.drag')`), false);
  } finally {
    await app.close();
  }
});

test("a dropped row holds its place until the queue draws it; a long queue scrolls under a drag; a lost release drags nothing", async (t) => {
  const app = await openApp({ hover: true, signal: t.signal });
  try {
    const id = await queuedThread(app);
    assert.deepEqual(await app.run(drawn), WORDS);

    step("the sync worker's answer 50ms late: from the release on, no frame draws the old order");
    // Every move asked of the worker waits 50ms first, so its prediction (and the queue the strip draws) comes late.
    await app.run(`(() => { const t = __pill.the(); const s = t.send.bind(t); window.__send = s; t.send = (n, a, o) => n === 'thread.queued_move' ? { answer: new Promise((r) => setTimeout(() => r(s(n, a, o).answer), 50)) } : s(n, a, o); return true; })()`);
    const one = await at(app, "Queue one");
    await mouseDrag(app, one, one.h * 2.2, { hold: true });
    await app.until(`!!${lifted}`, 2_000);
    // Each frame from the release on, the order drawn, until well after the queue has it.
    await app.run(`(() => { window.__frames = []; window.__released = false; window.addEventListener('pointerup', () => (window.__released = true), { capture: true, once: true }); const tick = () => { if (window.__released) window.__frames.push(${drawn}.join('|') + (document.querySelector('.th .qs .qr.drag, .th .qs .qsl') ? ' (dragging)' : '')); if (window.__frames.length < 45) requestAnimationFrame(tick); }; requestAnimationFrame(tick); return true; })()`);
    await mouse(app, "mouseReleased", one.x, one.y + one.h * 2.2, 0);
    await app.until(`window.__frames.length >= 45`, 5_000);
    const frames = await app.run(`window.__frames`);
    const moved = ["Queue two", "Queue three", "Queue one", "Queue four"].join("|");
    assert.equal(frames.filter((f) => f === WORDS.join("|")).length, 0, `the old order came back: ${J(frames)}`);
    assert.deepEqual([...new Set(frames)], [moved], `every frame draws the new order: ${J(frames)}`);
    await eventually(() => hubOrder(app, id).join("|") === moved, "the hub keeps it");
    assert.equal(await app.run(`${drawn}.join('|')`), moved);
    await app.run(`(__pill.the().send = window.__send, true)`);

    step("a press whose release was lost drags nothing, and the keyboard still moves the row");
    const two = await at(app, "Queue two");
    await mouse(app, "mouseMoved", two.x, two.y, 0);
    await mouse(app, "mousePressed", two.x, two.y, 1);
    // The release went elsewhere: the pointer comes back with no button down.
    for (let i = 1; i <= 6; i++) await mouse(app, "mouseMoved", two.x, two.y + (two.h * 2 * i) / 6, 0);
    assert.equal(await app.run(`!!${lifted}`), false, "no row lifted by a pointer with no button down");
    await mouse(app, "mouseReleased", two.x, two.y + two.h * 2, 0);
    await app.run(`${rowOf("Queue two")}.querySelector('.qg').focus()`);
    await key(app, "ArrowDown");
    await app.until(`${drawn}.join('|') === ${J(["Queue three", "Queue two", "Queue one", "Queue four"].join("|"))}`, 2_000);
    await eventually(() => hubOrder(app, id)[1] === "Queue two", "the hub has the keyboard's move");

    step("a menu opened mid-press lets the press go");
    const four = await at(app, "Queue four");
    await mouse(app, "mouseMoved", four.x, four.y, 0);
    await mouse(app, "mousePressed", four.x, four.y, 1);
    await app.run(`(document.elementFromPoint(${four.x}, ${four.y}).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: ${four.x}, clientY: ${four.y} })), true)`);
    for (let i = 1; i <= 6; i++) await mouse(app, "mouseMoved", four.x, four.y - (four.h * 3 * i) / 6, 1);
    assert.equal(await app.run(`!!${lifted}`), false, "no row lifted after the menu");
    await mouse(app, "mouseReleased", four.x, four.y - four.h * 3, 0);
    await sleep(400);
    assert.deepEqual(await app.run(drawn), ["Queue three", "Queue two", "Queue one", "Queue four"]);

    step("a long queue: the list scrolled under a held row keeps the row under the pointer, its slot following");
    await longQueue(app, id);
    const three = await at(app, "Queue three");
    await mouseDrag(app, three, three.h * 1.1, { hold: true });
    await app.until(`!!${lifted}`, 2_000);
    const held = await app.run(`(() => { const l = document.querySelector('.th .qs .ql'); return { row: ${lifted}.getBoundingClientRect().top, slot: getComputedStyle(document.querySelector('.th .qs .qsl')).order }; })()`);
    // Another pointer's cancel is not this drag's.
    await app.run(`(window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 4242, bubbles: true })), true)`);
    assert.equal(await app.run(`!!${lifted}`), true, "another pointer's cancel leaves the drag");
    await app.run(`(document.querySelector('.th .qs .ql').scrollTop += ${Math.round(three.h * 2)}, true)`);
    await app.until(`getComputedStyle(document.querySelector('.th .qs .qsl')).order !== ${J(held.slot)}`, 2_000);
    const after = await app.run(`${lifted}.getBoundingClientRect().top`);
    assert.ok(Math.abs(after - held.row) <= 2, `the row stays under the pointer as the list scrolls: ${J({ held, after })}`);
    await key(app, "Escape");
    await app.until(`!document.querySelector('.th .qs .qr.drag, .th .qs .qsl')`, 2_000);
    await mouse(app, "mouseReleased", three.x, three.y + three.h * 1.1, 0);

    step("a long queue: a row held near the list's bottom edge scrolls it, and lands below what showed");
    await app.run(`(document.querySelector('.th .qs .ql').scrollTop = 0, true)`);
    await sleep(100);
    const first = await app.run(`${drawn}[0]`);
    const top = await at(app, first);
    const bottom = await app.run(`document.querySelector('.th .qs .ql').getBoundingClientRect().bottom`);
    await mouseDrag(app, top, bottom - 4 - top.y, { hold: true });
    await app.until(`!!${lifted} && document.querySelector('.th .qs .ql').scrollTop > 0`, 3_000);
    await app.until(`(() => { const l = document.querySelector('.th .qs .ql'); return l.scrollTop >= l.scrollHeight - l.clientHeight - 1; })()`, 5_000);
    await mouse(app, "mouseReleased", top.x, bottom - 4, 0);
    await eventually(() => hubOrder(app, id).indexOf(first) >= 4, `the hub has ${first} past the rows that showed`);
    const kept = hubOrder(app, id);
    await app.until(`${drawn}.join('|') === ${J(kept.join("|"))}`, 3_000);
  } finally {
    await app.close();
  }
});

test("on a phone a finger drags a queued message by its grip, and scrolls the list from the row", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const id = await queuedThread(app);
    assert.deepEqual(await app.run(drawn), WORDS);
    // A finger's size: the grip is at least 44px.
    const size = await app.run(`(() => { const b = document.querySelector('.th .qs .qg').getBoundingClientRect(); return [b.width, b.height]; })()`);
    assert.ok(size[0] >= 44 && size[1] >= 44, J(size));

    step("a finger on the grip drags the row");
    const one = await at(app, "Queue one");
    await touchDrag(app, one, one.h * 2.2);
    await app.until(`${drawn}.join('|') === ${J(["Queue two", "Queue three", "Queue one", "Queue four"].join("|"))}`, 2_000);
    await eventually(() => hubOrder(app, id).join("|") === ["Queue two", "Queue three", "Queue one", "Queue four"].join("|"), "the hub keeps the finger's order");

    step("a finger on the row's words drags nothing");
    const words = await at(app, "Queue four", ".qt");
    await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: words.x, y: words.y, id: 1 }] });
    for (let i = 1; i <= 6; i++) await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: words.x, y: words.y - (words.h * 3 * i) / 6, id: 1 }] });
    assert.equal(await app.run(`!!document.querySelector('.th .qs .qr.drag')`), false, "no row lifted");
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(400);
    assert.deepEqual(await app.run(drawn), ["Queue two", "Queue three", "Queue one", "Queue four"]);

    step("a touch the browser takes back moves nothing");
    const two = await at(app, "Queue two");
    await touchDrag(app, two, two.h * 3, "touchCancel");
    await app.until(`!document.querySelector('.th .qs .qr.drag, .th .qs .qsl')`, 2_000);
    await sleep(400);
    assert.deepEqual(await app.run(drawn), ["Queue two", "Queue three", "Queue one", "Queue four"]);
    assert.deepEqual(hubOrder(app, id), ["Queue two", "Queue three", "Queue one", "Queue four"]);

    step("a long queue scrolls under a finger on a row's words, and nothing is lifted or moved");
    await longQueue(app, id);
    const order = await app.run(drawn);
    assert.ok(await app.run(countMoves));
    const row = await at(app, order[1], ".qt");
    // A finger swiped up over the row's words, as the browser takes touches (a synthesized scroll gesture gives the
    // page only its touchstart in headless Chrome, so it would test nothing here).
    await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: row.x, y: row.y, id: 1 }] });
    for (let i = 1; i <= 12; i++) {
      await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: row.x, y: row.y - (row.h * 2 * i) / 12, id: 1 }] });
      await sleep(16);
    }
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await app.until(`document.querySelector('.th .qs .ql').scrollTop > 0`, 2_000);
    assert.equal(await app.run(`!!${lifted}`), false, "no row lifted by a scroll");
    await sleep(300);
    assert.equal(await app.run(`window.__moves`), 0, "no move asked of the hub");
    assert.deepEqual(await app.run(drawn), order);
  } finally {
    await app.close();
  }
});
