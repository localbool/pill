// The live Pill Pal stage (board/pillPal/Stage.tsx, live.js), drawn by software WebGL: a real 3D bot
// on a 2D canvas (pixels, not a blank square); the cursor turns its head and eyes; a drag spins it
// round; a new harness swaps its Crown Halo on the same stage; a spawn plays once, a loop holds, a
// one-shot goes back to idle; at rest it asks for no frame, and running a turn it naps; off screen and in a hidden tab it is not drawn; every stage and the
// stills share one WebGL context; with reduced motion it stands still; and not one console error or
// warning on the way (but software WebGL's own "GPU stall due to ReadPixels" note).

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { COUNT, INK, LIVE, RENDERER, SOFTWARE_GL, ink, mount, mouse, pose, reopen, setProps, sleep, troubles, until3d } from "./pillpal.mjs";

// The Pill Pals are drawn only on a hub without capsules (`craft/which.ts`): the demo's is told to leave those out.
process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: "-capsules" });

const P = (sel) => `__pillStage.pose(document.querySelector(${JSON.stringify(sel + " canvas.pps-cv")}))`;
// The most any wait is given: a safety net, never a measure. Software WebGL on a loaded box draws a few frames a
// second, and a clip moves on by at most 50ms a frame, so a wait ends on the state it waits for, not on a clock.
const AT_MOST = 60_000;
// The stage at rest: two of the page's own frames past (an observer's first word comes with one), and no frame
// of its own asked for.
const AT_REST = `new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => done(!__pillStage.stats().running)))))`;

test("the live stage: 3D pixels, the cursor tracked, drag orbits, the halo swaps, clips play, off screen pauses", async (t) => {
  const app = await openApp({ webgl: true, signal: t.signal });
  try {
    await app.listen();
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: COUNT + "\n" + LIVE });
    await reopen(app);
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);

    // A spawn on mount, then idle; real pixels on the canvas.
    const a = await mount(app, "pp-a", { role: "workhorse", handle: "workhorse-k3", hue: 4, harness: "claude-code", size: 160, clip: "spawn", interactive: true, label: "Workhorse" }, 200, 200);
    await until3d(app, `${P(a)}?.clip === 'spawn'`, AT_MOST);
    const first = await until3d(app, `(() => { const r = ${P(a)}; return r && r.frames > 2 && r; })()`, AT_MOST);
    assert.equal(first.px, 320, "drawn at the screen's 2x");
    await until3d(app, `${P(a)}?.clip === 'idle'`, AT_MOST);
    const px = await ink(app, a);
    assert.ok(px && px.cover > 0.08 && px.cover < 0.9, `a bot, not a blank or a filled square: ${JSON.stringify(px)}`);
    assert.equal(px.w, 86, "a portrait stage: Window B's 108:202 at 160px tall");
    assert.equal(px.label, "Workhorse");
    assert.equal(await app.run(`document.querySelector(${JSON.stringify(a)}).getAttribute('role')`), "img");
    // Nothing moving, it settles and the frame loop stops: no frame every 33ms for a bot standing still.
    await until3d(app, `!__pillStage.stats().running`, AT_MOST);
    // Running a turn (its halo glows), it breathes and blinks on its own: a short nap every few seconds changes
    // the picture. At rest it takes no naps at all (pillpal-idle.test.mjs).
    await setProps(app, "pp-a", { glow: true });
    await until3d(app, `!__pillStage.stats().running`, AT_MOST);
    const rest = await ink(app, a);
    const INK_A = INK.replace("SEL", JSON.stringify(a));
    await until3d(app, `(() => { const r = ${INK_A}; return !!r && r.sum !== ${rest.sum}; })()`, AT_MOST);
    await setProps(app, "pp-a", { glow: false });

    // The cursor: far left, the head and eyes turn left; far right, they turn right.
    await mouse(app, "mouseMoved", 10, 270);
    await until3d(app, `(() => { const p = ${P(a)}; return p && p.yaw < -0.15 && p.lookX < -0.2; })()`, AT_MOST);
    const left = await pose(app, a);
    await mouse(app, "mouseMoved", 1400, 270);
    await until3d(app, `(() => { const p = ${P(a)}; return p && p.yaw > 0.15 && p.lookX > 0.2; })()`, AT_MOST);
    const right = await pose(app, a);
    assert.ok(right.yaw - left.yaw > 0.3, JSON.stringify([left, right]));
    // Above: it looks up (tips back).
    await mouse(app, "mouseMoved", 280, 0);
    await until3d(app, `(() => { const p = ${P(a)}; return p && p.lookY > 0.2; })()`, AT_MOST);

    // A drag spins it round, and it stays where it was left.
    const o0 = (await pose(app, a)).orbit;
    const [cx, cy] = await app.run(`(() => { const r = document.querySelector(${JSON.stringify(a + " canvas")}).getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; })()`);
    await app.run(`(() => { const c = document.querySelector(${JSON.stringify(a + " canvas")}); window.__downs = []; window.__movedTo = null; for (const t of ['pointerdown', 'pointermove', 'pointerup']) c.addEventListener(t, (e) => { window.__downs.push(t + ':' + e.button + ':' + e.buttons); if (t === 'pointermove') window.__movedTo = e.clientX; }); const h = document.elementFromPoint(${cx}, ${cy}); window.__hit = h ? h.tagName + '.' + (h.className?.baseVal ?? h.className) : null; return true; })()`);
    await mouse(app, "mouseMoved", cx, cy);
    await mouse(app, "mousePressed", cx, cy);
    for (let i = 1; i <= 8; i++) await mouse(app, "mouseMoved", cx + i * 30, cy, { buttons: 1 });
    // Held still, then let go: the stage has the drag's last move before the hold starts (a move can wait for the
    // page's next frame), so the let-go comes well after it and reads as no flick.
    await app.until(`window.__movedTo === ${cx + 240}`, AT_MOST);
    await sleep(200);
    await mouse(app, "mouseReleased", cx + 240, cy);
    await app.until(`window.__downs.some((d) => d.startsWith('pointerup'))`, AT_MOST);
    const o1 = (await pose(app, a)).orbit;
    assert.ok(Math.abs(o1 - o0) > 2.5, `a 240px drag turns it most of the way round: ${o0} to ${o1} ${await app.run(`JSON.stringify([window.__hit, (window.__downs || []).slice(0, 12)])`)}`);
    await until3d(app, AT_REST, AT_MOST);
    assert.ok(Math.abs((await pose(app, a)).orbit - o1) < 0.05, "and it stops");

    // A new harness swaps the Crown Halo on the same stage (no new bot, no capsule); none takes it off.
    const h0 = await pose(app, a);
    assert.equal(h0.harness, "claude");
    await setProps(app, "pp-a", { harness: "codex" });
    await until3d(app, `(() => { const p = ${P(a)}; return p && p.harness === 'codex' && p.icon !== ${JSON.stringify(h0.icon)}; })()`, AT_MOST);
    assert.equal(await app.run(`document.querySelector(${JSON.stringify(a)}).dataset.pal`), "live");
    await setProps(app, "pp-a", { harness: "antigravity" });
    await until3d(app, `${P(a)}?.harness === 'gemini'`, AT_MOST);
    await setProps(app, "pp-a", { harness: null });
    await until3d(app, `(() => { const p = ${P(a)}; return !!p && p.harness === null; })()`, AT_MOST);
    await setProps(app, "pp-a", { harness: "opencode" });
    await until3d(app, `${P(a)}?.harness === 'opencode'`, AT_MOST);
    const h1 = await pose(app, a);
    await setProps(app, "pp-a", { harness: "pi" });
    await until3d(app, `(() => { const p = ${P(a)}; return p && p.harness === 'pi' && p.icon !== ${JSON.stringify(h1.icon)}; })()`, AT_MOST);

    // Clips: a loop holds while set, a one-shot plays once and goes back to idle.
    await setProps(app, "pp-a", { clip: "thinking" });
    await until3d(app, `${P(a)}?.clip === 'thinking'`, AT_MOST);
    await sleep(3200);
    assert.equal((await pose(app, a)).steady, "thinking");
    assert.equal(await app.run(`document.querySelector(${JSON.stringify(a)}).dataset.clip`), "thinking");
    await setProps(app, "pp-a", { clip: "approval" });
    await until3d(app, `${P(a)}?.clip === 'approval'`, AT_MOST);
    await setProps(app, "pp-a", { clip: "merged" });
    await until3d(app, `${P(a)}?.clip === 'merged'`, AT_MOST);
    await until3d(app, `${P(a)}?.clip === 'idle'`, AT_MOST);
    for (const c of ["tool", "post", "error"]) {
      await setProps(app, "pp-a", { clip: c });
      await until3d(app, `${P(a)}?.clip === ${JSON.stringify(c)}`, AT_MOST);
    }
    await setProps(app, "pp-a", { clip: "idle" });
    await until3d(app, `${P(a)}?.clip === 'idle'`, AT_MOST);

    // A second stage, and the stills: one WebGL context for all of them.
    const b = await mount(app, "pp-b", { role: "tester", harness: "muse", size: 48 }, 520, 200);
    await until3d(app, `${P(b)}?.frames > 1`, AT_MOST);
    assert.ok((await ink(app, b)).cover > 0.1);
    await app.run(`__pillStage.still()`);
    const still = await app.run(`(async () => { const got = __pillPal.acquire({ role: 'x', handle: 'x-1', hue: 2, harness: 'codex', size: 32, dpr: 2, theme: 'dark' }); const u = await got.url; __pillPal.release(got.key); return !!u; })()`);
    assert.equal(still, true);
    assert.equal(await app.run(`__gl.peak`), 1);
    assert.ok((await app.run(`__pillStage.stats().stages`)) >= 2);

    // Every stage is the whole bot: a small one (under 56px) in the small cut, Window A and no halo; from 96px
    // Window B with the Crown Halo. Never a head crop, never a tile.
    const pb = await pose(app, b);
    assert.deepEqual([pb.win, pb.small, pb.halo, pb.w, pb.h], ["A", true, false, 66, 96], "a 48px stage is the small cut, feet to hat");
    const f = await mount(app, "pp-f", { role: "tester", harness: "codex", size: 104, calm: true, facing: "right" }, 600, 200);
    await until3d(app, `${P(f)}?.frames > 1`, AT_MOST);
    const pf = await pose(app, f);
    assert.deepEqual([pf.win, pf.small, pf.halo, pf.w, pf.h], ["B", false, true, 111, 208], "a 104px stage is the whole bot under its halo");
    assert.ok(pf.baseYaw > 0, "turned to the right");
    assert.ok((await ink(app, f)).cover > 0.05, "the whole bot is drawn");
    assert.deepEqual(
      await app.run(`(() => { const s = getComputedStyle(document.querySelector(${JSON.stringify(f)})); return [s.backgroundColor, s.overflow, s.borderRadius]; })()`),
      ["rgba(0, 0, 0, 0)", "visible", "0px"],
      "no tile, nothing cropped",
    );
    await app.run(`window.__stages['pp-f'].stop(), true`);

    // Off screen: not drawn. Back on screen: drawn again.
    await app.run(`document.getElementById('pp-b').style.top = '-4000px', true`);
    await until3d(app, `${P(b)}?.visible === false`, AT_MOST);
    const fb = (await pose(app, b)).frames;
    await sleep(600);
    assert.equal((await pose(app, b)).frames, fb, "off screen, no frames");
    assert.ok((await pose(app, a)).frames > first.frames, "the one on screen still is");
    await app.run(`document.getElementById('pp-b').style.top = '200px', true`);
    await until3d(app, `${P(b)}?.frames > ${fb}`, AT_MOST);

    // A hidden tab: nothing is drawn; shown again, it carries on.
    await app.run(`(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
    await sleep(200);
    const fh = await app.run(`__pillStage.stats().frames`);
    await sleep(600);
    assert.equal(await app.run(`__pillStage.stats().frames`), fh, "hidden, no frames");
    await app.run(`(() => { delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); return true; })()`);
    await until3d(app, `__pillStage.stats().frames > ${fh}`, AT_MOST);

    // Gone: its bot is freed; the last stage gone gives its hold on the context back.
    const n = await app.run(`__pillStage.stats().stages`);
    await app.run(`window.__stages['pp-b'].stop(), window.__stages['pp-a'].stop(), true`);
    await app.until(`(() => { const s = __pillStage.stats(); return s.stages === ${n - 2} && (s.stages > 0 || s.core === 0); })()`, AT_MOST);
    assert.ok(!(await app.run(`document.body.innerText.includes('\\u00b7')`)), "no middle dot");
    assert.deepEqual(troubles(app), []);
  } finally {
    await app.close();
  }
});

test("the live stage with reduced motion: a still pose, no breathing, no tracking, drawn once", async (t) => {
  const app = await openApp({ webgl: true, signal: t.signal });
  try {
    await app.listen();
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: LIVE });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await reopen(app);
    const a = await mount(app, "pp-r", { role: "workhorse", handle: "workhorse-k3", hue: 4, harness: "codex", size: 120, clip: "spawn", interactive: true }, 200, 200);
    await until3d(app, `${P(a)}?.frames >= 1`, AT_MOST);
    await until3d(app, AT_REST, AT_MOST);
    const p0 = await pose(app, a);
    assert.equal(p0.reduced, true);
    assert.equal(p0.clip, "idle", "no spawn: it is simply there");
    const px = await ink(app, a);
    assert.ok(px.cover > 0.08, String(px.cover));
    await mouse(app, "mouseMoved", 10, 250);
    await sleep(900);
    await mouse(app, "mouseMoved", 1400, 250);
    await sleep(900);
    const p1 = await pose(app, a);
    assert.equal(p1.frames, p0.frames, "not drawn again: nothing moved");
    assert.equal(p1.yaw, p0.yaw);
    assert.equal(p1.lookX, 0);
    assert.equal((await ink(app, a)).sum, px.sum, "the same pixels");
    await app.run(`window.__stages['pp-r'].set({ clip: 'thinking' }), true`);
    await sleep(600);
    assert.equal((await pose(app, a)).clip, "idle", "clips do not play");
    // A change it must show still draws: a new harness.
    await app.run(`window.__stages['pp-r'].set({ harness: 'muse' }), true`);
    await until3d(app, `${P(a)}?.harness === 'muse'`, AT_MOST);
    // The new mark is drawn on the stage's next frame.
    await until3d(app, `(() => { const r = ${INK.replace("SEL", JSON.stringify(a))}; return !!r && r.sum !== ${px.sum}; })()`, AT_MOST);
    // Motion back on: it breathes again.
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    await until3d(app, `${P(a)}?.reduced === false`, AT_MOST);
    const f = (await pose(app, a)).frames;
    // The thinking clip asked for while it stood still plays now: frame after frame, however few a second.
    await until3d(app, `${P(a)}?.clip === 'thinking'`, AT_MOST);
    await until3d(app, `${P(a)}?.frames > ${f + 5}`, AT_MOST);
    assert.deepEqual(troubles(app), []);
  } finally {
    await app.close();
  }
});

test("the live stage without WebGL keeps the still capsule, in the same box, saying nothing", async (t) => {
  const app = await openApp({ webgl: true, signal: t.signal });
  try {
    await app.listen();
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: COUNT + "\nwindow.__noGL = true;" });
    await reopen(app);
    await mount(app, "pp-n", { role: "workhorse", handle: "workhorse-k3", hue: 4, harness: "codex", size: 96, interactive: true, label: "Workhorse" }, 200, 200);
    await app.until(`!!document.querySelector('#pp-n .ab-av[data-pal=capsule]')`, AT_MOST);
    await sleep(500);
    const cap = await app.run(`(() => { const av = document.querySelector('#pp-n .ab-av'); const r = av.getBoundingClientRect(); return { cv: !!document.querySelector('#pp-n canvas'), svg: !!av.querySelector('svg.ab-cap'), w: r.width, h: r.height, label: av.getAttribute('aria-label') }; })()`);
    assert.deepEqual(cap, { cv: false, svg: true, w: 51, h: 96, label: "Workhorse" });
    assert.equal(await app.run(`__gl.made`), 0);
    assert.deepEqual(troubles(app), []);
  } finally {
    await app.close();
  }
});

test("on software WebGL a stage keeps its still picture: no live stage, no frame loop", async (t) => {
  const app = await openApp({ webgl: true, signal: t.signal });
  try {
    // The browser must say it draws in software: one that masks its renderer leaves the page no way to know.
    const renderer = await app.run(RENDERER);
    const use = `run with a browser that names its own renderer, such as Chrome for Testing (from pill/client/app: CHROME="$(sh ../sync/bench/chrome.sh)")`;
    assert.notEqual(renderer, null, `the browser gave the page no WebGL2 context at all (software WebGL off: --enable-unsafe-swiftshader not honoured?); ${use}`);
    assert.match(renderer, SOFTWARE_GL, `the browser does not name a software renderer (${renderer}): it masks its WebGL renderer or has a GPU; ${use}`);
    await app.listen();
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: COUNT });
    await reopen(app);
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await mount(app, "pp-s", { role: "workhorse", handle: "workhorse-k3", hue: 4, harness: "codex", size: 120, clip: "spawn", interactive: true }, 200, 200);
    // The still picture, drawn: never a live stage's canvas.
    await app.until(`document.querySelector('#pp-s .ab-av')?.dataset.pal === '3d'`, 30_000);
    assert.equal(await app.run(`!!document.querySelector('#pp-s .pps, #pp-s canvas.pps-cv')`), false, "no live stage");
    const s0 = await app.run(`__pillStage.stats()`);
    assert.equal(s0.soft, true, "SwiftShader is read as software");
    assert.deepEqual([s0.stages, s0.running], [0, false], "no stage and no frame loop");
    // The cursor moving and a state change start nothing.
    for (const x of [10, 700, 1400]) await mouse(app, "mouseMoved", x, 250);
    await setProps(app, "pp-s", { clip: "thinking" });
    await sleep(900);
    const s1 = await app.run(`__pillStage.stats()`);
    assert.deepEqual([s1.stages, s1.running, s1.frames], [0, false, s0.frames], "still nothing drawn live");
    assert.equal(await app.run(`document.querySelector('#pp-s .ab-av')?.dataset.pal`), "3d");
    // Once the software renderer is known, a later stage opens no context to find it again: past the time the
    // context lingers, another mount asks the engine for nothing and keeps its still picture.
    await sleep(3500);
    await mount(app, "pp-s2", { role: "tester", handle: "tester-k1", hue: 2, harness: "claude-code", size: 48 }, 400, 200);
    await app.until(`document.querySelector('#pp-s2 .ab-av')?.dataset.pal === '3d'`, 30_000);
    const s2 = await app.run(`__pillStage.stats()`);
    assert.equal(s2.opened, s0.opened, "no context opened per mount on a software renderer");
    assert.equal(s2.stages, 0);
    assert.deepEqual(troubles(app), []);
  } finally {
    await app.close();
  }
});
