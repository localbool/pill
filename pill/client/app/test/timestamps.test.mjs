// When each part of a thread happened, as a person reads it, against a real hub and the stand-in node (demo/seed.mjs
// `timesReply`, `liveWork`, the Lisbon flights chat): every message, turn, run, line, the live running call and a
// channel conversation carry a `<time>` with its ISO moment (or length) and a full tooltip, in the time token, with no
// dot between anything.
// - Where nothing hovers (a finger: touch emulation, `nothingHovers`), message and chat times are always there,
//   a line's once it is opened, and a turn's exact time is a tap (its focus) away, keeping no width until then.
// - With a mouse that hovers, hidden times show by opacity alone: nothing moves when they show.
// - A thread watched live (its words joined piece by piece here) and the same thread opened on a new device (joined
//   by the hub) read the same times: P1-1.
// - Every finished run of an agent's words carries its time, the turn's last (or only) words included; on a mouse
//   it shows on hover under the words, by opacity alone, clear of the words above and the part or turn below, and
//   takes no pointer while hidden.
//   Its line is as tall as its digits, so its box is what it covers: that box stays clear of the next part's box and of
//   every button, link and time in it (a turn's files, a card at a narrow desktop width, a system row after the turn),
//   and a pointer moving down from the last words onto their time never leaves their hover on the way.
// - Words that end in a filled block (a code block, a table, a picture) and a run's asked bubble have their time wholly
//   under the block, 4px clear of it, on no ground of its own: never cut into the block, at a turn's end or before a
//   part it goes on to (demo/seed.mjs `runTimesWork`).
// - A sub-agent's run screen says when it was asked and when it answered, the same way: only the times its own trace
//   kept, and the call's start for what it was first asked, its end for its last words. A follow-up prompt that kept
//   no time, and anything in a run nested under the card's (whose call is the outer run's), say none.
// - A board message's time says its full date and time on hover, in a <time> with its ISO moment.
// - Nothing scrolls sideways at 390, a conversation's earlier-day times included.
// At 1440, 834 and 390, in Dark and Light.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { cmd as hubCmd, registerKept } from "./deliverables-seed.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const shoot = async (app, name) => process.env.PILL_SHOTS && (await app.shot(`${process.env.PILL_SHOTS}/${name}.png`));
/** A close shot (WebP) of a page's part, `box` in its viewport, with `pad` around it: for a review to read at 1x (the
 * clip's scale, whatever the browser's launch scale). */
async function crop(app, name, box, pad = 24) {
  if (!process.env.PILL_SHOTS) return;
  const view = await app.run(`({ w: innerWidth, h: innerHeight })`);
  const x = Math.max(0, Math.floor(box.left - pad)), y = Math.max(0, Math.floor(box.top - pad));
  const width = Math.min(view.w, Math.ceil(box.right + pad)) - x, height = Math.min(view.h, Math.ceil(box.bottom + pad)) - y;
  if (width < 8 || height < 8) return;
  const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 82, clip: { x, y, width, height, scale: 1 / app.scale } });
  writeFileSync(`${process.env.PILL_SHOTS}/${name}.webp`, Buffer.from(g.data, "base64"));
}
/** A shown time's close shot: its words' last 96px and the time under them, 440px to its left. */
const cropTime = (app, name, p) => crop(app, name, { left: p.stamp.right - 440, right: p.stamp.right + 8, top: Math.max(p.block.top, p.block.bottom - 96), bottom: p.stamp.bottom + 24 });
const CLOCK = /^(\d{1,2} [A-Z][a-z]{2}( \d{4})?, )?\d\d:\d\d:\d\d$/;
const EARLIER = /^\d{1,2} [A-Z][a-z]{2}( \d{4})?, \d\d:\d\d:\d\d$/;
const FULL = /^[A-Z][a-z]{2}, \d{1,2} [A-Z][a-z]{2} \d{4}, \d\d:\d\d:\d\d$/;
const SPAN = /^(Started .+(, finished .+)?|At .+)$/;
const DOTS = /[\u00B7\u2022\u2219]/;
const lastAgent = `[...document.querySelectorAll('.th article.ag')].at(-1)`;
const fold = `${lastAgent}?.querySelector('.btw:not(.sab) .wkh .fold')`;
const lineOf = (text) => `[...${lastAgent}.querySelectorAll('.btw:not(.sab) .wl > .al')].find((l) => l.querySelector('.alt')?.textContent === ${J(text)})`;
const TIMES_ASK = "Show me the times";
const ACTION_LANGUAGE_ASK = "show me the action language";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Wider than a file's placement slack after its turn (deliverablePlacement.ts): the file lands in the turn before it. */
const APART_MS = 2_600;

/**
 * A screen nothing hovers, said rather than left to the browser: headless Chrome 159 reported no pointer that hovers,
 * 160 a mouse at every width. Touch emulation makes the page a finger's, `(any-hover: none)`, on any Chrome.
 */
async function nothingHovers(app) {
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  assert.equal(await app.run(`matchMedia('(any-hover: none)').matches`), true, "the page is a screen nothing hovers");
}

async function thread(app, title, text, project = null) {
  const made = await app.run(`__pill.the().send("thread.create", { project: ${J(project)}, title: ${J(title)}, harness: "claude-code" }).answer`);
  assert.equal(made.ok, true, J(made));
  const id = made.output.row.id;
  await app.until(`!!__pill.the().row('thread', ${J(id)})`);
  await open(app, id, project);
  const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(id)}, text: ${J(text)} }).answer`);
  assert.equal(sent.ok, true, J(sent));
  return id;
}

/**
 * A project's thread, made and written to through the hub (as the deliverables seed does: the page holds a project's
 * threads once it is open there), then opened.
 */
async function projectThread(app, project, title, text) {
  hubCmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
  const end = Date.now() + 15_000;
  let id;
  while (!(id = rows(app.hub, "thread").find((t) => t.title === title)?.id)) {
    if (Date.now() > end) throw new Error(`${title} not made`);
    await sleep(250);
  }
  await open(app, id, project);
  await app.until(`!!__pill.the().row('thread', ${J(id)})`, 15_000);
  hubCmd(app.hub, "thread.send", { thread: id, text });
  return id;
}

async function open(app, id, project = null) {
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } })`);
  await app.until(`!!document.querySelector('#th-title')`, 15_000);
}

/** The thread's turn has ended and its words are drawn: two text blocks, each with its own time (the last one too). */
const said = (id) => `__pill.the().row('thread', ${J(id)})?.state !== 'running' && !__pill.the().row('thread', ${J(id)})?.turn && ${lastAgent}?.querySelectorAll('.txb').length === 2 && ${lastAgent}?.querySelectorAll('.txb > .txs').length === 2`;

/** Each run of the last turn's words: its time's ISO moment and full title, and whether it is the turn's last part. */
const wordTimes = `[...${lastAgent}.querySelectorAll(':scope > .txb')].map((b) => { const t = b.querySelector(':scope > .txs'); return { last: !b.nextElementSibling, tag: t?.tagName ?? null, iso: t?.getAttribute('datetime') ?? null, title: t?.title ?? null, text: t?.textContent.trim() ?? null }; })`;

/**
 * Where a run of words and its time are drawn, the time shown: the block, the words' last line (a Range on its last
 * part, a table or chart after the words included), the time's box and its digits (its box less its top padding and
 * the 1px its 12px line keeps above and below them), the filled blocks in the words (a code block, a table, a picture,
 * a page's frame; a run's asked bubble, itself), and what comes after: the next part drawn (of the turn, or of the
 * thread when the words end the turn), with every button, link and time in it, each by its own outer box.
 */
const placedOf = (block) => `(() => {
  const b = ${block}; const t = b.querySelector(':scope > .txs');
  const R = (r) => r && { top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10 };
  const textRects = (el) => { const rg = document.createRange(); rg.selectNodeContents(el); return [...rg.getClientRects()].filter((r) => r.width > 0 && r.height > 0); };
  const words = [...b.children].filter((c) => !c.classList.contains('txs')).at(-1);
  const lastLine = textRects(words).reduce((a, r) => (!a || r.bottom > a.bottom ? r : a), null);
  // A screen reader's line (1px, clipped) is no part a time could touch.
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden'; };
  // A reply's own Copy and Fork row (.ag-tl, MessageActions.tsx) is its turn's foot, not a next part: words followed by
  // nothing but it are the turn's last words. Its buttons are still among what the time keeps clear of.
  const next = (e) => { let n = e?.nextElementSibling; while (n && (!shown(n) || n.matches('.ag-tl'))) n = n.nextElementSibling; return n; };
  const after = next(b) ?? (b.matches('.txb') ? next(b.closest('article.ag')) : null);
  const foot = b.matches('.ag > .txb') && b.nextElementSibling?.matches('.ag-tl') ? b.nextElementSibling : null;
  const label = (e) => ({ what: e.tagName + '.' + String(e.className?.baseVal ?? e.className).split(' ').filter(Boolean).join('.'), box: R(e.getBoundingClientRect()) });
  const hard = [...(after ? [after, ...after.querySelectorAll('button, a, time, .dlc-act, .sys-ts, .sys-btn')] : []), ...(foot ? foot.querySelectorAll('button') : [])].filter(shown).map(label);
  const box = t.getBoundingClientRect(); const cs = getComputedStyle(t); const pad = parseFloat(cs.paddingTop) || 0;
  const fills = [...b.querySelectorAll(${J(FILLED)})].filter((e) => e !== t && shown(e)).map((e) => ({ what: e.tagName + (e.dataset.markdown ? '[' + e.dataset.markdown + ']' : '') + '.' + String(e.className?.baseVal ?? e.className).split(' ').filter(Boolean).join('.'), box: R(e.getBoundingClientRect()) }));
  if (b.matches('.run-msg')) fills.push({ what: 'the asked bubble', box: R(b.getBoundingClientRect()) });
  return { last: !next(b), block: R(b.getBoundingClientRect()), stamp: R(box), pad, digits: R({ top: box.top + pad + 1, bottom: box.bottom - 1, left: box.left, right: box.right }), lastLine: R(lastLine), fills, after: after ? after.tagName + '.' + after.className : null, hard, opacity: cs.opacity, events: cs.pointerEvents, lineHeight: cs.lineHeight, title: t.title, ground: cs.backgroundColor };
})()`;
/** What a time can never be drawn into: a block filled edge to edge (thread-tools.css), its own drawn ground. */
const FILLED = "[data-markdown=code-block], .pz-tw, .pz-w > pre, .limg-b, .limg-w, .fdv.page";
/** No ground: a time wholly under a filled block draws none of its own, so it never notches the block. */
const NO_GROUND = "rgba(0, 0, 0, 0)";
/** Two boxes share area (more than half a pixel each way): touching edges is fine. */
const overlaps = (a, b) => !!a && !!b && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5 && a.left < b.right - 0.5 && b.left < a.right - 0.5;
const across = (a, b) => !!a && !!b && a.top < b.bottom && b.top < a.bottom && a.left < b.right && b.left < a.right;

/**
 * A shown time's place, said: as tall as its digits, inside its words' right edge, its digits clear of their last line,
 * its box clear of the next part's and of every button, link and time in it; `under`: wholly under its words.
 */
function clearOf(p, what, under) {
  console.log(`placed ${what}: ${J(p)}`);
  assert.equal(p.events, "auto", `${what}: a shown time takes the pointer: ${J(p)}`);
  assert.equal(p.lineHeight, "12px", `${what}: a line as tall as its digits: ${J(p)}`);
  assert.match(p.title, FULL, `${what}: its full date on hover: ${J(p)}`);
  assert.ok(p.lastLine, `${what}: its words' last line: ${J(p)}`);
  assert.ok(p.stamp.right <= p.block.right + 0.5, `${what}: inside the words' right edge: ${J(p)}`);
  // Last words that run under their time (a full-width line, a narrow pane): the digits keep to the line's descender
  // room (its last 4px), on an opaque ground that reads over a descender; any other line, wholly clear.
  const horizontal = p.lastLine && p.digits.left < p.lastLine.right && p.lastLine.left < p.digits.right;
  if (horizontal && across(p.digits, p.lastLine)) {
    assert.ok(p.digits.top >= p.lastLine.bottom - 4, `${what}: the digits only in the last line's descender room: ${J(p)}`);
    assert.match(p.ground, /^rgb\(/, `${what}: drawn on an opaque ground, over the words: ${J(p)}`);
  } else assert.ok(!across(p.digits, p.lastLine), `${what}: the digits clear of the words' last line: ${J(p)}`);
  for (const h of p.hard) assert.ok(!overlaps(p.stamp, h.box), `${what}: the time's box clear of ${h.what}: ${J(p)}`);
  // A filled block is never cut into: the time's box clear of it, and its digits a clean 4px under a block above them.
  for (const f of p.fills) {
    assert.ok(!overlaps(p.stamp, f.box), `${what}: the time's box clear of ${f.what}: ${J(p)}`);
    const above = f.box.left < p.digits.right && p.digits.left < f.box.right && f.box.top < p.digits.top;
    if (above) assert.ok(p.digits.top >= f.box.bottom + 4, `${what}: the digits 4px clear under ${f.what}: ${J(p)}`);
  }
  if (under) assert.ok(p.stamp.top >= p.block.bottom - 0.5, `${what}: wholly under its words: ${J(p)}`);
}

/**
 * A pointer moving down from the words onto their time, a pixel at a time, at the time's middle: the words keep their
 * hover the whole way (their time shown and taking the pointer), and at rest on the time it is what is under the
 * pointer, with its full date.
 */
async function walkOnto(app, block, what) {
  const g = await app.run(`(() => { const b = ${block}; const r = b.querySelector(':scope > .txs').getBoundingClientRect(); const br = b.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), from: Math.floor(br.bottom) - 6, to: Math.floor(r.bottom) - 2 }; })()`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: g.x, y: g.from });
  await app.until(`getComputedStyle(${block}.querySelector(':scope > .txs')).opacity === '1'`, 2_000);
  const state = `(() => { const b = ${block}; const cs = getComputedStyle(b.querySelector(':scope > .txs')); return { hover: b.matches(':hover'), opacity: cs.opacity, events: cs.pointerEvents }; })()`;
  for (let y = g.from; y <= g.to; y++) {
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: g.x, y });
    const s = await app.run(state);
    assert.ok(s.hover && s.opacity === "1" && s.events === "auto", `${what}: the time stays shown at y ${y} of ${g.from}..${g.to}: ${J(s)}`);
  }
  await sleep(300);
  const rest = await app.run(`(() => { const t = ${block}.querySelector(':scope > .txs'); const at = document.elementFromPoint(${g.x}, ${g.to}); return { on: !!at && (at === t || t.contains(at)), opacity: getComputedStyle(t).opacity, title: t.title }; })()`);
  assert.ok(rest.on && rest.opacity === "1", `${what}: at rest, the time is under the pointer, shown: ${J(rest)}`);
  assert.match(rest.title, FULL, `${what}: and says its full date: ${J(rest)}`);
}

/**
 * The page loaded again in `mode` (theme.ts reads `?mode=` as it loads), and the thread opened, with its run if any:
 * written over the load's own Home entry, as the thread or run opened by its address, with nothing behind it.
 */
async function inMode(app, mode, id, project = null, run = null) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col')`, 30_000);
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)}${run ? `, run: ${J(run)}` : ""} } }, { replace: true })`);
  await app.until(run ? `!!document.querySelector('.th-run-flow')` : `!!document.querySelector('#th-title') && !!document.querySelector('.th article.ag')`, 20_000);
  await sleep(600);
}

/** The keyboard's Back (Cmd+[): the app's one Back, the same move as an edge swipe's and Android's (route.ts `back`). */
async function keyBack(app) {
  await app.run(`document.activeElement?.blur?.()`);
  for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "[", code: "BracketLeft", windowsVirtualKeyCode: 219, nativeVirtualKeyCode: 219, modifiers: 4 });
}

/** Moves the pointer onto an element (its middle, or 40px in) and waits for a time in it to show. */
async function hoverShows(app, target, shown) {
  const at = await app.run(`(() => { const r = (${target}).getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 }; })()`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  await app.until(`getComputedStyle(${shown}).opacity === '1'`, 2_000);
}
const away = (app) => app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });

/** Every time in the thread, with its font as drawn: the token is 500 12px/16px. */
const tokens = `[...document.querySelectorAll('.th .ts')].map((t) => { const cs = getComputedStyle(t); return { cls: t.className, font: cs.fontWeight + ' ' + cs.fontSize + '/' + cs.lineHeight, text: t.textContent.trim(), iso: t.getAttribute('datetime'), title: t.getAttribute('title') ?? '' }; })`;

/** What the run of the times turn says of its times: its fold and each line, opened. */
const runTimes = `(() => { const a = ${lastAgent}; const rt = a.querySelector('.wkh > time.rt'); return { fold: [rt.textContent.trim(), rt.getAttribute('datetime'), rt.title], lines: [...a.querySelectorAll('.wl > .al .alh > time.alts')].map((t) => [t.getAttribute('datetime'), t.title, t.querySelector('.tsd')?.textContent ?? '']), words: [...a.querySelectorAll('.txb .txs')].map((t) => t.getAttribute('datetime')), head: a.querySelector('.hd > time.hdt').getAttribute('datetime') }; })()`;

/** Rows wider than their box: lines, run headers, turn headers, message rows, the thread's scroller. */
const overflow = `[...document.querySelectorAll('.th .alh, .th .wkh, .th .hd, .th .me-tl, .th .txb, .th .arun, .th .msgs')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className + ': ' + e.scrollWidth + ' > ' + e.clientWidth)`;

for (const [width, height, name] of [
  [1440, 900, "desktop"],
  [834, 1194, "ipad"],
  [390, 844, "phone"],
]) {
  test(`timestamps at ${width}, nothing hovering: every part says when, quietly, and nothing spills`, async (t) => {
    const app = await openApp({ width, height, signal: t.signal });
    try {
      await nothingHovers(app);

      step("a turn that says something, works, and says more");
      const id = await thread(app, "Timestamps", TIMES_ASK);
      await app.until(said(id), 30_000);

      step("the message: its time always there where nothing hovers, with its ISO moment and the full tooltip");
      const me = await app.run(`(() => { const t = document.querySelector('.th article.me .me-ts'); return { text: t.textContent.trim(), iso: t.getAttribute('datetime'), title: t.title, opacity: getComputedStyle(t).opacity, row: getComputedStyle(t.closest('.me-tl')).opacity }; })()`);
      assert.match(me.text, CLOCK, J(me));
      assert.match(me.title, FULL, J(me));
      assert.ok(!Number.isNaN(Date.parse(me.iso)), J(me));
      assert.deepEqual([me.opacity, me.row], ["1", "1"], J(me));

      step("the header: the ago, and a tap puts the exact time in its place; no width kept for it until then");
      const head = `${lastAgent}.querySelector('.hd > time.hdt')`;
      const shut = await app.run(`(() => { const t = ${head}; const c = t.querySelector('.hdt-c'); return { tab: t.getAttribute('tabindex'), title: t.title, cls: t.className, clockW: c.getBoundingClientRect().width, w: t.getBoundingClientRect().width - parseFloat(getComputedStyle(t).paddingLeft) - parseFloat(getComputedStyle(t).paddingRight), ago: t.querySelector('.hdt-a').getBoundingClientRect().width, clock: c.textContent.trim() }; })()`);
      assert.equal(shut.tab, "0", J(shut));
      assert.match(shut.title, FULL, J(shut));
      assert.match(shut.cls, /\bts\b/, J(shut));
      assert.match(shut.clock, CLOCK, J(shut));
      assert.ok(shut.clockW <= 1, `the clock keeps no width while hidden: ${J(shut)}`);
      assert.ok(Math.abs(shut.w - shut.ago) <= 1, `the header's time is as wide as its ago, inside its padding: ${J(shut)}`);
      await app.run(`${head}.focus()`);
      const tapped = await app.run(`(() => { const t = ${head}; return { clockW: t.querySelector('.hdt-c').getBoundingClientRect().width, ago: getComputedStyle(t.querySelector('.hdt-a')).display }; })()`);
      assert.ok(tapped.clockW > 20 && tapped.ago === "none", `a tap shows the exact time in the ago's place: ${J(tapped)}`);
      await shoot(app, `ts-${name}-dark-header-tapped`);
      await app.run(`${head}.blur()`);

      step("the words it went on from carry their own time, and every time is in the time token");
      await app.run(`${fold}.getAttribute('aria-expanded') === 'false' && ${fold}.click()`);
      await app.until(`${lastAgent}.querySelectorAll('.wl > .al .alts').length >= 2`, 10_000);
      const all = await app.run(tokens);
      const kinds = new Set(all.flatMap((t) => t.cls.split(/\s+/)));
      for (const k of ["me-ts", "hdt", "txs", "alts"]) assert.ok(kinds.has(k), `a ${k} is drawn: ${J([...kinds])}`);
      for (const t of all) {
        // A word's time is as tall as its digits (thread-tools.css), so its box is what it covers.
        assert.equal(t.font, /\btxs\b/.test(t.cls) ? "500 12px/12px" : "500 12px/16px", `the time token: ${J(t)}`);
        assert.doesNotMatch(`${t.text} ${t.title}`, DOTS, `no dot in a time: ${J(t)}`);
        assert.ok(t.iso && !Number.isNaN(Date.parse(t.iso)), `an ISO moment: ${J(t)}`);
      }
      const txs = all.find((t) => t.cls.includes("txs"));
      assert.match(txs.title, FULL, J(txs));

      step("every finished run of words has its time, the turn's last words included; hidden where nothing hovers");
      const words = await app.run(wordTimes);
      assert.equal(words.length, 2, J(words));
      for (const w of words) {
        assert.equal(w.tag, "TIME", `each run of words has its time: ${J(words)}`);
        assert.ok(!Number.isNaN(Date.parse(w.iso)), J(w));
        assert.match(w.title, FULL, J(w));
        assert.match(w.text, CLOCK, J(w));
      }
      assert.deepEqual(await app.run(`[...${lastAgent}.querySelectorAll('.txb > .txs')].map((t) => getComputedStyle(t).display)`), ["none", "none"], "where nothing hovers, the header's time is a tap away instead");
      const rt = await app.run(`${lastAgent}.querySelector('.wkh > time.rt').getAttribute('datetime')`);
      assert.match(rt, /^PT(\d+H)?(\d+M)?(\d+S)?$/, `a run's length as an ISO duration: ${rt}`);

      step("an opened line says when it ran at once, and its row time shows; shut lines keep theirs for a hover");
      const shutLine = await app.run(`getComputedStyle(${lineOf("Read crates/hub/src/transcripts.rs")}.querySelector('.alh > .alts')).display`);
      assert.equal(shutLine, "none", "a shut line's time waits for an open where nothing hovers");
      await app.run(`${lineOf("Read crates/hub/src/transcripts.rs")}.querySelector('.alh').click()`);
      // Before the hub answers for its detail: it needs none.
      const opened = await app.run(`(() => { const l = ${lineOf("Read crates/hub/src/transcripts.rs")}; const t = l.querySelector('.alh > .alts'); return { at: l.querySelector('.ald-at')?.textContent.trim() ?? null, row: getComputedStyle(t).display, title: t.title }; })()`);
      assert.match(opened.at ?? "", SPAN, J(opened));
      assert.notEqual(opened.row, "none", J(opened));
      assert.equal(opened.at, opened.title, J(opened));

      step("nothing wider than its box");
      assert.deepEqual(await app.run(overflow), [], "no row spills");
      assert.equal(await app.run(`document.documentElement.scrollWidth <= innerWidth`), true);
      await shoot(app, `ts-${name}-dark-times`);

      if (width === 1440) {
        step("the same thread on a new device, from the hub's joined window: the same times as watched live");
        const live = await app.run(runTimes);
        const other = await app.page(`http://127.0.0.1:${app.port}/`, { width, height, script: "globalThis.__PILL_TEST__ = true;" });
        try {
          await other.until(`!!window.__pill && !!__pill.the().row('thread', ${J(id)})`, 20_000);
          await other.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
          await other.until(`${lastAgent}?.querySelectorAll('.txb').length === 2 && ${lastAgent}?.querySelectorAll('.txb > .txs').length === 2 && !!${fold}`, 20_000);
          await other.run(`${fold}.getAttribute('aria-expanded') === 'false' && ${fold}.click()`);
          await other.until(`${lastAgent}.querySelectorAll('.wl > .al .alts').length >= 2`, 10_000);
          assert.equal(live.words.length, 2, `both runs of words, the last too: ${J(live)}`);
          assert.deepEqual(await other.run(runTimes), live, "watched live and opened later read the same");
        } finally {
          await other.close();
        }
      }

      step("a call that runs: the live strip says when it started; once it returns, its line says start, finish and length");
      await thread(app, "Timestamps live", "Show me live work");
      await app.until(`!!document.querySelector('.th .live .arun time.aruns')`, 45_000);
      const running = await app.run(`(() => { const t = document.querySelector('.th .live .arun time.aruns'); return { text: t.textContent.trim(), title: t.title, opacity: getComputedStyle(t).opacity, font: getComputedStyle(t).fontSize + '/' + getComputedStyle(t).lineHeight }; })()`);
      assert.match(running.text, CLOCK, J(running));
      assert.match(running.title, /^Started /, J(running));
      assert.deepEqual([running.opacity, running.font], ["1", "12px/16px"], J(running));
      await app.until(`!!${fold}`, 45_000);
      await app.run(`${fold}.getAttribute('aria-expanded') === 'false' && ${fold}.click()`);
      await app.until(`${lineOf("sleep 6")}?.dataset.state === 'done'`, 30_000);
      await app.run(`${lineOf("sleep 6")}.querySelector('.alh').click()`);
      const slept = await app.run(`(() => { const l = ${lineOf("sleep 6")}; const t = l.querySelector('.alh > time.alts'); return { at: l.querySelector('.ald-at').textContent.trim(), dur: t.querySelector('.tsd')?.textContent ?? '' }; })()`);
      assert.match(slept.at, /^Started (\d{1,2} [A-Z][a-z]{2}, )?\d\d:\d\d:\d\d, finished (\d{1,2} [A-Z][a-z]{2}, )?\d\d:\d\d:\d\d \([67] s\)$/, J(slept));
      assert.match(slept.dur, /^[67] s$/, J(slept));
      assert.deepEqual(await app.run(overflow), [], "no row spills while it works");
      await shoot(app, `ts-${name}-dark-live`);
    } finally {
      await app.close();
    }
  });
}

test("a mouse that hovers: hidden times show by opacity alone, and nothing moves", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const id = await thread(app, "Timestamps hover", TIMES_ASK);
    await app.until(said(id), 30_000);
    await app.run(`${fold}.getAttribute('aria-expanded') === 'false' && ${fold}.click()`);
    await app.until(`${lastAgent}.querySelectorAll('.wl > .al .alts').length >= 2`, 10_000);
    if (!(await app.run(`matchMedia('(any-hover: hover)').matches`))) {
      // This Chrome took no hover setting: the rules are read instead. Every reveal is on any-hover, by opacity.
      console.log("hover: this Chrome keeps any-hover none; reading the rules");
      const rules = await app.run(`(() => { const out = []; const walk = (l) => { for (const r of l) { if (r instanceof CSSMediaRule) { for (const x of r.cssRules) out.push({ when: r.conditionText, css: x.cssText }); } else if (r.cssRules) walk(r.cssRules); } }; for (const s of document.styleSheets) { try { walk(s.cssRules); } catch {} } return out; })()`);
      const reveals = rules.filter((r) => /any-hover:\s*hover/.test(r.when) && /:(hover|focus)/.test(r.css) && /\.(me-ts|hdt-[ac]|txs|alts|aruns|chts)\b/.test(r.css));
      assert.ok(reveals.length >= 6, J(reveals));
      for (const r of reveals) assert.match(r.css, /\{\s*opacity:\s*[01];(\s*pointer-events:\s*auto;)?\s*\}$/, `a reveal changes opacity (and takes the pointer) only: ${r.css}`);
      assert.deepEqual(rules.filter((r) => /(^|[^-])hover:\s*(none|hover)/.test(r.when) && /\.(me-ts|alts|txs|hdt|aruns|chts)\b/.test(r.css)), [], "no rule on the first pointer's hover");
      return;
    }
    const boxes = `[...document.querySelectorAll('.th article.me, .th article.ag, .th .txb, .th .wl > .al, .th .wkh, .th .hd')].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.left), Math.round(r.width), Math.round(r.height)].join(','); })`;
    const opacity = (sel) => `getComputedStyle(${sel}).opacity`;
    const hoverOn = async (sel) => {
      const at = await app.run(`(() => { const r = (${sel}).getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 }; })()`);
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
    };
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
    const still = await app.run(boxes);
    const me = `document.querySelector('.th article.me .me-ts')`;
    const txb = `${lastAgent}.querySelector('.txb')`;
    const lastTxb = `[...${lastAgent}.querySelectorAll(':scope > .txb')].at(-1)`;
    const shutLine = `[...${lastAgent}.querySelectorAll('.wl > .al:not([data-open])')][0]`;
    const head = `${lastAgent}.querySelector('.hd')`;
    for (const [what, target, shown] of [
      ["a message", `document.querySelector('.th article.me')`, me],
      ["words the turn went on from", txb, `${txb}.querySelector('.txs')`],
      ["the turn's last words", lastTxb, `${lastTxb}.querySelector('.txs')`],
      ["a shut line", shutLine, `${shutLine}.querySelector('.alts')`],
      ["a turn's header", head, `${head}.querySelector('.hdt-c')`],
    ]) {
      step(`hover ${what}`);
      await app.until(`${opacity(shown)} === '0'`, 2_000);
      await hoverOn(target);
      await app.until(`${opacity(shown)} === '1'`, 2_000);
      assert.deepEqual(await app.run(boxes), still, `hovering ${what} moves nothing`);
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
    }
    step("a hidden time takes no pointer; a shown one does, for its full date on hover");
    assert.equal(await app.run(`getComputedStyle(${lastTxb}.querySelector('.txs')).pointerEvents`), "none");
    for (const [what, target, end] of [
      ["the turn's last words", lastTxb, true],
      ["words the turn went on from", txb, false],
    ]) {
      step(`${what}: its time clear of the words above and of what comes after, nothing moving`);
      await hoverOn(target);
      await app.until(`${opacity(`${target}.querySelector('.txs')`)} === '1'`, 2_000);
      const p = await app.run(placedOf(target));
      await shoot(app, `ts-desktop-dark-hover-${end ? "final" : "mid"}`);
      await cropTime(app, `ts-desktop-dark-hover-${end ? "final" : "mid"}`, p);
      assert.equal(p.last, end, J(p));
      clearOf(p, what, end);
      assert.deepEqual(await app.run(boxes), still, `hovering ${what} moves nothing`);
      await away(app);
    }
    step("the turn's last words: a pointer moving down onto their time keeps it shown the whole way");
    await walkOnto(app, lastTxb, "the turn's last words");
    await away(app);
    await hoverOn(`document.querySelector('.th article.me')`);
    await app.until(`${opacity(me)} === '1'`, 2_000);
    await shoot(app, "ts-desktop-dark-hover-me");
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });

    step("keyboard focus on the header shows its exact time too");
    await app.run(`${head}.querySelector('.hdt').focus()`);
    await app.until(`${opacity(`${head}.querySelector('.hdt-c')`)} === '1' && ${opacity(`${head}.querySelector('.hdt-a')`)} === '0'`, 2_000);
    assert.deepEqual(await app.run(boxes), still, "focus moves nothing");
    await shoot(app, "ts-desktop-dark-hover-focus");

    step("a conversation's times show on hover, in the flow under their group");
    const chat = await chatOf(app);
    await app.until(`${opacity(`${chat.group}.querySelector('.chts')`)} === '0'`, 2_000);
    const before = await app.run(chat.boxes);
    await hoverOn(chat.group);
    await app.until(`${opacity(`${chat.group}.querySelector('.chts')`)} === '1'`, 2_000);
    assert.deepEqual(await app.run(chat.boxes), before, "hovering a group moves nothing");
  } finally {
    await app.close();
  }
});

/** Noor's conversation on iMessage, open, with her first message drawn. */
async function chatOf(app) {
  const noor = rows(app.hub, "contact").find((c) => c.name === "Noor");
  assert.ok(noor, "the seeded contact");
  await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: ${J(noor.id)} } })`);
  await app.until(`document.querySelector('.s10k .rn[data-from=them] .bu')?.textContent.startsWith('Morning!')`, 30_000);
  return {
    group: `document.querySelector('.s10k .rn[data-from=them]')`,
    boxes: `[...document.querySelectorAll('.s10k .rn')].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.left), Math.round(r.width), Math.round(r.height)].join(','); })`,
  };
}

test("a conversation on a phone: an earlier day's times stay inside it, shown where nothing hovers, each under its run on its side", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    await nothingHovers(app);
    await chatOf(app);
    step("the page's clock moved on three days: the conversation's times say their date");
    await app.run(`(() => { const real = Date.now.bind(Date); Date.now = () => real() + 3 * 86_400_000; })()`);
    // The app's clock moves every 20 s.
    await app.until(`[...document.querySelectorAll('.s10k .rn[data-from=them] > .chts')].some((t) => ${EARLIER}.test(t.textContent.trim()))`, 30_000);
    const seen = await app.run(`(() => {
      const trx = document.querySelector('.s10k .trx');
      const box = trx.getBoundingClientRect();
      // Under each run: hers, and what the assistant sent her.
      const stamps = [...document.querySelectorAll('.s10k .rn > .chts')].map((t) => { const r = t.getBoundingClientRect(); const run = t.parentElement.getBoundingClientRect(); const cs = getComputedStyle(t); return { from: t.parentElement.dataset.from, edge: t.parentElement.dataset.from === 'assistant' ? Math.round(run.right - r.right) : Math.round(r.left - run.left), text: t.textContent.trim(), title: t.title, iso: t.getAttribute('datetime'), opacity: cs.opacity, font: cs.fontWeight + ' ' + cs.fontSize + '/' + cs.lineHeight, left: Math.round(r.left), right: Math.round(r.right) }; });
      const bubble = document.querySelector('.s10k .rn[data-from=them] .bu');
      return { scroll: trx.scrollWidth, client: trx.clientWidth, doc: document.documentElement.scrollWidth <= innerWidth, left: Math.round(box.left), right: Math.round(box.right), stamps, wrapped: bubble.getBoundingClientRect().height > 30, bubbleTitle: bubble.title };
    })()`);
    assert.ok(seen.wrapped, `the contact's message wraps at 390: ${J(seen)}`);
    assert.ok(seen.scroll <= seen.client, `the conversation never scrolls sideways: ${J(seen)}`);
    assert.equal(seen.doc, true);
    assert.match(seen.bubbleTitle, FULL, "each message says its own time on hover");
    assert.ok(seen.stamps.length >= 2, J(seen));
    for (const s of seen.stamps) {
      assert.ok(s.left >= seen.left && s.right <= seen.right, `inside the conversation: ${J(s)} in ${seen.left}..${seen.right}`);
      assert.equal(s.opacity, "1", `shown where nothing hovers: ${J(s)}`);
      assert.equal(s.font, "500 12px/16px", J(s));
      assert.match(s.title, FULL, J(s));
      assert.doesNotMatch(`${s.text} ${s.title}`, DOTS);
    }
    assert.ok(seen.stamps.some((s) => EARLIER.test(s.text) && s.from === "them"), `an earlier day's time under the contact's group: ${J(seen.stamps)}`);

    step("what the assistant sent her says its time under it, on its side; no line of the thread's own");
    assert.ok(seen.stamps.some((s) => s.from === "assistant"), `a time under the assistant's send: ${J(seen.stamps)}`);
    for (const s of seen.stamps) assert.ok(s.edge >= 0 && s.edge <= 16, `on its run's side: ${J(s)}`);
    assert.equal(await app.run(`document.querySelectorAll('.s10k .ev').length`), 0);
    await shoot(app, "ts-phone-dark-chat-earlier");
    step("in Light, loaded in Light (theme.ts reads `?mode=` as it loads)");
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=paper` });
    await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === 'paper' && !!document.querySelector('.col')`, 30_000);
    await app.run(`(() => { const real = Date.now.bind(Date); Date.now = () => real() + 3 * 86_400_000; })()`);
    await chatOf(app);
    await app.until(`[...document.querySelectorAll('.s10k .rn[data-from=them] > .chts')].some((t) => ${EARLIER}.test(t.textContent.trim()))`, 30_000);
    assert.equal(await app.run(`document.querySelector('.s10k .trx').scrollWidth <= document.querySelector('.s10k .trx').clientWidth`), true, "in Light too, nothing sideways");
    await shoot(app, "ts-phone-light-chat-earlier");
  } finally {
    await app.close();
  }
});

test("a board message says its full date and time on hover, in a time with its ISO moment", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const project = app.world.projects[0];
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "board" } })`);
    await app.until(`document.querySelectorAll('.s10m .ab-log .ab-row .ab-ts a time').length > 3`, 15_000);
    const seen = await app.run(`[...document.querySelectorAll('.s10m .ab-log .ab-row .ab-ts a')].map((a) => { const t = a.querySelector('time'); return { title: a.title, iso: t?.getAttribute('datetime') ?? null, text: t?.textContent.trim() ?? '' }; })`);
    for (const r of seen) {
      assert.match(r.title, /^[A-Z][a-z]{2}, \d{1,2} [A-Z][a-z]{2} \d{4}, \d\d:\d\d:\d\d \(#\d+\)$/, `the full time, then the message's number: ${J(r)}`);
      assert.ok(r.iso && !Number.isNaN(Date.parse(r.iso)), J(r));
      assert.doesNotMatch(`${r.text} ${r.title}`, DOTS, J(r));
    }

    step("a task's inspector: its time is a time, with its full date and time on hover");
    await app.until(`!!document.querySelector('.s10m .ab-log .ab-row.task .ab-body')`, 10_000);
    await app.run(`document.querySelector('.s10m .ab-log .ab-row.task .ab-body').click()`);
    await app.until(`!!document.querySelector('.s10m .ab-insp .ab-meta time.num')`, 10_000);
    const meta = await app.run(`(() => { const t = document.querySelector('.s10m .ab-insp .ab-meta time.num'); return { title: t.title, iso: t.getAttribute('datetime'), text: t.textContent.trim() }; })()`);
    assert.match(meta.title, FULL, J(meta));
    assert.ok(meta.iso && !Number.isNaN(Date.parse(meta.iso)), J(meta));
    assert.doesNotMatch(`${meta.text} ${meta.title}`, DOTS, J(meta));
    assert.equal(await app.run(`document.documentElement.scrollWidth <= innerWidth`), true);
  } finally {
    await app.close();
  }
});

// Light is the app's own mode, read once as the page loads (theme.ts: `?mode=paper`); a data-mode set later repaints
// only part of it. So Light's shots come from a page loaded in Light.
for (const [width, height, name, hover] of [
  [1440, 900, "desktop", true],
  [834, 1194, "ipad", false],
  [390, 844, "phone", false],
]) {
  test(`timestamps at ${width} in Light: every word's time, shown on hover where a mouse hovers`, async (t) => {
    const app = await openApp({ width, height, hover, signal: t.signal });
    try {
      if (!hover) await nothingHovers(app);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=paper` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === 'paper' && !!document.querySelector('.col')`, 30_000);
      const id = await thread(app, "Timestamps light", TIMES_ASK);
      await app.until(said(id), 30_000);
      assert.equal(await app.run(`document.documentElement.dataset.mode`), "paper");
      if (hover && (await app.run(`matchMedia('(any-hover: hover)').matches`))) {
        const lastTxb = `[...${lastAgent}.querySelectorAll(':scope > .txb')].at(-1)`;
        const firstTxb = `${lastAgent}.querySelector('.txb')`;
        const me = `document.querySelector('.th article.me')`;
        for (const [what, target, shown] of [
          ["final", lastTxb, `${lastTxb}.querySelector('.txs')`],
          ["mid", firstTxb, `${firstTxb}.querySelector('.txs')`],
          ["me", me, `${me}.querySelector('.me-ts')`],
        ]) {
          const at = await app.run(`(() => { const r = (${target}).getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 }; })()`);
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
          await app.until(`getComputedStyle(${shown}).opacity === '1'`, 2_000);
          await shoot(app, `ts-desktop-light-hover-${what}`);
          if (what !== "me") {
            const p = await app.run(placedOf(target));
            await cropTime(app, `ts-desktop-light-hover-${what}`, p);
            clearOf(p, `${what} words in Light`, what === "final");
          }
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
        }
      } else {
        await app.run(`${fold}.getAttribute('aria-expanded') === 'false' && ${fold}.click()`);
        await app.until(`${lastAgent}.querySelectorAll('.wl > .al .alts').length >= 2`, 10_000);
        await shoot(app, `ts-${name}-light-times`);
      }
      assert.deepEqual(await app.run(overflow), [], "no row spills");
    } finally {
      await app.close();
    }
  });
}

/**
 * A system row laid in right after the thread's last turn, as SystemMessage draws an openable one (Thread.tsx): its
 * full-width button, its summary and its time, placed by the page's own rules. The stand-in node writes every message
 * that starts a turn as the member's (demo/seed.mjs), so no message the hub takes (another thread's, a wake's) is
 * drawn as a system row on it.
 */
const addSysRow = `(() => {
  const a = [...document.querySelectorAll('.th .msgs > article.ag')].at(-1);
  if (a.nextElementSibling?.matches('.sys')) return true;
  const at = Date.now() - 5_000, d = new Date(at), two = (n) => String(n).padStart(2, '0');
  const row = document.createElement('div');
  row.className = 'sys act';
  row.innerHTML = '<h3 class="sr">System message: Scheduled wake fired</h3><div class="sys-h"><button type="button" class="fold sys-btn" aria-expanded="false"><svg class="ic s act-i" aria-hidden="true"></svg><span class="sys-sum">Scheduled wake fired</span><span class="sys-at"><time class="ts num sys-ts" datetime="' + d.toISOString() + '" title="System message">' + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds()) + '</time></span></button><span class="act-c sys-chv" aria-hidden="true"><svg class="ic s chv" aria-hidden="true"></svg></span></div>';
  a.after(row);
  return true;
})()`;

/** The `.txb` of an agent turn: its last (the turn's last words), or its first. */
const lastWordsOf = (turn) => `[...(${turn}).querySelectorAll(':scope > .txb')].at(-1)`;

test("a word's time beside its neighbours: a turn's files, and their card at a narrow desktop width", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(any-hover: hover)').matches`), true, "a mouse that hovers");
    const project = app.world.projects[0];

    step("(a) a turn whose files follow its last words: the files' cards stand in the turn's 8px gap");
    const files = await projectThread(app, project, "Timestamps files", TIMES_ASK);
    await app.until(said(files), 30_000);
    await sleep(APART_MS);
    registerKept(app.hub, { project, thread: files, name: "Rerun notes.md", mime: "text/markdown", bytes: Buffer.from("# Rerun notes\n\n- The old fixture\n- Nothing else\n", "utf8") });
    await app.until(`!!${lastAgent}?.querySelector(':scope > .dlc-list .dlc-act')`, 30_000);
    const filesWords = lastWordsOf(lastAgent);
    assert.equal(await app.run(`${filesWords}.nextElementSibling?.matches('.dlc-list')`), true, "the files' cards right after the last words");
    for (const mode of ["ink", "paper"]) {
      if (mode === "paper") {
        await inMode(app, "paper", files, project);
        await app.until(`!!${lastAgent}?.querySelector(':scope > .dlc-list .dlc-act')`, 30_000);
      }
      await hoverShows(app, filesWords, `${filesWords}.querySelector('.txs')`);
      const p = await app.run(placedOf(filesWords));
      await shoot(app, `ts-desktop-${mode === "ink" ? "dark" : "light"}-hover-files`);
      assert.equal(p.last, false, J(p));
      assert.ok(p.hard.some((h) => h.what.includes("dlc-act")), `the card's button is among its neighbours: ${J(p)}`);
      clearOf(p, `(a) last words before their files, ${mode}`, false);
      await away(app);
    }

    step("(b) the same card at a narrow desktop width: the card's border and button still clear");
    await app.send("Emulation.setDeviceMetricsOverride", { width: 960, height: 900, deviceScaleFactor: 0, mobile: false });
    await inMode(app, "ink", files, project);
    await app.until(`!!${lastAgent}?.querySelector(':scope > .dlc-list .dlc-act')`, 30_000);
    console.log(`pane at 960: ${await app.run(`Math.round(document.querySelector('.th .msgs').getBoundingClientRect().width)`)}px`);
    for (const mode of ["ink", "paper"]) {
      if (mode === "paper") {
        await inMode(app, "paper", files, project);
        await app.until(`!!${lastAgent}?.querySelector(':scope > .dlc-list .dlc-act')`, 30_000);
      }
      await hoverShows(app, filesWords, `${filesWords}.querySelector('.txs')`);
      const p = await app.run(placedOf(filesWords));
      await shoot(app, `ts-narrow-${mode === "ink" ? "dark" : "light"}-hover-card`);
      clearOf(p, `(b) words before a card at 960, ${mode}`, false);
      const mid = await app.run(placedOf(`${lastAgent}.querySelector('.txb')`));
      // Not shown (not hovered): its box is where it would be.
      for (const h of mid.hard) assert.ok(!overlaps(mid.stamp, h.box), `(b) the words the turn went on from: their time's box clear of ${h.what}: ${J(mid)}`);
      await away(app);
    }
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false });

  } finally {
    await app.close();
  }
});

test("a word's time over a system row 12px under the turn (laid in as SystemMessage draws one)", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(any-hover: hover)').matches`), true, "a mouse that hovers");
    const project = app.world.projects[0];
    step("(c) a turn followed by a system row, 12px under it");
    const sys = await projectThread(app, project, "Timestamps system row", TIMES_ASK);
    await app.until(said(sys), 30_000);
    await app.run(addSysRow);
    const row = `document.querySelector('.th .msgs > .sys')`;
    const before = `${row}?.previousElementSibling`;
    assert.equal(await app.run(`${before}?.matches('article.ag')`), true, "the system row right after the times turn");
    const sysWords = lastWordsOf(before);
    for (const mode of ["ink", "paper"]) {
      if (mode === "paper") {
        await inMode(app, "paper", sys, project);
        await app.until(`!!${lastAgent}?.querySelector('.txb > .txs')`, 30_000);
        await app.run(addSysRow);
      }
      await app.run(`${row}.scrollIntoView({ block: 'center' })`);
      await sleep(300);
      await hoverShows(app, sysWords, `${sysWords}.querySelector('.txs')`);
      const p = await app.run(placedOf(sysWords));
      await shoot(app, `ts-desktop-${mode === "ink" ? "dark" : "light"}-hover-sys`);
      assert.equal(p.last, true, J(p));
      assert.ok(p.after?.includes("sys"), `the system row is next: ${J(p)}`);
      assert.ok(p.hard.some((h) => h.what.includes("sys-ts")), `the row's own time is among its neighbours: ${J(p)}`);
      clearOf(p, `(c) last words before a system row, ${mode}`, true);
      await walkOnto(app, sysWords, `(c) last words before a system row, ${mode}`);
      await away(app);
    }
  } finally {
    await app.close();
  }
});

test("a sub-agent's run screen: what it was asked and what it said say when, on hover, as a turn's words do", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(any-hover: hover)').matches`), true, "a mouse that hovers");
    const id = await thread(app, "Timestamps run", ACTION_LANGUAGE_ASK);
    await app.until(`__pill.the().row('thread', ${J(id)})?.state !== 'running' && !__pill.the().row('thread', ${J(id)})?.turn && !!${lastAgent}?.querySelector('.mc[data-kind=subagent]')`, 45_000);
    for (const mode of ["ink", "paper"]) {
      await inMode(app, mode, id, null, "run_al1");
      await app.until(`!!document.querySelector('.th-run-flow .run-say > .txs')`, 15_000);
      const blocks = await app.run(`[...document.querySelectorAll('.th-run-flow > :is(.run-msg, .run-say)')].map((e, i) => ({ i, cls: e.className, stamped: !!e.querySelector(':scope > .txs') }))`);
      console.log(`run blocks: ${J(blocks)}`);
      const stamped = blocks.filter((b) => b.stamped);
      assert.ok(stamped.some((b) => b.cls === "run-say"), `a said block with its time: ${J(blocks)}`);
      for (const b of stamped) {
        const block = `document.querySelectorAll('.th-run-flow > :is(.run-msg, .run-say)')[${b.i}]`;
        const what = `${b.cls} ${b.i}, ${mode}`;
        assert.equal(await app.run(`getComputedStyle(${block}.querySelector('.txs')).pointerEvents`), "none", `${what}: hidden, it takes no pointer`);
        await app.run(`${block}.scrollIntoView({ block: 'center' })`);
        await sleep(200);
        await hoverShows(app, block, `${block}.querySelector('.txs')`);
        const p = await app.run(placedOf(block));
        await shoot(app, `ts-run-${mode === "ink" ? "dark" : "light"}-hover-${b.cls}`);
        clearOf(p, what, true);
        if (b.cls === "run-msg") assert.ok(p.stamp.right <= p.block.right - 11.5, `${what}: in line with the bubble's words, clear of its corner: ${J(p)}`);
        await walkOnto(app, block, what);
        await away(app);
      }
    }
  } finally {
    await app.close();
  }
});

const RUN_TIMES_ASK = "show me run times";
/** Every agent turn's words, their runs, cards and system rows, and a run's messages, by box: what hovering must not move. */
const laidOut = `[...document.querySelectorAll('.th article.ag, .th .txb, .th .btw, .th .mc, .th .msgs > .sys, .th .run-msg, .th .run-say')].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.left), Math.round(r.width), Math.round(r.height)].join(','); })`;
/** A run of words, or a run's message, whose last part is a code block (Words' `[data-markdown=code-block]`). */
const endsInCode = (block) => `!!${block}?.querySelector(':scope > .pz-w:nth-last-child(2) > [data-markdown=code-block]:last-child')`;
/** The blocks of a run's screen: what it was asked and said, with the time each says, if any. */
const runBlocks = `[...document.querySelectorAll('.th-run-flow > :is(.run-msg, .run-say)')].map((e, i) => { const t = e.querySelector(':scope > .txs'); return { i, cls: e.className, text: e.querySelector('.pz-w')?.textContent.trim() ?? '', iso: t?.getAttribute('datetime') ?? null }; })`;

test("words that end in a filled block, and a sub-agent's follow-ups: each time clear of its block, none borrowed", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(any-hover: hover)').matches`), true, "a mouse that hovers");
    const id = await thread(app, "Timestamps code", RUN_TIMES_ASK);
    const turnDone = `__pill.the().row('thread', ${J(id)})?.state !== 'running' && !__pill.the().row('thread', ${J(id)})?.turn && ${lastAgent}?.querySelectorAll(':scope > .txb > .txs').length === 2 && !!${lastAgent}?.querySelector('[data-markdown=code-block]')`;
    await app.until(turnDone, 45_000);
    const mid = `${lastAgent}.querySelector(':scope > .txb')`;
    const fin = lastWordsOf(lastAgent);
    for (const mode of ["ink", "paper"]) {
      const shade = mode === "ink" ? "dark" : "light";
      if (mode === "paper") {
        await inMode(app, "paper", id);
        await app.until(turnDone, 20_000);
      }
      step(`(a, b) words ending in a code block, ${mode}: at the turn's end (a system row under it) and before a run`);
      await app.run(addSysRow);
      assert.equal(await app.run(endsInCode(mid)), true, "the words the turn goes on from end in a code block");
      assert.equal(await app.run(endsInCode(fin)), true, "the turn's last words end in a code block");
      assert.equal(await app.run(`!!${mid}.nextElementSibling && !${mid}.nextElementSibling.matches('.txb')`), true, "a run comes right after the first words");
      await away(app);
      for (const [what, block, end] of [
        ["the turn's last words, ending in code", fin, true],
        ["words the turn goes on from, ending in code", mid, false],
      ]) {
        await app.run(`${block}.scrollIntoView({ block: 'center' })`);
        await sleep(300);
        const at = await app.run(laidOut);
        await hoverShows(app, block, `${block}.querySelector(':scope > .txs')`);
        const p = await app.run(placedOf(block));
        await shoot(app, `ts-desktop-${shade}-hover-code-${end ? "final" : "mid"}`);
        await cropTime(app, `ts-desktop-${shade}-hover-code-${end ? "final" : "mid"}`, p);
        assert.equal(p.last, end, J(p));
        if (end) assert.ok(p.after?.includes("sys"), `the system row is next: ${J(p)}`);
        assert.ok(p.fills.some((f) => f.what.includes("[code-block]")), `the code block is among its filled blocks: ${J(p)}`);
        assert.equal(p.pad, 4, `${what}: 4px clear of the block, its own padding: ${J(p)}`);
        assert.equal(p.ground, NO_GROUND, `${what}: no ground of its own to notch the block with: ${J(p)}`);
        clearOf(p, `${what}, ${mode}`, true);
        assert.deepEqual(await app.run(laidOut), at, `${what}: hovering moves nothing`);
        await walkOnto(app, block, `${what}, ${mode}`);
        await away(app);
      }

      step(`(c) the sub-agent's run screen, ${mode}: a follow-up it was asked says its own time, under its bubble`);
      await inMode(app, mode, id, null, "run_rt1");
      await app.until(`document.querySelectorAll('.th-run-flow > .run-msg').length === 2 && !!document.querySelector('.th-run-flow > .run-say > .txs')`, 15_000);
      const top = await app.run(runBlocks);
      console.log(`run blocks: ${J(top)}`);
      const asks = top.filter((b) => b.cls === "run-msg");
      assert.deepEqual(asks.map((b) => b.text), ["Now check the follow-up too.", "And one more, with no time kept."], J(top));
      assert.ok(asks[0].iso, `the follow-up that kept its time says it: ${J(top)}`);
      assert.equal(asks[1].iso, null, `a follow-up that kept none borrows no time (not the call's start): ${J(top)}`);
      const said = top.filter((b) => b.cls === "run-say");
      // Kept a second apart (demo/seed.mjs runTimesWork): the follow-up's own, not the call's start, comes after the
      // first reply and before the reply to it.
      assert.ok(said[0].iso && said[1].iso && Date.parse(said[0].iso) < Date.parse(asks[0].iso) && Date.parse(asks[0].iso) < Date.parse(said[1].iso), `the follow-up's own time, in order: ${J(top)}`);
      const bubble = `document.querySelectorAll('.th-run-flow > :is(.run-msg, .run-say)')[${asks[0].i}]`;
      await app.run(`${bubble}.scrollIntoView({ block: 'center' })`);
      await sleep(200);
      const runStill = await app.run(laidOut);
      await hoverShows(app, bubble, `${bubble}.querySelector(':scope > .txs')`);
      const p = await app.run(placedOf(bubble));
      await shoot(app, `ts-run-${shade}-hover-run-msg`);
      await cropTime(app, `ts-run-${shade}-hover-run-msg`, p);
      assert.equal(p.pad, 4, `the bubble's time, 4px clear of it: ${J(p)}`);
      assert.equal(p.ground, NO_GROUND, J(p));
      assert.ok(p.stamp.right <= p.block.right - 11.5, `in line with the bubble's words, clear of its corner: ${J(p)}`);
      clearOf(p, `a follow-up's bubble, ${mode}`, true);
      assert.deepEqual(await app.run(laidOut), runStill, "hovering the bubble moves nothing");
      await walkOnto(app, bubble, `a follow-up's bubble, ${mode}`);
      await away(app);

      step(`(d) the run nested in it, ${mode}: its trace keeps no time, so none of its words says one`);
      await inMode(app, mode, id, null, "run_rt2");
      await app.until(`document.querySelectorAll('.th-run-flow > :is(.run-msg, .run-say)').length === 3`, 15_000);
      assert.equal(await app.run(`document.querySelector('.th-run .bk').getAttribute('aria-label')`), "Back to Check the times", "a run nested under the card's");
      const nested = await app.run(runBlocks);
      console.log(`nested run blocks: ${J(nested)}`);
      assert.deepEqual(nested.map((b) => [b.cls, b.text]), [["run-say", "Two rows keep no time."], ["run-msg", "Which two?"], ["run-say", "The prompt and the last reply."]], J(nested));
      assert.deepEqual(nested.map((b) => b.iso), [null, null, null], `no word borrows the outer call's start or end: ${J(nested)}`);
      assert.equal(await app.run(`document.querySelectorAll('.th-run-flow .txs').length`), 0, "no time at all in the nested run's words");
      await shoot(app, `ts-run-${shade}-nested`);
      const flow = await app.run(`(() => { const all = [...document.querySelectorAll('.th-run-flow > :is(.run-msg, .run-say)')].map((e) => e.getBoundingClientRect()); return { left: Math.min(...all.map((r) => r.left)), right: Math.min(Math.max(...all.map((r) => r.right)), Math.min(...all.map((r) => r.left)) + 560), top: all[0].top, bottom: all.at(-1).bottom + 16 }; })()`);
      await crop(app, `ts-run-${shade}-nested`, flow);

      if (mode === "ink") {
        step("(d2) the nested run's Back, every way it is reached: by its address, from the run above it, from Home");
        const shownAs = { run_rt1: `document.querySelector('#th-run-title')?.textContent.trim() === 'Check the times' && document.querySelectorAll('.th-run-flow > .run-msg').length === 2`, run_rt2: `document.querySelectorAll('.th-run-flow > :is(.run-msg, .run-say)').length === 3` };
        const runShown = (r) => `__pillRoute.place().screen.run === ${J(r)} && ${shownAs[r]}`;
        const says = `document.querySelector('.th-run .bk').getAttribute('aria-label')`;
        const where = async (what) => assert.fail(`${what}: ${J(await app.run(`({ place: __pillRoute.place(), back: ${says} })`))}`);
        const openNested = () => app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)}, run: "run_rt2" } })`);
        // 1. By its address, nothing behind it: the keys' Back (as a swipe's, Android's) climbs to the run above it.
        assert.equal(await app.run(`__pillRoute.previousPlace()`), null, "opened by its address: nothing behind it");
        await keyBack(app);
        await app.until(runShown("run_rt1"), 10_000).catch(() => where("Cmd+[ from the nested run by its address goes to the run above it, not the thread"));
        assert.equal(await app.run(`__pillRoute.previousPlace()`), null, "written over the nested run's entry");
        // 2. From the run above it: both Backs name it by its task, and the header's goes back to it.
        await openNested();
        await app.until(runShown("run_rt2"), 10_000);
        assert.equal(await app.run(says), "Back to Check the times", "opened from the run above it: its task");
        await app.until(`document.querySelector('.sh-back')?.getAttribute('aria-label') === 'Back to Check the times'`, 5_000).catch(async () => assert.fail(`the sidebar's Back names the run above it: ${await app.run(`document.querySelector('.sh-back')?.getAttribute('aria-label') ?? null`)}`));
        await app.run(`document.querySelector('.th-run .bk').click()`);
        await app.until(runShown("run_rt1"), 10_000).catch(() => where("the header's Back from the nested run returns to the run above it"));
        // 3. From Home: Back says Home, where it goes.
        await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
        await app.until(`__pillRoute.place().screen.kind === "none"`, 10_000);
        await openNested();
        await app.until(runShown("run_rt2"), 10_000);
        assert.equal(await app.run(says), "Back to Home", "opened from Home: Back says where it goes");
      }
    }

    step("(e) the same turn where nothing hovers, at 834 and 390: the room under a code block, no time drawn, nothing spills");
    await nothingHovers(app);
    for (const [width, height, name] of [
      [834, 1194, "ipad"],
      [390, 844, "phone"],
    ]) {
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
      for (const mode of ["ink", "paper"]) {
        await inMode(app, mode, id);
        await app.until(turnDone, 20_000);
        await app.run(`${mid}.scrollIntoView({ block: 'center' })`);
        await sleep(300);
        assert.deepEqual(await app.run(`[...${lastAgent}.querySelectorAll(':scope > .txb > .txs')].map((t) => getComputedStyle(t).display)`), ["none", "none"], "where nothing hovers, no word's time is drawn");
        const room = await app.run(`(() => { const b = ${mid}; const n = b.nextElementSibling; return { margin: getComputedStyle(b).marginBottom, gap: Math.round(n.getBoundingClientRect().top - b.getBoundingClientRect().bottom) }; })()`);
        assert.equal(room.margin, "8px", `the room kept under the code block: ${J(room)}`);
        assert.deepEqual(await app.run(overflow), [], "no row spills");
        assert.equal(await app.run(`document.documentElement.scrollWidth <= innerWidth`), true);
        await shoot(app, `ts-${name}-${mode === "ink" ? "dark" : "light"}-code`);
        const around = await app.run(`(() => { const b = ${mid}.getBoundingClientRect(); const n = ${mid}.nextElementSibling.getBoundingClientRect(); return { left: b.left, right: b.right, top: Math.max(b.top, b.bottom - 120), bottom: n.top + 56 }; })()`);
        await crop(app, `ts-${name}-${mode === "ink" ? "dark" : "light"}-code`, around, 12);
      }
    }
  } finally {
    await app.close();
  }
});
