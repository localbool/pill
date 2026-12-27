// Send while a dictation is still being written down, and hold the tick to swipe up and send at once (waves/active
// #50045), in the real app against a real hub (demo/run.mjs). The recording is staged (`__pill.dictation.stage`) and its
// detached handle answered by hand (`__pill.dictation.settle`): no microphone in a headless Chrome.
// - a thread: Send pressed while it is written down empties the composer at once, a "Transcribing…" bubble at the
//   thread's end (no Edit while it is), the message sent signed once the words come, the typed words before them;
//   leaving the thread meanwhile never stops it; a new recording starts at once;
// - the tick held and swiped up (a real pointer, captured) arms the Send pill and sends on release; a quick tap is
//   Done; Cmd/Ctrl+Enter while it records sends at once; Enter while it is written down sends;
// - nothing heard: the bubble says so, with Edit (the typed words back) and Cancel, never Retry;
// - the In-app chat: the bar takes its field, Send leaves a "Transcribing…" bubble in the feed that goes once written
//   down, with the typed words first.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const SIG = "[Sent with dictation — transcribed from speech; infer obvious speech-to-text typos or homophones from context and clarify anything ambiguous.]";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (what) => console.log(`step: ${what}`);

const spy = `(() => { const p = __pill.the(); if (p.__dsSpy) return true; const o = p.send.bind(p); p.__dsSpy = true; window.__sent = []; p.send = (n, a, x) => { if (/^thread\\.(send|steer|send_attached)$/.test(n)) window.__sent.push({ n, thread: a?.thread, text: a?.text }); return o(n, a, x); }; return true; })()`;
/** Words typed into a field as the keyboard types them. */
async function typeIn(app, sel, words) {
  await app.run(`(document.querySelector(${J(sel)}).focus(), true)`);
  await app.send("Input.insertText", { text: words });
  await sleep(150);
}

async function newThread(app, title) {
  const made = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(title)}, harness: "claude-code" }).answer`);
  assert.ok(made.ok, J(made));
  const id = made.output.row.id;
  await app.until(`!!__pill.the().row('thread', ${J(id)})`);
  return id;
}
async function openThread(app, id) {
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
  await app.until(`__pillRoute.place().screen?.id === ${J(id)} && !!document.querySelector('form.comp:not([data-parked] *) [data-mic]')`, 20_000);
}
const center = (sel) => `(() => { const b = document.querySelector(${J(sel)}).getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`;
async function mouse(app, type, x, y, buttons = 0) {
  await app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? (buttons ? "left" : "none") : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
}

test("a thread: Send while transcribing, swipe up to send, Cmd+Enter, nothing heard, a refusal retried", { timeout: 300_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const T = await newThread(app, "Send while transcribing");
    const OTHER = await newThread(app, "Elsewhere");
    await openThread(app, T);
    await app.run(spy);
    await app.run(`__pill.dictation.levels("demo")`);

    step("typed words, then a recording being written down: Send is the tick, enabled");
    await typeIn(app, "form.comp .rte", "Typed first");
    await app.until(`document.querySelector('form.comp:not([data-parked] *) .rte').textContent.includes('Typed first')`);
    await app.run(`__pill.dictation.stage("recording")`);
    await app.until(`!!document.querySelector('form.comp:not([data-parked] *).comp-rec .vcb .vcb-done.vcb-swipe:not(:disabled)')`);
    await app.run(`__pill.dictation.stage("working")`);
    await app.until(`!!document.querySelector('form.comp:not([data-parked] *).comp-rec[data-voice-phase=working] .vcb .vcb-send:not(:disabled)')`);
    const sendBtn = await app.run(`(() => { const b = document.querySelector('.vcb .vcb-send'); return { label: b.getAttribute('aria-label'), title: b.title, icon: !!b.querySelector('use[href$="i-up"], svg') }; })()`);
    assert.equal(sendBtn.label, "Send once transcribed");
    assert.equal(sendBtn.title, "Send");

    step("Send: the composer free at once, a Transcribing… bubble at the thread's end, no Edit while it is");
    await app.run(`(document.querySelector('.vcb .vcb-send').click(), true)`);
    await app.until(`!document.querySelector('form.comp:not([data-parked] *).comp-rec') && !!document.querySelector('.th .msgs article.me-up.me-up-dic')`);
    const bubble = await app.run(`(() => { const a = document.querySelector('.th .msgs article.me-up.me-up-dic'); return { text: a.innerText, edit: !!a.querySelector('.me-up-b'), x: !!a.querySelector('.me-up-x'), bar: a.querySelector('.me-up-bar')?.className, words: document.querySelector('form.comp:not([data-parked] *) .rte').textContent.trim() }; })()`);
    assert.match(bubble.text, /Typed first/);
    assert.match(bubble.text, /Transcribing…/);
    assert.equal(bubble.edit, false, "no Edit while it is written down");
    assert.equal(bubble.x, true, "Cancel offered");
    assert.match(bubble.bar, /indet/, "the sliding hairline");
    assert.equal(bubble.words, "", "the composer emptied");
    assert.deepEqual(await app.run(`window.__sent`), [], "nothing sent yet");
    assert.equal(await app.run(`__pill.dictation.stage("recording")`), true, "a new recording may start at once");
    await app.run(`__pill.dictation.stage(null)`);

    step("leaving the thread never stops it; the words come and it goes, signed, after the typed words");
    await openThread(app, OTHER);
    assert.equal(await app.run(`__pill.dictation.settle({ ok: true, text: "and the spoken part" })`), true);
    await app.until(`window.__sent.length === 1`, 10_000);
    const sent = await app.run(`window.__sent[0]`);
    assert.equal(sent.thread, T);
    assert.ok(sent.text.startsWith("Typed first and the spoken part"), J(sent));
    assert.ok(sent.text.endsWith(`\n\n${SIG}`), "signed as dictated");
    await openThread(app, T);
    await app.until(`!document.querySelector('.th .msgs article.me-up')`);

    step("the tick held and swiped up: the Send pill rises, arms, and sends on release");
    await app.run(`window.__sent = []`);
    await app.run(`__pill.dictation.stage("recording")`);
    await app.until(`!!document.querySelector('.vcb .vcb-done.vcb-swipe:not(:disabled)')`);
    const at = await app.run(center(".vcb .vcb-done"));
    await mouse(app, "mousePressed", at.x, at.y, 1);
    await sleep(250);
    await app.until(`!!document.querySelector('.vcb .vcb-up:not([data-armed])')`, 3_000);
    const up = await app.run(`(() => { const u = document.querySelector('.vcb .vcb-up').getBoundingClientRect(); const d = document.querySelector('.vcb .vcb-done').getBoundingClientRect(); return { above: u.bottom <= d.top, end: Math.abs(u.right - d.right) <= 1, text: document.querySelector('.vcb .vcb-up').textContent, radius: getComputedStyle(document.querySelector('.vcb .vcb-up')).borderRadius }; })()`);
    assert.ok(up.above && up.end, J(up));
    assert.equal(up.text, "Send");
    for (const dy of [12, 24, 36, 48]) await mouse(app, "mouseMoved", at.x, at.y - dy, 1);
    await app.until(`!!document.querySelector('.vcb .vcb-up[data-armed]')`, 3_000);
    await mouse(app, "mouseReleased", at.x, at.y - 48, 0);
    await app.until(`!document.querySelector('form.comp:not([data-parked] *).comp-rec') && !!document.querySelector('.th .msgs article.me-up.me-up-dic.me-up-only')`, 5_000);
    await app.run(`__pill.dictation.settle({ ok: true, text: "swiped and sent" })`);
    await app.until(`window.__sent.length === 1`, 10_000);
    assert.ok((await app.run(`window.__sent[0].text`)).startsWith("swiped and sent\n\n"), "spoken alone, signed");

    step("a quick tap on the tick is Done, as ever");
    await app.run(`__pill.dictation.stage("recording")`);
    await app.until(`!!document.querySelector('.vcb .vcb-done.vcb-swipe:not(:disabled)')`);
    const t2 = await app.run(center(".vcb .vcb-done"));
    await mouse(app, "mousePressed", t2.x, t2.y, 1);
    await mouse(app, "mouseReleased", t2.x, t2.y, 0);
    await app.until(`document.querySelector('form.comp:not([data-parked] *)')?.dataset.voicePhase === 'working'`, 3_000);
    assert.equal(await app.run(`!!document.querySelector('.vcb .vcb-up')`), false);
    await app.run(`(document.querySelector('.vcb .vcb-cancel').click(), true)`);
    await app.until(`!document.querySelector('form.comp:not([data-parked] *).comp-rec')`);

    step("dragged sideways: let go, the recording carries on");
    await app.run(`__pill.dictation.stage("recording")`);
    await app.until(`!!document.querySelector('.vcb .vcb-done.vcb-swipe')`);
    const t3 = await app.run(center(".vcb .vcb-done"));
    await mouse(app, "mousePressed", t3.x, t3.y, 1);
    for (const dy of [12, 30]) await mouse(app, "mouseMoved", t3.x, t3.y - dy, 1);
    await mouse(app, "mouseMoved", t3.x - 90, t3.y - 30, 1);
    await mouse(app, "mouseReleased", t3.x - 90, t3.y - 30, 0);
    await sleep(300);
    assert.equal(await app.run(`document.querySelector('form.comp:not([data-parked] *)')?.dataset.voicePhase`), "recording", "still recording");

    step("Cmd+Enter while it records: sent at once; Enter while it is written down: Send");
    await app.run(`window.__sent = []`);
    await app.run(`(() => { const b = document.querySelector('.vcb'); b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true })); return true; })()`);
    await app.until(`!document.querySelector('form.comp:not([data-parked] *).comp-rec') && document.querySelectorAll('.th .msgs article.me-up.me-up-dic').length === 1`, 5_000);
    await app.run(`__pill.dictation.settle({ ok: true, text: "by the keys" })`);
    await app.until(`window.__sent.length === 1`, 10_000);
    await app.run(`__pill.dictation.stage("recording")`);
    await app.until(`!!document.querySelector('form.comp:not([data-parked] *).comp-rec .vcb')`);
    await app.run(`__pill.dictation.stage("working")`);
    await app.until(`!!document.querySelector('.vcb .vcb-send')`);
    await app.run(`(() => { const b = document.querySelector('.vcb'); b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
    await app.until(`!document.querySelector('form.comp:not([data-parked] *).comp-rec') && !!document.querySelector('.th .msgs article.me-up.me-up-dic')`, 5_000);
    await app.run(`__pill.dictation.settle({ ok: true, text: "by enter" })`);
    await app.until(`window.__sent.length === 2`, 10_000);

    step("nothing heard: said in the bubble, Edit gives the typed words back, never Retry; Cancel lets it go");
    await app.until(`!document.querySelector('.th .msgs article.me-up')`, 10_000);
    await typeIn(app, "form.comp .rte", "Kept words");
    await app.run(`__pill.dictation.stage("recording")`);
    await app.until(`!!document.querySelector('form.comp:not([data-parked] *).comp-rec .vcb')`);
    await app.run(`__pill.dictation.stage("working")`);
    await app.until(`!!document.querySelector('.vcb .vcb-send')`);
    await app.run(`(document.querySelector('.vcb .vcb-send').click(), true)`);
    await app.until(`!!document.querySelector('.th .msgs article.me-up.me-up-dic')`);
    await app.run(`__pill.dictation.settle({ ok: true, text: "" })`);
    await app.until(`document.querySelector('.th .msgs article.me-up.me-up-dic')?.dataset.phase === 'error'`, 5_000);
    const failed = await app.run(`(() => { const a = document.querySelector('.th .msgs article.me-up.me-up-dic'); return { text: a.innerText, retry: !!a.querySelector('.me-up-retry'), edit: !!a.querySelector('.me-up-b'), x: !!a.querySelector('.me-up-x') }; })()`);
    assert.match(failed.text, /Nothing heard/);
    assert.deepEqual([failed.retry, failed.edit, failed.x], [false, true, true], J(failed));
    await app.run(`(document.querySelector('.th .msgs article.me-up .me-up-b').click(), true)`);
    await app.until(`!document.querySelector('.th .msgs article.me-up') && document.querySelector('form.comp:not([data-parked] *) .rte').textContent.includes('Kept words')`, 5_000);

    step("a provider refusal: Retry, then sent");
    await app.run(`window.__sent = []`);
    await app.run(`__pill.dictation.stage("recording")`);
    await app.until(`!!document.querySelector('.vcb .vcb-done.vcb-swipe')`);
    await app.run(`(() => { const b = document.querySelector('.vcb'); b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })); return true; })()`);
    await app.until(`!!document.querySelector('.th .msgs article.me-up.me-up-dic')`);
    await app.run(`__pill.dictation.settle({ ok: false, error: "the provider answered 429" })`);
    await app.until(`!!document.querySelector('.th .msgs article.me-up.me-up-dic .me-up-retry')`, 5_000);
    assert.match(await app.run(`document.querySelector('.th .msgs article.me-up.me-up-dic').innerText`), /The provider is busy/);
    await app.run(`(document.querySelector('.th .msgs article.me-up .me-up-retry').click(), true)`);
    await app.until(`document.querySelector('.th .msgs article.me-up.me-up-dic')?.dataset.dictation === 'transcribing'`, 5_000);
    await app.run(`__pill.dictation.settle({ ok: true, text: "second time lucky" })`);
    await app.until(`window.__sent.length === 1`, 10_000);
    assert.ok((await app.run(`window.__sent[0].text`)).startsWith("Kept words second time lucky"));
  } finally {
    await app.close();
  }
});

test("the In-app chat: the bar takes its field; Send leaves a Transcribing… bubble that goes once written down", { timeout: 240_000 }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const now = Date.now();
    await app.run(`__pill.inApp.standIn(${J({ feed: { rev: 1, thread: "thr_stand_in", typing: false, messages: [{ message_id: "m1", side: "in", text: "What should I book?", at: now - 60_000 }], reactions: {} } })})`);
    await app.run(`__pill.go({ project: null, screen: { kind: "in-app" } })`);
    await app.until(`!!document.querySelector('.iac-field [data-mic]')`, 20_000);
    await app.run(`__pill.dictation.levels("demo")`);
    const who = `document.querySelector('.iac-field [data-mic]').dataset.mic`;
    await typeIn(app, "#iac-msg", "Book the table");

    step("recording: the bar fills the field, the words kept, hidden; the tick swipes");
    await app.run(`__pill.dictation.stage("recording", { who: ${who} })`);
    await app.until(`!!document.querySelector('.iac-field.vcb-rec > .vcb .vcb-done.vcb-swipe')`);
    const rec = await app.run(`(() => { const f = document.querySelector('.iac-field'); const t = f.querySelector('textarea'); return { hidden: getComputedStyle(t).display === 'none', value: t.value, send: getComputedStyle(f.querySelector('.iac-send')).display }; })()`);
    assert.deepEqual(rec, { hidden: true, value: "Book the table", send: "none" });
    await app.run(`__pill.dictation.stage("working", { who: ${who} })`);
    await app.until(`!!document.querySelector('.iac-field .vcb .vcb-send:not(:disabled)')`);

    step("Send: the field empty at once, a Transcribing… bubble with Cancel");
    await app.run(`(document.querySelector('.iac-field .vcb .vcb-send').click(), true)`);
    await app.until(`!document.querySelector('.iac-field.vcb-rec') && !!document.querySelector('.iac-b.pend .iac-tx')`);
    const pend = await app.run(`(() => { const b = document.querySelector('.iac-b.pend'); return { text: b.innerText, cancel: [...b.querySelectorAll('.iac-lk')].map((x) => x.textContent), field: document.querySelector('#iac-msg').value }; })()`);
    assert.match(pend.text, /Book the table/);
    assert.match(pend.text, /Transcribing…/);
    assert.deepEqual(pend.cancel, ["Cancel"]);
    assert.equal(pend.field, "");

    step("leaving the chat and coming back: still waiting; written down, it goes with the typed words first");
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await sleep(300);
    await app.run(`__pill.go({ project: null, screen: { kind: "in-app" } })`);
    await app.until(`!!document.querySelector('.iac-b.pend .iac-tx')`, 10_000);
    await app.run(`__pill.dictation.settle({ ok: true, text: "for eight at seven" })`);
    await app.until(`[...document.querySelectorAll('.iac-b:not(.pend) .iac-w')].some((w) => w.textContent === 'Book the table for eight at seven')`, 10_000);
    assert.equal(await app.run(`!!document.querySelector('.iac-tx')`), false);

    step("Step 4 P1-1: a typed send goes through the same line, delivered at once when nothing waits");
    await typeIn(app, "#iac-msg", "And a typed one");
    await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await app.until(`[...document.querySelectorAll('.iac-b:not(.pend) .iac-w')].some((w) => w.textContent === 'And a typed one')`, 10_000);

    step("Step 4 P1-1: typed behind a spoken one still written down waits, then both go in the order sent");
    await app.run(`__pill.dictation.stage("recording", { who: ${who} })`);
    await app.until(`!!document.querySelector('.iac-field .vcb .vcb-done.vcb-swipe')`);
    await app.run(`(() => { const b = document.querySelector('.iac-field .vcb'); b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })); return true; })()`);
    await app.until(`!!document.querySelector('.iac-b.pend .iac-tx')`);
    await typeIn(app, "#iac-msg", "Typed after speaking");
    await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await sleep(500);
    assert.equal(await app.run(`[...document.querySelectorAll('.iac-b:not(.pend) .iac-w')].some((w) => w.textContent === 'Typed after speaking')`), false, "waits behind the spoken one");
    await app.run(`__pill.dictation.settle({ ok: true, text: "Spoken first" })`);
    await app.until(`(() => { const w = [...document.querySelectorAll('.iac-b:not(.pend) .iac-w')].map((x) => x.textContent); const a = w.indexOf('Spoken first'), b = w.indexOf('Typed after speaking'); return a >= 0 && b > a; })()`, 10_000);

    step("nothing heard: said, with Delete and no Try again");
    await app.run(`__pill.dictation.stage("recording", { who: ${who} })`);
    await app.until(`!!document.querySelector('.iac-field .vcb .vcb-done.vcb-swipe')`);
    await app.run(`(() => { const b = document.querySelector('.iac-field .vcb'); b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true })); return true; })()`);
    await app.until(`!!document.querySelector('.iac-b.pend .iac-tx')`);
    await app.run(`__pill.dictation.settle({ ok: true, text: "" })`);
    await app.until(`!!document.querySelector('.iac-b.bad .iac-fail')`, 5_000);
    const bad = await app.run(`(() => { const f = document.querySelector('.iac-b.bad .iac-fail'); return { text: f.innerText, links: [...f.querySelectorAll('.iac-lk')].map((x) => x.textContent) }; })()`);
    assert.match(bad.text, /Nothing heard/);
    assert.deepEqual(bad.links, ["Delete"]);
    await app.run(`(document.querySelector('.iac-b.bad .iac-lk').click(), true)`);
    await app.until(`!document.querySelector('.iac-b.bad')`);
  } finally {
    await app.close();
  }
});
