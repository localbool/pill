// The selection menu's close once a term is added: it goes 1.2s after
// "Added to vocabulary" though the page reads the same selection again
// meanwhile (`selectionchange` fires for many reasons), and never closes a
// selection made since, nor one on the next screen once its own is gone. Add
// sends a term once however often it is pressed. The vocabulary's answer is
// held by the test, so when the 1.2s starts is the test's to say.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";
import { openApp } from "./browser.mjs";

const { samePick } = await load("thread/samePick");

test("the same selection read twice is the same pick; another, or none, is not", () => {
  const a = {}, b = {};
  const span = (over = {}) => ({ text: "gateway", from: a, fromAt: 10, to: a, toAt: 17, ...over });
  assert.ok(samePick(span(), span()), "a fresh read of the same selection");
  assert.ok(samePick(null, null) && samePick(undefined, null));
  assert.ok(!samePick(span(), null) && !samePick(null, span()));
  assert.ok(!samePick(span(), span({ text: "gatewa" })), "other words");
  assert.ok(!samePick(span(), span({ from: b })), "the same words starting in another node");
  assert.ok(!samePick(span(), span({ fromAt: 40, toAt: 47 })), "the same words further on");
  assert.ok(!samePick(span(), span({ to: b })) && !samePick(span(), span({ toAt: 18 })), "ending elsewhere");
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const btn = (scope, text) => `[...${scope}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
const menu = `document.querySelector('.slm')`;
const status = `(document.querySelector('.slm [role=status]')?.textContent ?? '')`;
/** Selects the first `text` in the agent's paragraphs of the thread. */
const select = (text) => `(() => {
  for (const p of document.querySelectorAll('.msgs .ag p')) {
    const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode()); ) {
      const at = n.textContent.indexOf(${JSON.stringify(text)});
      if (at < 0) continue;
      const r = document.createRange();
      r.setStart(n, at);
      r.setEnd(n, at + ${text.length});
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
      return true;
    }
  }
  return false;
})()`;
/** `dictation.vocab_add` held until `window.__answer()`; every other command as it was. */
const HOLD = `(() => {
  const p = __pill.the();
  if (p.__held) return true;
  const send = p.send.bind(p);
  p.__held = true;
  window.__adds = [];
  p.send = (n, a, x) => {
    if (n !== 'dictation.vocab_add') return send(n, a, x);
    window.__adds.push(a.term);
    return { answer: new Promise((r) => (window.__answer = () => ((window.__answeredAt = performance.now()), r({ ok: true, output: { kind: 'added' } })))) };
  };
  return true;
})()`;

test("an added term's menu goes by itself, whatever reads the selection meanwhile, and leaves a new one", async (t) => {
  const app = await openApp({ width: 1440, height: 900, threads: 1, signal: t.signal });
  try {
    const project = app.world.projects[0];
    const thread = app.world.threads[0];
    await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "thread", id: ${JSON.stringify(thread)} } })`);
    // The seeded reply streams in: wait for its last words, so nothing redraws under a selection.
    const told = `[...document.querySelectorAll('.msgs .ag p')].some((p) => p.textContent.includes('once its gateway restarts'))`;
    await app.until(told, 30_000);
    await app.run(HOLD);
    const words = await app.run(`[...new Set([...document.querySelectorAll('.msgs .ag p')].flatMap((p) => p.textContent.match(/[A-Za-z]{6,}/g) ?? []))]`);
    assert.ok(words.length >= 5, `five words to select: ${words}`);
    const [first, second, third, fourth, fifth] = words;

    /** Selects `word`, adds it, answers: "Added to vocabulary" shown, the 1.2s started. */
    const added = async (word) => {
      assert.ok(await app.run(select(word)), word);
      await app.until(`!!document.querySelector('.slm .slb') && !!${btn(menu, "Add to vocabulary")}`, 5_000).catch(async (e) => {
        throw new Error(`${e.message}; selected "${await app.run(`getSelection().toString()`)}", menu: ${await app.run(`document.querySelector('.slm')?.outerHTML ?? 'none'`)}`);
      });
      await app.run(`${btn(menu, "Add to vocabulary")}.click()`);
      await app.until(`window.__adds.at(-1) === ${JSON.stringify(word)}`, 5_000);
      await app.run(`window.__answer()`);
      await app.until(`${status} === 'Added to vocabulary'`, 5_000);
    };
    const gone = async (what) => {
      await app.until(`!${menu}`, 2_500).catch(() => {});
      assert.ok(!(await app.run(`!!${menu}`)), `${what}: the menu still open, saying "${await app.run(status)}"`);
    };

    /** Waits in the page until `ms` after the last answer. */
    const atMs = (ms) => `await new Promise((r) => setTimeout(r, Math.max(0, ${ms} - (performance.now() - window.__answeredAt))))`;
    const escape = async () => {
      await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await app.until(`!${menu}`, 5_000);
    };

    // The same selection read again inside the 1.2s (selectionchange, and the
    // same range set again): still the pick that was added, so the menu goes.
    // All in the page, timed from the answer: both reads (120ms after each) land well inside the 1.2s.
    await added(first);
    const reread = await app.run(`(async () => {
      document.dispatchEvent(new Event('selectionchange'));
      ${atMs(400)};
      const again = ${select(first)};
      const late = performance.now() - window.__answeredAt;
      ${atMs(700)};
      return { again, late, kept: !${menu} || ${status} === 'Added to vocabulary' };
    })()`);
    assert.ok(reread.again);
    // Read 120ms after it is set again: before the 1.2s, with room to spare.
    assert.ok(reread.late < 1_000, `the page was too slow to set the selection again inside the 1.2s: ${Math.round(reread.late)}ms`);
    await gone("re-read during the 1.2s");
    assert.ok(reread.kept, "a re-read of the same selection keeps what was said");
    assert.equal(await app.run(`getSelection().toString()`), "", "the added selection goes with the menu");

    // Another selection inside the 1.2s: its menu stays, past the old timer.
    await added(second);
    assert.ok(await app.run(select(third)));
    await app.until(`!!${menu} && ${status} === ''`, 5_000);
    await sleep(1_600);
    assert.ok(await app.run(`!!${menu}`), "the old timer closed the new selection's menu");
    assert.equal(await app.run(`getSelection().toString()`), third, "the old timer cleared the new selection");
    await escape();

    // Another selection while the answer is on its way: not labelled with it, and not closed.
    assert.ok(await app.run(select(fourth)));
    await app.until(`!!${btn(menu, "Add to vocabulary")}`, 5_000);
    await app.run(`${btn(menu, "Add to vocabulary")}.click()`);
    await app.until(`window.__adds.at(-1) === ${JSON.stringify(fourth)}`, 5_000);
    assert.ok(await app.run(select(fifth)));
    await sleep(400);
    await app.run(`window.__answer()`);
    await sleep(1_600);
    assert.ok(await app.run(`!!${menu}`), "an earlier answer closed the new selection's menu");
    assert.equal(await app.run(status), "", "an earlier answer labelled the new selection");
    assert.equal(await app.run(`getSelection().toString()`), fifth);
    await escape();

    // Let go and picked again inside the 1.2s: a new pick, though the same words and place, so it stays.
    await added(first);
    await app.run(`getSelection().removeAllRanges(), true`);
    await app.until(`!${menu}`, 2_000);
    assert.ok(await app.run(select(first)));
    await app.until(`!!${menu} && ${status} === ''`, 5_000);
    await sleep(1_600);
    assert.ok(await app.run(`!!${menu}`), "the old timer closed a selection made again");
    await escape();

    // Two quick presses of Add: one term sent, the menu goes once it is added.
    assert.ok(await app.run(select(second)));
    await app.until(`!!${btn(menu, "Add to vocabulary")}`, 5_000);
    const sent = await app.run(`window.__adds.length`);
    await app.run(`(() => { const b = ${btn(menu, "Add to vocabulary")}; b.click(); b.click(); return true; })()`);
    await sleep(300);
    assert.equal(await app.run(`window.__adds.length`), sent + 1, "a second press while the first is on its way sent the term again");
    await app.run(`window.__answer()`);
    await app.until(`${status} === 'Added to vocabulary'`, 5_000);
    await gone("added after two presses");

    // The menu gone with its thread while the answer is on its way: the answer touches nothing on the next screen.
    // Kept off twice over: the unmount moves the menu's turn, and its timer reads the live selection first.
    assert.ok(await app.run(select(fifth)));
    await app.until(`!!${btn(menu, "Add to vocabulary")}`, 5_000);
    await app.run(`${btn(menu, "Add to vocabulary")}.click()`);
    await app.until(`window.__adds.at(-1) === ${JSON.stringify(fifth)}`, 5_000);
    const other = app.world.threads.find((t) => t !== thread);
    assert.ok(other, "another thread to open");
    await app.run(`document.querySelector('.msgs').dataset.old = '1'`);
    await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "thread", id: ${JSON.stringify(other)} } })`);
    await app.until(`!document.querySelector('.msgs[data-old]')`, 10_000);
    await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "thread", id: ${JSON.stringify(thread)} } })`);
    await app.until(`!document.querySelector('.msgs[data-old]') && ${told}`, 30_000);
    await app.run(`window.__answer()`);
    assert.ok(await app.run(select(fifth)));
    await app.until(`!!${menu} && ${status} === ''`, 5_000);
    await sleep(1_600);
    assert.equal(await app.run(`getSelection().toString()`), fifth, "an answer for the menu gone cleared the selection on the next screen");
    assert.ok(await app.run(`!!${menu}`), "an answer for the menu gone closed the next screen's menu");
    assert.equal(await app.run(status), "", "an answer for the menu gone labelled the next screen's selection");
    await escape();

    // A new selection in the 1.2s's last moment, before the page has read it: kept, its menu with it.
    await added(third);
    const lastMoment = await app.run(`(async () => {
      ${atMs(1_140)};
      const late = performance.now() - window.__answeredAt;
      return { late, picked: ${select(fourth)} };
    })()`);
    assert.ok(lastMoment.picked);
    assert.ok(lastMoment.late < 1_190, `the page was too slow to select inside the 1.2s: ${Math.round(lastMoment.late)}ms`);
    await sleep(1_000);
    assert.equal(await app.run(`getSelection().toString()`), fourth, "the timer cleared a selection made just before it");
    await app.until(`!!${menu} && ${status} === ''`, 5_000);
  } finally {
    await app.close();
  }
});
