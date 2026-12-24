// Sidebar Pages (S3): the publish-time lint (kit: 1). It has the spec's 25 rule ids in order (Kit 2's six last), finds every bad fixture
// under its rule with words that say what to do, passes the good ones clean, closes the known ways round it, reports
// at most a few findings per rule, and runs in time linear in the bundle (a 2 MiB adversarial bundle in well under a
// second). The fixtures are written to be shared with the hub's lint.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inTime } from "./in-time.mjs";
import { load } from "./ts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = JSON.parse(readFileSync(resolve(HERE, "fixtures/sidebar-pages-lint.json"), "utf8"));
const { lintPage, lintHtml, RULES, RULE_IDS, MOST_PER_RULE, MOST_FINDINGS } = await load("sidebar-pages/lint");
const { KIT_VERSION } = await load("sidebar-pages/types");

const CANON = ["raw-color", "shadow", "gradient", "radius", "font", "emoji", "h1", "position-fixed", "viewport-height", "inline-handler", "eval", "external-url", "empty", "size", "script-src", "stylesheet-link", "embed", "icon", "clipboard-api", "kit-api", "undeclared-port", "port-escape", "unlabelled-control", "status-dot", "drag-only"];
const KIT2 = CANON.slice(19);

test("lint: the spec's 25 rule ids, core 12, structural 6, clipboard-api then Kit 2's 6, each with its words", () => {
  assert.deepEqual([...RULE_IDS], CANON);
  assert.deepEqual(Object.keys(RULES), CANON);
  assert.deepEqual(FIX.rules, CANON, "the shared fixtures name the same ids");
  for (const r of CANON) assert.ok(typeof RULES[r] === "string" && RULES[r].length > 20, r);
});

test("lint: every bad fixture is found under its rule, with words that say what to do", () => {
  assert.equal(FIX.kit, KIT_VERSION);
  for (const f of FIX.bad) {
    const found = lintPage(f.html);
    const it = found.find((x) => x.rule === f.rule);
    assert.ok(it, `${f.name}: expected ${f.rule}, got ${JSON.stringify(found)}`);
    assert.ok(it.message.startsWith(RULES[f.rule]), f.name);
    assert.ok(it.line >= 1, f.name);
  }
  const rules = new Set([...FIX.bad, ...FIX.kit2].map((f) => f.rule));
  for (const r of CANON) if (r !== "size") assert.ok(rules.has(r), `a fixture for ${r}`);
});

// The same cases the hub's linter reads (sidebar_page_lint.rs `kit2_fixtures_are_found_at_the_same_lines`): each found
// under its rule at exactly its line and nowhere else, and each negative clean of Kit 2's rules.
test("lint: Kit 2's rules find every shared fixture at exactly the hub's line, and pass every negative", () => {
  const opts = (f) => (f.declaredSlots ? { declaredSlots: f.declaredSlots } : {});
  for (const r of KIT2) assert.ok(FIX.kit2.filter((f) => f.rule === r).length >= 2, `two fixtures for ${r}`);
  for (const f of FIX.kit2) {
    const found = lintPage(f.html, opts(f));
    const lines = found.filter((x) => x.rule === f.rule).map((x) => x.line);
    assert.deepEqual(lines, [f.line], `${f.name}: ${JSON.stringify(found)}`);
    assert.ok(found.find((x) => x.rule === f.rule).message.startsWith(RULES[f.rule]), f.name);
  }
  for (const f of FIX.kit2_ok) {
    const found = lintPage(f.html, opts(f)).filter((x) => KIT2.includes(x.rule));
    assert.deepEqual(found, [], f.name);
  }
  assert.ok(FIX.kit2.some((f) => f.declaredSlots) && FIX.kit2_ok.some((f) => f.declaredSlots), "declaredSlots cases both ways");
  assert.equal(lintHtml, lintPage, "lintHtml is the spec's name for lintPage");
});

test("lint: undeclared-port holds a literal slot to a slot's syntax, and to the declared slots when given", () => {
  const ports = (html, declaredSlots) => lintPage(html, declaredSlots ? { declaredSlots } : {}).filter((x) => x.rule === "undeclared-port").map((x) => x.excerpt);
  const page = (call) => `<main class="u-page"><h2>A</h2></main><script>pill.ready(); ${call}</script>`;
  assert.deepEqual(ports(page("pill.contract.call('', 'list');")), ['pill.contract.call("")']);
  assert.deepEqual(ports(page("pill.contract.call('a'.repeat(2), 'list'); pill.contract.call('" + "a".repeat(33) + "', 'list');")), [`pill.contract.call("${"a".repeat(33)}")`]);
  assert.deepEqual(ports(page("pill.contract.call('ledger', 'list');"), ["limits"]), ['pill.contract.call("ledger")']);
  assert.deepEqual(ports(page("pill.contract.call('ledger', 'list');"), ["ledger"]), []);
  assert.deepEqual(ports(page("pill.contract.call(`led${x}`, 'list');"), ["ledger"]), [], "a template with a hole is no literal");
});

test("lint: the good fixtures pass clean; size is checked; lines are counted", () => {
  for (const f of FIX.ok) assert.deepEqual(lintPage(f.html), [], f.name);
  const big = `<main>${"x".repeat(2 * 1024 * 1024)}</main>`;
  assert.ok(lintPage(big).some((x) => x.rule === "size"));
  const two = lintPage('<main>\n\n<h1>A</h1>\n<div style="color: #fff"></div></main>');
  assert.deepEqual(two.map((x) => [x.rule, x.line]), [["h1", 3], ["raw-color", 4]]);
  const late = lintPage(`<main>${"\n".repeat(999)}<h1>A</h1></main>`);
  assert.deepEqual(late.map((x) => x.line), [1000]);
});

test("lint: the ways round it are closed", () => {
  const rules = (html) => new Set(lintPage(html).map((x) => x.rule));
  // A token with a token fallback, or none, is fine; a raw fallback is not.
  assert.ok(!rules("<style>.a { color: var(--u-text); background: var(--u-panel, var(--u-step)); }</style>").has("raw-color"));
  assert.ok(rules("<style>.a { color: var(--u-text, rgb(255 128 0)); }</style>").has("raw-color"));
  assert.ok(rules("<style>.a { --x: var(--y, var(--z, #f80)); }</style>").has("raw-color"));
  // A stray quote in an attribute name does not hide the rest of the bundle, as it does not hide it from the browser.
  assert.ok(rules("<p data-x'>hi</p><h1>A</h1>").has("h1"));
  // An unclosed quoted value is dropped with the rest by the browser: no false findings after it, and no hang.
  assert.ok(!rules('<p title="unclosed><h1>A</h1>').has("h1"));
  // An svg script that closes itself is not a body that swallows the markup after it.
  assert.ok(rules('<svg><script href="data:,1"/></svg><h1>A</h1>').has("h1"));
  // `location` that is not the page's is left alone.
  assert.ok(!rules("<script>const location = 1; obj.location = 2; if (location == 3) {}</script>").has("external-url"));
  assert.ok(rules("<script>self.location.href='/x'</script>").has("external-url"));
  // Emoji in CSS content are drawn too.
  assert.ok(rules('<style>.a::before { content: "\\2705 ✅"; }</style>').has("emoji"));
  // A keycap is an emoji, as the hub's lint (`is_emoji`) reads it: with its selector, or its enclosing mark bare.
  for (const k of ["1\uFE0F\u20E3", "#\uFE0F\u20E3", "1\u20E3"]) {
    assert.ok(rules(`<p>Step ${k}</p>`).has("emoji"), `text: ${k}`);
    assert.ok(rules(`<button title="Step ${k}">x</button>`).has("emoji"), `title: ${k}`);
  }
  assert.ok(!rules("<p>Step 1 #1</p>").has("emoji"), "digits and # alone are no emoji");
  // A vbscript: URL is a handler like javascript:.
  assert.ok(rules('<a href="vbscript:x">x</a>').has("inline-handler"));
});

test("lint: clipboard-api refuses navigator.clipboard in a script and names pill.clipboard.write", () => {
  const rules = (html) => lintPage(html).map((x) => x.rule);
  // The same cases as the hub's own linter (sidebar_page_lint.rs).
  for (const html of [
    "<script>navigator.clipboard.writeText(url);</script>",
    "<script>await window.navigator.clipboard.readText();</script>",
    "<script>navigator.clipboard?.writeText(url).catch(() => {});</script>",
    "<script>navigator . clipboard\n  .write([item]);</script>",
  ]) {
    const found = lintPage(html).find((x) => x.rule === "clipboard-api");
    assert.ok(found, html);
    assert.ok(found.message.includes("pill.clipboard.write(text)"), found.message);
    assert.ok(found.excerpt.startsWith("navigator"), found.excerpt);
  }
  assert.deepEqual(
    rules("<script>pill.clipboard.write(url); myNavigator.clipboard.writeText(1); navigator.clipboardy.writeText(2); navigator.clipboard.writeTextual(3);</script><p>navigator.clipboard.writeText is refused</p>"),
    [],
    "the SDK's own copy, another object's clipboard, and the words in text pass",
  );
});

test("lint: at most a few findings per rule, and a few in all", () => {
  const h1s = lintPage("<main>" + "<h1>a</h1>\n".repeat(50) + "</main>");
  assert.equal(h1s.length, MOST_PER_RULE);
  assert.ok(h1s.every((x) => x.rule === "h1"));
  const row = '<h1>a</h1><div style="color:#fff; box-shadow: 0 0 1px; border-radius: 3px; position: fixed; height: 100vh"></div><button onclick="x()">🚀</button><img src="https://example.com/a.png"><link><iframe></iframe><pill-icon name="rocket"></pill-icon>\n';
  const all = lintPage("<main>" + row.repeat(40) + "</main>");
  assert.equal(all.length, MOST_FINDINGS);
  const per = new Map();
  for (const f of all) per.set(f.rule, (per.get(f.rule) ?? 0) + 1);
  for (const [r, n] of per) assert.ok(n <= MOST_PER_RULE, `${r}: ${n}`);
  assert.ok(MOST_PER_RULE === 5 && MOST_FINDINGS === 30);
});

test("lint: a 2 MiB adversarial bundle is linted in well under a second", () => {
  const near = 1.9 * 1024 * 1024;
  const fill = (unit) => unit.repeat(Math.floor(near / unit.length));
  const cases = {
    "style attributes": fill('<div style="color:#fff; border-radius: 3px">x</div>\n'),
    "unclosed styles": fill("<style>a{color:#fff;}/*"),
    "unclosed scripts": fill("<script>'100vh\"location=1 "),
    "unclosed comments": fill("<!--<h1>"),
    "unclosed tags and values": fill("<a b='<p x=\"<q "),
    "stray angles and references": fill("a < b &#x1F680 &colon; < "),
    "declarations without ends": "<style>" + fill("a:b c:d url(//x var(--x, "),
    "whitespace in scripts": "<script>" + fill("          \n") + "location",
    "long names": "<" + fill("a") + " x>",
    "mixed rows": fill('<h1>a</h1><svg><rect fill=#fff/><linearGradient></linearGradient></svg><a href="javascript:x">y</a><script>location.reload()</script>\n'),
    // Kit 2's (Review 1 m4): controls left open, icon buttons, the SDK reached through itself, drags and dots.
    "unclosed icon buttons": fill("<button><svg>"),
    "icon buttons": fill("<button><svg></svg></button>\n"),
    "pill.pill.pill": "<script>" + fill("pill."),
    "drags and dots": fill('<div draggable="true" class="d"></div><span data-dot></span>\n'),
  };
  for (const [name, html] of Object.entries(cases)) {
    let found;
    let ms;
    const lint = () => {
      const t0 = performance.now();
      found = lintPage(html);
      ms = performance.now() - t0;
    };
    inTime(1500, lint, name);
    console.log(`lint ${name}: ${(html.length / 1024 / 1024).toFixed(2)} MiB in ${ms.toFixed(0)} ms, ${found.length} findings`);
    assert.ok(found.length <= MOST_FINDINGS);
  }
});
