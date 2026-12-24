// The agent card's Pill Pal on a phone and through its thread's live updates (a file of its own: each
// browser test takes a minute or more on a slow box, and a test file has three): at a phone's width
// the bot fits; a fresh thread row that changes nothing the bot is drawn from keeps the bot as it is;
// running plays thinking with a brighter halo, and the harness swaps the Crown Halo in place, never a
// blink back to the capsule; two still sides that come to the same device pixels are two pictures;
// and every still is the whole bot, a jaunty one centred like an upright one, nothing cut at its sides.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { load } from "./ts.mjs";
import { openApp } from "./browser.mjs";
import { LIVE, board, card, drawn, mouse, pose, reopen, sleep, troubles, until3d } from "./pillpal.mjs";

// The Pill Pals are drawn only on a hub without capsules (`craft/which.ts`): the demo's is told to leave those out.
process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: "-capsules" });

const { palTraits } = await load("board/pillPal/traits");

test("the agent card's Pill Pal at a phone's width", async (t) => {
  const app = await openApp({ width: 390, height: 844, webgl: true, signal: t.signal });
  try {
    await app.listen();
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: LIVE });
    await reopen(app);
    await board(app, app.world.projects[0]);
    await card(app, 0);
    const d = await drawn(app);
    assert.equal(d.w, 33);
    assert.ok(d.right <= 390, `inside the screen: ${d.right}`);
    const cardBox = await app.run(`(() => { const r = document.querySelector('.ab-card[data-open]').getBoundingClientRect(); return [r.left, r.right]; })()`);
    assert.ok(cardBox[0] >= 0 && cardBox[1] <= 390, JSON.stringify(cardBox));
    assert.deepEqual(troubles(app), []);
  } finally {
    await app.close();
  }
});

// The page's copy of a row, changed as a sync update changes it (a fresh object each time), for the
// watchers made after this is installed; the hub's own row is left alone.
const ROWS = `(() => {
  if (window.__patchRow) return true;
  const p = __pill.the();
  const over = new Map();
  const watching = new Set();
  const merged = (kind, key, r) => { const o = over.get(kind + '|' + key); return r && o ? { ...r, ...o } : r; };
  const row = p.row.bind(p), watch = p.watchRow.bind(p);
  p.row = (kind, key) => merged(kind, key, row(kind, key));
  p.watchRow = (kind, key, fn) => {
    const w = { kind, key, fn };
    watching.add(w);
    const stop = watch(kind, key, (r) => fn(merged(kind, key, r)));
    return () => { watching.delete(w); stop(); };
  };
  window.__patchRow = (kind, key, patch) => {
    over.set(kind + '|' + key, { ...(over.get(kind + '|' + key) || {}), ...patch });
    let told = 0;
    for (const w of watching) if (w.kind === kind && w.key === key) { w.fn(merged(kind, key, row(kind, key))); told++; }
    return told;
  };
  return true;
})()`;
// Every state the open card's stage passes through from now on (its data-pal, and whether a canvas is on).
const RECORD = `(() => {
  const st = document.querySelector('.ab-card[data-open] .pps');
  window.__palSeen = [];
  window.__palRec?.disconnect();
  const note = () => { const s = document.querySelector('.ab-card[data-open] .pps, .ab-card[data-open] .ab-av'); window.__palSeen.push((s?.dataset.pal ?? 'none') + ':' + !!s?.querySelector('canvas.pps-cv')); };
  window.__palRec = new MutationObserver(note);
  window.__palRec.observe(st.parentElement, { attributes: true, subtree: true, childList: true, attributeFilter: ['data-pal', 'class'] });
  return true;
})()`;
const CARD = ".ab-card[data-open] .pps";
const pal = `document.querySelector('${CARD}')?.dataset.pal`;

test("the agent card's Pill Pal through its thread's updates: a fresh row keeps the bot, running thinks, the harness swaps the halo in place", async (t) => {
  const app = await openApp({ webgl: true, signal: t.signal });
  try {
    await app.listen();
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: LIVE });
    await reopen(app);
    await board(app, app.world.projects[0]);
    await app.run(ROWS);
    await card(app, 0);
    await drawn(app);
    const thread = await app.run(`document.querySelector('.ab-card[data-open] .ab-ctop').dataset.thread`);
    assert.ok(thread, "the open card's thread");
    const T = JSON.stringify(thread);
    const first = await pose(app, CARD);
    assert.ok(first && first.frames > 0, JSON.stringify(first));

    // The row changes (title, counters) but nothing the bot is drawn from: the same bot, the same mark.
    await app.run(RECORD);
    for (let i = 0; i < 5; i++) {
      assert.ok((await app.run(`__patchRow('thread', ${T}, { title: 'Renamed ${i}', posts: ${i}, updated_rev: ${1000 + i} })`)) >= 1, "the card watches its thread");
      await sleep(120);
    }
    await app.until(`document.querySelector('.ab-card[data-open] .ab-ctl')?.textContent === 'Renamed 4'`);
    await sleep(600);
    assert.equal(await app.run(pal), "live");
    const kept = await pose(app, CARD);
    assert.equal(kept.icon, first.icon, "the same mark");
    // still the live stage: the cursor moving, it draws on
    await mouse(app, "mouseMoved", 700, 300);
    await until3d(app, `__pillStage.pose(document.querySelector('${CARD} canvas'))?.frames > ${kept.frames}`, 10_000);

    // Running: the thinking clip holds, with the brighter halo; then back to idle.
    await app.run(RECORD);
    await app.run(`__patchRow('thread', ${T}, { state: 'running', turn: 'trn_test', last_turn: null })`);
    await until3d(app, `document.querySelector('${CARD}')?.dataset.clip === 'thinking' && __pillStage.pose(document.querySelector('${CARD} canvas'))?.steady === 'thinking'`, 20_000);
    await sleep(400);
    assert.equal((await pose(app, CARD)).clip, "thinking");
    // Its turn failed: the error clip plays once.
    await app.run(`__patchRow('thread', ${T}, { state: 'warm', turn: null, last_turn: { turn: 'trn_test', how: 'failed', at: Date.now() } })`);
    await until3d(app, `__pillStage.pose(document.querySelector('${CARD} canvas'))?.clip === 'error'`, 20_000);
    await until3d(app, `__pillStage.pose(document.querySelector('${CARD} canvas'))?.clip === 'idle'`, 20_000);
    // Another harness: its mark swaps in place, on the same stage.
    const before = await pose(app, CARD);
    await app.run(`__patchRow('thread', ${T}, { harness: ${JSON.stringify(before.harness === "codex" ? "Claude Code" : "Codex")} })`);
    await until3d(app, `(() => { const p = __pillStage.pose(document.querySelector('${CARD} canvas')); return !!p && p.icon !== ${JSON.stringify(before.icon)}; })()`, 20_000);
    const swapped = await pose(app, CARD);
    assert.equal(swapped.harness, before.harness === "codex" ? "claude" : "codex");
    assert.ok(swapped.frames >= before.frames, "the same stage, not a new one");
    await sleep(300);
    const seen = await app.run(`window.__palSeen`);
    assert.deepEqual(seen.filter((x) => x !== "live:true"), [], `never back to the capsule or loading: ${seen.join()}`);

    await app.run(`__pillStage.still()`);
    // The cut follows the CSS height: two heights in the same cut that come to the same device pixels are one
    // picture; the same device pixels in two cuts (the small cut under 56px) are two.
    const keys = await app.run(`(() => {
      const k = (size, dpr) => __pillPal.snapKey({ role: 'workhorse', handle: 'workhorse-k3', hue: 4, size, dpr, theme: 'dark' });
      return { same: [k(40, 2.4), k(48, 2)], two: [k(96, 1), k(48, 2)], capsule: __pillPal.cutForHeight(24).capsule, halo: __pillPal.cutForHeight(104).win };
    })()`);
    for (const [a, b] of [keys.same, keys.two]) assert.deepEqual(a.split("|").slice(3, 5), b.split("|").slice(3, 5), "the same device pixels");
    assert.equal(keys.same[0], keys.same[1]);
    assert.notEqual(keys.two[0], keys.two[1]);
    assert.equal(keys.capsule, true, "under 28px, the capsule");
    assert.equal(keys.halo, "B");

    // A jaunty bot leans, and its whole figure is still centred (as an upright one's is), nothing cut at a side.
    const shapeOf = (h) => palTraits({ role: "workhorse", handle: h, hue: 4, harness: "codex" }).combo.shape;
    const pickN = (want, n) => {
      const out = [];
      for (let i = 0; out.length < n && i < 4000; i++) if (shapeOf(`workhorse-${i.toString(36)}g`) === want) out.push(`workhorse-${i.toString(36)}g`);
      return out;
    };
    const handles = { jaunty: pickN("jaunty", 4), classic: pickN("classic", 2) };
    assert.equal(handles.jaunty.length, 4);
    const measured = await app.run(`(async () => {
      const out = {};
      for (const [shape, hs] of Object.entries(${JSON.stringify(handles)})) for (const h of hs) for (const size of [40, 96]) {
        const got = __pillPal.acquire({ role: 'workhorse', handle: h, hue: 4, harness: 'codex', size, dpr: 2, theme: 'dark' });
        const u = await got.url;
        const img = new Image(); img.src = u; await img.decode();
        const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
        const g = c.getContext('2d'); g.drawImage(img, 0, 0);
        const px = g.getImageData(0, 0, c.width, c.height).data;
        // The whole figure, feet to hat: where its ink starts and ends across, and whether the top row holds any.
        let lo = c.width, hi = -1, top = 0;
        for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (px[(y * c.width + x) * 4 + 3] > 24) { lo = Math.min(lo, x); hi = Math.max(hi, x); if (y === 0) top++; }
        out[shape + ':' + h + ':' + size] = { dx: hi < 0 ? 1 : ((lo + hi + 1) / 2) / c.width - 0.5, lo, hi, w: c.width, top, png: c.toDataURL('image/png') };
        __pillPal.release(got.key);
      }
      return out;
    })()`);
    const dir = process.env.PILL_PAL_SHOTS;
    if (dir) mkdirSync(dir, { recursive: true });
    for (const [k, v] of Object.entries(measured)) {
      if (dir) writeFileSync(resolve(dir, `${k.replaceAll(":", "-")}.png`), Buffer.from(v.png.split(",")[1], "base64"));
      console.log(`pill pal centring ${k}: ${v.dx.toFixed(3)}`);
      assert.ok(Math.abs(v.dx) < 0.08, `${k} sits ${v.dx.toFixed(3)} off the figure's centre`);
      assert.ok(v.lo > 0 && v.hi < v.w - 1 && v.top === 0, `${k} is cut at an edge: ${JSON.stringify({ lo: v.lo, hi: v.hi, w: v.w, top: v.top })}`);
    }
    assert.deepEqual(troubles(app), []);
  } finally {
    await app.close();
  }
});
