// What the page costs while nothing happens (ADEMark A6 idle, A4 turn start, HC-1B): a Pill Pal at rest asks
// for no frame and keeps no timer, however long it stands; one running a turn naps now and then; three reads no
// shader log on a program's first use (each read waits on the compile, on the main thread); a renderer that
// names a made-up GPU while SwiftShader draws (an anti-fingerprinting build, as boat.dev's Chrome 151 is) is
// caught by what it costs, and the avatar keeps its still picture, a single slow reading being provisional (a
// busy real GPU gets its live stages back once a later context reads fast); and the mics and Read aloud keep no clock
// running while they are idle.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { COUNT, LIVE, mount, reopen, setProps, sleep, troubles, until3d } from "./pillpal.mjs";

// The Pill Pals are drawn only on a hub without capsules (`craft/which.ts`): the demo's is told to leave those out.
process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: "-capsules" });

const AT_MOST = 60_000;
const P = (sel) => `__pillStage.pose(document.querySelector(${JSON.stringify(sel + " canvas.pps-cv")}))`;
// The live.js nap: every 4 s give or take a fifth. Past this, a stage that naps has napped at least once.
const PAST_A_NAP_MS = 6500;

// Every interval the page keeps, by its period: armed, and not yet cleared.
const INTERVALS = `(() => {
  const set = window.setInterval.bind(window), clear = window.clearInterval.bind(window);
  const live = new Map();
  window.setInterval = (fn, ms, ...rest) => { const id = set(fn, ms, ...rest); live.set(id, Number(ms) || 0); return id; };
  window.clearInterval = (id) => { live.delete(id); return clear(id); };
  window.__intervals = (ms) => [...live.values()].filter((m) => ms === undefined || m === ms).length;
})();`;

// A renderer that hides SwiftShader behind a made-up GPU, as BetterChromium's --fingerprint does.
const SPOOF = `(() => {
  const FAKE = 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6 (Core Profile) Mesa 23.2.1)';
  for (const C of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
    if (!C) continue;
    const real = C.prototype.getParameter;
    C.prototype.getParameter = function (p) { return p === 0x9246 ? FAKE : real.call(this, p); };
  }
})();`;

test("a pal at rest asks for no frame and keeps no nap timer; one running a turn naps; no shader logs are read", async (t) => {
  const app = await openApp({ webgl: true, signal: t.signal });
  try {
    await app.listen();
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: COUNT + "\n" + LIVE });
    await reopen(app);
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    const a = await mount(app, "pp-i", { role: "workhorse", handle: "workhorse-k3", hue: 4, harness: "claude-code", size: 120, interactive: true }, 200, 200);
    await until3d(app, `${P(a)}?.frames >= 1`, AT_MOST);
    await until3d(app, `!__pillStage.stats().running`, AT_MOST);
    const s0 = await app.run(`__pillStage.stats()`);
    assert.equal(s0.checks, false, "three reads no shader or program info log (renderer.debug.checkShaderErrors)");
    assert.equal(s0.napping, false, "no nap timer for a stage at rest");
    // Past more than one nap's time: not one frame asked for, none drawn.
    await sleep(PAST_A_NAP_MS);
    const s1 = await app.run(`__pillStage.stats()`);
    assert.deepEqual([s1.asked, s1.frames, s1.running, s1.napping], [s0.asked, s0.frames, false, false], "a pal at rest costs nothing: 0 rAF, 0 frames, 0 timers");

    // A turn starts (its halo glows): it naps, a breath and a blink now and then.
    await setProps(app, "pp-i", { glow: true });
    await until3d(app, `__pillStage.stats().napping`, AT_MOST);
    await until3d(app, `!__pillStage.stats().running`, AT_MOST);
    const f = (await app.run(`__pillStage.stats()`)).frames;
    await until3d(app, `__pillStage.stats().frames > ${f}`, AT_MOST);
    // The turn ends: no more naps.
    await setProps(app, "pp-i", { glow: false });
    await until3d(app, `!__pillStage.stats().napping`, AT_MOST);
    await until3d(app, `!__pillStage.stats().running`, AT_MOST);
    const s2 = await app.run(`__pillStage.stats()`);
    await sleep(PAST_A_NAP_MS);
    const s3 = await app.run(`__pillStage.stats()`);
    assert.deepEqual([s3.asked, s3.frames], [s2.asked, s2.frames], "after the turn, at rest again: no frames");

    // A clip (a state change) still plays at once, from rest.
    await setProps(app, "pp-i", { clip: "thinking" });
    await until3d(app, `${P(a)}?.clip === 'thinking'`, AT_MOST);
    await until3d(app, `__pillStage.stats().frames > ${s3.frames + 3}`, AT_MOST);
    assert.deepEqual(troubles(app), []);
  } finally {
    await app.close();
  }
});

// The cost probe's timing, stood in for the measured one (engine.js reads `__pillPalProbe` under `__PILL_TEST__`):
// `__probeMs` when set, else what was measured. A runner's own SwiftShader speed (it scales with its cores) never
// decides these tests; the real measurement is still taken and checked to be a finite time.
const PROBE = `window.__pillPalProbe = (raw) => (typeof window.__probeMs === 'number' ? window.__probeMs : raw);`;
const STAGE_PROPS = { role: "workhorse", handle: "workhorse-k3", hue: 4, harness: "codex", size: 120, interactive: true };
// Every hold on the WebGL context let go (the live stages' linger, the still pictures' retire): the next stage or
// picture makes a new context, and the probe measures again on it.
const NO_CONTEXT = `__pillStage.stats().core === 0 && (!window.__pillPal || __pillPal.stats().live === 0)`;

async function spoofed(app, probeMs) {
  await app.listen();
  await app.send("Page.addScriptToEvaluateOnNewDocument", { source: `${COUNT}\n${SPOOF}\n${PROBE}\nwindow.__probeMs = ${probeMs};` });
  await reopen(app);
  await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
  // The page sees only the made-up name.
  const named = await app.run(`(() => { const gl = document.createElement('canvas').getContext('webgl2'); const n = gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL); gl.getExtension('WEBGL_lose_context').loseContext(); return n; })()`);
  assert.match(named, /UHD Graphics 620/);
}

/** A stage that keeps its still picture (read as software): no live stage, no frame loop. */
async function stillOnly(app, id, x) {
  await mount(app, id, STAGE_PROPS, x, 200);
  await app.until(`document.querySelector('#${id} .ab-av')?.dataset.pal === '3d'`, 30_000);
  assert.equal(await app.run(`!!document.querySelector('#${id} .pps, #${id} canvas.pps-cv')`), false, `${id}: no live stage`);
  const s = await app.run(`__pillStage.stats()`);
  // The cost probe's verdict, not `soft`: a provisional one holds `soft` only while its context lingers (live.js
  // `LINGER_MS`, 3 s), and a busy machine may take longer than that to draw the still picture waited for above.
  assert.deepEqual([s.cost.slow, s.stages, s.running], [true, 0, false], `${id}: read as software, no stage, no frame loop: ${JSON.stringify(s)}`);
  return s;
}

test("SwiftShader behind a made-up GPU name is read as software by its cost; one slow reading is provisional: a fast one on the next context brings the live stages back", async (t) => {
  const app = await openApp({ webgl: true, signal: t.signal });
  try {
    await spoofed(app, 25);
    const s0 = await stillOnly(app, "pp-x", 200);
    // A busy GPU that frees up at once (before any later context could confirm the slow reading).
    await app.run(`(window.__probeMs = 0.5, true)`);
    assert.deepEqual([s0.cost.slow, s0.cost.confirmed], [true, false], `slow, not yet confirmed: ${JSON.stringify(s0.cost)}`);
    assert.deepEqual(s0.cost.ms, [25, 25], "two slow passes in a row");
    assert.ok(s0.cost.raw.length === 2 && s0.cost.raw.every((ms) => Number.isFinite(ms) && ms >= 0), `the real probe measured: ${JSON.stringify(s0.cost.raw)}`);
    // Once every hold on the context is let go, the next context measures again: fast, and the stages go live.
    await app.until(NO_CONTEXT, 30_000);
    await mount(app, "pp-y", STAGE_PROPS, 400, 200);
    await until3d(app, `document.querySelector('#pp-y .pps')?.dataset.pal === 'live'`, AT_MOST);
    const s1 = await app.run(`__pillStage.stats()`);
    assert.deepEqual([s1.cost.slow, s1.cost.confirmed, s1.stages, s1.soft], [false, false, 1, false], `live again: ${JSON.stringify(s1)}`);
    assert.ok(s1.cost.probes > s0.cost.probes, "measured again on the new context");
    assert.deepEqual(troubles(app), []);
  } finally {
    await app.close();
  }
});

test("a slow reading confirmed on a later context holds: still pictures, and no probe for each new context", async (t) => {
  const app = await openApp({ webgl: true, signal: t.signal });
  try {
    await spoofed(app, 25);
    await stillOnly(app, "pp-c1", 200);
    // At least COST_CONFIRM_MS (5 s) after the first reading, on a new context: slow again, now confirmed.
    await sleep(5200);
    await app.until(NO_CONTEXT, 30_000);
    const s1 = await stillOnly(app, "pp-c2", 400);
    assert.deepEqual([s1.cost.slow, s1.cost.confirmed], [true, true], `confirmed: ${JSON.stringify(s1.cost)}`);
    assert.ok(s1.cost.probes >= 2, JSON.stringify(s1.cost));
    // Confirmed: a later context takes the verdict without measuring again.
    await app.until(NO_CONTEXT, 30_000);
    const s2 = await stillOnly(app, "pp-c3", 600);
    assert.equal(s2.cost.probes, s1.cost.probes, "no further probe once confirmed");
    assert.equal(s2.opened, s1.opened, "no context opened for a stage once confirmed slow");
    assert.deepEqual(troubles(app), []);
  } finally {
    await app.close();
  }
});

test("the mics and Read aloud keep no clock while idle; the time labels' and the thread's files' timers stop while the page is hidden", async (t) => {
  const app = await openApp({ threads: 1, signal: t.signal });
  try {
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: INTERVALS });
    await reopen(app);
    const project = app.world.projects[0];
    const thread = app.world.threads[0];
    await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "thread", id: ${JSON.stringify(thread)} } })`);
    await app.until(`!!document.querySelector('.cmp .vb button[aria-pressed]') && document.querySelectorAll('.th .ag p').length > 0`, 30_000);
    await sleep(1500);
    const mics = await app.run(`document.querySelectorAll('.vb').length`);
    assert.ok(mics >= 1, "a mic on the page");
    assert.equal(await app.run(`__intervals(500)`), 0, `no 500ms clock for ${mics} idle mic(s) and Read aloud`);
    // Two 20 s ticks on an open thread, each once: the time labels' (ui.tsx `TICK_MS`) and the reread of the thread's
    // files (thread/DeliverableCard.tsx `REREAD_MS`). Neither runs while the page is hidden; both do when it shows again.
    assert.equal(await app.run(`__intervals(20000)`), 2, "the time labels' tick and the thread's files' reread, no other");
    const hide = (state) => `(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => ${JSON.stringify(state)} }); document.dispatchEvent(new Event('visibilitychange')); return true; })()`;
    await app.run(hide("hidden"));
    assert.equal(await app.run(`__intervals(20000)`), 0, "neither runs while the page is hidden");
    await app.run(hide("visible"));
    assert.equal(await app.run(`__intervals(20000)`), 2, "both again, once each, when it shows");
  } finally {
    await app.close();
  }
});
