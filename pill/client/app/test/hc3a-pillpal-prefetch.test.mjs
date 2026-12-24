// A pal shown as its still picture (software WebGL: no live stage) has its picture with the other glow drawn ahead,
// after every picture asked for, while the renderer is still up (snap.ts `prefetch`). Its turn starting, once the
// renderer was given back, then shows the glowing picture from the cache: no renderer made again, nothing drawn on
// the turn's way in. The renderer is still given back when the page is quiet.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { COUNT, mount, reopen, setProps, sleep, troubles } from "./pillpal.mjs";

// The Pill Pals are drawn only on a hub without capsules (`craft/which.ts`): the demo's is told to leave those out.
process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: "-capsules" });

const PROPS = { role: "workhorse", handle: "workhorse-k3", hue: 4, harness: "claude-code", size: 120, interactive: true, glow: false };
const NO_CONTEXT = `__pillStage.stats().core === 0 && (!window.__pillPal || __pillPal.stats().live === 0)`;

test("a still pal's glowing picture is drawn ahead: its turn starting makes no renderer and draws nothing", async (t) => {
  const app = await openApp({ webgl: true, signal: t.signal });
  try {
    await app.listen();
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: COUNT });
    await reopen(app);
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await mount(app, "pp-g", PROPS, 200, 200);
    await app.until(`document.querySelector('#pp-g .ab-av')?.dataset.pal === '3d'`, 60_000);
    const s = await app.run(`__pillStage.stats()`);
    assert.equal(s.stages, 0, `software WebGL: the still picture, no live stage: ${JSON.stringify(s)}`);

    // Its glowing twin is drawn ahead, then nothing waits, and the renderer is given back once the page is quiet.
    // The twin leaves the queue as its draw starts: waited for until it is drawn.
    await app.until(`__pillPal.stats().queued === 0 && __pillPal.stats().rendered >= 2`, 30_000);
    const ahead = await app.run(`(() => { const k = __pillPal.snapKey({ ...${JSON.stringify(PROPS)}, live: true, dpr: devicePixelRatio || 1, theme: 'dark' }); return { k, stats: __pillPal.stats() }; })()`);
    assert.ok(ahead.stats.rendered >= 2, `the picture and its glowing twin drawn: ${JSON.stringify(ahead.stats)}`);
    await app.until(NO_CONTEXT, 30_000);
    const before = await app.run(`__pillPal.stats()`);

    // The turn starts: the glowing picture comes from the cache.
    const was = await app.run(`document.querySelector('#pp-g .ab-av img')?.getAttribute('src') ?? null`);
    await setProps(app, "pp-g", { glow: true });
    await app.until(`(() => { const u = document.querySelector('#pp-g .ab-av img.on')?.getAttribute('src'); return !!u && u !== ${JSON.stringify(was)}; })()`, 10_000);
    await sleep(500);
    const after = await app.run(`__pillPal.stats()`);
    assert.equal(after.engines, before.engines, `no renderer made for the turn's start: ${JSON.stringify({ before, after })}`);
    assert.equal(after.rendered, before.rendered, `nothing drawn on the turn's way in: ${JSON.stringify({ before, after })}`);
    assert.equal(after.live, 0, "no context held for it");

    // And back: the picture without the glow was kept, drawn again from the cache.
    await setProps(app, "pp-g", { glow: false });
    await app.until(`document.querySelector('#pp-g .ab-av img.on')?.getAttribute('src') === ${JSON.stringify(was)}`, 10_000);
    assert.equal((await app.run(`__pillPal.stats()`)).rendered, before.rendered);
    assert.deepEqual(troubles(app), []);
  } finally {
    await app.close();
  }
});

test("a still pal whose glow is bound to nothing (a composer's, a sub-agent's) is drawn once: no twin drawn ahead", async (t) => {
  const app = await openApp({ webgl: true, signal: t.signal });
  try {
    await app.listen();
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: COUNT });
    await reopen(app);
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    const { glow, ...unbound } = PROPS;
    await mount(app, "pp-u", unbound, 200, 200);
    await app.until(`document.querySelector('#pp-u .ab-av')?.dataset.pal === '3d'`, 60_000);
    // Past the still moment a twin would wait for, and the idle tick after it.
    await sleep(1800);
    const s = await app.run(`__pillPal.stats()`);
    assert.deepEqual([s.rendered, s.queued, s.cached], [1, 0, 1], `one picture, nothing drawn ahead: ${JSON.stringify(s)}`);
    assert.deepEqual(troubles(app), []);
  } finally {
    await app.close();
  }
});
