// A reply still arriving (Words, `live`), as a thread draws it: each piece drawn as it comes, what it names marked
// once per paint and the layout-dependent pass (tables, `onPaint` again) once a frame however many pieces came; its last
// words (no longer `live`) drawn at once, whole, with what they name made chips. Words that name nothing by id are
// left as they are.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const BOX = `(document.querySelector('#wbox') ?? (() => { const b = document.createElement('div'); b.id = 'wbox'; b.className = 'th'; b.style.cssText = 'position:fixed;top:80px;left:420px;width:560px;z-index:5;padding:12px'; document.body.append(b); return b; })())`;
const ROOT = `document.querySelector('#ws [data-markdown=root]')`;

test("a streaming reply is drawn piece by piece with one layout pass a frame, its last words at once, and its ids still made chips", async (t) => {
  const app = await openApp({ threads: 1, signal: t.signal });
  try {
    const thread = app.world.threads[0];
    await app.until(`typeof __pillWords !== 'undefined' && !!document.querySelector('.scr')`, 30_000);
    await app.run(`(() => { const w = document.createElement('div'); w.id = 'ws'; ${BOX}.append(w); window.__ws = __pillWords.mount(w, { text: "Hello there", live: true, thread: ${J(thread)} }); return true; })()`);
    // Rendered (not the plain lines drawn before the renderer is here).
    await app.until(`!!${ROOT} && !${ROOT}.classList.contains('plain') && ${ROOT}.hasAttribute('data-streaming')`, 20_000);
    assert.match(await app.run(`${ROOT}.textContent`), /Hello there/);

    // Pieces as they come in, each drawn as Solid brings the words up to date (no frame waited for), and the page's
    // layout-dependent pass (tables, `onPaint` again) asked for once for the frame, not once per piece.
    const r = await app.run(`(async () => {
      const root = ${ROOT};
      let words = "Hello there";
      let frames = 0;
      const raf = window.requestAnimationFrame;
      window.requestAnimationFrame = (f) => (frames++, raf.call(window, f));
      try {
        for (let i = 0; i < 20; i++) {
          words += " word" + i;
          window.__ws.set({ text: words, live: true });
          for (let j = 0; j < 3; j++) await Promise.resolve();
          if (!root.textContent.includes("word" + i)) return { missing: i, text: root.textContent };
        }
      } finally {
        window.requestAnimationFrame = raf;
      }
      return { text: root.textContent, frames };
    })()`);
    assert.equal(r.missing, undefined, `each piece drawn as it came: ${J(r)}`);
    assert.ok(r.text.includes("word19"));
    assert.ok(r.frames <= 2, `the layout pass asked for once, not once a piece: ${r.frames}`);

    // The last piece names the thread by id, and the reply ends: drawn at once, whole, and the id made a chip.
    const end = await app.run(`(async () => {
      window.__ws.set({ text: "Hello there, done. See ${thread} for the rest.", live: false });
      for (let i = 0; i < 3; i++) await Promise.resolve();
      const root = ${ROOT};
      return { text: root.textContent, streaming: root.hasAttribute('data-streaming') };
    })()`);
    assert.equal(end.streaming, false, "no longer streaming, at once");
    assert.match(end.text, /done\. See/, "the last words drawn at once, not with a frame");
    await app.until(`!!document.querySelector('#ws .ech[data-entity=${J(thread)}]')`, 20_000);

    // Plain words (nothing like an id, no link of the hub's, no chip) draw and stay as they are.
    await app.run(`(() => { const w = document.createElement('div'); w.id = 'wp'; ${BOX}.append(w); window.__wp = __pillWords.mount(w, { text: "Plain words, \`code\` and **bold**, nothing named.", thread: ${J(thread)} }); return true; })()`);
    await app.until(`!!document.querySelector('#wp [data-markdown=root]') && !document.querySelector('#wp [data-markdown=root]').classList.contains('plain')`, 20_000);
    assert.equal(await app.run(`document.querySelectorAll('#wp .ech').length`), 0);
    assert.match(await app.run(`document.querySelector('#wp [data-markdown=root]').textContent`), /Plain words, code and bold, nothing named\./);
    await app.run(`(window.__ws.stop(), window.__wp.stop(), true)`);
  } finally {
    await app.close();
  }
});
