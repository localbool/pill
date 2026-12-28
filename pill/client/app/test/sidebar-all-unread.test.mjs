// "Show N more" under the sidebar's threads says what is folded behind it: how many of them are unread, on its end edge
// ("2 unread", `seen.ts` `hiddenThreadsUnreadCount`), never its words' weight (Option A, waves/active #37062); the
// heaviest reading of them still marks its row for a screen reader and the tests (`hiddenThreadsReading`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const read = (rel) => asEnglish(readFileSync(resolve(SRC, rel), "utf8"));

const S = await load("seen", {
  "./sync": "const send = () => ({}), status = () => null, usePicks = () => () => ({ keys: [], picked: {} }), useRows = () => () => [];",
  "./ui": "const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));",
});
const { readingOf, hiddenThreadsReading, hiddenThreadsUnreadCount, READING_PICK_FIELDS } = S;
const { visibleThreadKeys } = await load("shell/threadOrder");
// The sync package's own cut of a row to some fields, as a list snapshot (`usePicks`) holds it.
const { pick } = await load("../../sync/src/lists");

const mark = { line: 100, ended: 90 };

test("a thread's last turn's end reads from a whole row and from a list snapshot's dotted key alike", () => {
  const nested = { state: "asleep", last_at: 100, last_turn: { turn: "b", how: "done", at: 95 } };
  const flat = { state: "asleep", last_at: 100, "last_turn.at": 95 };
  assert.equal(readingOf(nested, mark, false), "new");
  assert.equal(readingOf(flat, mark, false), "new");
  // Ended before the mark: read, either way.
  assert.equal(readingOf({ ...nested, last_turn: { turn: "a", how: "done", at: 90 } }, mark, false), "read");
  assert.equal(readingOf({ ...flat, "last_turn.at": 90 }, mark, false), "read");
  // Running from a snapshot: `state`/`turn` alone tell it, `last_at` whether a line came unread.
  assert.equal(readingOf({ state: "running", turn: "b", last_at: 100, "last_turn.at": 90 }, mark, false), "running");
  assert.equal(readingOf({ state: "running", turn: "b", last_at: 120, "last_turn.at": 90 }, mark, false), "running-new");
  // No last turn at all: nothing ended.
  assert.equal(readingOf({ state: "asleep", last_at: 100 }, mark, false), "read");
});

test("the snapshot's fields are those reading needs, and nothing else", () => {
  assert.deepEqual([...READING_PICK_FIELDS].sort(), ["last_at", "last_turn.at", "state", "turn"]);
});

/** A reading by key, as `Threads` gives it (the row is the snapshot `usePicks` keeps). */
const by = (m) => (id, row) => {
  assert.ok(row && typeof row === "object", `a row for ${id}`);
  return m[id];
};
const rows = (ids) => Object.fromEntries(ids.map((k) => [k, { state: "asleep" }]));

test("every thread folded away read, or running with every line read: no reading for Show N more", () => {
  const keys = ["a", "b", "c", "d"];
  assert.equal(hiddenThreadsReading(keys, ["a", "b"], rows(keys), by({ a: "read", b: "read", c: "read", d: "read" })), null);
  assert.equal(hiddenThreadsReading(keys, ["a", "b"], rows(keys), by({ a: "read", b: "read", c: "running", d: "read" })), null);
});

test("an unread thread already drawn does not count for Show N more; only those folded behind it do", () => {
  const keys = ["a", "b", "c", "d"];
  assert.equal(hiddenThreadsReading(keys, ["a", "b"], rows(keys), by({ a: "new", b: "running-new", c: "read", d: "running" })), null);
  assert.equal(hiddenThreadsReading(keys, ["a", "b"], rows(keys), by({ a: "read", b: "read", c: "read", d: "new" })), "new");
});

test("running with lines unread behind it: running-new; a turn ended unread outweighs it, wherever it sits", () => {
  const keys = ["a", "b", "c", "d", "e"];
  assert.equal(hiddenThreadsReading(keys, ["a"], rows(keys), by({ a: "new", b: "read", c: "running-new", d: "running", e: "read" })), "running-new");
  assert.equal(hiddenThreadsReading(keys, ["a"], rows(keys), by({ a: "read", b: "running-new", c: "read", d: "new", e: "running-new" })), "new");
  assert.equal(hiddenThreadsReading(keys, ["a"], rows(keys), by({ a: "read", b: "new", c: "running-new", d: "read", e: "read" })), "new");
});

test("expanded (Show less): every thread drawn, nothing folded, nothing weighed", () => {
  const keys = ["a", "b", "c"];
  let asked = 0;
  const r = hiddenThreadsReading(keys, keys, rows(keys), () => {
    asked++;
    return "new";
  });
  assert.equal(r, null);
  assert.equal(asked, 0, "not read at all");
  assert.equal(hiddenThreadsReading([], [], {}, () => "new"), null);
});

test("a thread folded away with no snapshot yet counts as read, and nothing throws", () => {
  const keys = ["a", "b", "c", "d"];
  const picked = { a: { state: "asleep" }, d: { state: "asleep" } };
  assert.equal(hiddenThreadsReading(keys, ["a"], picked, by({ a: "read", d: "read" })), null);
  assert.equal(hiddenThreadsReading(keys, ["a"], picked, by({ a: "read", d: "running-new" })), "running-new");
  assert.equal(hiddenThreadsReading(keys, ["a"], {}, () => "new"), null);
});

test("from real snapshots and marks: what the sidebar would weigh", () => {
  const keys = ["a", "b", "c"];
  const picked = {
    a: { state: "asleep", last_at: 200, "last_turn.at": 200 },
    b: { state: "running", turn: "t", last_at: 150, "last_turn.at": 80 },
    c: { state: "asleep", last_at: 90, "last_turn.at": 80 },
  };
  const reading = (id, row) => readingOf(row, mark, false);
  assert.equal(hiddenThreadsReading(keys, ["a"], picked, reading), "running-new");
  assert.equal(hiddenThreadsReading(keys, ["b"], picked, reading), "new");
  assert.equal(hiddenThreadsReading(keys, ["a", "b"], picked, reading), null);
});

test("through the sidebar's own choice of rows drawn: pinned, on screen, drafted or renamed threads never count for Show N more", () => {
  const SHOWN = 6;
  const keys = Array.from({ length: 10 }, (_, i) => `k${i + 1}`);
  const read = { state: "asleep", last_at: 50, "last_turn.at": 40 };
  const unread = { state: "asleep", last_at: 150, "last_turn.at": 140 };
  const picked = (...hot) => Object.fromEntries(keys.map((k) => [k, hot.includes(k) ? unread : read]));
  const weigh = ({ pinned = [], current = null, drafted = [], hot = [] }) => {
    const shown = visibleThreadKeys(keys, new Set(pinned), SHOWN, current, new Set(drafted), false);
    return hiddenThreadsReading(keys, shown, picked(...hot), (id, row) => readingOf(row, mark, id === current));
  };
  assert.equal(weigh({}), null, "every thread read");
  // Pinned far down the list: drawn all the same.
  assert.equal(weigh({ pinned: ["k10"], hot: ["k10"] }), null);
  // The thread on screen, past the first six: drawn, and read besides.
  assert.equal(weigh({ current: "k9", hot: ["k9"] }), null);
  // Holding a draft, or being renamed (both kept drawn as `drafted`), past the first six.
  assert.equal(weigh({ drafted: ["k8"], hot: ["k8"] }), null);
  // The eighth unpinned thread, folded behind Show N more, unread.
  assert.equal(weigh({ hot: ["k8"] }), "new");
  assert.equal(hiddenThreadsUnreadCount(keys, visibleThreadKeys(keys, new Set(), SHOWN, null, new Set(), false), picked("k8", "k9", "k3"), (_, row) => readingOf(row, mark, false)), 2, "k3 is drawn; k8 and k9 are folded away");
  // Expanded (Show less): nothing folded.
  assert.equal(hiddenThreadsReading(keys, visibleThreadKeys(keys, new Set(), SHOWN, null, new Set(), true), picked("k8"), (_, row) => readingOf(row, mark, false)), null);
});

test("a row cut to READING_PICK_FIELDS by the sync package reads as the whole row does", () => {
  const m = { line: 100, ended: 90 };
  const rows = [
    { id: "a", state: "asleep", last_at: 100, last_turn: { turn: "x", how: "done", at: 90 }, title: "read" },
    { id: "b", state: "asleep", last_at: 100, last_turn: { turn: "x", how: "failed", at: 95 } },
    { id: "c", state: "asleep", last_at: 130, last_turn: { turn: "x", how: "done", at: 80 } },
    { id: "d", state: "running", turn: "t1", last_at: 100, last_turn: { turn: "x", how: "done", at: 90 } },
    { id: "e", state: "running", turn: "t1", last_at: 120, last_turn: null },
    { id: "f", state: "queued", turn: "t1", last_at: 120, last_turn: { turn: "x", how: "done", at: 80 } },
    { id: "g", state: "asleep", turn: { id: "t2", by: "member" }, last_at: 110, last_turn: { turn: "x", how: "done", at: 80 } },
    { id: "h", state: "asleep", last_at: 100, last_turn: null },
    { id: "i", state: "asleep" },
  ];
  const seen = new Set();
  for (const row of rows) {
    const cut = pick(row, READING_PICK_FIELDS);
    assert.ok(!("last_turn" in cut) && !("title" in cut), `${row.id}: only the picked fields`);
    const whole = readingOf(row, m, false);
    assert.equal(readingOf(cut, m, false), whole, `${row.id}: ${JSON.stringify(cut)}`);
    seen.add(whole);
  }
  assert.deepEqual([...seen].sort(), ["new", "read", "running", "running-new"], "every reading met");
});

test("the stylesheet never weighs Show N more as an unread row's name: its count of them stands on the end edge", () => {
  const css = read("design/mobile-composer-fixes.css");
  const rule = (src, sel) => {
    const at = src.indexOf(`${sel}{`);
    assert.ok(at >= 0, `rule ${sel}`);
    return src.slice(at + sel.length + 1, src.indexOf("}", at));
  };
  // The legacy bold of "All N" is gone: no reading weighs a more row's words.
  assert.doesNotMatch(css, /li\[data-reading=[^\]]*\]>\.row\.mo/);
  assert.doesNotMatch(css, /\.row\.mo[^{]*\{[^}]*!important/);
  // The thread rows' own weights are as they were.
  assert.match(rule(css, ".bd .app .col li.trw[data-reading=running-new]>.row>.one"), /font-weight:600;color:var\(--text\)/);
  assert.match(rule(css, ".bd .app .col li.trw[data-reading=new]>.row>.one"), /font-weight:700;color:var\(--text\)/);
  // Its words in a control's muted ink at 500, its "2 unread" crisp in full ink at 600, tabular, never shrunk away.
  const ux = read("design/sidebar-ux.css");
  assert.match(rule(ux, ".bd .app .col li>.row.sb-more>.one"), /font-weight:500;color:var\(--text-2\)/);
  const un = rule(ux, ".bd .app .col li>.row.sb-more>.sb-unread");
  assert.match(un, /flex:none/);
  assert.match(un, /font:600 12px\/1 var\(--pd-sans\)/);
  assert.match(un, /color:var\(--text\)/);
  assert.match(un, /font-variant-numeric:tabular-nums/);
});

// The `.sb-meta` ratchet (waves/active #43510 M1, #44192): a one-line token cut with an ellipsis keeps a line at least 1.25
// its size, or the g of "Showing" loses its tail. Read as the cascade reads it: comments gone, every rule (inside
// `@media` and `@container` too), each declaration in source order, a later longhand over an earlier shorthand.
const flat = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
/** Every rule of a stylesheet, nested ones too: [selector, body]. */
const rules = (text) => [...flat(text).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, s, b]) => [s.trim(), b.trim()]);
/** A list split on its top-level commas: `:has(a, b)` stays whole. */
const topLevel = (s, sep) => {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    if (ch === sep && depth === 0) out.push(cur.trim()), (cur = "");
    else cur += ch;
  }
  return cur.trim() ? [...out, cur.trim()] : out;
};
/** A complex selector's subject: its last compound, after the last combinator outside `(...)` and `[...]`. */
const subjectOf = (sel) => {
  let depth = 0, start = 0;
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (depth === 0 && /[\s>+~]/.test(ch)) start = i + 1;
  }
  return sel.slice(start).trim();
};
// Pseudo-classes that match what one of their arguments matches; `:has()` and `:not()` say something else and stay shut.
const MATCHES_ANY = /:(?:is|where|matches|-webkit-any)$/i;
/** Whether a compound is `.sb-meta`: the class itself, or inside an `:is()`, `:where()`, `:matches()`, `:-webkit-any()`. */
const compoundIsMeta = (c) => {
  let depth = 0, top = "", arg = "", fn = "";
  for (const ch of c) {
    if (depth === 0 && ch === "(") (fn = top.match(/:[\w-]+$/)?.[0] ?? ""), (arg = ""), depth++;
    else if (depth === 0 && ch === "[") depth++, (fn = "["), (arg = "");
    else if (depth > 0) {
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth--;
      if (depth > 0) arg += ch;
      else if (MATCHES_ANY.test(fn) && targetsMeta(arg)) return true;
    } else top += ch;
  }
  return /\.sb-meta(?![\w-])/.test(top);
};
/** Whether a selector list styles `.sb-meta` itself (its subject), never a sibling found by `:has(>.sb-meta)`. */
const targetsMeta = (sel) => topLevel(sel, ",").some((one) => compoundIsMeta(subjectOf(one)));
/** A body's declarations in source order: [property, value, important], spaces dropped. */
const decls = (body) =>
  topLevel(body, ";")
    .map((d) => d.match(/^\s*([\w-]+)\s*:\s*([\s\S]*?)\s*$/))
    .filter(Boolean)
    .map(([, p, v]) => {
      const important = /\s*!\s*important\s*$/i.test(v);
      return [p.toLowerCase(), v.replace(/\s*!\s*important\s*$/i, "").trim(), important];
    });
const BASE_FS = 12; // `.sb-meta`'s own size, for a rule that leaves its font-size out
const REM = 16;
/** A font-size in px (`em` and `%` of the base size), or NaN for what cannot be read here. */
const sizePx = (v) => {
  const m = String(v).match(/^(-?[\d.]+)(px|rem|em|%)$/i);
  if (!m) return NaN;
  const n = Number(m[1]), u = m[2].toLowerCase();
  return u === "px" ? n : u === "rem" ? n * REM : u === "em" ? n * BASE_FS : (n / 100) * BASE_FS;
};
/** A line-height as said: a ratio (unitless, `em`, `%`), a length (`px`, `rem`), `normal`, or unread. */
const lineOf = (v) => {
  const s = String(v).trim().toLowerCase();
  if (s === "normal") return { normal: true };
  const m = s.match(/^(-?[\d.]+)(px|rem|em|%)?$/);
  if (!m) return { unread: v };
  const n = Number(m[1]);
  return !m[2] || m[2] === "em" ? { ratio: n } : m[2] === "%" ? { ratio: n / 100 } : { px: m[2] === "rem" ? n * REM : n };
};
/** A `font` shorthand's size and line (`[style] [variant] [weight] size[/line] family`); its line `normal` if left out. */
const fontOf = (v) => {
  const words = topLevel(String(v).replace(/\s*\/\s*/g, "/"), " ");
  for (const w of words) {
    const [size, line] = w.split("/");
    if (Number.isFinite(sizePx(size))) return { fs: sizePx(size), lh: line === undefined ? { normal: true } : lineOf(line) };
  }
  return { fs: NaN, lh: { unread: v } };
};
/**
 * A rule's own line, as its declarations leave it in source order from `seed` (`.sb-meta`'s base for its overrides):
 * null when it sets no `font`, `font-size` or `line-height`; else its size, line and their ratio (NaN when unread).
 * As the cascade has it: a later declaration wins, except a normal one (a `font` and its implicit `line-height:normal`
 * too) over an `!important` one.
 */
const lineRatio = (body, seed = { fs: BASE_FS, lh: null }) => {
  let { fs, lh } = seed, set = false, fsImp = false, lhImp = false;
  const size = (v, imp) => (!fsImp || imp) && ((fs = v), (fsImp = imp));
  const lead = (v, imp) => (!lhImp || imp) && ((lh = v), (lhImp = imp));
  for (const [p, v, imp] of decls(body)) {
    if (p === "font") {
      const f = fontOf(v);
      size(f.fs, imp), lead(f.lh, imp), (set = true);
    } else if (p === "font-size") size(sizePx(v), imp), (set = true);
    else if (p === "line-height") lead(lineOf(v), imp), (set = true);
  }
  if (!set) return null;
  const px = !lh || lh.normal || lh.unread !== undefined ? NaN : lh.px ?? lh.ratio * fs;
  return { fs, lh: px, ratio: px / fs, said: lh?.normal ? "normal" : lh?.unread ?? (lh ? undefined : "unset") };
};
const has = (body, p, re) => decls(body).some(([q, v]) => q === p && re.test(v));
/**
 * Cut on one line: overflow on either axis other than visible (CSS Overflow 3: `overflow-x:hidden`, or `auto`/`scroll`
 * on one axis, turns the other's `visible` into `auto`, which clips it too), and kept on one line or ended with an ellipsis.
 */
const clipsOneLine = (body) =>
  decls(body).some(([p, v]) => /^overflow(?:-x|-y)?$/.test(p) && /\b(?:hidden|clip|auto|scroll)\b/i.test(v)) && (has(body, "white-space", /^nowrap$/) || has(body, "text-overflow", /^ellipsis$/));
const META = ".bd .app .col li>.row.sb-more>.sb-meta";
const short = (r) => !(r.ratio >= 1.25);
const line = (r) => `${r.lh}px for ${r.fs}px (${r.said ?? r.ratio.toFixed(3)})`;

/** What is wrong in a stylesheet: the base `.sb-meta` rule, every rule that styles `.sb-meta`, every clipped one-line rule. */
function ratchet(css) {
  const all = rules(css), wrong = [];
  const base = all.find(([s, b]) => s === META && decls(b).some(([p]) => p === "font"));
  if (!base) wrong.push(`no ${META} rule with a font`);
  else {
    const [, b] = base;
    for (const [p, re] of [["overflow", /^hidden$/], ["text-overflow", /^ellipsis$/], ["white-space", /^nowrap$/]]) if (!has(b, p, re)) wrong.push(`${META}: no ${p}`);
    if (!has(b, "font", /^500 12px\/16px var\(--pd-sans\)$/)) wrong.push(`${META}: its font is not 500 12px/16px var(--pd-sans)`);
    const r = lineRatio(b);
    if (!(r.lh >= 16) || short(r)) wrong.push(`${META}: a line ${line(r)}`);
  }
  // Every rule that styles `.sb-meta`, overrides and breakpoints too, over the base's own line.
  const seed = base ? { fs: lineRatio(base[1]).fs, lh: { px: lineRatio(base[1]).lh } } : undefined;
  for (const [s, b] of all) {
    if (!targetsMeta(s)) continue;
    const r = lineRatio(b, seed);
    if (r && short(r)) wrong.push(`${s}: .sb-meta under a line ${line(r)}`);
  }
  // Anywhere else, a one-line clip that says its own font or line.
  for (const [s, b] of all) {
    if (!clipsOneLine(b) || !decls(b).some(([p]) => p === "font" || p === "line-height")) continue;
    const r = lineRatio(b);
    if (short(r)) wrong.push(`${s}: clipped on one line under a line ${line(r)}`);
  }
  return wrong;
}

test("no one-line token in the sidebar cuts its words under a line shorter than 1.25 of its size (`.sb-meta` and every clip)", () => {
  // "Showing all 24" / "25 left": cut with an ellipsis, so its line is tall enough for a descender (the g of "Showing"),
  // 16px as the app's small type; never `/1` beside `overflow:hidden`, which cuts the g's tail off.
  const ux = read("design/sidebar-ux.css");
  assert.deepEqual(ratchet(ux), [], "design/sidebar-ux.css");
  assert.ok(rules(ux).filter(([s]) => targetsMeta(s)).length >= 2, "the base rule and its breakpoint override both read");

  const BASE = `${META}{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:500 12px/16px var(--pd-sans)}`;
  const caught = (css, why) => assert.notDeepEqual(ratchet(css), [], `caught: ${why}`);
  const passed = (css, why) => assert.deepEqual(ratchet(css), [], `passed: ${why}`);
  passed(BASE, "the base alone");
  passed(`/* ${META}{line-height:1} */${BASE}`, "a rule in a comment");
  passed(`${BASE}@media (pointer:coarse){${META}{display:none}}`, "an override with no font");
  passed(`${BASE.replace("{", "{ ")}.x>.sb-meta{font:500 12px / 16px var(--pd-sans) !important}`, "spaces round the slash, !important");
  passed(`${BASE}.x>.sb-meta{font:500 12px/1 var(--pd-sans);line-height:16px!important}`, "a later longhand mends the shorthand");
  passed(`${BASE}.x>.sb-meta{line-height:1.25}.y>.sb-meta{font:12px/1.5em var(--pd-sans)}.z>.sb-meta{font:italic 600 12px/125% x}`, "1.25, 1.5em, 125%");
  passed(`${BASE}.bd .app .col li>.row.sb-more:has(>.sb-meta)>.one{overflow:hidden;font:12px/1 var(--pd-sans)}`, ":has(>.sb-meta)>.one styles .one");
  passed(`${BASE}.badge{overflow:hidden;font:600 12px/1 var(--pd-sans)}`, "a fixed-height badge, neither nowrap nor ellipsis");
  passed(`${BASE}.x>.y:not(.sb-meta){line-height:1}`, ":not(.sb-meta) styles what is not it");
  passed(`${BASE}.x>.sb-meta{line-height:12px;font:500 12px/16px var(--pd-sans)}`, "a normal line-height, then the shorthand over it");
  passed(`${BASE}.x>.sb-meta{line-height:12px!important;line-height:16px!important}`, "a later !important over an earlier one");
  // Every unit's branch, read right (the twins of the caught ones below).
  passed(`${BASE}.x>.sb-meta{font:0.75rem/1rem var(--pd-sans)}`, "font:0.75rem/1rem");
  passed(`${BASE}.x>.sb-meta{font-size:1em}`, "font-size:1em under the base's 16px line");
  passed(`${BASE}.x>.sb-meta{font:100%/16px var(--pd-sans)}`, "font:100%/16px");
  const at = (body, fs, lh) => {
    const r = lineRatio(body, { fs: BASE_FS, lh: { px: 16 } });
    assert.deepEqual([r.fs, r.lh], [fs, lh], body);
  };
  at("font:0.75rem/1rem var(--pd-sans)", 12, 16);
  at("font-size:1em", 12, 16);
  at("font:100%/16px var(--pd-sans)", 12, 16);
  at("font:12px/125% x", 12, 15);
  at("font:12px/1.5em x", 12, 18);
  at("font-size:1.5rem;line-height:1.25", 24, 30);
  at("line-height:12px!important;font:500 12px/16px var(--pd-sans)", 12, 12);
  at("font-size:16px ! important;font:500 12px/16px var(--pd-sans)", 16, 16);
  at("font-size:16px!important;font-size:14px!important;line-height:normal", 14, NaN);
  // A later longhand in the same rule.
  caught(BASE.replace("var(--pd-sans)}", "var(--pd-sans);line-height:12px}"), ";line-height:12px after font:500 12px/16px");
  // Later overrides, at a breakpoint or a container's width.
  caught(`${BASE}@media (pointer:coarse){${META}{font:500 12px/1 var(--pd-sans)}}`, "a later font:500 12px/1");
  caught(`${BASE}@container sh (width < 252px){.x>.sb-meta{line-height:12px}}`, "a later line-height:12px");
  caught(`${BASE}.x>.sb-meta{line-height:1}`, "a later line-height:1");
  caught(`${BASE}.a, .b>.sb-meta::after{line-height:0}`, "line-height:0, second in a selector list");
  caught(`${BASE}.x>.sb-meta{font-size:14px}`, "a bigger size over the base's 16px line");
  // `.sb-meta` as the subject through a pseudo-class that matches its argument.
  caught(`${BASE}.bd .app .col li>.row.sb-more>:is(.one,.sb-meta){font:500 12px/1 var(--pd-sans)}`, ">:is(.one,.sb-meta)");
  caught(`${BASE}.x>:where(.sb-meta){line-height:1}`, ">:where(.sb-meta)");
  caught(`${BASE}.x :-webkit-any(.a>.sb-meta, .b){line-height:1}`, ":-webkit-any(.a>.sb-meta, .b)");
  // A normal declaration never over an earlier `!important` one.
  caught(`${BASE}.x>.sb-meta{line-height:12px!important;font:500 12px/16px var(--pd-sans)}`, "line-height:12px!important, then a normal font");
  caught(`${BASE}.x>.sb-meta{font-size:16px!important;font:500 12px/16px var(--pd-sans)}`, "font-size:16px!important, then a normal font");
  // Weightless shorthands and longhands, in every unit.
  for (const f of ["12px/1", "12px/100%", "12px/1em", "12px/0.75rem", "0.75rem/1", "12px/14px", "italic 600 12px/100%"]) caught(`${BASE}.x>.sb-meta{font:${f} var(--pd-sans)}`, `font:${f}`);
  caught(`${BASE}.x>.sb-meta{font:12px sans-serif}`, "font:12px sans-serif sets line-height normal");
  caught(`${BASE}.x>.sb-meta{font-size:12px;line-height:14px}`, "font-size:12px;line-height:14px");
  caught(`${BASE}.x>.sb-meta{font:inherit}`, "a font it cannot read");
  // Elsewhere: a one-line clip, kept to its line or ended with an ellipsis.
  caught(`${BASE}.x{overflow:hidden;white-space:nowrap;font:12px/1 var(--pd-sans)}`, "a clipped nowrap line at 12px/1");
  caught(`${BASE}.x{overflow-y:clip;text-overflow:ellipsis;line-height:1}`, "a clipped ellipsis line at 1");
  caught(`${BASE}.x{overflow-x:hidden;white-space:nowrap;text-overflow:ellipsis;font:12px/1 var(--pd-sans)}`, "overflow-x:hidden clips the block axis too");
  caught(`${BASE}.x{overflow:auto;white-space:nowrap;font:12px/1 var(--pd-sans)}`, "overflow:auto clips");
  // The base itself.
  caught(BASE.replace("text-overflow:ellipsis;", ""), "the base without its ellipsis");
  caught(BASE.replace("12px/16px", "12px/1"), "the base at 12px/1");
  caught(`.x{color:red}`, "no base at all");
});

test("how many folded away are unread: those reading new or running-new, never one drawn, read or with no snapshot", () => {
  const keys = ["a", "b", "c", "d", "e"];
  assert.equal(hiddenThreadsUnreadCount(keys, ["a"], rows(keys), by({ a: "new", b: "read", c: "running", d: "read", e: "read" })), 0, "the drawn one is never counted");
  assert.equal(hiddenThreadsUnreadCount(keys, ["a"], rows(keys), by({ a: "read", b: "new", c: "running-new", d: "running", e: "new" })), 3);
  assert.equal(hiddenThreadsUnreadCount(keys, ["a", "b"], { c: { state: "asleep" } }, by({ c: "new" })), 1, "no snapshot: read");
  // Expanded: nothing folded, nothing read at all.
  let asked = 0;
  assert.equal(hiddenThreadsUnreadCount(keys, keys, rows(keys), () => (asked++, "new")), 0);
  assert.equal(asked, 0);
  assert.equal(hiddenThreadsUnreadCount([], [], {}, () => "new"), 0);
  // A key named twice counts once.
  assert.equal(hiddenThreadsUnreadCount(["a", "b", "b"], ["a"], rows(["a", "b"]), by({ a: "read", b: "new" })), 1);
  // It agrees with the heaviest reading: some unread exactly when a reading is given.
  const mixes = [{ b: "read", c: "read" }, { b: "running", c: "read" }, { b: "running-new", c: "read" }, { b: "new", c: "running-new" }];
  for (const m of mixes) {
    const count = hiddenThreadsUnreadCount(["a", "b", "c"], ["a"], rows(["a", "b", "c"]), by({ a: "read", ...m }));
    const heaviest = hiddenThreadsReading(["a", "b", "c"], ["a"], rows(["a", "b", "c"]), by({ a: "read", ...m }));
    assert.equal(count > 0, heaviest !== null, JSON.stringify(m));
  }
});

test("Threads watches the folded threads only while some are folded, and says how many are unread on Show N more", () => {
  const src = read("shell/Sidebar.tsx");
  const start = src.indexOf("function Threads(");
  assert.ok(start >= 0);
  const end = src.indexOf("\nfunction ", start + 1);
  const threads = src.slice(start, end > 0 ? end : undefined);
  assert.match(src, /import \{[^}]*\bREADING_PICK_FIELDS\b[^}]*\bhiddenThreadsReading\b[^}]*\bhiddenThreadsUnreadCount\b[^}]*\} from "\.\.\/seen";/);
  // One flat list: rows fold away whenever more than SHOWN are unpinned, and only then are they watched.
  assert.match(threads, /usePicks\(\(\) => \(!half\(\)\.alone\(\) && !all\(\) && unpinnedCount\(\) > SHOWN \? spec\(\) : null\), READING_PICK_FIELDS\)/);
  assert.match(threads, /hiddenReading = createMemo\(\(\) => \(all\(\) \|\| unpinnedCount\(\) <= SHOWN \? null :/);
  assert.match(threads, /hiddenUnread = createMemo\(\(\) => \(all\(\) \|\| unpinnedCount\(\) <= SHOWN \? 0 : hiddenThreadsUnreadCount\(keys\(\), shown\(\), hiddenPicks\(\)\.picked, reading\)\)\)/);
  // Show N more while rows are folded away; Show less once all are drawn and there were some to fold.
  assert.match(threads, /const canFold = \(\) => \(all\(\) \? unpinnedCount\(\) > SHOWN : keys\(\)\.length > shown\(\)\.length\);/);
  assert.match(threads, /<Show when=\{canFold\(\)\}>/, "Show more for every list, never held back by a grouping");
  // The hub's next page once every row read is drawn: expanded, or nothing folded away (never under Show N more).
  // Kept from its press until the rows it read are in the list (`useMoreKept`): the column never cut short meanwhile.
  assert.match(threads, /const listedMore = useMoreKept\(\(\) => listedPage, \{ scope: \(\) => props\.project, has: \(id\) => id in groups\(\)\.picked \}\);/);
  assert.match(threads, /<Show when=\{listedMore\.shown\(\) && \(all\(\) \|\| !canFold\(\)\)\}>/, "the hub's next page once every row read is drawn, with no grouping guard");
  assert.doesNotMatch(threads, /grouped\(\)/, "no grouping guard left");
  assert.match(threads, /hiddenThreadsReading\(keys\(\), shown\(\), hiddenPicks\(\)\.picked, reading\)/);
  assert.match(threads, /<li data-reading=\{hiddenReading\(\) \?\? undefined\}>/);
  // One MoreRow whose words change (Show N more, then Show less), so the focus stays on it (Review 1 P2-4a).
  const more = threads.slice(threads.indexOf("<MoreRow", threads.indexOf("<li data-reading=")), threads.indexOf("/>", threads.indexOf("<MoreRow", threads.indexOf("<li data-reading="))));
  assert.match(more, /name=\{all\(\) \? "Show less" : `Show \$\{Math\.max\(1, keys\(\)\.length - shown\(\)\.length\)\} more`\}/);
  assert.match(more, /toggle=\{all\(\) \? "collapse" : "expand"\}/);
  assert.match(more, /unread=\{all\(\) \? 0 : hiddenUnread\(\)\}/);
  // "Showing all M" only when the device holds every row; above the hub's Load more, "Showing M" (Review 1 P2-2).
  assert.match(more, /meta=\{all\(\) \? \(listedPage\.hasMore\(\) \|\| listedMore\.shown\(\) \? `Showing \$\{keys\(\)\.length\}` : `Showing all \$\{keys\(\)\.length\}`\) : null\}/);
  assert.doesNotMatch(threads.slice(threads.indexOf("<li data-reading="), threads.indexOf("</li>", threads.indexOf("<li data-reading="))), /<Show\s+when=\{all\(\)\}/, "no second button swapped in");
  assert.match(threads, /less=\{all\(\) && canFold\(\) \? \(\) => setAll\(false\) : null\}/, "the head's Less while drawn in full");
  // The more row says its count in words ("2 unread"), never as a dot or a badge.
  const row = src.slice(src.indexOf("function MoreRow("), src.indexOf("\n}\n", src.indexOf("function MoreRow(")));
  assert.match(row, /<span class="sr">, <\/span>\s*<span class="sb-unread num">\s*<bdi>\{`\$\{n\(\)\} unread`\}<\/bdi>\s*<\/span>/, "said as its own phrase after the words");
  assert.match(row, /<span class="sr">, <\/span>\s*<span class="sb-meta num">\s*<bdi>\{m\(\)\}<\/bdi>\s*<\/span>/);
  assert.doesNotMatch(row, /dot|badge|class="nda"/);
  // A hub page's label in the column with no mid-dot: "Load more" and its "1,234 left" (Review 1 M5).
  assert.match(threads, /<MoreRow name=\{pageWords\(listedMore\.label\(\)\)\.name\} meta=\{pageWords\(listedMore\.label\(\)\)\.meta\} icon="i-arrow-d" onClick=\{\(\) => listedMore\.more\(\)\}/);
  // Less: its visible word first in its name, never an aria-label over it (WCAG 2.5.3); the focus goes on (P2-4).
  assert.doesNotMatch(src, /class="(hh|og)-less"[^>]*aria-label=/);
  assert.equal(src.match(/<span>Less<\/span>\s*<span class="sr">\{props\.fewer\}<\/span>/g)?.length, 2, "a half's head and a page of outcomes");
  // Each head and each page says its own: read off the call itself, so one that says nothing is never met by another's.
  const calls = (name) => [...src.matchAll(new RegExp(`<${name}\\b[\\s\\S]*?\\n?\\s*/>`, "g"))].map((m) => /\bfewer=("[^"]*"|\{[^{}]*\})/.exec(m[0])?.[1] ?? "none");
  assert.deepEqual(calls("HalfHead").sort(), ['", show fewer outcomes"', '{props.project ? ", show fewer discussions" : ", show fewer threads"}'], "the two halves' heads");
  assert.deepEqual(calls("OutcomePager"), ['", show fewer outcomes"', '", show fewer settled outcomes"'], "and the two pages of outcomes");
  assert.match(src, /function HalfHead\(props: \{[^)]*\bfewer: string;/, "asked of every head");
  assert.match(src, /class="hh-less" data-more-toggle="collapse" onClick=\{\(e\) => lessThenFocus\(/);
  // The groups' snapshot is left as it was: a new line in a running thread regroups nothing.
  const settle = read("shell/settle.tsx");
  const grouped = settle.match(/export const GROUPED_BY = \[([^\]]*)\];/);
  assert.ok(grouped, "GROUPED_BY found");
  assert.doesNotMatch(grouped[1], /"last_at"|"last_turn/, "lines and turn ends stay out of the groups' snapshot");
});
