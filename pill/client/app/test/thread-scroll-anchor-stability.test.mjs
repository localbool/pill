// A long thread (a window of 200 pieces and more) taking live work, on the app as a person meets it (demo/run.mjs: a
// real hub, a stand-in node, the built app) in a real Chrome: held at its end, bursts of live tool calls and words
// never move it off its end nor offer Jump to latest; scrolled up mid-thread, what the reader reads never moves (no
// jump up, never to the top), while the window's oldest pieces would once have been let go of under it (the sync
// engine's window slid on with every live piece). The view posted stays within 400 pieces (200 past its limit at most,
// cut back in one step to 300), and a cut while the reader reads mid-thread moves nothing on screen. On a desktop's
// 1440x900 with a mouse (Ink and Paper), an iPad's 834x1194 and a phone's 390x844 with a finger (Ink).
//
//   CHROME=<headless chrome> node --test test/thread-scroll-anchor-stability.test.mjs
//
// With PLAYWRIGHT_DIR (a folder whose node_modules has playwright and its WebKit, as test/webkit-qa/boat.sh installs
// them), the same thread in Safari's engine instead (Playwright WebKit, a finger: hasTouch, isMobile, an iPhone's and an
// iPad's user agent) at a phone's 390x844 and an iPad's 834x1194: held at its end through live bursts, then a finger
// pulling it past its end and lifting (a rubber band springing back) during a burst, then a finger panning it up from
// its end with its momentum after. Playwright drives no finger on WebKit and WebKit on Linux has no rubber band, so the
// finger is its touch events with the scroll moved a frame at a time as the compositor moves it, and the band is the
// scroll read past the end (WebKit's own layout, clamping and scroll events throughout).
//
//   PLAYWRIGHT_DIR=/tmp/pw-webkit node --test test/thread-scroll-anchor-stability.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp, freePort } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const MSGS = `document.querySelector('.th .msgs')`;
/** A burst of live work told quickly (demo/seed.mjs `LONG_RUN_ASK`): `n` actions, each a piece of its own, and a last word. */
const BURST = (n) => `show me a long run of work ${n}`;

const SURFACES = [
  { name: "desktop-ink", width: 1440, height: 900, finger: false, mode: "ink" },
  { name: "desktop-paper", width: 1440, height: 900, finger: false, mode: "paper" },
  { name: "ipad-ink", width: 834, height: 1194, finger: true, mode: "ink" },
  { name: "phone-ink", width: 390, height: 844, finger: true, mode: "ink" },
];

/**
 * In the page, on the thread's scroller: every write the app makes to its scroll (`log`), the element at the top of the
 * screen held (`line`, `heldY`), and every frame as it is about to be drawn (a resize watch made after the thread's,
 * fed a resize each frame): how far from the end, Jump to latest offered or not, the window's `after`, and where the
 * element held is on screen.
 */
const probe = (id) => `(() => {
  const s = ${MSGS};
  const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  const t = (window.__t = { log: [], frames: [], sampling: false });
  Object.defineProperty(s, 'scrollTop', {
    configurable: true,
    get() { return d.get.call(this); },
    set(v) { const from = d.get.call(this); d.set.call(this, v); t.log.push({ from, to: d.get.call(this) }); },
  });
  t.box = () => s.getBoundingClientRect();
  t.turns = () => [...s.querySelectorAll(':scope > [data-k]')];
  t.line = () => {
    const top = t.box().top;
    let n = t.turns().find((a) => a.getBoundingClientRect().bottom > top + 1);
    for (let i = 0; n && i < 12; i++) {
      const c = [...n.children].find((c) => { const r = c.getBoundingClientRect(); return r.height > 0 && r.bottom > top; });
      if (!c) break;
      n = c;
      if (c.getBoundingClientRect().top >= top) break;
    }
    t.held = n ?? null;
    t.heldKey = n ? (n.closest('[data-k]')?.dataset.k ?? null) : null;
    return n ? n.getBoundingClientRect().top - top : null;
  };
  t.heldY = () => (t.held && t.held.isConnected ? t.held.getBoundingClientRect().top - t.box().top : null);
  t.win = () => __pill.the().thread(${J(id)}) ?? null;
  t.state = () => { const w = t.win(); return { top: d.get.call(s), gap: s.scrollHeight - s.clientHeight - d.get.call(s), h: s.scrollHeight, jump: !!document.querySelector('.th .desk-dn'), after: w?.after ?? null, last: w?.last ?? null, pieces: w?.pieces?.length ?? 0, writes: t.log.length }; };
  t.still = () => new Promise((done) => {
    let last = null, same = 0, n = 0;
    (function look() {
      const now = JSON.stringify([d.get.call(s), s.scrollHeight, t.heldY()]);
      same = now === last ? same + 1 : 0;
      last = now;
      if (same >= 8 || ++n > 600) return done(same >= 8);
      requestAnimationFrame(look);
    })();
  });
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;opacity:0';
  document.body.append(box);
  new ResizeObserver(() => {
    if (!t.sampling) return;
    const w = t.win();
    t.frames.push({ gap: s.scrollHeight - s.clientHeight - d.get.call(s), top: d.get.call(s), jump: !!document.querySelector('.th .desk-dn'), after: w?.after ?? null, n: w?.pieces?.length ?? 0, y: t.heldY(), writes: t.log.length });
  }).observe(box);
  (function tick() { box.style.width = box.style.width === '1px' ? '2px' : '1px'; requestAnimationFrame(tick); })();
  return true;
})()`;

/** The app with a long thread whose history is told (at least `entries` pieces), its first turn over. */
async function workspace(t, s, entries) {
  // PILL_TEST_DIST: another build of the app to serve (the one before this fix, for the baseline).
  const app = await openApp({ long: 1, entries, width: s.width, height: s.height, hover: !s.finger, ...(process.env.PILL_TEST_DIST ? { dist: resolve(process.env.PILL_TEST_DIST) } : {}), signal: t.signal });
  const id = app.world.long[0];
  for (let i = 0; ; i++) {
    const t = rows(app.hub, "thread").find((x) => x.id === id);
    if (t && Number(t.last_seq ?? 0) > entries && !t.turn && t.state !== "running") break;
    if (i > 600) throw new Error("the long history was not told in time");
    await sleep(500);
  }
  return { app, id };
}

/** The surface: its viewport, a finger or a mouse, and Ink or Paper. */
async function surface(app, s) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: s.width, height: s.height, deviceScaleFactor: 2, mobile: s.finger });
  if (s.finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
  }
  const base = await app.run("location.origin + location.pathname");
  await app.send("Page.navigate", { url: `${base}${s.mode === "paper" ? "?mode=paper" : ""}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(s.mode)}`, 30_000);
  assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), s.finger, "the pointer asked for");
}

async function openThread(app, id) {
  await app.run(`(__pill.go({ project: __pill.the().row('thread', ${J(id)})?.project ?? null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
  await app.until(`${MSGS} && location.hash.includes(${J(id)}) && ${MSGS}.querySelectorAll(':scope > [data-k]').length > 0 && ${MSGS}.scrollHeight - ${MSGS}.clientHeight - ${MSGS}.scrollTop <= 2`, 30_000);
}

/** A burst of `n` live actions told into the thread by its node, waited for to the end of its turn. */
async function burst(app, id, n) {
  const before = Number(rows(app.hub, "thread").find((x) => x.id === id)?.last_seq ?? 0);
  cmd(app.hub, "thread.send", { thread: id, text: BURST(n) });
  for (let i = 0; ; i++) {
    const t = rows(app.hub, "thread").find((x) => x.id === id);
    if (t && Number(t.last_seq ?? 0) >= before + n && !t.turn && t.state !== "running") break;
    if (i > 240) throw new Error(`the burst of ${n} was not told in time`);
    await sleep(250);
  }
  // Its last pieces in the page.
  await app.until(`(() => { const w = __pill.the().thread(${J(id)}); return !!w && w.last >= ${before + n}; })()`, 15_000);
}

async function wheel(app, deltaY) {
  const at = await app.run(`(() => { const r = ${MSGS}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX: 0, deltaY });
}

const WEBKIT = process.env.PLAYWRIGHT_DIR;
/** The most pieces a view at the live tail is posted with: its limit (200) and 200 past it. */
const CAP = 400;

for (const s of WEBKIT ? [] : SURFACES) {
  test(`a long thread taking live bursts (${s.name} ${s.width}x${s.height}): held at its end it stays there; scrolled up mid-thread what is read never moves`, { timeout: 600_000 }, async (t) => {
    const { app, id } = await workspace(t, s, 400);
    try {
      await surface(app, s);
      await openThread(app, id);
      await app.run(probe(id));
      await app.run(`window.__t.still()`);
      const opened = await app.run(`window.__t.state()`);
      console.log(`opened: ${J(opened)}`);
      assert.ok(opened.pieces >= 200, `a window of 200 pieces and more: ${opened.pieces}`);
      assert.ok(opened.gap <= 1 && !opened.jump, `opened at its end: ${J(opened)}`);

      step("held at its end: three bursts of live work, no input of the reader's");
      await app.run(`(window.__t.frames = [], window.__t.sampling = true)`);
      for (const n of [40, 60, 40]) {
        await burst(app, id, n);
        await sleep(400);
      }
      await app.run(`window.__t.still()`);
      const pinnedFrames = await app.run(`(window.__t.sampling = false, window.__t.frames.slice())`);
      const pinned = await app.run(`window.__t.state()`);
      const off = pinnedFrames.filter((f) => f.gap > 1);
      const jumps = pinnedFrames.filter((f) => f.jump);
      const afters = [...new Set(pinnedFrames.map((f) => f.after))];
      console.log(`evidence pinned ${s.name}: ${J({ frames: pinnedFrames.length, maxGap: Math.max(0, ...pinnedFrames.map((f) => f.gap)), off: off.length, jumpFrames: jumps.length, afters, end: pinned })}`);
      assert.ok(pinnedFrames.length > 20, `frames looked at as drawn: ${pinnedFrames.length}`);
      assert.deepEqual(off.slice(0, 5), [], `at its end (1px) in every frame drawn: ${off.length} of ${pinnedFrames.length} off`);
      assert.equal(jumps.length, 0, "Jump to latest never offered");
      assert.ok(pinned.gap <= 1 && !pinned.jump, `still at its end: ${J(pinned)}`);
      assert.equal(afters.length, 1, `the window's first piece kept as the live pieces came: after ${J(afters)}`);
      assert.ok(Math.max(...pinnedFrames.map((f) => f.n)) <= CAP, `the view posted never past ${CAP} pieces`);

      step("scrolled up mid-thread: live bursts below never move what is read");
      for (let i = 0; i < 3; i++) {
        await wheel(app, -Math.round(s.height * 0.9));
        await sleep(250);
      }
      await app.run(`window.__t.still()`);
      const up = await app.run(`window.__t.state()`);
      assert.ok(up.gap > s.height, `well up from the end: ${J(up)}`);
      const y0 = await app.run(`window.__t.line()`);
      const key = await app.run(`window.__t.heldKey`);
      assert.notEqual(y0, null, "an element read at the top of the screen");
      await app.run(`(window.__t.frames = [], window.__t.sampling = true)`);
      const writes0 = up.writes;
      // Enough to take the view past 400: it is cut back while the reader reads (at least one cut below).
      for (const n of [60, 60]) {
        await burst(app, id, n);
        await sleep(400);
      }
      await app.run(`window.__t.still()`);
      const upFrames = await app.run(`(window.__t.sampling = false, window.__t.frames.slice())`);
      const after = await app.run(`window.__t.state()`);
      const y1 = await app.run(`window.__t.heldY()`);
      const toTop = await app.run(`window.__t.log.slice(${writes0}).filter((w) => w.to <= 0 && w.from > 0).length`);
      const drift = upFrames.filter((f) => f.y !== null && Math.abs(f.y - y0) > 1);
      console.log(`evidence scrolled-up ${s.name}: ${J({ key, y0, y1, frames: upFrames.length, drift: drift.length, maxDrift: Math.max(0, ...upFrames.filter((f) => f.y !== null).map((f) => Math.abs(f.y - y0))), toTop, afters: [...new Set(upFrames.map((f) => f.after))], end: after })}`);
      assert.notEqual(y1, null, `what was read is still on the page (${key})`);
      assert.ok(Math.abs(y1 - y0) <= 1, `what was read held: ${y0} -> ${y1}`);
      assert.deepEqual(drift.slice(0, 5), [], `held in every frame drawn: ${drift.length} of ${upFrames.length} moved`);
      assert.equal(toTop, 0, "never written to the top of the thread");
      assert.ok(after.top > 0, `not at the top: ${after.top}`);
      assert.ok(after.gap > s.height, `still up mid-thread: ${J(after)}`);
      const upAfters = [...new Set(upFrames.map((f) => f.after))];
      assert.ok(upAfters.length >= 2, `the view was cut back while the reader read: after ${J(upAfters)}`);
      // Past 400 only with older pieces read in (Show earlier, or the window's top come near the reader after a cut and
      // its older pieces asked for): a limit the reader raised, never live pieces piling up.
      const over = upFrames.filter((f) => f.n > CAP && !(f.after < up.after));
      assert.deepEqual(over.slice(0, 3).map((f) => [f.n, f.after]), [], `the view posted past ${CAP} pieces only as older ones are read in`);
    } finally {
      await app.close();
    }
  });
}

// ------------------------------------------------------------------------------------- the reader and the window

/** A long reply streamed a few characters at a time (demo/seed.mjs `STREAM_ASK`), `n` parts: more than a test reads. */
const STREAM = (n) => `show me a long stream ${n}`;

/** The reply stopped as the member's Stop stops it (`thread.interrupt`), and waited for until the thread rests. */
async function stopStream(hub, id) {
  const said = cmd(hub, "thread.interrupt", { thread: id });
  let t;
  for (let i = 0; i < 100; i++) {
    t = rows(hub, "thread").find((x) => x.id === id);
    if (t && t.state !== "running" && !t.turn) return;
    await sleep(200);
  }
  throw new Error(`the reply in ${id} was not stopped in time: thread.interrupt said ${J(said)}; the thread is ${J({ state: t?.state, turn: t?.turn ?? null })}`);
}

/** Wheeled down to the end, as a reader does (never Jump to latest: that asks the engine for the live tail itself). */
async function wheelToEnd(app) {
  for (let i = 0; i < 80; i++) {
    if ((await app.run(`window.__t.state().gap`)) <= 2) break;
    await wheel(app, 400);
    await sleep(60);
  }
  return app.until(`(() => { const s = window.__t.state(); return s.gap <= 2 && !s.jump && s; })()`, 5_000).catch(async () => app.run(`window.__t.state()`));
}

for (const s of WEBKIT ? [] : SURFACES.filter((x) => x.name === "desktop-ink" || x.name === "phone-ink")) {
  test(`the reader and the window (${s.name} ${s.width}x${s.height}): scrolled up above a live reply every wheel moves it and what is read holds; parked near the window's front no cut takes the turn read; back at the end the window keeps to its bound, a piece jumped to let go of`, { timeout: 600_000 }, async (t) => {
    const { app, id } = await workspace(t, s, 400);
    try {
      await surface(app, s);
      await openThread(app, id);
      await app.run(probe(id));
      await app.run(`window.__t.still()`);

      step("a long reply streaming: scrolled up from its end, every wheel moves it, and what is read never moves");
      cmd(app.hub, "thread.send", { thread: id, text: STREAM(600) });
      const h0 = await app.run(`${MSGS}.scrollHeight`);
      await app.until(`(() => { const s = ${MSGS}; return s.scrollHeight > ${h0} + 600 && s.scrollHeight - s.clientHeight - s.scrollTop <= 2; })()`, 60_000);
      assert.equal(rows(app.hub, "thread").find((t) => t.id === id)?.state, "running", "still streaming");
      const by = -Math.round(s.height * 0.3);
      const moves = [];
      for (let i = 0; i < 6; i++) {
        const before = await app.run(`window.__t.state().top`);
        await wheel(app, by);
        await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
        moves.push(before - (await app.run(`window.__t.state().top`)));
        await sleep(120);
      }
      console.log(`evidence stream-wheel ${s.name}: ${J(moves)}`);
      assert.ok(
        moves.every((m) => m >= Math.abs(by) * 0.5),
        `each wheel up moved the thread up (${Math.abs(by)}px asked): ${J(moves)}`,
      );
      await app.run(`window.__t.still()`);
      const y0 = await app.run(`window.__t.line()`);
      const key0 = await app.run(`window.__t.heldKey`);
      const w0 = await app.run(`window.__t.state()`);
      await app.run(`(window.__t.frames = [], window.__t.sampling = true)`);
      await sleep(3_000);
      const streamFrames = await app.run(`(window.__t.sampling = false, window.__t.frames.slice())`);
      const w1 = await app.run(`window.__t.state()`);
      const streamDrift = streamFrames.filter((f) => f.y === null || Math.abs(f.y - y0) > 1);
      console.log(`evidence stream-held ${s.name}: ${J({ key0, y0, frames: streamFrames.length, drift: streamDrift.length, grew: w1.h - w0.h, writes: w1.writes - w0.writes })}`);
      assert.ok(w1.h - w0.h > 30, `the reply streamed on below: ${w0.h} -> ${w1.h}`);
      // Frames drawn at all (a handful a second: the page's style recalculation as it streams is its own wave, the
      // CSS `:has()` rules): what this holds is that every one of them kept the line read, and nothing was written.
      assert.ok(streamFrames.length >= 5, `frames drawn as it streamed: ${streamFrames.length}`);
      assert.deepEqual(streamDrift.slice(0, 5), [], `what is read held in every frame drawn: ${streamDrift.length} of ${streamFrames.length} moved`);
      assert.equal(w1.writes, w0.writes, "the app wrote nothing to the scroll while the reply streamed below");
      assert.ok(w1.jump, "Jump to latest offered");
      await stopStream(app.hub, id);
      await app.run(`window.__t.still()`);

      step("parked near the window's front: live bursts past the window's cap never cut the turn read");
      for (let i = 0; i < 2; i++) {
        await wheel(app, -Math.round(s.height * 0.9));
        await sleep(250);
      }
      await app.run(`window.__t.still()`);
      const parked = await app.run(`window.__t.state()`);
      const y2 = await app.run(`window.__t.line()`);
      const key2 = await app.run(`window.__t.heldKey`);
      assert.notEqual(y2, null, "an element read at the top of the screen");
      await app.run(`(window.__t.frames = [], window.__t.sampling = true)`);
      // 500 live pieces: far past the view's cap (400 past its front), so a cut to the newest 300 would take every
      // turn above the burst, the one read among them.
      for (const n of [250, 250]) {
        await burst(app, id, n);
        await sleep(400);
      }
      await app.run(`window.__t.still()`);
      const parkedFrames = await app.run(`(window.__t.sampling = false, window.__t.frames.slice())`);
      const held = await app.run(`window.__t.state()`);
      const y3 = await app.run(`window.__t.heldY()`);
      const parkedDrift = parkedFrames.filter((f) => f.y === null || Math.abs(f.y - y2) > 1);
      console.log(`evidence parked ${s.name}: ${J({ key2, y2, y3, frames: parkedFrames.length, drift: parkedDrift.length, afters: [...new Set(parkedFrames.map((f) => f.after))], most: Math.max(0, ...parkedFrames.map((f) => f.n)), start: parked, end: held })}`);
      assert.ok(held.last - parked.last >= 500, `the bursts came: ${parked.last} -> ${held.last}`);
      assert.notEqual(y3, null, `the turn read is still on the page (${key2})`);
      assert.ok(Math.abs(y3 - y2) <= 1, `what was read held: ${y2} -> ${y3}`);
      assert.deepEqual(parkedDrift.slice(0, 5), [], `held in every frame drawn: ${parkedDrift.length} of ${parkedFrames.length} moved`);
      assert.ok(held.gap > s.height && held.jump, `still up, Jump to latest offered: ${J(held)}`);

      // Back at the end the watch keeps to its own limit again and the view held for the reader is cut back. The pager
      // may read older pieces in again at once (a window of a few long bursts holds few turns: its top is near), a
      // limit it raises itself, so the view is bounded by that, never by where the reader was.
      step("back at the end: the window held for the reader is cut back, and keeps to a bound");
      const end = await wheelToEnd(app);
      assert.ok(end.gap <= 2 && !end.jump, `at the end: ${J(end)}`);
      // The reader's hold is let go of: a burst past the view's cap now cuts its front (its first piece moves on).
      await sleep(1_000);
      const bounded = await app.run(`window.__t.state()`);
      console.log(`evidence back-at-end ${s.name}: ${J({ parked: { after: held.after, pieces: held.pieces }, end: bounded })}`);
      await app.run(`(window.__t.frames = [], window.__t.sampling = true)`);
      await burst(app, id, 250);
      await app.run(`window.__t.still()`);
      const tailFrames = await app.run(`(window.__t.sampling = false, window.__t.frames.slice())`);
      const tailMost = Math.max(0, ...tailFrames.map((f) => f.n));
      const tailAfters = [...new Set(tailFrames.map((f) => f.after))];
      console.log(`evidence tail ${s.name}: ${J({ most: tailMost, afters: tailAfters })}`);
      assert.ok(tailAfters.some((a) => a > bounded.after), `cut at the end, no longer held for the reader: after ${J(tailAfters)} (from ${bounded.after})`);
      assert.ok(tailMost <= bounded.pieces + 400, `bounded at the end through a burst: ${tailMost} (from ${bounded.pieces})`);
      assert.deepEqual(tailFrames.filter((f) => f.gap > 1).slice(0, 5), [], "held at its end through the burst");

      step("a piece jumped to near the window's front: kept from it while read away from the end, let go of back at the end");
      const target = await app.run(`(() => { const p = __pill.the(); const w = p.thread(${J(id)}); const seq = w.pieces[3].seq; const h = p.watchThread(${J(id)}, () => {}); h.jumpTo(seq); h.stop(); return seq; })()`);
      await app.until(`__pill.the().thread(${J(id)})?.jumped === ${target}`, 10_000);
      await wheel(app, -Math.round(s.height * 0.9));
      await sleep(250);
      await app.run(`window.__t.still()`);
      await app.run(`(window.__t.frames = [], window.__t.sampling = true)`);
      await burst(app, id, 300);
      await app.run(`window.__t.still()`);
      const anchoredFrames = await app.run(`(window.__t.sampling = false, window.__t.frames.slice())`);
      const anchored = await app.run(`({ ...window.__t.state(), jumped: window.__t.win()?.jumped ?? null })`);
      console.log(`evidence anchored ${s.name}: ${J({ target, afters: [...new Set(anchoredFrames.map((f) => f.after))], most: Math.max(0, ...anchoredFrames.map((f) => f.n)), end: anchored })}`);
      assert.equal(anchored.jumped, target, "the piece jumped to still held while read away from the end");
      assert.ok(anchoredFrames.every((f) => f.after === null || f.after < target), `never cut under the piece jumped to (${target})`);
      const back = await wheelToEnd(app);
      assert.ok(back.gap <= 2 && !back.jump, `at the end: ${J(back)}`);
      const released = await app
        .until(`(() => { const s = window.__t.state(), w = window.__t.win(); return w?.jumped === undefined && { ...s, jumped: w?.jumped ?? null }; })()`, 5_000)
        .catch(async () => app.run(`({ ...window.__t.state(), jumped: window.__t.win()?.jumped ?? null })`));
      assert.equal(released.jumped, null, "the piece jumped to let go of back at the end");
      // No longer kept from it: a burst past the cap cuts the view's front past the piece jumped to.
      await app.run(`(window.__t.frames = [], window.__t.sampling = true)`);
      await burst(app, id, 250);
      await app.run(`window.__t.still()`);
      const freed = await app.run(`(window.__t.sampling = false, [...new Set(window.__t.frames.map((f) => f.after))])`);
      console.log(`evidence released ${s.name}: ${J({ target, anchoredPieces: anchored.pieces, released, afters: freed })}`);
      assert.ok(freed.some((a) => a >= target), `cut past the piece jumped to (${target}) once let go of: after ${J(freed)}`);
    } finally {
      await app.close();
    }
  });
}

// ------------------------------------------------------------------------------------------------ Safari's engine

const CELLS = [
  { id: "phone", width: 390, height: 844, dsf: 3, ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" },
  { id: "ipad", width: 834, height: 1194, dsf: 2, ua: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" },
];

/** demo/run.mjs on its own (no Chrome): a real hub, a stand-in node, the built app, one long thread. */
async function demoAlone(entries) {
  const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const port = await freePort();
  const dir = mkdtempSync(join(tmpdir(), "pill-webkit-anchor-"));
  const demo = spawn(process.execPath, [join(app, "demo/run.mjs"), "--port", String(port), "--dir", dir, "--threads", "0", "--long", "1", "--entries", String(entries), ...(process.env.PILL_TEST_DIST ? ["--dist", resolve(process.env.PILL_TEST_DIST)] : [])], { stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  demo.stderr.on("data", (d) => (log += d));
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`the demo did not start in 180s: ${log.slice(-3000)}`)), 180_000);
    demo.stdout.on("data", (d) => {
      log += d;
      if (String(d).includes("app: http")) clearTimeout(t), res();
    });
    demo.on("exit", (c) => (clearTimeout(t), rej(new Error(`the demo stopped (${c}): ${log.slice(-3000)}`))));
  });
  const world = JSON.parse(readFileSync(join(dir, "seeded.json"), "utf8"));
  const hub = join(dir, "hub");
  const id = world.long[0];
  for (let i = 0; ; i++) {
    const t = rows(hub, "thread").find((x) => x.id === id);
    if (t && Number(t.last_seq ?? 0) > entries && !t.turn && t.state !== "running") break;
    if (i > 600) throw new Error("the long history was not told in time");
    await sleep(500);
  }
  const close = async () => {
    demo.kill("SIGTERM");
    await sleep(500);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  return { port, hub, id, close };
}

/**
 * A finger on the thread, as WebKit tells it to the page: its touch events (a plain event with its `touches`, since a
 * `Touch` cannot be made in every WebKit), at the middle of the thread.
 */
const FINGER = `(() => {
  const s = ${MSGS};
  const r = s.getBoundingClientRect();
  const x = r.left + r.width / 2;
  let y = r.top + r.height * 0.4;
  const send = (type, on) => {
    const t = { identifier: 3, target: s, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y };
    const e = new Event(type, { bubbles: true, cancelable: false });
    Object.defineProperty(e, 'touches', { value: on ? [t] : [] });
    Object.defineProperty(e, 'targetTouches', { value: on ? [t] : [] });
    Object.defineProperty(e, 'changedTouches', { value: [t] });
    s.dispatchEvent(e);
  };
  const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  const frame = () => new Promise((r) => requestAnimationFrame(() => r(true)));
  window.__finger = {
    // Pulled past the end by \`px\` over a few frames (the scroll read past it), lifted, and sprung back to the end.
    async bounce(px) {
      send('touchstart', true);
      for (const k of [0.4, 0.8, 1, 0.7, 0.35, 0.1]) {
        const max = s.scrollHeight - s.clientHeight;
        y -= 6;
        send('touchmove', true);
        // Over whatever is on it already (the probe's log of the app's writes), put back after.
        const own = Object.getOwnPropertyDescriptor(s, 'scrollTop');
        Object.defineProperty(s, 'scrollTop', { configurable: true, get: () => max + Math.round(px * k), set: (v) => (own?.set ?? d.set).call(s, v) });
        try { s.dispatchEvent(new Event('scroll')); } finally { if (own) Object.defineProperty(s, 'scrollTop', own); else delete s.scrollTop; }
        await frame();
        if (k === 1) send('touchend', false);
      }
      s.dispatchEvent(new Event('scroll'));
      await frame();
    },
    // Panned up by \`dy\` a frame at a time (the finger moving down the screen), lifted, and the momentum after it.
    async pan(dy) {
      send('touchstart', true);
      await frame();
      let left = dy;
      for (let i = 0; left > 0 && i < 12; i++) {
        const step = Math.min(left, Math.round(dy / 12));
        y += step / 2;
        send('touchmove', true);
        d.set.call(s, d.get.call(s) - step);
        left -= step;
        await frame();
      }
      send('touchend', false);
      for (let v = 40; v > 2; v *= 0.85) {
        d.set.call(s, d.get.call(s) - Math.round(v));
        await frame();
      }
    },
  };
  return true;
})()`;

for (const cell of WEBKIT ? CELLS : []) {
  test(`Safari's engine (WebKit ${cell.id} ${cell.width}x${cell.height}, a finger): held at its end through live bursts and a rubber band; a pan up from the end lets go, and live bursts never pull it back`, { timeout: 600_000 }, async () => {
    const { webkit } = createRequire(join(resolve(WEBKIT), "package.json"))("playwright");
    const demo = await demoAlone(400);
    const browser = await webkit.launch();
    const errors = [];
    try {
      const ctx = await browser.newContext({ viewport: { width: cell.width, height: cell.height }, deviceScaleFactor: cell.dsf, hasTouch: true, isMobile: true, userAgent: cell.ua, colorScheme: "dark" });
      await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(String(e?.message ?? e).slice(0, 400)));
      const run = (expr) => page.evaluate(expr);
      const until = async (expr, ms = 30_000) => {
        const end = Date.now() + ms;
        for (;;) {
          const v = await page.evaluate(expr).catch(() => null);
          if (v) return v;
          if (Date.now() > end) throw new Error(`not in time: ${expr.slice(0, 200)}`);
          await sleep(60);
        }
      };
      const app = { hub: demo.hub, run, until };
      await page.goto(`http://127.0.0.1:${demo.port}/?mode=ink`);
      await until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .u-dock')`, 60_000);
      console.log(`webkit ${cell.id}: ${browser.version()}, pointer coarse ${await run(`matchMedia('(pointer: coarse)').matches`)}`);
      await openThread(app, demo.id);
      await run(probe(demo.id));
      await run(FINGER);
      await run(`window.__t.still()`);
      const opened = await run(`window.__t.state()`);
      assert.ok(opened.pieces >= 200 && opened.gap <= 1 && !opened.jump, `opened at its end, a window of 200 pieces and more: ${J(opened)}`);

      step(`webkit ${cell.id}: held at its end, live bursts and a rubber band during one`);
      await run(`(window.__t.frames = [], window.__t.sampling = true)`);
      await burst(app, demo.id, 40);
      cmd(demo.hub, "thread.send", { thread: demo.id, text: BURST(60) });
      await sleep(150);
      await run(`window.__finger.bounce(36)`);
      await until(`(() => { const t = __pill.the().row('thread', ${J(demo.id)}); return !!t && !t.turn && t.state !== 'running'; })()`, 30_000);
      await sleep(400);
      await run(`window.__finger.bounce(24)`);
      await run(`window.__t.still()`);
      const pinnedFrames = await run(`(window.__t.sampling = false, window.__t.frames.slice())`);
      const pinned = await run(`window.__t.state()`);
      const off = pinnedFrames.filter((f) => f.gap > 1);
      const jumps = pinnedFrames.filter((f) => f.jump);
      console.log(`evidence webkit pinned ${cell.id}: ${J({ frames: pinnedFrames.length, off: off.length, jumpFrames: jumps.length, maxGap: Math.max(0, ...pinnedFrames.map((f) => f.gap)), afters: [...new Set(pinnedFrames.map((f) => f.after))], most: Math.max(...pinnedFrames.map((f) => f.n)), end: pinned })}`);
      assert.ok(pinnedFrames.length > 20, `frames looked at: ${pinnedFrames.length}`);
      assert.deepEqual(off.slice(0, 5).map((f) => Math.round(f.gap)), [], `at its end (1px) in every frame drawn: ${off.length} of ${pinnedFrames.length} off`);
      assert.equal(jumps.length, 0, "Jump to latest never offered: the rubber band let go of nothing");
      assert.ok(pinned.gap <= 1 && !pinned.jump, `still at its end: ${J(pinned)}`);
      assert.ok(Math.max(...pinnedFrames.map((f) => f.n)) <= CAP, `the view posted never past ${CAP} pieces`);

      step(`webkit ${cell.id}: a finger pans it up from its end; live bursts after never pull it back`);
      await run(`(window.__t.frames = [], window.__t.sampling = true)`);
      await run(`window.__finger.pan(${Math.round(cell.height * 1.5)})`);
      await run(`window.__t.still()`);
      const up = await run(`window.__t.state()`);
      assert.ok(up.jump && up.gap > cell.height, `let go of the end, Jump to latest offered: ${J(up)}`);
      const y0 = await run(`window.__t.line()`);
      const key = await run(`window.__t.heldKey`);
      await run(`(window.__t.frames = [], window.__t.sampling = true)`);
      for (const n of [60, 60]) {
        await burst(app, demo.id, n);
        await sleep(400);
      }
      await run(`window.__t.still()`);
      const upFrames = await run(`(window.__t.sampling = false, window.__t.frames.slice())`);
      const last = await run(`window.__t.state()`);
      const y1 = await run(`window.__t.heldY()`);
      const drift = upFrames.filter((f) => f.y !== null && Math.abs(f.y - y0) > 1);
      console.log(`evidence webkit scrolled-up ${cell.id}: ${J({ key, y0, y1, frames: upFrames.length, drift: drift.length, afters: [...new Set(upFrames.map((f) => f.after))], most: Math.max(...upFrames.map((f) => f.n)), end: last })}`);
      assert.notEqual(y1, null, `what was read is still on the page (${key})`);
      assert.ok(Math.abs(y1 - y0) <= 1, `what was read held: ${y0} -> ${y1}`);
      assert.deepEqual(drift.slice(0, 5), [], `held in every frame drawn: ${drift.length} of ${upFrames.length} moved`);
      assert.ok(last.gap > cell.height && last.jump, `never pulled back to the end: ${J(last)}`);
      // Past 400 only with older pieces read in (Show earlier, or the window's top come near the reader after a cut and
      // its older pieces asked for): a limit the reader raised, never live pieces piling up.
      const over = upFrames.filter((f) => f.n > CAP && !(f.after < up.after));
      assert.deepEqual(over.slice(0, 3).map((f) => [f.n, f.after]), [], `the view posted past ${CAP} pieces only as older ones are read in`);
      assert.deepEqual(errors.filter((e) => /ResizeObserver loop/i.test(e)), [], "no ResizeObserver loop error");
      await ctx.close();
    } finally {
      await browser.close();
      await demo.close();
    }
  });
}
