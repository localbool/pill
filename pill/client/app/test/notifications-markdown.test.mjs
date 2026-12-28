// Notifications and toasts say plain words, never an agent's markdown (waves/active #41203, bugs/triage #41202: the
// owner's `2 notices dismissed` toast read `**Mobile Dogfood OTA `d0af229c` is live** — …` as written). The app's reader
// (`kit/plainMarkdown.ts`) is held to the hub's own table (pill/crates/hub/src/notifications/tests.rs `PLAIN_CASES`, read
// here from its source, so the two never drift), is linear on crafted input, and is what every toast a notification or
// an ask's, a notice's or a settle's row starts says: `sayHere` (an ask raised while in front), `aboutAsk`, `noticeAbout`
// and `planSettleToast`. A notification itself is read once, by the hub: `onNotify` says its words as they came (a code
// span's `src/*.rs` or `__init__.py` is never read again as marks). Drawn in the app by
// `notifications-markdown-browser.test.mjs`.
//
//   node --test test/notifications-markdown.test.mjs      (in pill/client/app, after `npm ci`)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, "../src");
const read = (p) => asEnglish(readFileSync(resolve(SRC, p), "utf8"));
/** The code alone: comments taken out, so a comment that names a thing is never read as doing it. */
const code = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
const J = JSON.stringify;

const P = await load("kit/plainMarkdown");
const A = await load("asks/askToast");
const S = await load("shell/settleToast");
const M = await load("kit/andMore");
const O = await load("shell/threadOrder");

/** What no plain words may hold: a mark of markdown left standing. */
const RAW = /\*\*|__|~~|`|!\[|\]\(/;

// ------------------------------------------------------------------ the hub's table, read from its source

/** Rust string literals and names, in order, from `src` (comments skipped): enough of Rust's syntax for a table of `&str`. */
function rustTokens(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === '"') {
      let s = "";
      i++;
      while (src[i] !== '"') {
        if (src[i] === "\\") {
          const e = src[i + 1];
          if (e === "u") {
            const end = src.indexOf("}", i);
            s += String.fromCodePoint(parseInt(src.slice(i + 3, end), 16));
            i = end + 1;
            continue;
          }
          s += { n: "\n", r: "\r", t: "\t", 0: "\0", "\\": "\\", '"': '"', "'": "'" }[e];
          i += 2;
        } else s += src[i++];
      }
      i++;
      out.push({ str: s });
    } else if (/[A-Z_]/.test(c)) {
      let name = "";
      while (/[A-Z_0-9]/.test(src[i])) name += src[i++];
      out.push({ name });
    } else i++;
  }
  return out;
}

const HUB_TESTS = readFileSync(resolve(here, "../../../crates/hub/src/notifications/tests.rs"), "utf8");
const constOf = (name) => {
  const m = HUB_TESTS.match(new RegExp(`const ${name}: &str = ("(?:[^"\\\\]|\\\\.)*");`));
  assert.ok(m, `the hub's ${name}`);
  return rustTokens(m[1])[0].str;
};
const OTA_NOTICE = constOf("OTA_NOTICE");
const OTA_WORDS = constOf("OTA_WORDS");
const CASES = (() => {
  const from = HUB_TESTS.indexOf("const PLAIN_CASES: &[(&str, &str, &str)] = &[");
  assert.ok(from >= 0, "the hub's PLAIN_CASES");
  const body = HUB_TESTS.slice(HUB_TESTS.indexOf("&[", from + 30) + 2, HUB_TESTS.indexOf("\n];", from));
  const named = { OTA_NOTICE, OTA_WORDS };
  const vals = rustTokens(body).map((t) => (t.name !== undefined ? named[t.name] : t.str));
  assert.ok(vals.every((v) => typeof v === "string"), "every value a string or a known name");
  assert.equal(vals.length % 3, 0, "(input, body, title) each");
  const out = [];
  for (let k = 0; k < vals.length; k += 3) out.push(vals.slice(k, k + 3));
  return out;
})();

test("the app reads markdown as the hub does, case for case (the hub's own table)", () => {
  assert.ok(CASES.length >= 20, `the table is read whole: ${CASES.length}`);
  assert.equal(OTA_WORDS, "Mobile Dogfood OTA d0af229c is live — install from https://builds.tail/pill/ (fallback: https://abdullahs-mac.tail/)");
  for (const [input, body, title] of CASES) {
    assert.equal(P.plainMarkdownText(input), body, `body of ${J(input)}`);
    assert.equal(P.plainMarkdownLine(input), title, `line of ${J(input)}`);
  }
});

test("the owner's notice and what must stay as written", () => {
  assert.equal(P.plainMarkdownLine(OTA_NOTICE), OTA_WORDS);
  assert.doesNotMatch(P.plainMarkdownLine(OTA_NOTICE), RAW);
  for (const kept of ["foo_bar_baz", "2 * 3 * 4", "*** #1", "a < b > c", "Vec<String>", "lone || pipes", 'via view "Release board"', "https://builds.tail/pill/", "C#", "~5 min", "日本語 😀"]) {
    assert.equal(P.plainMarkdownLine(kept), kept, kept);
  }
  // Code keeps its words, marks and all.
  assert.equal(P.plainMarkdownLine("`foo_bar` `a * b` `d0af229c`"), "foo_bar a * b d0af229c");
  // Empty stays empty; marks alone are nothing.
  for (const nothing of ["", "   ", "---", "![](x.png)", "```"]) assert.equal(P.plainMarkdownLine(nothing), "", J(nothing));
});

test("linear on crafted input: 100k characters of openers with no closers read in milliseconds", () => {
  const crafted = {
    stars: "*a".repeat(50_000),
    unders: "_a_ ".repeat(25_000),
    tildes: "~~a".repeat(33_000),
    ticks: Array.from({ length: 5_000 }, (_, n) => "`".repeat((n % 50) + 1) + "x").join(""),
    "link openers": "[a](".repeat(25_000),
    "nested brackets": "[".repeat(50_000) + "](x)".repeat(12_500),
    parentheses: "[a](" + "(".repeat(100_000),
    references: "[a][b".repeat(20_000),
    angles: "<a".repeat(50_000),
    tags: "<b ".repeat(33_000),
    titles: '[a](x "'.repeat(14_000),
    mixed: "**_~~`[<(\\".repeat(10_000),
    lines: "> - # x\n".repeat(12_500),
    fences: "```\n".repeat(25_000),
    // Whitespace inside a line, never at its end: a trim anchored at the end would try again from every space.
    "inner spaces": "a" + " ".repeat(100_000) + "b",
    "heading spaces": "## a" + " ".repeat(100_000) + "b ##",
    "cell spaces": "| a" + " ".repeat(100_000) + "b |\n| - |",
    // One paragraph of many lines, its marks never closed: read once, not once a line.
    "open lines": "**a [b](\n".repeat(11_000),
    "tag lines": "<li>a\n".repeat(16_000),
  };
  for (const [name, input] of Object.entries(crafted)) {
    const at = performance.now();
    const text = P.plainMarkdownText(input);
    const line = P.plainMarkdownLine(input);
    const took = performance.now() - at;
    assert.ok(took < 1500, `${name}: ${took.toFixed(1)} ms`);
    if (name.endsWith(" spaces")) assert.deepEqual([text, line], ["a b", "a b"], name);
  }
});

test("a title is a name first: only what can be nothing but markdown goes", () => {
  const said = {
    "**Release** `train`": "Release train",
    "# Release notes ##": "Release notes",
    "[**PR #42**](https://x.dev/a_(b) \"t\") ~~old~~": "PR #42 old",
    "***Hot*** “**Quoted**”, then **a `b` c**.": "Hot “Quoted”, then a b c.",
    "**日本語** **🚀 Launch** <https://a.b/c>": "日本語 🚀 Launch https://a.b/c",
    "``a`b`` and `c`": "a`b and c",
    "---": "",
    "![](x.png)": "",
    "": "",
  };
  for (const [title, words] of Object.entries(said)) assert.equal(P.plainMarkdownTitle(title), words, title);
  // A name's own marks: a file, a glob, a tag, a list's number, code with no ticks round it.
  for (const kept of ["2. Second pass", "- dash", "Fix __init__.py and src/*.rs, tests/*.rs", "Glob src/**/*.rs and test/**/*.rs", "**/*.rs and src/**", "Pass **kwargs to foo(**opts)", "2 ** 3 ** 4", "Fix <table> overflow, strip <br>", "[ui][bug] Crash in handlers[i](event)", "snake_case _it_", "**unclosed", "C# and Vec<String>"]) {
    assert.equal(P.plainMarkdownTitle(kept), kept, kept);
  }
  for (const [name, crafted] of Object.entries({ stars: "**a".repeat(200), links: "[a](".repeat(150), ticks: "`a".repeat(300), long: "**a** ".repeat(50_000) })) {
    const at = performance.now();
    P.plainMarkdownTitle(crafted);
    assert.ok(performance.now() - at < 250, name);
  }
  // A thread's name in its head, its row and Home: never nothing.
  assert.deepEqual(["**Release** `train`", "---", "  ", undefined].map(O.threadTitle), ["Release train", "---", "New thread", "New thread"]);
});

test("`<first> and N more` keeps its count in view, however long the first is", () => {
  assert.equal(M.andMore("Release notes", 2), "Release notes and 2 more");
  assert.equal(M.andMore(OTA_WORDS, 1), "Mobile Dogfood OTA d0af229c is live — install from… and 1 more");
  assert.equal(M.andMore("x".repeat(M.FIRST_MOST), 1), `${"x".repeat(M.FIRST_MOST)} and 1 more`, "one that fits is whole");
  assert.equal(M.andMore("x".repeat(90), 1), `${"x".repeat(M.FIRST_MOST)}… and 1 more`, "one long word is cut where it must be");
  assert.equal(M.andMore("日本語".repeat(20), 9), `${"日本語".repeat(20).slice(0, M.FIRST_MOST / 2)}… and 9 more`, "a wide letter counts for two");
  assert.doesNotMatch(M.andMore("👩‍👩‍👧‍👦".repeat(40), 1), /\u200d…/, "never inside a joined emoji");
});

// ------------------------------------------------------------------ the toasts that name an ask, a notice, a thread

test("an ask's toast says its title, its choice, its parts and its thread in words alone", () => {
  const ask = { id: "ask_1", title: "**Publish** `v1.2.3`?", thread: "thr_1", project: "prj_1" };
  const approve = { id: "p", spec: { kind: "approve" } };
  const ctx = { approve: true, threadTitle: "## Release **train**", projectName: "Pill" };
  const a = A.aboutAsk(ask, [{ part: approve, value: { kind: "yes" } }], ctx);
  assert.equal(a.title, "Publish v1.2.3?");
  assert.equal(a.threadTitle, "Release train");
  const p = A.planAskToast({ text: "", about: [a], taken: 1 }, { thread: null, ask: null });
  assert.equal(p.text, "Approved “Publish v1.2.3?”");
  assert.equal(p.subtitle, "Release train in Pill");
  // A choice's label.
  const choice = { id: "c", spec: { kind: "choice", options: [{ id: "w", label: "**Weekly** (`cron`)" }] } };
  assert.equal(A.aboutAsk(ask, [{ part: choice, value: { kind: "chosen", options: ["w"] } }], ctx).choiceLabel, "Weekly (cron)");
  // A multi-part ask's checklist.
  const parts = [
    { label: "**Date**", done: true, required: true },
    { label: "[Venue](https://x.dev/v)", done: false, required: true },
  ];
  assert.deepEqual(A.aboutAsk(ask, [], { ...ctx, parts }).parts, [
    { label: "Date", done: true },
    { label: "Venue", done: false },
  ]);
  // Several at once: the subtitle and the Details rows.
  const b = A.aboutAsk({ ...ask, id: "ask_2", title: "~~Old~~ **new** plan" }, [], ctx);
  const many = A.planAskToast({ text: "", about: [a, b], taken: 2 }, { thread: null, ask: null });
  assert.equal(many.subtitle, "Publish v1.2.3? and 1 more");
  assert.deepEqual(
    many.rows.map((r) => r.label),
    ["Publish v1.2.3?", "Old new plan"],
  );
  for (const words of [many.text, many.subtitle, ...many.rows.map((r) => r.label)]) assert.doesNotMatch(words, RAW, words);
  // Nothing but marks: the toast still names it.
  assert.equal(A.aboutAsk({ ...ask, title: "---" }, [], ctx).title, "Ask");
});

test("a settle's toast names its threads in words alone, one, several and Details", () => {
  const t = (id, title) => ({ id, title, project: null });
  const one = S.planSettleToast([t("t1", "**Fix** the `toast`")]);
  assert.deepEqual(one, { text: "Settled “Fix the toast”", undo: "Undo" });
  const many = S.planSettleToast([t("t1", "## Plan the **launch**"), t("t2", "[Docs](https://x.dev/d) pass"), t("t3", "   ")]);
  assert.equal(many.subtitle, "Plan the launch and 2 more");
  assert.deepEqual(
    many.rows.map((r) => [r.id, r.title]),
    [
      ["t1", "Plan the launch"],
      ["t2", "Docs pass"],
      ["t3", "Thread"],
    ],
  );
  // The fault toasts' one title (`settle.tsx`), as the others: plain words; marks alone as written; none, "Thread".
  assert.deepEqual(["**Fix** the `toast`", "---", "   ", " Release "].map(S.settledTitle), ["Fix the toast", "---", "Thread", "Release"]);
  // A plain title is kept as it was.
  assert.deepEqual(S.planSettleToast([t("a", "Release notes")], true), { text: "Settled 1 thread", subtitle: "Release notes", undo: "Undo all", rows: [t("a", "Release notes")] });
});

// ------------------------------------------------------------------ where each surface reads it (source)

test("every surface that says a notification or names a row reads it in plain words (source)", () => {
  const helper = read("kit/plainMarkdown.ts");
  assert.doesNotMatch(code(helper), /^import /m, "the reader imports nothing: any chunk may take it");

  // A notification is read once, by the hub: the device says its words as they came, never read as markdown again.
  const rt = code(read("platform/bridgeRuntime.ts"));
  assert.doesNotMatch(rt, /plainMarkdown/, "onNotify never reads the hub's words again");
  assert.match(rt, /notifyLocal\(\{\s*title: n\.title \?\? "",\s*body: n\.body \?\? "",/, "the banner");
  assert.match(rt, /const \[title, body\] = \[n\.title, n\.body\]\.map\(\(v\) => \(v \?\? ""\)\.trim\(\)\)/, "the in-app toast");

  const here = code(read("shell/BridgeRuntime.tsx"));
  assert.match(here, /const title = plainMarkdownTitle\(str\(ask\.title\)\) \|\| text;/, "an ask raised while in front");

  const notices = code(read("asks/noticeDismiss.ts"));
  assert.match(notices, /export function noticeTitle\(text: string\): string \{\s*return noticeSheetParts\(text\)\.title;\s*\}/);
  assert.match(notices, /threadTitle: plainMarkdownTitle\(names\.threadTitle \?\? ""\) \|\| undefined,/);

  const asks = code(read("asks/askToast.ts"));
  assert.match(asks, /title: plainMarkdownTitle\(str\(ask\.title\)\) \|\| "Ask",/);
  assert.match(asks, /threadTitle: plainMarkdownTitle\(ctx\.threadTitle \?\? ""\) \|\| undefined,/);

  // A thread's name where a toast stands beside it: its head, its row, Home's lists.
  assert.match(code(read("thread/Thread.tsx")), /title=\{threadTitle\(row\(\)\?\.title\)\}[\s\S]{0,240}<span class="th-title-tx">\{threadTitle\(row\(\)\?\.title\)\}<\/span>/);
  assert.match(code(read("shell/Sidebar.tsx")), /const name = \(\) => threadTitle\(props\.row\.title\);/);
  assert.match(code(read("App.tsx")), /<span class="ht-name one" dir=\{nameDir\(threadTitle\(row\(\)\.title\)\)\}>\{threadTitle\(row\(\)\.title\)\}<\/span>/);
  assert.match(code(read("glance/Glance.tsx")), /<span class="gl-t" dir="auto">\{threadTitle\(props\.thread\.title\)\}<\/span>/);

  const settle = code(read("shell/settleToast.ts"));
  assert.match(settle, /const items = all\.map\(said\);/);
  // A settle's fault toasts name their thread in plain words too.
  const faults = code(read("shell/settle.tsx"));
  assert.match(faults, /`“\$\{settledTitle\(one\.title\)\}” is still settled`/);
  assert.match(faults, /`Couldn't settle “\$\{settledTitle\(refused\[0\]!\.title\)\}”`/);
  assert.doesNotMatch(faults, /“\$\{(one|refused\[0\]!)\.title\}”/, "never a thread's title as written");
  // So do a snooze's and a pin's, said or refused.
  assert.match(faults, /`Couldn't snooze “\$\{settledTitle\(name \|\| titleOf\(had\[0\]!\.id\)\)\}”`/);
  assert.match(faults, /text: `Snoozed until \$\{wakeLabel\(until\)\}`,\s*subtitle: settledTitle\(name \|\| titleOf\(one\.id\)\),/);
  assert.match(faults, /const what = settledTitle\(name \|\| titleOf\(thread\)\);/);
});
