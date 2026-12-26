// A reply that ends in a long code block, in the real app against a real hub, told by the stand-in node as a harness's
// is (md/Words.tsx `foldCode`, `readBlocks`; thread/heldEnd.ts). The page is the app's own, with its long list and its
// follow, which the mounted words of test/thread-reading-browser.test.mjs have not:
//
//   - a reader scrolled up into the block as it streams keeps their lines where they are as the reply ends, on the
//     closing fence, on a line after it, or with a command right after it (its own part of the reply, `Reply.tsx`);
//     the block stays whole, with Show less;
//   - a reader who never scrolled up is left at the end with the block cut, on a page drawing slow frames too;
//   - a reader who presses, clicks or puts the focus in the block as it streams stays where they are (the renderer takes
//     the focus off with every piece, and Chrome lays the page out as it does), and one still holding that press as the
//     reply ends keeps the block whole under the pointer, and is taken to the end once they let go.
//
// Between the reading taken before the end and the one after it, nothing is evaluated in the page: a layout forced by
// the test would be one more than the app's own.
//
//   CHROME=/path/to/chrome node --test test/code-fold-end-browser.test.mjs
//
// With PLAYWRIGHT_DIR (a folder with playwright in its node_modules and its WebKit installed, as
// test/webkit-qa/boat.sh sets it up) the same is run in WebKit, on the same hub.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { openApp, ownThread } from "./browser.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PW_DIR = process.env.PLAYWRIGHT_DIR;

const LINES = 130;
const code = Array.from({ length: LINES }, (_, i) => `const step${i} = ${i};`).join("\n");
const ENDS = {
  "on the closing fence": "",
  "on a line after it": "\n\nThat is all of it.",
  "on a command after it": "\n\n```sh\nmake release\n```",
};
const reply = (tag, end) => `The steps (${tag}):\n\n\`\`\`ts\n${code}\n\`\`\`${ENDS[end]}`;

const ROOT = (tag) => `[...document.querySelectorAll('.th .msgs [data-markdown=root]')].find((r) => r.textContent.includes('(${tag})'))`;
/** Whether the reply is still arriving: the renderer marks the words' own root. */
const LIVE = (tag) => `!!${ROOT(tag)}?.hasAttribute('data-streaming')`;
const BLOCK = (tag) => `${ROOT(tag)}?.querySelector('[data-markdown=code-block]')`;
const COUNT = (tag) => `(${BLOCK(tag)}?.querySelector('pre code')?.textContent.split('\\n').length ?? 0)`;
const STATE = (tag) => `(() => {
  const s = document.querySelector('.th .msgs'), b = ${BLOCK(tag)}, p = b.querySelector(':scope > pre'), t = s.getBoundingClientRect(), r = p.getBoundingClientRect();
  return { lines: ${COUNT(tag)}, topLine: Math.round((t.top - r.top) / parseFloat(getComputedStyle(p).lineHeight)) + 1, preTop: Math.round(r.top - t.top), preH: p.clientHeight,
    gap: Math.round(s.scrollHeight - s.scrollTop - s.clientHeight), cut: b.hasAttribute('data-cut'), whole: b.hasAttribute('data-whole'),
    says: b.querySelector(':scope > .pz-more')?.textContent ?? null, jump: !!document.querySelector('.th .desk-dn'), live: ${LIVE(tag)} };
})()`;

let app;
let member;
// The app outlives `before`: its launch takes a signal of the file's own, aborted by `after` (open-app-signal.test.mjs).
const stop = new AbortController();
before(async () => {
  app = await openApp({ width: 1440, height: 900, hover: true, room: 40, signal: stop.signal });
  await app.until(`!!__pill.the().status?.member`, 30_000);
  member = { kind: "member", member: await app.run(`__pill.the().status.member`) };
});
after(async () => {
  await app?.close();
  stop.abort();
});

const say = async (thread, entries, pace = {}) => {
  const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", headers: { "content-type": "application/json" }, body: J({ thread, entries, ...pace }) }).then((r) => r.json());
  assert.ok(said.ok, `say: ${J(said)}`);
};

/** A place in the block's code, 200px down the thread: where a press lands on its words. */
const IN_CODE = (tag) => `(() => { const s = document.querySelector('.th .msgs').getBoundingClientRect(), p = ${BLOCK(tag)}.querySelector(':scope > pre').getBoundingClientRect(); return { x: Math.round(p.left + 90), y: Math.round(s.top + 200) }; })()`;

/**
 * The checks, on a page that can `run`, `until`, turn the wheel over the thread (`wheel`), and put the main button down
 * at a place (`down`) and let it go there (`up`).
 */
function checks(page) {
  let n = 0;
  /** A thread of its own (made in Chrome's page), open in `page` with a turn in it. */
  const open = async () => {
    const { id } = await ownThread(app, `Fold end ${++n} ${Date.now()}`);
    await say(id, [{ kind: "message", from: member, text: "Is it ready?" }, { kind: "text", text: "Yes." }]);
    await page().run(`(__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
    await page().until(`document.querySelectorAll('.th .msgs > [data-k]').length > 0 && document.querySelector('.th .msgs').textContent.includes('Yes.')`, 30_000);
    // Opened: past the time a thread is held at its end whatever the reader does (`OPEN_MS`).
    await sleep(1_500);
    return id;
  };

  /** A long block streaming in a thread of its own, 75 lines in; `told` settles as the reply has ended. */
  const streaming = async (what, end) => {
    const id = await open();
    const tag = `${what} ${n}`;
    let trouble = null;
    const told = say(id, [{ kind: "message", from: member, text: "Show me each step." }, { kind: "text", text: reply(tag, end) }], { every_ms: 60, chunk: 12 }).catch((e) => (trouble = e));
    await page().until(`${COUNT(tag)} >= 75`, 60_000);
    return { tag, ended: async () => { await told; if (trouble) throw trouble; } };
  };
  /** Turned up until the block's line 38 or one above it is at the top of the screen. */
  const readUp = async (tag) => {
    for (let i = 0; i < 60 && (await page().run(STATE(tag))).topLine > 38; i++) {
      await page().wheel(-100);
      await sleep(30);
    }
    await sleep(400);
  };

  for (const end of Object.keys(ENDS)) {
    test(`pressed in the block as it streams and held, the reply ends ${end}: the code stays under the pointer`, async () => {
      const { tag, ended } = await streaming("held", end);
      const at = await page().run(IN_CODE(tag));
      const before = await page().run(STATE(tag));
      assert.ok(before.live && before.whole && before.gap <= 60 && !before.jump, `followed as it streams: ${J(before)}`);
      await page().down(at);
      try {
        await sleep(600);
        const held = await page().run(STATE(tag));
        // The pieces already in as the press came are still caught up with: a few lines, never the block's own height.
        assert.ok(held.live && Math.abs(held.preTop - before.preTop) <= 120, `pressed, moved by ${held.preTop - before.preTop}px: ${J({ before, held })}`);
        await sleep(600);
        const still = await page().run(STATE(tag));
        assert.ok(still.live && still.lines > held.lines && still.whole, `more came while it was held: ${J({ held, still })}`);
        assert.ok(Math.abs(still.preTop - held.preTop) <= 2, `held, moved by ${still.preTop - held.preTop}px: ${J({ held, still })}`);
        await ended();
        await sleep(2_000);
        const left = await page().run(STATE(tag));
        assert.equal(left.live, false, J(left));
        assert.deepEqual([left.whole, left.cut, left.says], [true, false, "Show less"], `still whole: ${J({ still, left })}`);
        assert.ok(Math.abs(left.preTop - still.preTop) <= 2, `the reply ended, moved by ${left.preTop - still.preTop}px: ${J({ still, left })}`);
      } finally {
        // Let go whatever was found: a button left down would be the next test's too.
        await page().up(at);
      }
      await sleep(600);
      const after = await page().run(STATE(tag));
      assert.ok(after.gap <= 2 && !after.jump && after.whole, `let go of: at its end, the block still whole: ${J(after)}`);
    });
  }

  test("scrolled up, a click in the block as it streams: the lines read stay where they are", async () => {
    const { tag, ended } = await streaming("click", "on the closing fence");
    await readUp(tag);
    const before = await page().run(STATE(tag));
    assert.ok(before.live && before.jump && before.whole, `scrolled up into the block as it streams: ${J(before)}`);
    const at = await page().run(IN_CODE(tag));
    await page().down(at);
    await page().up(at);
    await sleep(800);
    const left = await page().run(STATE(tag));
    assert.ok(left.live && left.lines > before.lines, `more came after it: ${J({ before, left })}`);
    assert.ok(Math.abs(left.preTop - before.preTop) <= 2, `the lines read moved by ${left.preTop - before.preTop}px: ${J({ before, left })}`);
    await ended();
  });

  for (const [what, sel] of [["the code", ":scope > pre"], ["its Copy", ".u-copy"]]) {
    test(`the focus put on ${what} as the block streams, with no press: the thread follows on`, async () => {
      const { tag, ended } = await streaming("focus", "on the closing fence");
      const took = await page().run(`(() => { const b = ${BLOCK(tag)}, el = b.querySelector(${J(sel)}), f = el.matches('button, pre') ? el : el.querySelector('button'); f.focus({ preventScroll: true }); return document.activeElement === f; })()`);
      assert.ok(took, `${what} takes the focus`);
      await sleep(800);
      const left = await page().run(STATE(tag));
      assert.ok(left.live && left.whole && left.gap <= 60 && !left.jump, `still followed: ${J(left)}`);
      await ended();
      await sleep(2_000);
      const done = await page().run(STATE(tag));
      assert.ok(!done.live && done.cut && done.gap <= 2 && !done.jump, `followed to its end, the block cut: ${J(done)}`);
    });
  }

  for (const end of Object.keys(ENDS)) {
    test(`read back up in the block, the reply ends ${end}: the lines read stay where they are`, async () => {
      const { tag, ended } = await streaming("up", end);
      await readUp(tag);
      const before = await page().run(STATE(tag));
      assert.ok(before.live && before.lines < LINES - 5 && before.jump && before.topLine >= 28 && before.topLine <= 38 && before.whole, `scrolled up into the block as it streams: ${J(before)}`);
      await ended();
      await sleep(2_000);
      const left = await page().run(STATE(tag));
      assert.equal(left.live, false, J(left));
      assert.deepEqual([left.whole, left.cut, left.says], [true, false, "Show less"], `still whole: ${J({ before, left })}`);
      assert.ok(Math.abs(left.preTop - before.preTop) <= 2, `the lines read moved by ${left.preTop - before.preTop}px: ${J({ before, left })}`);
      assert.equal(left.jump, true, "still read further up");
    });

    test(`followed on slow frames, the reply ends ${end}: the block is cut, the thread at its end`, async () => {
      for (let round = 0; round < 3; round++) {
        const id = await open();
        const tag = `slow ${n}`;
        // Every frame held up by 100 ms, as a busy machine's: pieces are drawn with no frame between them.
        await page().run(`(() => { const s = (window.__slow = { on: true, frames: 0 }); const tick = () => { if (!s.on) return; s.frames++; const t = performance.now(); while (performance.now() - t < 100); requestAnimationFrame(tick); }; requestAnimationFrame(tick); return true; })()`);
        try {
          await say(id, [{ kind: "message", from: member, text: "Show me each step." }, { kind: "text", text: reply(tag, end) }], { every_ms: 20, chunk: 16 });
          await page().until(`!!${BLOCK(tag)} && ${COUNT(tag)} >= ${LINES} && !(${LIVE(tag)})`, 60_000);
          await sleep(1_500);
        } finally {
          await page().run(`(window.__slow.on = false, true)`);
        }
        await sleep(600);
        const left = await page().run(STATE(tag));
        assert.deepEqual([left.cut, left.whole, left.says], [true, false, `Show all ${LINES} lines`], `round ${round + 1}: cut: ${J(left)}`);
        assert.ok(left.gap <= 2 && !left.jump, `round ${round + 1}: at its end: ${J(left)}`);
      }
    });
  }
}

describe("in Chrome", () => {
  const page = {
    run: (e) => app.run(e),
    until: (e, ms) => app.until(e, ms),
    wheel: async (dy) => {
      const at = await app.run(`(() => { const r = document.querySelector('.th .msgs').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 200) }; })()`);
      await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY: dy });
    },
    down: (at) => app.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 }),
    up: (at) => app.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", buttons: 0, clickCount: 1 }),
  };
  checks(() => page);
});

describe("in WebKit", { skip: !PW_DIR && "PLAYWRIGHT_DIR is not set" }, () => {
  let browser;
  let page;
  before(async () => {
    const { webkit } = createRequire(join(resolve(PW_DIR), "package.json"))("playwright");
    browser = await webkit.launch();
    const ctx = await browser.newContext({ viewport: { width: 1194, height: 834 } });
    const p = await ctx.newPage();
    await p.addInitScript(() => void (globalThis.__PILL_TEST__ = true));
    await p.goto(`http://127.0.0.1:${app.port}/`);
    page = {
      run: (e) => p.evaluate(e),
      until: (e, ms = 10_000) => p.waitForFunction(e, null, { timeout: ms, polling: 50 }),
      wheel: async (dy) => {
        const at = await p.evaluate(`(() => { const r = document.querySelector('.th .msgs').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 200) }; })()`);
        await p.mouse.move(at.x, at.y);
        await p.mouse.wheel(0, dy);
      },
      down: async (at) => {
        await p.mouse.move(at.x, at.y);
        await p.mouse.down();
      },
      up: () => p.mouse.up(),
    };
    await page.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && !!__pill.the().status?.member`, 60_000);
    console.log(`webkit ${browser.version()}`);
  });
  after(async () => {
    await browser?.close();
  });
  checks(() => page);
});
