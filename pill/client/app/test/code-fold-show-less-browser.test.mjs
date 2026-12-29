// Show less on a reply's long code (md/Words.tsx `foldCode`; thread/follow.ts `folded`), its buttons under the keyboard
// and the pointer (design/structured-content.css, thread-reading.css, peer-consult.css), and a reply to a message sent
// that ends within a button's height of the screen's foot (thread/promptAnchor.ts). The real app against a real hub.
//
//   - Show less pressed from deep in an open block, on a desktop, a tablet and a phone, in Ink and Paper: the cut block's
//     top stands clear of the question that lies over the thread's own (`.rdk`), in the first frame drawn and after; with the button itself at the screen's
//     top too. A block whose top is on screen moves nothing;
//   - at the thread's end: followed on where the cut block shows whole there, its top in the fade under that question
//     too, let go of (Jump to latest) where it does not, and never for fewer pixels than that fade is tall;
//   - Wrap, Copy and Show all: one tint, a step on from what they stand on (lighter in Ink, darker in Paper), under the
//     keyboard as under the pointer, in a reply and in the cards of a question, a late answer and a second opinion; a
//     shell block's the same; Wrap that is on, a step further the same way;
//   - 1440x1200, replies of 36 to 46 lines: each ends at the thread's end or with the way there offered, never short of
//     it with neither, and the screen never falls back up. Nor on a tablet, under a finger and a trackpad, and a phone, in
//     the replies around the one its closing fence alone (a line of code until it is whole) takes past the screen's foot.
//
//   CHROME=/path/to/chrome node --test test/code-fold-show-less-browser.test.mjs
//
// With PLAYWRIGHT_DIR (as test/code-fold-end-browser.test.mjs) the same is run in WebKit. SHOW_LESS_DIST=<built app>:
// another build's app, to see what this one changed.

import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { openApp, ownThread } from "./browser.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PW_DIR = process.env.PLAYWRIGHT_DIR;
const DIST = process.env.SHOW_LESS_DIST ?? "";

const DESKTOP = { name: "desktop", width: 1440, height: 900, finger: false };
const TABLET = { name: "tablet", width: 834, height: 1194, finger: true };
const PHONE = { name: "phone", width: 390, height: 844, finger: true };
const TRACKPAD = { ...TABLET, name: "tablet, trackpad", finger: false };
const TALL = { name: "tall", width: 1440, height: 1200, finger: false };

const code = (n) => Array.from({ length: n }, (_, i) => `const step${i} = ${i};`).join("\n");
const fence = (n) => `\`\`\`ts\n${code(n)}\n\`\`\``;
const notes = (n) => Array.from({ length: n }, (_, i) => `Note ${i + 1}: this step kept to its time.`).join("\n\n");

const MSGS = `document.querySelector('.th .msgs')`;
/** The first code block of the thread: each case has a thread of its own. */
const BLOCK = `document.querySelector('.th .msgs [data-markdown=root] [data-markdown=code-block]')`;
const MORE = `${BLOCK}?.querySelector(':scope > .pz-more')`;
/** How far down the thread's screen the question answered covers it, its fade included; 0 with none there. */
const OVER = `(() => { const d = document.querySelector('.th > .rdk[data-on] > .rdk-in'); return d ? Math.round(d.getBoundingClientRect().top + parseFloat(getComputedStyle(d, '::before').height) - ${MSGS}.getBoundingClientRect().top) : 0; })()`;
const STATE = `(() => {
  const s = ${MSGS}, t = s.getBoundingClientRect(), b = ${BLOCK}, m = ${MORE}, r = m?.getBoundingClientRect();
  return { top: Math.round(b.getBoundingClientRect().top - t.top), room: 72, over: ${OVER}, clear: 48, view: s.clientHeight, scroll: Math.round(s.scrollTop),
    gap: Math.round(s.scrollHeight - s.scrollTop - s.clientHeight), jump: !!document.querySelector('.th .desk-dn'), cut: b.hasAttribute('data-cut'), whole: b.hasAttribute('data-whole'),
    says: m?.textContent ?? null, more: r ? Math.round(r.top - t.top) : null, moreH: r ? Math.round(r.height) : null };
})()`;
/** The state in every frame as it is about to be drawn (a resize watch, after the page's own layout), until read. */
const FRAMES_ON = `(() => {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:0;top:0;height:1px;width:1px;opacity:0;pointer-events:none';
  document.body.append(box);
  const w = (window.__sl = { on: true, frames: [] });
  new ResizeObserver(() => { if (w.on && ${BLOCK}) w.frames.push(${STATE}); }).observe(box);
  let n = 0;
  const tick = () => { box.style.width = ((++n % 2) + 1) + 'px'; if (w.on) requestAnimationFrame(tick); else box.remove(); };
  requestAnimationFrame(tick);
  return true;
})()`;
const FRAMES = `(window.__sl.on = false, window.__sl.frames)`;

let app;
let member;
// The app outlives `before`: its launch takes a signal of the file's own, aborted by `after` (open-app-signal.test.mjs).
const stop = new AbortController();
before(async () => {
  app = await openApp({ width: 1440, height: 900, hover: true, room: 40, signal: stop.signal, ...(DIST ? { dist: resolve(DIST) } : {}) });
  await app.until(`!!__pill.the().status?.member`, 30_000);
  member = { kind: "member", member: await app.run(`__pill.the().status.member`) };
});
after(async () => {
  await app?.close();
  stop.abort();
});

const say = async (thread, entries, pace = { every_ms: 3, chunk: 400 }) => {
  const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", headers: { "content-type": "application/json" }, body: J({ thread, entries, ...pace }) }).then((r) => r.json());
  assert.ok(said.ok, `say: ${J(said)}`);
};
let n = 0;
/** A thread of its own (made in Chrome's page) with `entries` in it, open in `page` at its end. */
async function open(page, size, mode, entries, title = `Show less ${++n}`) {
  const { id } = await ownThread(app, title);
  if (entries.length) await say(id, [{ kind: "message", from: member, text: "Show me each step." }, ...entries]);
  await page.size(size, mode);
  await page.run(`(__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
  await page.until(`!!${MSGS} && location.hash.includes(${J(id)}) && !!document.querySelector('.th #msg')${entries.length ? ` && !!${BLOCK}` : ""}`, 30_000);
  // Opened: past the time a thread is held at its end whatever the reader does (`OPEN_MS`).
  await sleep(1_500);
  return id;
}
/** The block's button put `at` px down the thread's screen, as a reader scrolls there. */
async function buttonTo(page, at) {
  for (let i = 0; i < 80; i++) {
    const s = await page.run(STATE);
    const by = s.more - at;
    if (Math.abs(by) <= 1 || (by > 0 && s.gap <= 1) || (by < 0 && s.scroll <= 0)) break;
    await page.scroll(Math.max(-400, Math.min(400, by)));
    await sleep(60);
  }
  await sleep(500);
  return page.run(STATE);
}
/** The block opened by Show all, wherever the thread stands. */
async function opened(page) {
  await buttonTo(page, 200);
  await page.press(MORE);
  await page.until(`${MORE}?.textContent === 'Show less'`, 5_000);
  await sleep(300);
}
/** Show less pressed: as it was, in every frame from the first the block is cut in, and at rest. */
async function less(page) {
  const was = await page.run(STATE);
  assert.equal(was.says, "Show less", J(was));
  await page.run(FRAMES_ON);
  await page.press(MORE);
  await page.until(`${BLOCK}.hasAttribute('data-cut')`, 5_000);
  await sleep(900);
  // A busy machine may draw two or three frames a second: waited for, then read.
  await page.until(`window.__sl.frames.filter((f) => f.cut).length > 3`, 10_000);
  const frames = (await page.run(FRAMES)).filter((f) => f.cut);
  assert.ok(frames.length > 3, `${frames.length} frames drawn`);
  return { was, frames, left: await page.run(STATE) };
}
/** In every frame drawn, the block's top just under what covers the thread's own: its header whole, Wrap and Copy too. */
const shown = ({ was, frames, left }, what) => {
  const off = frames.filter((f) => Math.abs(f.top - f.room) > 1);
  assert.deepEqual(off.slice(0, 3), [], `${what}: the block's top just under what covers the thread's own, in every frame: ${J({ was, left })}`);
  assert.ok(Math.abs(left.top - left.room) <= 1 && left.cut, `${what}: and left there: ${J({ was, left })}`);
  assert.ok(left.over > 0 && left.top >= left.over - 1, `${what}: nothing of the block under the question that lies there: ${J(left)}`);
};

function checks(page, sizes) {
  for (const size of sizes) {
    for (const mode of ["ink", "paper"]) {
      test(`${size.name} ${size.width}x${size.height}, ${mode}: Show less from deep in an open block keeps its top on screen`, async () => {
        await open(page(), size, mode, [{ kind: "text", text: `The steps:\n\n${fence(130)}\n\n${notes(60)}` }]);
        await opened(page());
        const deep = await buttonTo(page(), (await page().run(STATE)).view - 120);
        assert.ok(deep.top < -500, `deep in it: ${J(deep)}`);
        shown(await less(page()), "the button at the screen's foot");

        // The button itself across the top of the screen: what the thread holds in place is the button then.
        await opened(page());
        await buttonTo(page(), -8);
        shown(await less(page()), "the button at the screen's top");
      });
    }

    test(`${size.name} ${size.width}x${size.height}: at the thread's end, Show less follows on where the cut block shows there, and lets go where it does not`, async () => {
      const atEnd = async (after, height = size.height) => {
        await open(page(), { ...size, height }, "ink", [{ kind: "text", text: `The steps:\n\n${fence(130)}\n\n${after}` }]);
        await opened(page());
        // Opened at the thread's end, it may be followed there still.
        if (await page().run(`!!document.querySelector('.th .desk-dn')`)) await page().press(`document.querySelector('.th .desk-dn')`);
        await page().until(`(() => { const s = ${STATE}; return s.gap <= 2 && !s.jump; })()`, 10_000);
        await sleep(400);
        return less(page());
      };
      const near = await atEnd("That is all of it.");
      // Where its top would stand with the thread at its end. A phone's screen may have no room for the whole of it under
      // the question that lies there: the end is let go of there, its top shown.
      const ends = near.left.top - near.left.gap;
      const follows = ({ was, frames, left }, what) => {
        assert.ok(left.gap <= 2 && !left.jump && left.cut, `${what}: still followed: ${J({ was, left })}`);
        assert.deepEqual(frames.filter((f) => f.gap > 2 || f.jump).slice(0, 3), [], `${what}: at its end in every frame: ${J({ was, left })}`);
      };
      const letGo = (l, what) => {
        shown(l, what);
        assert.ok(l.left.jump && l.left.gap >= l.left.room - l.left.clear - 1, `${what}: Jump to latest offered, with somewhere to jump: ${J(l.left)}`);
      };
      console.log(`${size.name} ${size.width}x${size.height}: a short last line, the block's top ${ends}px down at the thread's end`);
      assert.ok(ends >= near.left.clear || size === PHONE, `room for the whole of it: ${J(near.left)}`);
      if (ends >= near.left.clear) follows(near, "a short last line");
      else letGo(near, "no room for the whole of it at the end");

      // The screen as tall as leaves its top `want` px down there. A tablet's is taller than the whole cut thread, whose top
      // stays where it is until the screen is short enough for it to fill: the first tries there find only that.
      const ending = async (want) => {
        let height = size.height + want - ends;
        for (let i = 0; ; i++) {
          const l = await atEnd("That is all of it.", height), off = want - (l.left.top - l.left.gap);
          if (Math.abs(off) <= 2) return l;
          assert.ok(i < 5, `its top ${want}px down at the end, ${height} tall: ${J(l.left)}`);
          height += off;
        }
      };
      // In the fade under that question, its header and its code clear of it; then under the question's own line.
      const soft = await ending(56);
      assert.equal(soft.left.over, soft.left.room, `the question lies there: ${J(soft.left)}`);
      follows(soft, "its top in the fade");
      letGo(await ending(36), "its top under the question's own line");

      const far = await atEnd(notes(Math.floor(((await page().run(STATE)).view - 160) / 40)));
      shown(far, "its end below");
      assert.ok(far.left.gap > 2 && far.left.jump, `Jump to latest offered: ${J(far.left)}`);
    });
  }

  test("a block whose top is on screen: Show less moves nothing", async () => {
    await open(page(), TALL, "ink", [{ kind: "text", text: `The steps:\n\n${fence(36)}\n\n${notes(60)}` }]);
    await opened(page());
    const at = await buttonTo(page(), 800);
    assert.ok(at.top > at.room, `its top on screen: ${J(at)}`);
    const { was, frames, left } = await less(page());
    assert.deepEqual(frames.filter((f) => f.top !== was.top || f.scroll !== was.scroll).slice(0, 3), [], `nothing moved: ${J({ was, left })}`);
  });
}

// ---- Wrap, Copy and Show all: their tint ----

/** A shell block after the code: its Wrap, Copy and Run take the same step. */
const SHELL = "\n\nThen:\n\n```sh\n./rollout.sh --all\n```";
const REPLY = `A reply:\n\n${fence(60)}${SHELL}`;
const now = Date.now();
/** Another thread, as the cards name it: none of this hub's. */
const PEER = "thr_01M9DF68C0KN5V8R26FZKNZVJ9";
const CARDS = [
  { kind: "peer_ask", ask_id: "pask_less1", direction: "outgoing", peer_thread: PEER, peer_label: "Gateway work", question: "Which steps does it run?", blocking: true, asked_at: now - 40_000, wait_ms: 300_000, woke: false, state: "answered", answer: `These:\n\n${fence(60)}${SHELL}`, answered_at: now - 6_000 },
  { kind: "peer_answer", ask_id: "pask_less2", peer_thread: PEER, peer_label: "Gateway work", arrival: "late", answer: `These, later:\n\n${fence(60)}${SHELL}` },
  { kind: "consult", consult_id: "cst_00aa11bb22cc33dd", model: "gpt-6.1-sol", harness: "codex", effort: "high", question: "Is the order right?", blocking: true, state: "done", started_at: now - 74_000, duration_ms: 72_000, answer: `Yes:\n\n${fence(60)}${SHELL}` },
];
/** A step past the control's own tone, where a painted card's code stands on it. */
const PAST = "color-mix(in srgb, var(--u-text) 8%, var(--u-control))";
const WHERE = {
  "a reply": { in: ".th .msgs .txb", on: "var(--u-panel)", tint: "var(--u-control)" },
  "a question's answer": { in: ".th .msgs .peer:not(.lt)", on: "var(--u-control)", tint: PAST },
  "a late answer": { in: ".th .msgs .peer.lt", on: "var(--u-panel)", tint: "var(--u-control)" },
  "a second opinion": { in: ".th .msgs .cns", on: "var(--u-control)", tint: PAST },
};
const BUTTONS = ["button.u-wrap", "button.u-copy", ".pz-more"];
/** A color as the page draws it: the token's own, read off a box painted in it beside the block. */
const PAINT = `((at, v) => { const p = document.createElement('i'); p.style.background = v; at.append(p); const c = getComputedStyle(p).backgroundColor; p.remove(); return c; })`;

/** How light a computed color is, 0 to 1: `rgb(…)`, or the `color(srgb …)` a mix computes to. */
const light = (c) => c.match(/[\d.]+/g).slice(0, 3).reduce((sum, v) => sum + Number(v) / (c.startsWith("rgb") ? 255 : 1), 0) / 3;

/** The fade of a control's fill over: nothing running in two frames on end. By the clock alone it may be over while the
 *  color read is still the last frame's drawn (WebKit, a few frames a second): the second frame draws where it ends. */
const faded = async (page, b) => {
  const over = await page.run(`(async () => {
    const by = performance.now() + 15_000;
    for (let still = 0; still < 2; ) {
      if (performance.now() > by) return false;
      await new Promise((drawn) => requestAnimationFrame(drawn));
      still = ${b}.getAnimations().every((a) => a.playState === 'finished') ? still + 1 : 0;
    }
    return true;
  })()`);
  assert.ok(over, `a fade still running after 15s: ${b}`);
};

async function tints(page, mode, { must = false } = {}) {
  await open(page, DESKTOP, mode, [{ kind: "text", text: REPLY }, ...CARDS]);
  // Headless WebKit on Linux may say it has no pointer that hovers: a hover's tint is then never drawn there (Chrome's is).
  const hover = await page.run(`matchMedia('(hover: hover)').matches`);
  assert.ok(hover || !must, "a pointer that hovers");
  if (!hover) console.log(`${mode}: no pointer that hovers here, the keyboard's tint alone is read`);
  await page.until(`${J(Object.values(WHERE).map((w) => w.in))}.every((s) => !!document.querySelector(s + ' [data-markdown=code-block] > .pz-more') || !!document.querySelector(s + ' [data-markdown=code-block]'))`, 20_000);
  // Each card's answer whole, its code's Show all under it.
  await page.run(`(() => { for (const b of document.querySelectorAll('.th .msgs :is(.peer-more,.cns-more)[aria-expanded=false]')) b.click(); return true; })()`);
  await page.until(`${J(Object.values(WHERE).map((w) => w.in))}.every((s) => !!document.querySelector(s + ' [data-markdown=code-block] > .pz-more'))`, 10_000);
  // Scrolled up as a reader does: at its end, the thread would go back there from each button brought into sight.
  await page.scroll(-300);
  await page.until(`!!document.querySelector('.th .desk-dn')`, 5_000);
  await sleep(1_300);
  for (const [what, where] of Object.entries(WHERE)) {
    const at = `${mode}, ${what}`;
    const block = `document.querySelector(${J(`${where.in} [data-markdown=code-block]`)})`;
    const want = await page.run(`(() => { const b = ${block}; return { on: ${PAINT}(b, ${J(where.on)}), tint: ${PAINT}(b, ${J(where.tint)}), block: getComputedStyle(b).backgroundColor }; })()`);
    assert.equal(want.block, want.on, `${at}: what the code stands on`);
    // Toward the words, never back to the ground: how far a fill has stepped on from the block.
    const past = (fill) => (light(fill) - light(want.on)) * (mode === "ink" ? 1 : -1);
    assert.ok(past(want.tint) > 0.02, `${at}: a step on from it: ${J(want)}`);
    const shell = await page.run(`(() => { const k = document.querySelector(${J(`${where.in} .cbk`)}), run = k?.querySelector('.cbp'); return k && { on: getComputedStyle(k).backgroundColor, tint: ${PAINT}(k.querySelector('.cbhd'), 'var(--step)'), run: run ? getComputedStyle(run).backgroundColor : null }; })()`);
    assert.deepEqual([shell?.on, shell?.tint, shell?.run ?? want.tint], [want.on, want.tint, want.tint], `${at}: a shell block's the same: ${J({ want, shell })}`);
    for (const sel of BUTTONS) {
      const b = `${block}.querySelector(${J(sel)})`;
      const look = () => page.run(`(() => { const c = getComputedStyle(${b}); return { fill: c.backgroundColor, ink: c.color, text: ${PAINT}(${block}, 'var(--u-text)'), ring: c.outlineStyle, shadow: c.boxShadow, border: c.borderTopWidth, clip: c.backgroundClip, radius: parseFloat(c.borderTopLeftRadius), h: ${b}.getBoundingClientRect().height, seen: ${b}.matches(':focus-visible'), hovered: ${b}.matches(':hover'), hovers: matchMedia('(hover: hover)').matches }; })()`);
      await page.run(`(${b}.scrollIntoView({ block: 'center' }), true)`);
      await page.away();
      await sleep(250);
      await faded(page, b);
      const rest = await look();
      assert.equal(rest.fill, "rgba(0, 0, 0, 0)", `${at}, ${sel} at rest: ${J(rest)}`);
      await page.keyed(b);
      await sleep(300);
      await faded(page, b);
      const keyed = await look();
      assert.ok(keyed.seen, `${at}, ${sel}: the keyboard on it: ${J(keyed)}`);
      assert.deepEqual([keyed.fill, keyed.ink, keyed.ring, keyed.border], [want.tint, keyed.text, "none", "0px"], `${at}, ${sel} under the keyboard: ${J({ want, keyed })}`);
      assert.ok(keyed.radius >= keyed.h / 2, `${at}, ${sel}: a pill: ${J(keyed)}`);
      await page.run(`(${b}.blur(), true)`);
      if (hover) {
        // Aimed again until it is there: a turn above measured, or a card's words settling, moves the button away.
        for (let i = 0; i < 20 && !(await page.run(`${b}.matches(':hover')`)); i++) {
          await page.run(`(${b}.scrollIntoView({ block: 'center' }), true)`);
          await page.over(b);
          await sleep(150);
        }
        await sleep(300);
        await faded(page, b);
        const over = await look();
        assert.ok(over.hovered, `${at}, ${sel}: the pointer on it: ${J(over)}`);
        assert.deepEqual([over.fill, over.ink], [want.tint, over.text], `${at}, ${sel} under the pointer: ${J({ want, over })}`);
        await page.away();
      }
    }
    // Wrap that is on stands on the tint: the keyboard on it is a step further.
    const wrap = `${block}.querySelector('button.u-wrap')`;
    await page.run(`(${wrap}.click(), ${wrap}.blur(), true)`);
    await sleep(300);
    await faded(page, wrap);
    const on = await page.run(`getComputedStyle(${wrap}).backgroundColor`);
    assert.equal(on, want.tint, `${at}: Wrap on`);
    await page.keyed(wrap);
    await sleep(300);
    await faded(page, wrap);
    const keyed = await page.run(`getComputedStyle(${wrap}).backgroundColor`);
    assert.ok(past(keyed) > past(on) + 0.02, `${at}: the keyboard on it, a step further from the block: ${J({ block: want.on, on, keyed })}`);
    await page.run(`(${wrap}.click(), ${wrap}.blur(), true)`);
  }
}

// ---- A reply that ends near the screen's foot ----

const SENT = `(() => {
  const s = ${MSGS}, t = s.getBoundingClientRect(), me = [...s.querySelectorAll(':scope > article.me')].pop(), b = ${BLOCK};
  return { me: me ? Math.round(me.getBoundingClientRect().top - t.top) : null, anchor: s.dataset.anchor ?? null, reach: s.querySelector(':scope > .th-reach')?.getAttribute('data-reach') ?? null, scroll: Math.round(s.scrollTop), view: s.clientHeight,
    gap: Math.round(s.scrollHeight - s.scrollTop - s.clientHeight), jump: !!document.querySelector('.th .desk-dn'), lines: b?.querySelector('pre code')?.textContent.replace(/\\n$/, '').split('\\n').length ?? 0,
    foot: (() => { const e = [...s.children].findLast((c) => !['absolute', 'fixed'].includes(getComputedStyle(c).position) && c.getBoundingClientRect().height); return Math.round(t.bottom - e.getBoundingClientRect().bottom - parseFloat(getComputedStyle(s).paddingBottom)); })(),
    line: b ? parseFloat(getComputedStyle(b.querySelector('pre code')).lineHeight) : 0,
    live: !!b?.closest('[data-markdown=root]').hasAttribute('data-streaming'), says: b?.querySelector(':scope > .pz-more')?.textContent ?? null };
})()`;

async function nearFoot(page, lines, size = TALL) {
  const id = await open(page, size, "ink", [], `Near the foot ${lines} ${++n}`);
  const earlier = Array.from({ length: 40 }, (_, i) => `Host ${i + 1} is on the old release, healthy, with room beside it for the new one.`).join("\n\n");
  await say(id, [{ kind: "message", from: member, text: "Is every host ready?" }, { kind: "text", text: earlier }]);
  await page.until(`(() => { const s = ${MSGS}; return s.textContent.includes('Host 40 ') && s.scrollHeight > s.clientHeight * 1.5 && s.scrollHeight - s.scrollTop - s.clientHeight <= 2; })()`, 30_000);
  await sleep(1_500);
  await page.type(`Show me ${lines} lines of code that roll out the release`);
  await page.press(`document.querySelector('.th .sendc .snd')`);
  await page.until(`(() => { const s = ${SENT}; return s.lines > 1 && s.live; })()`, 30_000);
  await page.run(FRAMES_ON.replace(STATE, SENT));
  await page.until(`(() => { const s = ${SENT}; return s.lines >= ${lines} && !s.live && !['running', 'queued'].includes(__pill.the().row('thread', ${J(id)})?.state); })()`, 120_000);
  await sleep(1_500);
  return { frames: await page.run(FRAMES), left: await page.run(SENT) };
}

/** What went wrong at the foot, if anything, the reply of `lines` lines over. */
function footed(lines, { frames, left }) {
  const last = frames.findLastIndex((f) => f.live);
  const scrolls = frames.slice(last).map((f) => f.scroll);
  const said = { lines, left, scrolls: scrolls.filter((s, i) => i === 0 || s !== scrolls[i - 1]) };
  console.log(`near the foot: ${J(said)}`);
  const wrong = [];
  // Short of its end with nothing said: the thread's last words out of sight and no way to them.
  if (left.gap > 2 && !left.jump && !left.reach) wrong.push({ why: "short of its end", ...said });
  if (left.says && !left.jump && left.gap > 2) wrong.push({ why: "Show less below the fold, no way there", ...said });
  if (scrolls.some((s, i) => i > 0 && s < scrolls[i - 1] - 1)) wrong.push({ why: "fell back up", ...said });
  return wrong;
}

function feet(page) {
  for (const size of [TABLET, TRACKPAD, PHONE]) {
    test(`${size.name} (${size.width}x${size.height}), the replies about as long as the screen: the screen never falling back up`, async () => {
      // The room a short reply leaves as it streams says how many lines would fill it.
      const short = (await nearFoot(page(), 6, size)).frames.findLast((f) => f.live && f.lines > 1);
      assert.ok(short?.anchor === "anchored" && short.foot > 0 && short.line > 0, `held, with room below: ${J(short)}`);
      const full = short.lines + Math.floor(short.foot / short.line);
      const wrong = [];
      for (let lines = full - 2; lines <= full + 1; lines++) wrong.push(...footed(lines, await nearFoot(page(), lines, size)));
      assert.deepEqual(wrong, []);
    });
  }

  test("1440x1200, replies of 36 to 46 lines: at the thread's end or with the way there offered, the screen never falling back up", async () => {
    const wrong = [];
    for (let lines = 36; lines <= 46; lines++) {
      wrong.push(...footed(lines, await nearFoot(page(), lines)));
    }
    assert.deepEqual(wrong, []);
  });
}

describe("in Chrome", () => {
  let touched = false;
  const centre = (el) => app.run(`(() => { const r = (${el}).getBoundingClientRect(), s = (${el}).closest('.msgs')?.getBoundingClientRect(), top = Math.max(r.top, s?.top ?? 0), foot = Math.min(r.bottom, s?.bottom ?? innerHeight); return { x: r.left + Math.min(r.width / 2, 60), y: (top + foot) / 2 }; })()`);
  const page = {
    run: (e) => app.run(e),
    until: (e, ms) => app.until(e, ms),
    size: async ({ width, height, finger }, mode) => {
      if (touched && !finger) await app.renew();
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
      if (finger) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
      }
      touched = finger;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .app') && !!__pill.the().status?.member`, 30_000);
    },
    scroll: async (dy) => {
      const at = await app.run(`(() => { const r = ${MSGS}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 200) }; })()`);
      await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY: dy });
    },
    press: async (el) => {
      const p = await centre(el);
      if (touched) {
        await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
        await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } else for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, ...p, button: "left", clickCount: 1 });
    },
    type: async (text) => {
      await app.run(`(() => { const m = document.querySelector('.th #msg'); m.focus(); m.__api.focus(); return true; })()`);
      await app.send("Input.insertText", { text });
      await app.until(`document.querySelector('.th #msg').textContent.includes(${J(text)})`, 5_000);
    },
    keyed: (el) => app.run(`((${el}).focus({ preventScroll: true, focusVisible: true }), true)`),
    over: async (el) => app.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...(await centre(el)) }),
    away: () => app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 }),
  };
  checks(() => page, [DESKTOP, TABLET, PHONE]);
  for (const mode of ["ink", "paper"]) test(`${mode}: Wrap, Copy and Show all take one tint, under the keyboard as under the pointer, in a reply and in every card`, () => tints(page, mode, { must: true }));
  feet(() => page);
});

describe("in WebKit", { skip: !PW_DIR && "PLAYWRIGHT_DIR is not set" }, () => {
  let browser;
  let ctx;
  let p;
  let finger = null;
  const page = {
    run: (e) => p.evaluate(e),
    until: async (e, ms = 10_000) => (await p.waitForFunction(e, null, { timeout: ms, polling: 50 })).jsonValue(),
    size: async (size, mode) => {
      if (finger !== size.finger) {
        await ctx?.close();
        ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, hasTouch: size.finger, isMobile: size.finger });
        p = await ctx.newPage();
        await p.addInitScript(() => void (globalThis.__PILL_TEST__ = true));
        finger = size.finger;
      }
      await p.setViewportSize({ width: size.width, height: size.height });
      await p.goto(`http://127.0.0.1:${app.port}/?mode=${mode}`);
      await page.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .app') && !!__pill.the().status?.member`, 60_000);
    },
    // A phone's WebKit takes no wheel from Playwright: scrolled as a script does there.
    scroll: async (dy) => {
      if (finger) return p.evaluate(`(${MSGS}.scrollTop += ${dy}, true)`);
      const at = await p.evaluate(`(() => { const r = ${MSGS}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 200) }; })()`);
      await p.mouse.move(at.x, at.y);
      await p.mouse.wheel(0, dy);
    },
    press: async (el) => {
      const at = await p.evaluate(`(() => { const r = (${el}).getBoundingClientRect(), s = (${el}).closest('.msgs')?.getBoundingClientRect(), top = Math.max(r.top, s?.top ?? 0), foot = Math.min(r.bottom, s?.bottom ?? innerHeight); return { x: r.left + Math.min(r.width / 2, 60), y: (top + foot) / 2 }; })()`);
      if (finger) await p.touchscreen.tap(at.x, at.y);
      else await p.mouse.click(at.x, at.y);
    },
    type: async (text) => {
      await p.evaluate(`(() => { const m = document.querySelector('.th #msg'); m.focus(); m.__api.focus(); return true; })()`);
      await p.keyboard.insertText(text);
      await page.until(`document.querySelector('.th #msg').textContent.includes(${J(text)})`, 5_000);
    },
    // A focus after a key is the keyboard's (`:focus-visible`).
    keyed: async (el) => {
      await p.keyboard.press("Shift");
      await p.evaluate(`((${el}).focus({ preventScroll: true, focusVisible: true }), true)`);
    },
    over: async (el) => {
      const at = await p.evaluate(`(() => { const r = (${el}).getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2 }; })()`);
      await p.mouse.move(at.x, at.y);
    },
    away: () => p.mouse.move(2, 2),
  };
  before(async () => {
    const { webkit } = createRequire(join(resolve(PW_DIR), "package.json"))("playwright");
    browser = await webkit.launch();
    console.log(`webkit ${browser.version()}`);
  });
  after(async () => {
    await browser?.close();
  });
  checks(() => page, [DESKTOP, TABLET, PHONE]);
  for (const mode of ["ink", "paper"]) test(`${mode}: Wrap, Copy and Show all take one tint, under the keyboard as under the pointer, in a reply and in every card`, () => tints(page, mode));
  feet(() => page);
});
