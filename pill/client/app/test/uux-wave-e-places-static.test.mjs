// Unified UX Wave E, read as text (no page, so CI runs it): Places' page has no `.sec` card left. "Where new runs start"
// and "Machines" are flat ledger sections (`.us-sec`) as the rest of the page is; the machines are a list of labeled
// rows on the ground (no table, no fill, no rounding; UX-06) that stack when narrow and on a phone, never a card in a
// card. The dead `Item` and `Group` (the last two `.sec` parts) are gone. The pages themselves are measured
// in uux-wave-e-places-ledger.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { splitList } from "./css-selectors.mjs";
import { asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (p) => asEnglish(readFileSync(resolve(SRC, p), "utf8"));
const noComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");

/** CSS with comments out and whitespace squeezed, so a check reads rules, not how they are laid out. */
const squeeze = (css) =>
  noComments(css)
    .replace(/\s+/g, " ")
    .replace(/\s*([{};,>+~])\s*/g, "$1")
    .replace(/([:(])\s+/g, "$1")
    .replace(/\s+\)/g, ")")
    .replace(/\{([^{}]*)\}/g, (_, body) => `{${body.replace(/\s+:/g, ":")}}`)
    .trim();
/** Every declaration block for exactly this selector, at any depth (inside @container and @media too). */
function decls(css, sel) {
  const out = [];
  const re = new RegExp(`(?:^|[{};])${squeeze(sel).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\{([^{}]*)\\}`, "g");
  for (const m of css.matchAll(re)) out.push(Object.fromEntries(m[1].split(";").filter(Boolean).map((d) => [d.slice(0, d.indexOf(":")), d.slice(d.indexOf(":") + 1)])));
  return out;
}
/** The one block for a selector, at the top level or inside the given at-rule prelude. */
function one(css, sel, within = "") {
  const scope = within ? atBody(css, within) : css.replace(/@(container|media)[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
  const found = decls(scope, sel);
  assert.equal(found.length, 1, `one rule for ${sel}${within ? ` in ${within}` : ""}: ${found.length}`);
  return found[0];
}
/** The body of the (last) at-rule with this prelude. */
function atBody(css, prelude) {
  const at = css.lastIndexOf(`${squeeze(prelude)}{`);
  assert.ok(at >= 0, prelude);
  let depth = 0;
  for (let i = css.indexOf("{", at); i < css.length; i++) {
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) return css.slice(css.indexOf("{", at) + 1, i);
  }
  assert.fail(`${prelude}: unclosed`);
}

const TSX = source("settings/Places.tsx");
const RAW = source("design/places2.css");
const WAVE = RAW.slice(RAW.indexOf("/* Wave E (Settings 9, Places' page)"));
const CSS = squeeze(WAVE);
const NARROW = "@container sdb (max-width:579.98px)";
const COARSE = "@media (pointer:coarse)";
const PHONE = 'html[data-u-at="phone"] ';

test("Places.tsx draws no .sec box: Item and Group are gone, NavRow is no longer imported", () => {
  assert.doesNotMatch(TSX, /class="sec[\s"]/, "a .sec card");
  assert.doesNotMatch(TSX, /class=\{?["`'][^"`']*(?<![\w-])sec(?![\w-])/, "a .sec card under another class list");
  assert.doesNotMatch(TSX, /export function (Item|Group)\(/);
  assert.doesNotMatch(TSX, /\bNavRow\b/);
  assert.match(TSX, /import \{ LActs, LDanger, LEmpty, LMore, LPage, LRow, LRows, LSection \} from "\.\/DetailParts";/);
  // The wrapper the sandbox pages lean on stays as it was (uux-wave5-c-settings).
  assert.match(TSX, /<div class=\{props\.path\[0\] === "sandboxes" \? "u5s" : "plc plc2 s10g u5p"\}>/);
});

test("Where new runs start: a flat ledger section right after the hub, its label the select's, never the word Default", () => {
  // On the desktop and the tablet it is a row of the hub's section; on the phone, this section under it.
  assert.match(TSX, /<Show when=\{!phone\(\) && offersDefault\(\)\}>\s*<li class="pdef-r" id="pl-def">\s*<div class="us-row">\s*<span class="us-row-t">\s*<label class="us-row-n" for="pl-def-t">/);
  const at = TSX.indexOf('id="pl-def" data-sec-name');
  assert.ok(at > 0);
  const sec = TSX.slice(TSX.lastIndexOf("<section", at), TSX.indexOf("</section>", at));
  assert.match(sec, /^<section class="us-sec pdef" aria-labelledby="def-h" id="pl-def" data-sec-name="Where new runs start">/);
  assert.match(sec, /<div class="us-sec-h">\s*<h2 id="def-h">\s*<label for="pl-def-t">Where new runs start<\/label>\s*<\/h2>\s*<\/div>/);
  assert.match(sec, /<div class="us-row pdefr">\s*<PlaceTargetPicker id="pl-def-t" class="pdefs" value=\{defaultTarget\(\)\} none="Anywhere with room"/);
  assert.match(sec, /<Why why=\{def\.why\(\)\} \/>/);
  assert.doesNotMatch(sec, /<Ic /, "no icon in the head: a ledger section's head is its name");
  // Directly after the Hub section (targets.test: the hub's next sibling is #pl-def).
  const hub = TSX.indexOf('<LSection name="Hub" id="hub-h">');
  assert.ok(hub > 0 && hub < at);
  assert.doesNotMatch(TSX.slice(TSX.indexOf("</LSection>", hub), TSX.lastIndexOf("<section", at)), /<section|<LSection/);
});

test("Machines: one flat ledger section; its head the name and help, Add machine the head's button then the phone's last row", () => {
  const at = TSX.indexOf('id="pl-nodes"');
  const sec = TSX.slice(TSX.lastIndexOf("<section", at), TSX.indexOf("</section>", at));
  assert.match(sec, /^<section class="us-sec pls-nodes" aria-labelledby="nds-h" id="pl-nodes" data-sec-name="Machines">/);
  assert.match(sec, /<div class="us-sec-h">\s*<span class="us-row-nb">\s*<h2 id="nds-h">Machines<\/h2>\s*<Help id="nds-h-t" label="Machines" class=\{\["us-help", "us-tip"\]\}>/);
  assert.match(sec, /<p class="us-none">No machines yet<\/p>/);
  // UX-06: a list of rows, never a table; each row's facts say their own names.
  assert.match(sec, /<ul class="nds" aria-labelledby="nds-h">[\s\S]*?<li class="ndh" aria-hidden="true">[\s\S]*?<\/Show>\s*<For each=\{nodes\(\)\} keyed=\{\(n\) => str\(n\.id\)\}>\s*\{\(n\) => <NodeRow n=\{n\(\)\} \/>\}/);
  assert.doesNotMatch(TSX, /<table|<thead|<tbody|<tr\b|<td\b|us-table|\bptb\b/, "no table left on Places");
  const facts = [...TSX.matchAll(/<span class="ndf-k">([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(facts, ["Threads", "Heartbeat", "State"]);
  const head = sec.indexOf('class="u-btn us-sec-a"');
  const row = sec.indexOf('class="us-row us-add"');
  assert.ok(head > 0 && row > head, "the desktop's button first in the DOM, the phone's row last");
  assert.match(sec.slice(head - 30, head + 120), /<button type="button" class="u-btn us-sec-a" onClick=\{\(\) => props\.go\("places", \["add"\]\)\}>\s*Add machine\s*<\/button>/);
  // LSection's own last row (DetailParts.tsx), word for word: the plus, then the name, on the rows' start edge.
  assert.match(sec.slice(row - 30), /<button type="button" class="us-row us-add" onClick=\{\(\) => props\.go\("places", \["add"\]\)\}>\s*<Ic i="i-plus" class="ic s" \/>\s*<span class="us-row-n">Add machine<\/span>\s*<\/button>/);
  const kit = source("settings/DetailParts.tsx");
  // The kit draws its plus only for an action that adds (`showPlus`: `add`), as Add machine is.
  assert.match(kit, /<button type="button" class="us-row us-add"[\s\S]{0,400}?<Show when=\{showPlus\(a\(\)\)\}>\s*<Ic i="i-plus" class="ic s" \/>\s*<\/Show>\s*<span class="us-row-n">/, "the kit's own last row is still this");
  assert.match(kit, /const showPlus = \(a: LAction\) => a\.add === true;/, "by what the action says, never its words");
  assert.doesNotMatch(sec, /class="btn |class="plh"|class="ilb hlp"|class="q"/, "no legacy pills or heads left");
});

test("a machine's row keeps its shape, and its quick actions are the kit's buttons", () => {
  assert.match(TSX, /<li class=\{online\(n\(\)\) && stateOf\(n\(\)\) !== "off" \? "ndr" : "ndr is-off"\} data-node=\{str\(n\(\)\.id\)\}>/);
  for (const c of ['<div class="pnm">', 'class="an pnm-in"', '<span class="one">', '<span class="ptag">Hub</span>', 'class="q pmeta"', 'class="num pver pfv"', '<span class="ndf-v pst-w">', '<span class="pac">']) assert.ok(TSX.includes(c), c);
  const acts = TSX.slice(TSX.indexOf("const NodeActs = "), TSX.indexOf("const NodeRow = "));
  assert.equal((acts.match(/<button type="button" class="u-btn" aria-label=/g) ?? []).length, 3, "Pause, Resume or Turn on, Turn off");
  assert.doesNotMatch(acts, /btn ton/);
  // The machine's page puts the same buttons at its State row's end.
  assert.match(TSX, /<span class="phr-a" data-node=\{str\(n\(\)\.id\)\}>\s*<NodeActs n=\{n\(\)\} noOff \/>/);
});

test("a machine's identity is one button: its mark, its name (and Hub) over its system, version and access (#31766)", () => {
  const list = TSX.slice(TSX.indexOf("// The list's row (UX-06):"), TSX.indexOf("// The machine's page (7.12"));
  const td = list.slice(list.indexOf('<div class="pnm">'), list.indexOf("</div>", list.indexOf('<div class="pnm">')));
  // The cell holds the one button and nothing beside it: no wrapper whose name-only button a finger's 44 stretches
  // away from the system under it.
  assert.doesNotMatch(td, /<div class="pnm-in">/);
  assert.match(td, /^<div class="pnm">\s*(\{\/\*[\s\S]*?\*\/\}\s*)?<button\s+type="button"\s+class="an pnm-in"\s+aria-label=\{n\(\)\.id === localId\(\) \? `\$\{shownName\(\)\}, Hub, \$\{shownState\(n\(\)\)\}` : `\$\{shownName\(\)\}, \$\{shownState\(n\(\)\)\}`\}/, "its name, Hub when it is the hub's machine, and its state");
  const btn = td.slice(td.indexOf("<button"), td.lastIndexOf("</button>"));
  assert.equal((btn.match(/<button/g) ?? []).length, 1, "no button in the button");
  assert.doesNotMatch(btn, /<(div|p|a|section|table)[\s>]/, "phrasing content only inside the button");
  // In order: the system's mark, then the text column; the head (name, Hub) over the facts.
  const order = ['<Ic i={osIcon(', '<span class="pnm-t">', '<span class="pnm-h">', '<span class="one">', '<bdi>{shownName()}</bdi>', '<span class="ptag">Hub</span>', '<span class="q pmeta"', "<Access n={n()} />"];
  let at = -1;
  for (const c of order) {
    const i = btn.indexOf(c, at + 1);
    assert.ok(i > at, `${c} after the one before it`);
    at = i;
  }
  // The facts are inside the button, its description; the system shows only when it is known.
  assert.match(btn, /aria-describedby=\{`\$\{panel\}-m`\}/);
  assert.match(btn, /<span class="q pmeta" id=\{`\$\{panel\}-m`\}>\s*<Show when=\{osOf\(\)\}>/);
  // The phone's row is its own, as it was.
  assert.match(TSX, /<button type="button" class="an" onClick=\{\(\) => props\.go\("places", \[str\(n\(\)\.id\)\]\)\}>\s*<Ic i=\{osIcon\([^\n]*class="ic pnm-ic" \/>\s*<span class="pnm-t">/);
  // The stylesheet: one block, a 10px mark gap, the two lines 2px apart, no padding; a finger's 44 kept.
  const an = one(CSS, ".plc2 .pls-nodes .nds .pnm .an.pnm-in");
  assert.equal(an.display, "inline-flex");
  assert.equal(an["align-items"], "center");
  assert.equal(an.gap, "10px");
  assert.equal(an.padding, "0");
  assert.equal(one(CSS, ".plc2 .pls-nodes .nds .pnm .an")["text-align"], "start");
  assert.equal(an["min-height"], undefined, "the finger's 44 is not outweighed");
  const t = one(CSS, ".plc2 .pls-nodes .nds .pnm-in>.pnm-t");
  assert.equal(t.display, "grid");
  assert.equal(t["row-gap"], "2px");
  assert.equal(t["min-width"], "0");
  const h = one(CSS, ".plc2 .pls-nodes .nds .pnm-in .pnm-h");
  assert.equal(h.display, "inline-flex");
  assert.equal(h.gap, "4px");
  assert.equal(one(CSS, ".plc2 .pls-nodes .nds .pnm-in .pnm-h>:is(.ptag,.cv)").flex, "none");
  assert.equal(one(CSS, ".plc2 .pls-nodes .nds .pnm-in .pmeta:empty").display, "none");
  assert.equal(one(CSS, ".plc2 .pls-nodes .nds .pnm .an", COARSE)["min-height"], "var(--u-tap)");
});

test("no word Default on Places, and the glossary's words where they were", () => {
  const shown = noComments(TSX).replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(shown.replace(/defaultTarget|default_target|\bdefault:|export default/g, ""), />[^<{]*\bDefault\b|"Default\b|\bDefault"/);
  for (const w of ['<h2 id="nds-h">Machines</h2>', '"No machines yet"', "Where new runs start"]) assert.ok(TSX.includes(w), w);
});

test("the stylesheet: Wave E's block is held to .plc2, never bare .plc, and places.css stays its own", () => {
  assert.ok(WAVE.length > 500, "the Wave E block");
  for (const rule of noComments(WAVE).split("}")) {
    const sel = rule.split("{").at(-2) !== undefined ? rule.split("{").at(-2).trim() : "";
    if (!sel || sel.startsWith("@")) continue;
    for (const s of splitList(sel)) {
      assert.match(s, /\.plc2\b/, s);
      assert.doesNotMatch(s, /(^|[\s(,])\.plc(?![\w-])/, s);
    }
  }
  assert.doesNotMatch(WAVE, /margin(-inline-start|-left)\s*:\s*-/);
  assert.doesNotMatch(source("design/places.css"), /pls-nodes|Wave E/, "places.css is not touched");
});

test("desktop: the machines are labeled rows on the ground, their columns lined up, a name never cut (UX-06)", () => {
  const l = one(CSS, ".plc2 .pls-nodes .nds");
  assert.equal(l.display, "grid");
  assert.equal(l["grid-template-columns"], "minmax(12ch,1fr) repeat(3,max-content) max-content", "the name column never narrower than 12ch");
  assert.equal(l.margin, "0");
  assert.equal(l["list-style"], "none");
  const r = one(CSS, ".plc2 .pls-nodes .nds>li.ndr");
  assert.equal(r["grid-template-columns"], "subgrid", "each row's facts on the list's own columns");
  assert.equal(r["grid-column"], "1/-1");
  assert.equal(one(CSS, ".plc2 .pls-nodes .nds>li.ndr+li.ndr")["border-top"], "1px solid var(--u-rule)");
  assert.equal(one(CSS, 'html[data-u-at="desk"] .plc2 .pls-nodes .nds>li.ndr+li.ndr')["border-top"], "0", "lineless on the desktop");
  const name = one(CSS, ".plc2 .pls-nodes .nds .pnm-in .pnm-h>.one");
  assert.equal(name["white-space"], "normal", "a name wraps");
  assert.equal(name["overflow-wrap"], "anywhere");
  assert.equal(name["text-overflow"], "clip", "never an ellipsis");
  assert.equal(one(CSS, ".plc2 .pls-nodes .nds .ndf-k").color, "var(--u-text-2)");
  assert.equal(one(CSS, ".plc2 .pls-nodes .nds .ndf-v.num")["font-variant-numeric"], "tabular-nums");
  assert.equal(one(CSS, ".plc2 .pls-nodes .nds .pac")["justify-content"], "flex-end");
  assert.equal(one(CSS, ".plc2 .pls-nodes .ptag").background, "var(--u-step)");
  // Nothing in the block fills a row with the old card colours.
  assert.doesNotMatch(CSS, /background:var\(--(u-panel|ctl|panel)\b/);
});

test("narrow and on a phone: flat stacked hairline rows, never a card in a card", () => {
  const at = (s) => one(CSS, s, NARROW);
  assert.equal(at(".plc2 .pls-nodes .nds")["grid-template-columns"], "minmax(0,1fr)");
  const li = at(".plc2 .pls-nodes .nds>li.ndr");
  assert.equal(li.display, "flex");
  assert.equal(li["flex-wrap"], "wrap");
  assert.equal(li.padding, "12px 0");
  assert.equal(at(".plc2 .pls-nodes .nds .pnm").flex, "1 1 100%");
  assert.equal(at(".plc2 .pls-nodes .nds .ndf:empty").display, "none");
  assert.equal(at(".plc2 .pls-nodes .nds .pac").display, "flex");
  assert.equal(at(".plc2 .pls-nodes .nds .pac:empty").display, "none");
  assert.equal(at(".plc2 .pdef .pdefs").flex, "1 1 100%");
  assert.equal(one(CSS, PHONE + ".plc2 .pls-nodes .nds")["grid-template-columns"], "minmax(0,1fr)");
  assert.equal(one(CSS, PHONE + ".plc2 .pdef .pdefs").flex, "1 1 100%");
  assert.equal(one(CSS, PHONE + ".plc2 .pls-nodes .nds>li.ndr.ndr-p").display, "block");
});

test("a finger's 44: the machine's name, Add machine and the phone's picker; the help mark drawn over the first row", () => {
  assert.equal(one(CSS, ".plc2 .pls-nodes .nds .pnm .an", COARSE)["min-height"], "var(--u-tap)");
  assert.equal(one(CSS, ".plc2 :is(.pls-nodes>.us-row.us-add,.pls-nodes .us-sec-a)", COARSE)["min-height"], "44px");
  assert.equal(one(CSS, PHONE + ".plc2 .pls-nodes .nds .pnm .an")["min-height"], "var(--u-tap)");
  assert.equal(one(CSS, PHONE + ".plc2 .pls-nodes>.us-row.us-add")["min-height"], "44px");
  assert.equal(one(CSS, PHONE + ".plc2 .pdef .pdefs .ptk select").height, "44px");
  assert.equal(one(CSS, ".plc2 .pls-nodes>.us-sec-h .inf.us-help")["z-index"], "1");
  // Nothing the kit already sizes is sized again: the rows' u-btn take --u-tap (unified.css), and the picker's select
  // r5c-polish.css's 40, or 44 under a finger.
  assert.doesNotMatch(CSS, /\.pac \.u-btn[^{]*\{[^}]*min-height/);
  assert.equal(decls(CSS, ".plc2 .pdef .pdefs .ptk select").length, 0, "only the phone's rule sizes the picker");
  assert.match(source("design/unified.css"), /\.u-btn \{[^}]*height: var\(--u-tap\);/);
  assert.match(source("design/r5c-polish.css"), /@media \(pointer:coarse\)\{[^}]*\.plc \.pdefs \.sel\.pd-sel\.pd-sel>select\{height:44px\}/);
});
