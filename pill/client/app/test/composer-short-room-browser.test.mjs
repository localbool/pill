// A phone's thread with little left above the keys (waves/active #91050, items 1a and 1b), in the running app.
//
// - The question docked over the messages (`.rdk`, thread/ReadingDock.tsx) and its 72px fade are drawn over the messages
//   alone: with a queued message or a note over the box the keys leave 24px of them, and the two lay on the composer's
//   top, its corners and first row washed out. Never so, at rest or while the composer slides with the keys.
// - The composer's tool row is whole above the keys, every button of it under a finger, whatever stands over it: the
//   Queued and background lines, folded or open, a queued message, a note, a long draft. An open list gives up its height
//   first (thread-unified.css `--_foot-l`); where even the folded line has no room (`data-ph`) it steps aside, and is back
//   with the room.
//
//   PILL_SHOTS=<dir>: a picture of each state too.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { keysDown, keysUp, openOn } from "./cite-popover-lib.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const SHOTS = process.env.PILL_SHOTS;
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PHONE = { name: "phone", width: 390, height: 844, touch: true, mobile: true };
const TH = `document.querySelector('.app.r27>.th:not([data-parked])')`;
const LONG = "One line\nTwo lines\nThree lines\nFour lines\nFive lines\nSix lines\nSeven lines";

const stop = new AbortController();
let app, A, B, PEER;
const shot = async (name) => {
  if (SHOTS) await app.shot(join(SHOTS, `${name}.png`));
};
const cmd = (name, args, as) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", app.hub, ...(as ? ["--as-thread-id", as] : [])], { stdio: ["ignore", "pipe", "pipe"] }).toString());
const send = (thread, text) => app.run(`__pill.the().send("thread.send", ${J({ thread, text })}).answer`);
const words = (text) => app.run(`(() => { const t = ${TH}.querySelector('#msg'); t.focus(); t.value = ${J(text)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
async function go(id) {
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
  await app.until(`__pill.the() && !!${TH}?.querySelector('#msg')`, 20_000);
  await sleep(500);
}
async function created(title) {
  const r = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(title)}, harness: "claude-code" }).answer`);
  assert.ok(r.ok, J(r));
  return r.output.row.id;
}
const settled = () => app.until(`!document.getAnimations().some((a) => a.id === 'pill-kb' && a.playState === 'running')`, 5_000);
async function keys(h) {
  await app.run(h ? keysUp(h) : keysDown);
  await sleep(120);
  await settled();
  await sleep(350);
}

/** What stands where: the tool row and whether each of its buttons is under a finger, the foot, the dock over the composer. */
const LOOK = `(() => {
  const th = ${TH}, q = (s) => th.querySelector(s), box = (e) => { const r = e?.getBoundingClientRect(); return r && r.height ? [Math.round(r.top), Math.round(r.bottom)] : null; };
  const buttons = [...q('.cmp .comp-bar').querySelectorAll('button')].filter((b) => b.getClientRects().length).map((b) => {
    const r = b.getBoundingClientRect(), x = r.left + r.width / 2;
    return { name: (b.getAttribute('aria-label') || b.textContent.trim()).slice(0, 24), top: Math.round(r.top), bottom: Math.round(r.bottom), hit: [r.top + 3, r.bottom - 3].every((y) => b.contains(document.elementFromPoint(x, y))) };
  });
  const dock = q(':scope>.rdk[data-on]'), msgs = q(':scope>.msgs');
  return { seen: visualViewport.height, ph: th.dataset.ph ?? '', msgs: msgs.offsetHeight, cmp: box(q(':scope>.cmp')), strip: q('.cmp>.qs')?.offsetHeight ?? null, foot: box(q(':scope>.th-foot')), lists: [...th.querySelectorAll('.th-qnext-l,.tray-l')].map((l) => Math.round(l.getBoundingClientRect().height)),
    comp: box(q('.cmp>.comp')), buttons, dock: dock ? Math.round(dock.getBoundingClientRect().top + 72) : null };
})()`;
const cut = (l) => (l.comp[1] > l.seen || l.buttons.some((b) => b.bottom > l.seen || !b.hit) ? `box to ${l.comp[1]} of ${l.seen}, ${J(l.buttons.filter((b) => b.bottom > l.seen || !b.hit))}` : null);
/** What the dock's fade reaches past the messages, onto what stands under them. */
const washed = (l) => (l.dock !== null && l.dock > Math.min(l.cmp[0], l.foot?.[0] ?? Infinity) + 0.5 ? `the dock's fade reaches ${l.dock}, over ${J(l.foot ?? l.cmp)}` : null);

before(async () => {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  app = await openApp({ width: PHONE.width, height: PHONE.height, threads: 1, signal: stop.signal });
  await openOn(app, PHONE);
  A = app.world.threads[0];
  B = await created("Supplier quotes");
  PEER = await created("Docs sweep");
});
after(async () => {
  await app?.close();
  stop.abort();
});

test("the question docked over the messages never lies on the composer, at rest or on its way with the keys", async () => {
  await go(A);
  await send(A, "Then check the second supplier's quote");
  await send(A, "And say which is cheaper");
  await app.until(`!!${TH}.querySelector(':scope>.cmp>.qs')`, 20_000);
  await app.run(`__pill.drafts.note(${J(A)}, "Check this line", { path: "src/plan.ts", line: 12 }).then(() => true)`);
  await app.until(`!!${TH}.querySelector('.acs .chn')`, 5_000);
  // Read up from the end: the question answered there is docked.
  await app.run(`(() => { const m = ${TH}.querySelector(':scope>.msgs'); m.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true })); m.scrollTop = m.scrollHeight * 0.6; return true; })()`);
  await app.until(`!!${TH}.querySelector(':scope>.rdk[data-on]')`, 5_000);
  const bad = [];
  let short = 0;
  await words("");
  for (const h of [508, 420, 380, 340]) {
    await keys(h);
    const l = await app.run(LOOK);
    if (l.msgs < 72) short++;
    for (const f of [washed(l), cut(l)]) if (f) bad.push(`${h}px: ${f}`);
    await shot(`queued-${h}`);
  }
  assert.ok(short > 0, "some of these leave the messages less than the fade is tall");
  // Down again: every frame of the slide, the dock against the composer where it is drawn.
  await app.run(`(() => { const th = ${TH}; window.__over = []; const t0 = performance.now(); const tick = () => { const d = th.querySelector(':scope>.rdk[data-on]'), c = th.querySelector(':scope>.cmp').getBoundingClientRect(); if (d && d.getBoundingClientRect().top + 72 > c.top + 0.5) window.__over.push([Math.round(performance.now() - t0), Math.round(c.top)]); if (performance.now() - t0 < 700) requestAnimationFrame(tick); else window.__overDone = true; }; requestAnimationFrame(tick); return true; })()`);
  await keys(0);
  await app.until(`window.__overDone === true`, 5_000);
  const over = await app.run(`window.__over`);
  if (over.length) bad.push(`keys going: the dock over the composer in ${over.length} frames: ${J(over.slice(0, 6))}`);
  await app.until(`!!${TH}.querySelector(':scope>.rdk[data-on]')`, 5_000).catch(() => bad.push("the question is not docked again with the room back"));
  await shot("queued-844");
  assert.deepEqual(bad, []);
});

test("the tool row stays whole above the keys under the Queued and background lines, folded or open", async () => {
  await go(B);
  const sent = await send(B, "Show me a background wait");
  assert.ok(sent.ok, J(sent));
  await app.until(`!!${TH}.querySelector(':scope>.th-foot>.tray')`, 40_000);
  const bad = [], seen = [];
  const look = async (state, h) => {
    await keys(h);
    const l = await app.run(LOOK);
    seen.push([state, h, l]);
    const f = cut(l);
    if (f) bad.push(`${state}, ${h}px: ${f}`);
    if (washed(l)) bad.push(`${state}, ${h}px: ${washed(l)}`);
    // Beside a line of the foot, the queued strip over the box keeps its text whole: the line gives way first.
    if (l.foot && l.strip !== null && l.strip < 40) bad.push(`${state}, ${h}px: the queued strip is cut to ${l.strip}px`);
    console.log(`@@ ${state} ${h} ${J({ ph: l.ph, msgs: l.msgs, foot: l.foot, lists: l.lists, strip: l.strip, cmp: l.cmp, comp: l.comp })}`);
    await shot(`${state.replace(/[^a-z0-9]+/gi, "-")}-${h}`);
  };
  const open = async (sel, on) => {
    await app.run(`(() => { const h = ${TH}.querySelector(${J(sel)}); if (h && h.getAttribute('aria-expanded') !== '${on}') h.click(); return true; })()`);
    await sleep(200);
  };
  const HEIGHTS = [508, 420, 380, 340];
  const sweep = async (state) => {
    for (const [what, text] of [["", ""], [", a long draft", LONG]]) {
      await words(text);
      for (const h of HEIGHTS) await look(`${state}${what}`, h);
    }
    await keys(0);
  };
  await sweep("background");
  await open(".tray-h", true);
  await sweep("background open");
  await open(".tray-h", false);
  // Another thread's message waits for the next turn: the Queued line, over the background one.
  for (const text of ["The docs sweep found two stale pages under ops/.", "Both are flagged.", "The runbook one needs your eyes.", "Nothing else changed."]) cmd("thread.send", { thread: B, text }, PEER);
  await app.until(`!!${TH}.querySelector(':scope>.th-foot>.th-qnext')`, 20_000);
  await sweep("queued and background");
  await open(".th-qnext-h", true);
  await sweep("queued open");
  await open(".tray-h", true);
  await sweep("both open");
  await open(".tray-h", false);
  // Strips over the box: the member's own queued message, and a note.
  await send(B, "And say which is cheaper");
  await app.until(`!!${TH}.querySelector(':scope>.cmp>.qs')`, 20_000);
  await app.run(`__pill.drafts.note(${J(B)}, "Check this line", { path: "src/plan.ts", line: 12 }).then(() => true)`);
  await app.until(`!!${TH}.querySelector('.acs .chn')`, 5_000);
  await sweep("queued open, strips");
  await open(".th-qnext-h", false);
  await sweep("queued and background, strips");
  assert.deepEqual(bad, []);
  // It steps aside only where it has no room, and is back once the keys are gone.
  const footAt = (state, h) => seen.find(([s, at]) => s === state && at === h)[2].foot;
  assert.ok(footAt("background", 340) && footAt("background, a long draft", 340), "one line has room at 340px");
  assert.ok(HEIGHTS.slice(0, 1).every((h) => footAt("queued and background, strips", h)), "both lines at 508px, strips and all");
  assert.equal(footAt("queued and background, strips", 340), null, "no room for them at 340px");
  assert.ok((await app.run(LOOK)).foot, "back with the keys gone");
});
