// A reply read flat and whole (md/Words.tsx, design/thread-reading.css), in the real app in a headless Chrome: words
// mounted as a thread's reply are, at 1440 with a mouse and 390 with a finger, Dark and Light:
//
//   - a table drawn with no box (no border, no radius, no fill), its columns of figures set to the end, digit under
//     digit, heading and all; its first column and a column of words left to the start;
//   - a long code block cut at its height with "Show all N lines" under it, a 36px (44px to a finger) target; Show all
//     draws every line with no scroller of its own, Show less cuts it again, and a repaint keeps it open;
//   - a block a few lines past its height drawn whole, nothing to press; a short one left be.
//
// The pure parts are test/thread-reading-units.test.mjs.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);

const TABLE = "| Item | Cost | Share | Where |\n|---|---|---|---|\n| Hosting | $45.00 | -3% | 10.20.4.7 |\n| Domains | $9.50 | 12% | 83.110.12.9 |\n| Mail | $120.00 | 1.2% | 10.20.4.8 |\n";
const fence = (n) => "```ts\n" + Array.from({ length: n }, (_, i) => `const line${i} = ${i};`).join("\n") + "\n```\n";

let app;
// The app outlives `before`, whose own `t.signal` node:test never aborts, not even as the hook times out: the launch takes
// this one, aborted by `after`, which runs even then (browser-launch-cleanup.test.mjs).
const stop = new AbortController();
before(async () => {
  app = await openApp({ width: 1440, height: 900, signal: stop.signal });
});
after(async () => {
  await app?.close();
  stop.abort();
});

async function setMode(mode) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
  await app.until(`typeof __pillWords !== 'undefined' && !!document.querySelector('.bd .pd') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
}
async function setSize(width, height) {
  const phone = width <= 600;
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: phone });
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: phone });
  await app.send("Emulation.setEmulatedMedia", {
    features: phone
      ? [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }]
      : [{ name: "hover", value: "hover" }, { name: "any-hover", value: "hover" }, { name: "pointer", value: "fine" }, { name: "any-pointer", value: "fine" }],
  });
  await app.until(`innerWidth === ${width} && document.querySelector('.pd')?.classList.contains('phn') === ${phone}`);
}

/**
 * Words mounted as a thread's reply (in its turns, `.th .msgs`), inside the app's frame (under `.bd`, as every reply is).
 * The `.th` is inside the host, never the frame's own child: a phone's Home hides the frame's `.th` (app.css,
 * `.phn.side>:is(.main,.th)`). `reply: false`: words in the thread's pane outside its turns (a page beside it).
 */
const mount = (text, { reply = true } = {}) =>
  app.run(`(() => {
    for (const h of document.querySelectorAll('.tr-host')) h.remove();
    const host = document.createElement('div');
    host.className = 'tr-host';
    host.style.cssText = 'position:fixed;inset:0;overflow:auto;z-index:50;padding:16px;background:var(--u-ground)';
    const th = document.createElement('div');
    th.className = 'th';
    const col = document.createElement('div');
    col.style.cssText = 'max-width:720px;margin:0 auto;display:grid;grid-template-columns:minmax(0,1fr)';
    if (${reply}) {
      const msgs = document.createElement('div');
      msgs.className = 'msgs';
      msgs.append(col);
      th.append(msgs);
    } else th.append(col);
    host.append(th);
    document.querySelector('.bd .pd').append(host);
    window.__tr?.stop();
    window.__tr = __pillWords.mount(col, { text: ${J(text)} });
    return true;
  })()`);
const ROOT = `document.querySelector('.tr-host [data-markdown=root]')`;
const laid = () => app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => r(true), 50))))`);

const TABLE_SHAPE = `(() => {
  const box = document.querySelector('.tr-host .pz-tw'), cs = getComputedStyle(box);
  const col = (i) => [...box.querySelectorAll('tr')].map((tr) => { const c = tr.children[i]; return { fig: c.hasAttribute('data-fig'), align: getComputedStyle(c).textAlign, nums: getComputedStyle(c).fontVariantNumeric }; });
  return { border: cs.borderTopWidth, radius: cs.borderTopLeftRadius, bg: cs.backgroundColor, cols: [0, 1, 2, 3].map(col) };
})()`;

/** Each code block: cut or whole, its button, and whether its pre still hides lines. */
const BLOCKS = `[...document.querySelectorAll('.tr-host [data-markdown=code-block]')].map((b) => {
  const pre = b.querySelector(':scope > pre'), m = b.querySelector(':scope > .pz-more');
  const r = m?.getBoundingClientRect(), br = b.getBoundingClientRect();
  return {
    cut: b.hasAttribute('data-cut'), whole: b.hasAttribute('data-whole'),
    hides: pre.scrollHeight - pre.clientHeight, height: pre.clientHeight, line: parseFloat(getComputedStyle(pre).lineHeight),
    more: m ? { says: m.textContent, expanded: m.getAttribute('aria-expanded'), h: Math.round(r.height), inside: r.left >= br.left - 0.5 && r.right <= br.right + 0.5, radius: getComputedStyle(m).borderTopLeftRadius } : null,
    count: b.querySelectorAll(':scope > .pz-more').length,
  };
})`;

for (const [mode, width, height] of [
  ["ink", 1440, 900],
  ["paper", 1440, 900],
  ["ink", 390, 844],
  ["paper", 390, 844],
]) {
  test(`${mode} @${width}: a table has no box and its figures stand to the end; a long code block reads whole on asking`, async () => {
    await setMode(mode);
    await setSize(width, height);
    const at = `${mode} @${width}`;

    step(`${at}: a table`);
    await mount(`The bill:\n\n${TABLE}`);
    await app.until(`!!document.querySelector('.tr-host .pz-tw table tbody tr')`, 20_000);
    await laid();
    const t = await app.run(TABLE_SHAPE);
    assert.equal(t.border, "0px", `${at}: no box round a table: ${J(t)}`);
    assert.equal(t.radius, "0px", `${at}: no box's corners: ${J(t)}`);
    assert.equal(t.bg, "rgba(0, 0, 0, 0)", `${at}: no fill behind a table: ${J(t)}`);
    for (const i of [1, 2]) {
      assert.ok(t.cols[i].every((c) => c.fig && (c.align === "end" || c.align === "right") && c.nums.includes("tabular-nums")), `${at}: column ${i} set to the end, digit under digit: ${J(t.cols[i])}`);
    }
    for (const i of [0, 3]) assert.ok(t.cols[i].every((c) => !c.fig && c.align !== "end" && c.align !== "right"), `${at}: column ${i} to the start: ${J(t.cols[i])}`);

    step(`${at}: a long code block, a short one`);
    await mount(`Long:\n\n${fence(160)}\nShort:\n\n${fence(3)}`);
    await app.until(`document.querySelectorAll('.tr-host [data-markdown=code-block]').length === 2 && !!document.querySelector('.tr-host .pz-more')`, 20_000);
    await laid();
    let [long, short] = await app.run(BLOCKS);
    assert.equal(long.cut, true, `${at}: a long block is cut: ${J(long)}`);
    assert.ok(long.hides > 0, `${at}: it is cut at its height: ${J(long)}`);
    assert.equal(long.more?.says, "Show all 160 lines", `${at}: it says how long it is: ${J(long)}`);
    assert.equal(long.more.expanded, "false");
    assert.ok(long.more.h >= (width <= 600 ? 44 : 36), `${at}: Show all is a ${long.more.h}px target`);
    assert.ok(long.more.inside, `${at}: Show all stands inside its block`);
    assert.ok(parseFloat(long.more.radius) >= long.more.h / 2, `${at}: Show all is a pill (${long.more.radius} on ${long.more.h}px)`);
    assert.deepEqual([short.cut, short.whole, short.more, short.count], [false, false, null, 0], `${at}: a short block is left be: ${J(short)}`);

    step(`${at}: Show all, a repaint, Show less`);
    await app.run(`(document.querySelector('.tr-host .pz-more').click(), true)`);
    await laid();
    [long] = await app.run(BLOCKS);
    assert.equal(long.whole, true, `${at}: shown whole: ${J(long)}`);
    assert.equal(long.cut, false);
    assert.ok(long.hides <= 1, `${at}: every line drawn, no scroller of its own: ${J(long)}`);
    assert.equal(long.more?.says, "Show less");
    assert.equal(long.more.expanded, "true");
    assert.equal(long.count, 1, `${at}: one button`);

    // More words stream in under it: the block is drawn again and stays whole.
    await app.run(`(window.__tr.set({ text: ${J(`Long:\n\n${fence(160)}\nShort:\n\n${fence(3)}\nAnd one more line of words.`)} }), true)`);
    await app.until(`${ROOT}?.textContent.includes('one more line of words')`, 20_000);
    await laid();
    [long] = await app.run(BLOCKS);
    assert.equal(long.whole, true, `${at}: a repaint keeps it whole: ${J(long)}`);
    assert.equal(long.more?.says, "Show less");

    await app.run(`(document.querySelector('.tr-host .pz-more').click(), true)`);
    await laid();
    [long] = await app.run(BLOCKS);
    assert.deepEqual([long.cut, long.whole, long.more?.says], [true, false, "Show all 160 lines"], `${at}: Show less cuts it again: ${J(long)}`);

    step(`${at}: a block a few lines past its height`);
    const shown = Math.round(long.height / long.line);
    await mount(`Just over:\n\n${fence(shown + 3)}`);
    await app.until(`document.querySelectorAll('.tr-host [data-markdown=code-block]').length === 1`, 20_000);
    await laid();
    const [over] = await app.run(BLOCKS);
    assert.deepEqual([over.whole, over.cut, over.more], [true, false, null], `${at}: ${shown + 3} lines in a ${shown}-line height: whole, nothing to press: ${J(over)}`);
    assert.ok(over.hides <= 1, `${at}: every line drawn: ${J(over)}`);

    step(`${at}: the same words outside a thread's turns are left as their own sheets draw them`);
    await mount(`The bill:\n\n${TABLE}\nLong:\n\n${fence(160)}`, { reply: false });
    await app.until(`!!document.querySelector('.tr-host .pz-tw table tbody tr') && document.querySelectorAll('.tr-host [data-markdown=code-block]').length === 1`, 20_000);
    await laid();
    const away = await app.run(`(() => ({ figs: document.querySelectorAll('.tr-host [data-fig]').length, more: document.querySelectorAll('.tr-host .pz-more').length, cut: document.querySelectorAll('.tr-host [data-cut], .tr-host [data-whole]').length }))()`);
    assert.deepEqual(away, { figs: 0, more: 0, cut: 0 }, `${at}: no figures marked, no code folded: ${J(away)}`);
    await app.run(`(() => { window.__tr?.stop(); window.__tr = null; for (const h of document.querySelectorAll('.tr-host')) h.remove(); return true; })()`);
  });
}
