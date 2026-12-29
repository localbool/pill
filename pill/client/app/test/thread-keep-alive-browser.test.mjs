// A thread gone back to is the one that was left (shell/keptPanes.ts, Thread.tsx `parked`): the same pane, at its end or
// where the reader had scrolled it, from the first frame it is on screen. Meanwhile it is out of sight and out of reach:
// no id, no key, no paste, no press and no focus of its own, and none of it drawn. Bounded, never mounted twice beside a split, and let go of
// with the hub. The real app against a real hub, in a real Chrome, on a desktop and a phone.
//
//   node --test test/thread-keep-alive-browser.test.mjs      (in pill/client/app, after a build and the stand-in hub)

import { test } from "node:test";
import assert from "node:assert/strict";
import { PHONE_MAX, openApp } from "./browser.mjs";

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PANE = `document.querySelector('.app.r27>.th.pane:not(.home-th):not([data-parked])')`;
const PARKED = `[...document.querySelectorAll('.app.r27>[data-parked]')]`;

/** Opens a thread, and waits until it is the one on screen with its turns drawn. */
async function goThread(app, id) {
  await app.until(`!!__pill.the().row('thread', ${J(id)})`, 30_000);
  await app.run(`(__pill.go({ project: __pill.the().row('thread', ${J(id)})?.project ?? null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
  await app.until(`location.hash.includes(${J(id)}) && __pill.marks.thread === ${J(id)} && __pill.marks.shown > 0 && !!${PANE}?.querySelector('.msgs')`, 30_000);
}
/** Where the pane on screen stands: how far from its end, and the first turn in sight with where its top is. */
const STANDS = `(() => { const s = ${PANE}?.querySelector('.msgs'); if (!s) return null; const top = s.getBoundingClientRect().top; const t = [...s.querySelectorAll(':scope>[data-k]')].find((e) => e.getBoundingClientRect().bottom > top + 1); return { gap: Math.round(s.scrollHeight - s.clientHeight - s.scrollTop), key: t?.dataset.k ?? null, at: t ? Math.round(t.getBoundingClientRect().top - top) : null, tall: s.scrollHeight > s.clientHeight * 2 }; })()`;
/** Of a thread watched: whether it rests in the worker (a pane out of sight, a row read ahead), or is shown. */
const RESTS = (id) => `(__pill.the().watched.get(${J(`t:${id}`)})?.resting ?? false)`;
const mark = (app, name) => app.run(`(${PANE}.__kept = ${J(name)}, true)`);
const marked = (app) => app.run(`${PANE}?.__kept ?? null`);
const atEnd = (app) => app.until(`(${STANDS})?.gap <= 1`, 15_000);
/**
 * Goes to a thread, and says where its pane stood on each of the first frames it was drawn, from the very first: as each
 * was painted, so in the task after it. In the frame's own callback the resize watches that put a thread at its end are
 * still to be told.
 */
const framesOf = (app, id, n = 20) =>
  app.run(`new Promise((done) => {
    const seen = [];
    const look = () => { const p = ${PANE}; if (p && !p.querySelector(${J(`#th-title-${id}`)}) && location.hash.includes(${J(id)})) seen.push(${STANDS}); seen.length < ${n} ? painted() : done(seen); };
    const painted = () => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = look; c.port2.postMessage(0); });
    __pill.go({ project: __pill.the().row('thread', ${J(id)})?.project ?? null, screen: { kind: "thread", id: ${J(id)} } });
    painted();
  })`);

test("desktop: a thread gone back to is the same pane where it was left, and out of sight it is out of reach", { timeout: 480_000 }, async (t) => {
  const app = await openApp({ hover: true, long: 2, entries: 400, listen: true, signal: t.signal });
  try {
    const [a, b] = app.world.long;
    assert.ok(a && b, "two long threads");
    // Their long histories are told a while after the demo is up: each whole, and nothing said in it any more.
    for (const id of [b, a]) {
      await goThread(app, id);
      await app.until(`(${STANDS})?.tall && ((r) => r?.state !== 'running' && r?.state !== 'queued' && r?.last_seq > 400)(__pill.the().row('thread', ${J(id)}))`, 150_000);
    }
    await atEnd(app);
    await mark(app, "a");
    // Where it can run is told a moment after it opens: its chips fitted to that before it is left, not on the way back.
    await app.until(`!!${PANE}.querySelector('[data-pk-fit]')`, 15_000);
    await wait(1500);
    await app.run(`${PANE}.querySelector('#msg').focus()`);

    await t.test("left for another, it is hidden, inert and no thread on screen; the focus is not in it", async () => {
      // By the next task, so before any key: it lets go once the switch is written, not in the middle of it.
      const held = await app.run(`new Promise((done) => { const p = ${PANE}; __pill.go({ project: __pill.the().row('thread', ${J(b)})?.project ?? null, screen: { kind: "thread", id: ${J(b)} } }); const look = () => p.hasAttribute('data-parked') ? done(p.contains(document.activeElement)) : setTimeout(look, 0); setTimeout(look, 0); })`);
      assert.equal(held, false, "a pane put out of sight has let go of the focus before a key can come");
      await goThread(app, b);
      await atEnd(app);
      await mark(app, "b");
      const out = await app.run(`(() => { const p = ${PARKED}; const ids = [...document.querySelectorAll('[id]')].map((e) => e.id); return { n: p.length, th: document.querySelectorAll('.app.r27>.th.pane:not([data-parked])').length, kept: p[0]?.__kept, shown: p[0].querySelector('.msgs').checkVisibility(), room: document.querySelector('.app.r27').scrollWidth - document.querySelector('.app.r27').clientWidth, press: !!document.elementsFromPoint(innerWidth / 2, innerHeight / 2).find((e) => e.closest('[data-parked]')), inert: p[0].inert, hidden: p[0].getAttribute('aria-hidden'), msg: document.querySelectorAll('#msg').length, title: document.querySelectorAll('#th-title').length, dup: [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))], focus: !!document.activeElement?.closest('[data-parked]') }; })()`);
      assert.deepEqual(out, { n: 1, th: 1, kept: "a", shown: false, room: 0, press: false, inert: true, hidden: "true", msg: 1, title: 1, dup: [], focus: false });
    });

    await t.test("a test's own look leaves it out, on a later frame too; the app's never does", async () => {
      const LOOK = `[document.querySelectorAll('.app.r27>.th.pane').length, !!document.querySelector('.app.r27>.th.pane').closest('[data-parked]')]`;
      const late = await app.run(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(${LOOK}))))`);
      assert.deepEqual(late, [1, false], "a frame's sampler sees the thread on screen alone");
      // As a file's code has: an address (`sourceURL`).
      await app.run(`window.__appLook = () => ${LOOK}; true\n//# sourceURL=http://127.0.0.1:${app.port}/assets/look.js`);
      const file = await app.run(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(window.__appLook()))))`);
      assert.equal(file[0], 2, "code of a file sees both");
    });

    await t.test("back at its end: the same pane, at its end from the first frame, its switch marked", async () => {
      const fits = `${PARKED}.concat(${PANE} ?? []).find((p) => p.__kept === 'a')?.querySelector('[data-pk-fit]')`;
      assert.ok(await app.run(`(() => { const row = ${fits}; if (!row) return false; window.__tried = 0; window.__fit = row.dataset.pkFit; window.__fits = new MutationObserver((l) => (window.__tried += l.length)); window.__fits.observe(row, { attributes: true, attributeFilter: ['data-pk-fit'] }); return true; })()`), "its composer's chips were fitted");
      const frames = await framesOf(app, a);
      assert.equal(await marked(app), "a", "the very pane that was left");
      const chips = await app.run(`(window.__fits.disconnect(), { tried: window.__tried, same: ${fits}?.dataset.pkFit === window.__fit })`);
      assert.deepEqual(chips, { tried: 0, same: true }, "its composer's chips stand as they were fitted, none tried again at the same size");
      assert.ok(frames.every((f) => f && f.gap <= 1), `never off its end: ${J(frames)}`);
      const took = await app.run(`({ asked: __pill.marks.asked, shown: __pill.marks.shown, thread: __pill.marks.thread })`);
      assert.equal(took.thread, a);
      assert.ok(took.shown >= took.asked && took.asked > 0, J(took));
      t.diagnostic(`kept switch: ${(took.shown - took.asked).toFixed(1)}ms`);
    });

    await t.test("back where the reader had scrolled it: the same turn, in the same place, on every frame", async () => {
      const box = await app.run(`(() => { const r = ${PANE}.querySelector('.msgs').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      for (let i = 0; i < 6; i++) (await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...box, deltaX: 0, deltaY: -500 }), await wait(60));
      // At rest: what the list took up is given back, and the reader's input no longer counts as under way.
      await wait(1600);
      const left = await app.run(STANDS);
      assert.ok(left.gap > 600, `scrolled up: ${J(left)}`);
      const sub = await app.run(`__pill.the().watched.get(${J(`t:${a}`)}).sub`);
      await goThread(app, b);
      assert.equal(await marked(app), "b");
      assert.deepEqual(await app.run(`[${RESTS(a)}, ${RESTS(b)}]`), [true, false], "out of sight it rests, on screen it is shown");
      await wait(300);
      const frames = await framesOf(app, a);
      assert.equal(await marked(app), "a");
      for (const f of frames) assert.ok(f && f.key === left.key && Math.abs(f.at - left.at) <= 1, `held at ${J(left)}: ${J(frames)}`);
      await wait(700);
      const later = await app.run(STANDS);
      assert.ok(later.key === left.key && Math.abs(later.at - left.at) <= 1, `and once settled: ${J({ left, later })}`);
      assert.deepEqual(await app.run(`[${RESTS(a)}, ${RESTS(b)}, __pill.the().watched.get(${J(`t:${a}`)}).sub]`), [false, true, sub], "shown again, the same watch all along");
      assert.equal(await app.run(`!!${PANE}.querySelector('.desk-dn')`), true, "Jump to latest still offered");
      await app.run(`${PANE}.querySelector('.desk-dn').click()`);
      await atEnd(app);
    });

    await t.test("the pane resized while it was away, a button still down as it was left: back at its end all the same", async () => {
      const at = await app.run(`(() => { const r = ${PANE}.querySelector('.msgs').getBoundingClientRect(); return { x: r.left + 8, y: r.top + r.height / 2 }; })()`);
      await app.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", clickCount: 1 });
      await goThread(app, b);
      await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: 1 });
      await app.send("Emulation.setDeviceMetricsOverride", { width: 1120, height: 760, deviceScaleFactor: 2, mobile: false });
      await wait(300);
      const frames = await framesOf(app, a, 12);
      assert.ok(frames.every((f) => f && f.gap <= 1), J(frames));
      const w = await app.run(`({ pane: ${PANE}.getBoundingClientRect().width, tokens: ${PANE}.dataset.pw, said: parseFloat(document.querySelector('.app.r27').style.getPropertyValue('--pane-w')) })`);
      assert.ok(Math.abs(w.pane - w.said) <= 1 && w.tokens !== undefined, `the frame measures the pane put back: ${J(w)}`);
      const row = await app.run(`(() => { const r = ${PANE}.querySelector('[data-pk-fit]'); return { fit: r.dataset.pkFit, spill: r.scrollWidth > r.clientWidth + 1 }; })()`);
      assert.ok(!row.spill || row.fit === "3", `its composer's chips fitted to the new size: ${J(row)}`);
      await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
      await wait(300);
    });

    await t.test("a key and a paste are the thread's on screen alone", async () => {
      await goThread(app, b);
      await app.run(`document.activeElement?.blur()`);
      await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "f", code: "KeyF", windowsVirtualKeyCode: 70, modifiers: 2 });
      await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "f", code: "KeyF", windowsVirtualKeyCode: 70, modifiers: 2 });
      await app.until(`!!${PANE}.querySelector('.tf-bar')`, 5_000);
      await app.send("Input.insertText", { text: "the" });
      assert.equal(await app.run(`${PARKED}.some((p) => p.querySelector('.tf-bar'))`), false, "Find opened in one pane");
      await goThread(app, a);
      assert.equal(await app.run(`document.querySelectorAll('.tf-bar').length`), 0, "and closed as its thread was left");
      await goThread(app, b);
      assert.equal(await app.run(`document.querySelectorAll('.tf-bar').length`), 0, "nor is it open on the way back");
      await goThread(app, a);
      await app.run(`(() => { document.activeElement?.blur(); const d = new DataTransfer(); d.items.add(new File(['x'], 'note.txt', { type: 'text/plain' })); document.body.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: d })); return true; })()`);
      await app.until(`${PANE}.querySelector('.cmp').textContent.includes('note.txt')`, 10_000);
      assert.equal(await app.run(`${PARKED}.some((p) => p.querySelector('.cmp')?.textContent.includes('note.txt'))`), false);
      // Its draft let go of again.
      await app.run(`(${PANE}.querySelector('#msg').value = '', true)`);
    });

    await t.test("what was open over a thread closes as it is left, by a key as by a press, and is not up again on the way back", async () => {
      await goThread(app, a);
      const UP = `[...document.querySelectorAll('[popover]:popover-open, .icq-pop, .bd > .scr [role=menu], body > [role=menu]')].map((e) => e.className)`;
      const over = async (what, open, shown) => {
        await app.run(`(${open}, true)`);
        await app.until(shown, 10_000);
        await goThread(app, b);
        await app.until(`!(${shown}) && !(${UP}).length`, 5_000).catch(async (e) => assert.fail(`${what} stays over the next thread: ${e.message} ${J(await app.run(UP))}`));
        assert.equal(await app.run(`document.querySelectorAll('[data-parked] [aria-expanded=true][aria-haspopup]').length`), 0, `${what}: closed, not only hidden`);
        // Nothing left of it takes the next thread's Escape or press.
        assert.equal(await app.run(`(() => { const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }); document.body.dispatchEvent(e); return e.defaultPrevented; })()`), false, `${what}: the next Escape is not its`);
        await goThread(app, a);
        await wait(200);
        assert.deepEqual(await app.run(UP), [], `${what}: not up again`);
      };
      await over("More", `${PANE}.querySelector('.thh button[aria-label="More"]').click()`, `!!document.querySelector('[role=menu]')`);
      // A thread held to one place has a lock there instead, with a word of its own.
      await over("Where it runs", `${PANE}.querySelector('.comp .pkc.plc, .comp .pkc-lock').click()`, `!!document.querySelector('.pkp.plp')`);
      await app.run(`__pill.drafts.cite(${J(a)}, "A passage", "as it was").then(() => true)`);
      const quote = `${PANE}.querySelector('#msg .ich[data-type=quote]')`;
      await app.until(`!!${quote}`, 10_000);
      await over("a quote's comment", `${quote}.click()`, `!!document.querySelector('.icq-pop')`);
      await app.run(`(${PANE}.querySelector('#msg').value = '', true)`);
    });

    await t.test("another screen, and back: every pane out of sight, then the same one", async () => {
      await app.run(`(__pill.go({ project: null, screen: { kind: "needs" } }), true)`);
      await app.until(`!!document.querySelector('.app.r27>.main') && !${PANE}`, 10_000);
      assert.equal(await app.run(`${PARKED}.length`), 2);
      assert.equal(await app.run(`${PARKED}.every((p) => !p.querySelector('.msgs').checkVisibility())`), true);
      const frames = await framesOf(app, a, 8);
      assert.equal(await marked(app), "a");
      assert.ok(frames.every((f) => f && f.gap <= 1), J(frames));
      assert.equal(await app.run(`document.querySelectorAll('.app.r27>.main').length`), 0, "nothing of the other screen left");
    });

    await t.test("Light chosen while it was away: its code comes back in Light, the same lines in the same place; and follows on screen", async () => {
      await goThread(app, a);
      const theme = (v) => app.run(`(localStorage.setItem('pill.theme', ${J(v)}), window.dispatchEvent(new StorageEvent('storage', { key: 'pill.theme', newValue: ${J(v)}, storageArea: localStorage })), true)`);
      await theme("dark");
      const box = await app.run(`(() => { const r = ${PANE}.querySelector('.msgs').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      const FILE = `[...${PANE}.querySelectorAll('.chg .cfx')].find((e) => { const r = e.getBoundingClientRect(), s = ${PANE}.querySelector('.msgs').getBoundingClientRect(); return r.top > s.top + 60 && r.bottom < s.top + s.height * 0.6; })`;
      let found = false;
      for (let i = 0; i < 80 && !(found = await app.run(`!!(${FILE})`)); i++) (await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...box, deltaX: 0, deltaY: -220 }), await wait(120));
      assert.ok(found, "a changed file in sight");
      await app.run(`(() => { const f = ${FILE}; if (f.getAttribute('aria-expanded') !== 'true') f.click(); return true; })()`);
      // The diff's own ground, as a brightness, and the view it is drawn in.
      const CODE = `(() => { const h = [...(${PANE}?.querySelectorAll('.chg *') ?? [])].find((e) => e.shadowRoot?.querySelector('pre [data-line]')); if (!h) return null; const c = document.createElement('canvas').getContext('2d'); c.fillStyle = getComputedStyle(h.shadowRoot.querySelector('pre')).backgroundColor; c.fillRect(0, 0, 1, 1); const [r, g, b, al] = c.getImageData(0, 0, 1, 1).data; window.__code ??= h; return { light: al ? (r + g + b) / 3 > 128 : null, same: window.__code === h, lines: h.shadowRoot.querySelectorAll('[data-line]').length }; })()`;
      await app.until(`!!${CODE}`, 15_000);
      await wait(1600);
      const dark = await app.run(CODE), left = await app.run(STANDS);
      assert.equal(dark.light, false, `drawn in Dark: ${J(dark)}`);
      await goThread(app, b);
      await theme("light");
      await app.until(`document.documentElement.dataset.mode === 'paper'`, 5_000);
      await goThread(app, a);
      assert.equal(await marked(app), "a");
      assert.deepEqual(await app.run(CODE), { ...dark, light: true }, "in Light on the way back, the same view and lines");
      const back = await app.run(STANDS);
      assert.ok(back.key === left.key && Math.abs(back.at - left.at) <= 1, J({ left, back }));
      await theme("dark");
      await app.until(`${CODE}?.light === false`, 5_000);
      assert.deepEqual(await app.run(CODE), dark, "and in Dark again as it is chosen, on screen");
      await app.run(`${PANE}.querySelector('.desk-dn')?.click()`);
      await atEnd(app);
    });

    await t.test("a thread opened in the second pane leaves the pool in the same moment, and is never drawn twice", async () => {
      await app.run(`(() => { window.__twice = []; const tick = () => { const n = [...document.querySelectorAll('.app.r27>:is(.th.pane,[data-parked])')].filter((p) => p.querySelector(${J(`#th-title-${b}`)}) || p.dataset.splitThread === ${J(b)}).length; if (n > 1) window.__twice.push(n); window.__twiceRaf = requestAnimationFrame(tick); }; tick(); return true; })()`);
      assert.equal(await app.run(`!!document.getElementById(${J(`th-title-${b}`)})`), true, "kept until then");
      assert.equal(await app.run(`__pill.split.open(${J(b)}, __pill.the().row('thread', ${J(b)})?.project ?? null)`), true);
      await app.until(`document.querySelector('.app.r27>.th.pane[data-split-role=secondary]')?.dataset.splitThread === ${J(b)}`, 15_000);
      assert.equal(await app.run(`!!document.getElementById(${J(`th-title-${b}`)})`), false, "let go of by the pool");
      assert.equal(await marked(app), "a", "the first pane is untouched");
      await app.run(`document.querySelector('.app.r27>.th.pane[data-split-role=secondary] .sp-bar [aria-label="Swap panes"]').click()`);
      await app.until(`document.querySelector('.app.r27>.th.pane[data-split-role=primary]')?.dataset.splitThread === ${J(b)} && document.querySelector('.app.r27>.th.pane[data-split-role=secondary]')?.dataset.splitThread === ${J(a)}`, 15_000);
      assert.equal(await app.run(`!!document.getElementById(${J(`th-title-${a}`)})`), false, "nor is the one that stepped across kept twice");
      await app.run(`(__pill.split.close(), cancelAnimationFrame(window.__twiceRaf), true)`);
      assert.deepEqual(await app.run(`window.__twice`), []);
    });

    await t.test("six at most, the one shown longest ago let go of; another hub lets go of all but the one on screen", async () => {
      const more = app.world.threads.filter((id) => id !== a && id !== b).slice(0, 7);
      assert.equal(more.length, 7);
      await goThread(app, a);
      await mark(app, "last");
      for (const id of more) (await goThread(app, id), assert.ok((await app.run(`${PARKED}.length`)) <= 5));
      assert.equal(await app.run(`${PARKED}.length`), 5);
      assert.equal(await app.run(`${PARKED}.some((p) => p.__kept === 'last')`), false);
      await mark(app, "on");
      await app.run(`__pill.line.hubSwitched().then(() => true)`);
      await app.until(`${PARKED}.length === 0`, 5_000);
      assert.equal(await marked(app), "on");
    });

    // What the page said as an error: nothing of an effect run in the wrong place, a read of what is gone, a loop of resizes.
    const errors = (app.said ?? []).filter((s) => s.level === "error" && !/Failed to load resource|net::ERR/.test(s.text));
    assert.deepEqual(errors.map((e) => e.text.slice(0, 300)), []);
  } finally {
    await app.close();
  }
});

test("phone: three kept at most, the same pane on the way back, at its end", { timeout: 240_000 }, async (t) => {
  const app = await openApp({ width: Math.min(390, PHONE_MAX), height: 844, signal: t.signal });
  try {
    const ids = app.world.threads.slice(0, 4);
    assert.equal(ids.length, 4);
    await goThread(app, ids[0]);
    await mark(app, "first");
    await app.run(`history.back()`);
    await app.until(`!${PANE}`, 10_000);
    await goThread(app, ids[0]);
    assert.equal(await marked(app), "first", "back from the list");
    await wait(500);
    assert.ok((await app.run(STANDS)).gap <= 1);
    for (const id of ids.slice(1)) await goThread(app, id);
    assert.equal(await app.run(`${PARKED}.length`), 2);
    assert.equal(await app.run(`${PARKED}.some((p) => p.__kept === 'first')`), false);
    assert.equal(await app.run(`document.documentElement.scrollWidth - document.documentElement.clientWidth`), 0);
  } finally {
    await app.close();
  }
});
