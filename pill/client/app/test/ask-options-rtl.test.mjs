// An ask's options, English beside Arabic, on a right-to-left page and a left-to-right one (waves/active #80748): each
// label and what it leads to reads its own way (`unicode-bidi: plaintext`, design/asks-fixes.css and asks/ask-view.css),
// on the row's start edge. Measured on the drawn words, never on the stylesheet: an English sentence keeps its full stop
// to the right of its words, an Arabic one to the left, and both stand on the page's start edge (the right one, or the
// left); on the open ask and on the answered one. With the rule taken away the same measure finds the other language's
// full stop on the wrong side, so it would see the fault come back.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { openApp } from "./browser.mjs";
import { HUB, cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const skip = !(process.env.CHROME && existsSync(HUB)) && "needs CHROME and a built pill-hub";
const made = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;

const OPTIONS = [
  { id: "en", label: "Ship Thursday.", consequence: "Ship Thursday morning after QA sign-off." },
  { id: "ar", label: "ننتظر يوم الأحد.", consequence: "ننشر يوم الأحد بعد مراجعة الفريق." },
];

/** Every line `sel` finds in the ask: where its full stop stands beside its words, and how far its words are from each edge of its box. */
const LINES = (id, sel) => `[...document.querySelectorAll(${J(`.main.akv[data-ask="${id}"]`)} + ' ' + ${J(sel)})].map((e) => {
  const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT), texts = [];
  while (w.nextNode()) if (w.currentNode.data.trim()) texts.push(w.currentNode);
  const t = texts.at(-1), end = t.data.trimEnd().length, of = (a, b) => { const r = document.createRange(); r.setStart(t, a); r.setEnd(t, b); return r.getBoundingClientRect(); };
  const dot = of(end - 1, end), words = of(t.data.length - t.data.trimStart().length, end - 1), box = e.getBoundingClientRect(), s = getComputedStyle(e);
  return {
    says: t.data.trim(), last: t.data[end - 1], lines: Math.round(words.height / dot.height), rtl: s.direction === 'rtl',
    stop: dot.left >= words.right - 0.5 ? 'right' : dot.right <= words.left + 0.5 ? 'left' : 'within',
    fromRight: box.right - parseFloat(s.paddingRight) - Math.max(dot.right, words.right), fromLeft: Math.min(dot.left, words.left) - box.left - parseFloat(s.paddingLeft),
  };
})`;

test("an option's full stop ends its own sentence (English to the right, Arabic to the left) and every line keeps the page's start edge, right to left and left to right; open and answered", { skip }, async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const project = made(cmd(app.hub, "project.create", { name: "Right to left" }));
    const thread = made(cmd(app.hub, "thread.create", { project, title: "Launch prep" }));
    const title = "Pick the release day";
    cmd(app.hub, "ask.raise", { title, context: "The launch needs a day.", parts: [{ id: "day", kind: "choice", question: "Which day do we ship?", options: OPTIONS, recommended: "en" }] }, thread);
    const id = rows(app.hub, "ask").find((a) => a.title === title && a.thread === thread)?.id;
    assert.ok(id, "the ask");

    const check = async (state, desc, label, rtl) => {
      const what = `${state}, ${rtl ? "right to left" : "left to right"}`;
      await app.run(`(${rtl ? "document.documentElement.dir = 'rtl'" : "document.documentElement.removeAttribute('dir')"}, true)`);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(id)} } })`);
      await app.until(`(${LINES(id, desc)}).length === 2 && (${LINES(id, label)}).length === 2`, 20_000);
      await app.run(`document.fonts.ready.then(() => true)`);
      for (const [sel, sentence] of [[desc, true], [label, false]]) {
        const read = await app.run(LINES(id, sel));
        console.log(`${what} ${sel}: ${J(read)}`);
        assert.deepEqual(read.map((l) => [l.last, l.lines, l.rtl, l.stop]), [[".", 1, rtl, "right"], [".", 1, rtl, "left"]], `${what}: ${J(read)}`);
        if (!sentence) continue;
        for (const l of read) {
          const [start, end] = rtl ? [l.fromRight, l.fromLeft] : [l.fromLeft, l.fromRight];
          assert.ok(Math.abs(start) <= 1.5 && end >= 40, `${what}: on the start edge, with room to show a wrong one: ${J(l)}`);
        }
      }
      // The fault itself, on the same words: the page's direction puts the other language's full stop before its sentence.
      await app.run(`(() => { const s = document.createElement('style'); s.id = 't-off'; s.textContent = ${J(`${desc},${label}{unicode-bidi:normal!important}`)}; document.head.append(s); return true; })()`);
      for (const sel of [desc, label]) assert.deepEqual((await app.run(LINES(id, sel))).map((l) => l.stop), rtl ? ["left", "left"] : ["right", "right"], `${what}: the measure sees the fault`);
      await app.run(`(document.getElementById('t-off').remove(), true)`);
    };

    // Not Answer in words, the list's last: it leads to nothing said, and its label is no sentence.
    for (const rtl of [true, false]) await check("open", ".aop-c", ".aop-o:has(.aop-c) .aop-l > b", rtl);
    cmd(app.hub, "ask.answer", { ask: id, part: "day", value: { kind: "chosen", options: ["en"] } });
    await app.until(`!!document.querySelector(${J(`.main.akv[data-ask="${id}"][data-state="answered"] .akv-o > .akm p`)})`, 20_000);
    for (const rtl of [true, false]) await check("answered", ".akv-o > .akm p", ".akv-o > .ol > b", rtl);
  } finally {
    await app.close();
  }
});
