// A failover chain said short, with no page: which targets are one (`sandbox:auto`, a list of two or more providers)
// and which only have an arrow in a name; the count's words, one and several; a task's one-off target; and the styles
// that decide what the choice line gives up first. The pages drawn are failover-picker.test.mjs's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (p) => asEnglish(readFileSync(resolve(SRC, p), "utf8"));
const F = await load("thread/failover");
const X = await load("thread/execLocation", { "@pill/sync": 'import { allTargets, isMachine, vmOf } from "../../../sync/src/targets";' });

const FOUR = "Home Sandbox → Home Sandbox Heavy 2 → Home Sandbox Heavy 1 → boat.dev";
const FOUR_CHAIN = { primary: "Home Sandbox", failovers: ["Home Sandbox Heavy 2", "Home Sandbox Heavy 1", "boat.dev"], count: 3, full: FOUR };

test("sandbox:auto and a list of providers are read as a chain, the order kept whole", () => {
  assert.deepEqual(F.parseFailoverChain("sandbox:auto", FOUR), FOUR_CHAIN);
  assert.deepEqual(F.parseFailoverChain("sandbox:a,b,c,d", FOUR), FOUR_CHAIN);
  assert.deepEqual(F.parseFailoverChain(" sandbox:auto ", "A → B"), { primary: "A", failovers: ["B"], count: 1, full: "A → B" });
  // An older hub's sentence gives the same chain.
  assert.deepEqual(F.parseFailoverChain("sandbox:auto", "In order: Home Sandbox, then Home Sandbox Heavy 2, then Home Sandbox Heavy 1, then boat.dev"), FOUR_CHAIN);
});

test("an arrow in one place's own name is never a chain", () => {
  for (const target of ["node:nod_a", "vm:nod_a", "sandbox:sbx_a", "sandbox:sbx_a,", "place:plc_a", "sandbox:", "", null, undefined]) assert.equal(F.parseFailoverChain(target, "Rack → Studio"), null, String(target));
  // A list whose label does not say as many names as it has: one of them has the arrow, so nothing is split.
  assert.equal(F.parseFailoverChain("sandbox:a,b", "Rack → Studio → boat.dev"), null);
  // One name is no chain, nor is a label that is not an order.
  assert.equal(F.parseFailoverChain("sandbox:auto", "Cloud sandbox"), null);
  assert.equal(F.parseFailoverChain("sandbox:auto", "In order: boat.dev"), null);
  assert.equal(F.parseFailoverChain("sandbox:auto", ""), null);
  assert.equal(F.parseFailoverChain("sandbox:auto", "A→B"), null, "the hub's order has spaces round its arrows");
});

test("sandbox:auto is read by its providers' own names when one of them has an arrow", () => {
  const read = (names, runs = names, label = runs.join(" → ")) => F.offeredChain([...names.map((n, i) => ({ target: `sandbox:p${i}`, label: n })), { target: "sandbox:auto", label }, { target: "node:nod_a", label: "A → B" }], "sandbox:auto");
  const parts = (c) => c && [c.primary, ...c.failovers];
  for (const names of [["Rack → Studio", "boat.dev"], ["boat.dev", "Rack → Studio"], ["Rack", "Rack → Studio", "Studio"], ["Rack → Studio", "Rack", "Studio"], ["A → B → C", "B → C", "C"]]) {
    const chain = read(names);
    assert.deepEqual(parts(chain), names);
    assert.deepEqual([chain.count, chain.full], [names.length - 1, names.join(" → ")]);
  }
  // One that runs no threads is offered, and is not in the order.
  assert.deepEqual(parts(read(["Lab", "Rack → Studio", "Idle", "boat.dev"], ["Rack → Studio", "boat.dev"])), ["Rack → Studio", "boat.dev"]);
  assert.deepEqual(parts(read(["Rack → Studio", "boat.dev"], [], "In order: Rack → Studio, then boat.dev")), ["Rack → Studio", "boat.dev"], "an older hub's sentence");
  // A label those names do not make up is not guessed at; with no arrow in a name it is split as it stands.
  assert.equal(read(["Rack → Studio", "boat.dev"], [], "Rack → Lab → boat.dev"), null);
  assert.deepEqual(parts(read(["Home Sandbox"], ["Home Sandbox", "boat.dev"])), ["Home Sandbox", "boat.dev"]);
  assert.equal(F.offeredChain([{ target: "sandbox:a", label: "Rack → Studio" }], "sandbox:a"), null, "one provider");
  assert.equal(F.offeredChain([], "sandbox:auto"), null, "not offered");
});

test("the count's words: one failover, several failovers, short, and as a select's option", () => {
  assert.equal(F.failoverWords(1), "+1 failover");
  assert.equal(F.failoverWords(2), "+2 failovers");
  assert.equal(F.failoverWords(3), "+3 failovers");
  assert.equal(F.failoverCount(3), "+3");
  assert.equal(F.failoverSaid(FOUR_CHAIN), "Home Sandbox (+3 failovers)");
  assert.equal(F.failoverSaid(FOUR_CHAIN, true), "Home Sandbox (+3)", "where the word has no room");
  assert.equal(F.failoverSaid(F.failoverChain(["A", "B"])), "A (+1 failover)");
  assert.equal(F.failoverChain(["A", " "]), null);
});

test("a task's one-off list of providers: its parts from the providers' own names, an arrow in one of them kept", () => {
  const ws = { sandbox_providers: [{ id: "a", name: "Rack → Studio" }, { id: "b", name: "boat.dev" }] };
  assert.deepEqual(X.targetWords("sandbox:a,b", [], ws), {
    kind: "sandbox",
    icon: "i-cloud",
    words: "Rack → Studio → boat.dev",
    chain: { primary: "Rack → Studio", failovers: ["boat.dev"], count: 1, full: "Rack → Studio → boat.dev" },
  });
  assert.deepEqual(X.targetWords("sandbox:a", [], ws), { kind: "sandbox", icon: "i-cloud", words: "Rack → Studio" });
  assert.deepEqual(X.targetWords("sandbox:a,gone", [], ws), { kind: "sandbox", icon: "i-cloud", words: "Cloud sandbox" });
});

test("the choice line gives up the word before the name, and the count never", () => {
  const css = source("design/picker-rows.css").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
  const step = (n) => `[data-pk-fit="${n}"]`;
  const rule = (sel) => {
    const at = css.indexOf(`${sel} {`);
    assert.ok(at >= 0, sel);
    return css.slice(css.lastIndexOf("}", at) + 1, css.indexOf("}", at));
  };
  const word = rule("> .u-mp-place > .u-mp-place-b > .u-mp-place-bw");
  assert.ok([1, 2, 3].every((n) => word.includes(step(n))) && word.includes("display: none"), word);
  const name = rule("> .u-mp-place > .u-mp-place-n");
  assert.ok(!name.includes(step(1)) && name.includes(step(2)) && name.includes("max-width: 5ch"), name);
  assert.doesNotMatch(css, /\.u-mp-place-b \{/, "the badge itself is never hidden or cut here");
  // The badge: a flat step in a pill, no line round it.
  const kit = source("kit/model-picker.css");
  const badge = kit.slice(kit.indexOf(".u-mp-place-b {"), kit.indexOf("}", kit.indexOf(".u-mp-place-b {")));
  for (const d of ["flex: none;", "height: 18px;", "padding: 0 6px;", "border-radius: var(--u-r-pill);", "font: 500 11px/18px var(--u-sans);", "font-variant-numeric: tabular-nums;", "white-space: nowrap;"]) assert.ok(badge.includes(d), d);
  assert.doesNotMatch(badge, /border:|box-shadow|outline/);
});

test("the order under a name: one part everywhere, a step smaller than the name, and never what widens the list", () => {
  const kit = source("kit/model-picker.css");
  const order = kit.slice(kit.indexOf(".u-mp-order {"), kit.indexOf("}", kit.indexOf(".u-mp-order {")));
  for (const d of ["flex-wrap: wrap;", "min-width: 0;", "font: var(--u-t-small);"]) assert.ok(order.includes(d), d);
  const each = kit.slice(kit.indexOf(".u-mp-order > span {"), kit.indexOf("}", kit.indexOf(".u-mp-order > span {")));
  const gap = (rule, prop) => Number(new RegExp(`\\n  ${prop}: (\\d+)px;`).exec(rule)?.[1]);
  assert.ok(gap(order, "column-gap") >= 2 * gap(each, "gap"), "an arrow stands nearer its own name than the name before it");
  const app = source("design/app.css");
  assert.match(app, /\.pkp\.plp \.pkfr>\.pka\{max-width:384px;font:var\(--u-t-small\)\}/);
  assert.match(app, /\.pkp\.plp\.pksh \.pkl \.pkfr\{padding-block:12px\}/, "a sheet's row keeps the 44 rows' room round its words");
  for (const f of ["thread/Picker.tsx", "settings/ProjectParts.tsx"]) assert.match(source(f), /<FailoverOrder class="\w+" failovers=\{c\(\)\.failovers\} \/>/, f);
});

test("a project's places say a chain by its first and the count, its switch by the whole order", () => {
  const parts = source("settings/ProjectParts.tsx");
  assert.match(parts, /name: t\.label, chain: offeredChain\(every\(\), t\.target\)/);
  assert.match(parts, /<Show when=\{l\(\)\.chain\} fallback=\{<b>\{l\(\)\.name\}<\/b>\}>/, "any other place by its name");
  assert.match(parts, /aria-label=\{`\$\{l\(\)\.name\} for /);
  assert.match(source("design/project-page.css"), /\.off \.ppch > \.u-mp-place-b \{\s*color: var\(--u-text-2\);/, "off, the count is no firmer than the name");
});
