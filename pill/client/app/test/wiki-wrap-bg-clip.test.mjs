// A code block's Wrap and Copy under a finger (wiki.css): on a phone each keeps its 44px target and paints a 32px disc
// inside a clear 6px edge (`background-clip: padding-box`). Any rule that fills one of them more specifically than the
// phone's rule must fill with a colour alone: a `background` shorthand puts background-clip back to border-box, and the
// disc grows to the whole 44px. The callout's Wrap-on rule (`.wk .wk-co …`, one class more than the phone's) did, so in
// a callout on a phone Wrap on drew a 44px disc beside Copy's 32px (#41957 N2). The shared markdown's Wrap-on rule
// (structured-content.css, `…button.u-wrap[aria-pressed="true"]`) ties with every coarse rule and did the same: on an
// iPad (a finger, not a phone's frame) Wrap on drew 44px in the wiki and in a thread's reply alike. A command block's
// (Play, canvas.css) pressed and hovered fills (`.cbhd .u-ib[aria-pressed="true"]`, 0,3,0) outrank its coarse rule
// (`.cbhd .u-ib`, 0,2,0) the same way: on an iPad its Wrap on drew 44px too (#41957 Review 1 P2-1). So do its fills under
// the keyboard (an iPad's own), alone and on a Wrap that is on.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const src = (rel) => readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src", rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const css = src("wiki/wiki.css");
const shared = src("design/structured-content.css");
const canvas = src("design/canvas.css");
const kit = src("design/unified.css");

/** Every `selector{declarations}` in the sheet, @media blocks opened (their rules kept, their own heads skipped). */
function rules(text) {
  const out = [];
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].trim();
    if (!sel.startsWith("@")) out.push({ sel, decls: m[2] });
  }
  return out;
}

/** The sheet with every at-rule block (`@media`, `@supports`, …) taken out whole, by brace depth: its top-level rules
 *  alone, the ones that hold under every pointer and frame. */
function topLevel(text) {
  let out = "";
  for (let i = 0; i < text.length; ) {
    if (text[i] !== "@") {
      out += text[i++];
      continue;
    }
    const open = text.indexOf("{", i), semi = text.indexOf(";", i);
    if (semi >= 0 && (open < 0 || semi < open)) {
      i = semi + 1;
      continue;
    }
    assert.ok(open >= 0, `an at-rule with no block at ${i}`);
    let depth = 0, j = open;
    for (; j < text.length; j++) if (text[j] === "{") depth++; else if (text[j] === "}" && !--depth) break;
    assert.ok(j < text.length, `an at-rule block left open at ${i}`);
    i = j + 1;
  }
  return out;
}

/** Split on top-level commas only (not those inside `:is(...)`). */
function splitTop(s) {
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") depth++;
    else if (s[i] === ")") depth--;
    else if (s[i] === "," && depth === 0) {
      parts.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(s.slice(start).trim());
  return parts;
}

/** A selector's specificity [ids, classes, elements]; `:is()`/`:where()` as the spec says (the most specific / none). */
function spec(sel) {
  let s = [0, 0, 0];
  const add = (b) => (s = [s[0] + b[0], s[1] + b[1], s[2] + b[2]]);
  const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  let rest = sel;
  for (;;) {
    const i = rest.search(/:(is|where|not|has)\(/);
    if (i < 0) break;
    const open = rest.indexOf("(", i);
    let depth = 1, j = open + 1;
    for (; depth; j++) depth += rest[j] === "(" ? 1 : rest[j] === ")" ? -1 : 0;
    if (!rest.startsWith(":where", i)) add(splitTop(rest.slice(open + 1, j - 1)).map(spec).sort(cmp).at(-1));
    rest = rest.slice(0, i) + " " + rest.slice(j);
  }
  rest = rest.replace(/\[[^\]]*\]/g, () => (add([0, 1, 0]), " "));
  rest = rest.replace(/::[\w-]+/g, () => (add([0, 0, 1]), " "));
  rest = rest.replace(/#[\w-]+/g, () => (add([1, 0, 0]), " "));
  rest = rest.replace(/[.:][\w-]+/g, () => (add([0, 1, 0]), " "));
  for (const el of rest.split(/[\s>+~]+/)) if (/^[a-z][\w-]*$/i.test(el)) add([0, 0, 1]);
  return s;
}
const above = (a, b) => (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0;

const all = rules(css);
const PHONE = ".wk.wk-ph .wk-md.pz-w [data-markdown=code-header] :is(button.u-wrap,button.u-copy)";

test("on a phone Wrap and Copy paint their disc inside a clear 6px edge", () => {
  const phone = all.find((r) => r.sel === PHONE);
  assert.ok(phone, `${PHONE} is in wiki.css`);
  assert.match(phone.decls, /border:6px solid transparent/);
  assert.match(phone.decls, /background-clip:padding-box/);
});

test("no rule above the phone's fills Wrap or Copy with a background shorthand (it would undo the clear edge)", () => {
  const phoneSpec = spec(PHONE);
  const targets = [];
  for (const r of all) {
    if (r.sel === PHONE) continue;
    for (const sel of splitTop(r.sel)) {
      if (!/\[data-markdown=code-header\]/.test(sel) || !/button\.u-(wrap|copy)/.test(sel)) continue;
      targets.push(sel);
      if (above(spec(sel), phoneSpec) || (spec(sel).join() === phoneSpec.join() && all.indexOf(r) > all.findIndex((x) => x.sel === PHONE))) {
        assert.doesNotMatch(r.decls, /(^|;)\s*background\s*:/, `${sel} outranks the phone's rule: fill with background-color, not background`);
        assert.doesNotMatch(r.decls, /background-clip\s*:\s*border-box/, `${sel} must keep the phone's padding-box clip`);
      }
    }
  }
  // The rules this guards are still there to guard: Wrap on, and Wrap on in a callout.
  assert.ok(targets.includes(".wk .wk-md.pz-w [data-markdown=code-header] button.u-wrap[data-on]"));
  assert.ok(targets.includes(".wk .wk-co .wk-md.pz-w [data-markdown=code-header] button.u-wrap[data-on]"));
  assert.ok(above(spec(".wk .wk-co .wk-md.pz-w [data-markdown=code-header] button.u-wrap[data-on]"), phoneSpec), "the callout's Wrap-on rule outranks the phone's");
});

test("Wrap on fills with the control step (a page's code is the panel, the root's --u-step its own colour), in a callout with the callout's surface, in a phone's panel-less callout the control step again: colours alone (#46133)", () => {
  const on = all.find((r) => r.sel === ".wk .wk-md.pz-w [data-markdown=code-header] button.u-wrap[data-on]");
  const co = all.find((r) => r.sel === ".wk .wk-co .wk-md.pz-w [data-markdown=code-header] button.u-wrap[data-on]");
  const ph = all.find((r) => r.sel === ".wk.wk-ph .wk-co .wk-md.pz-w [data-markdown=code-header] button.u-wrap[data-on]");
  assert.match(on.decls, /(^|;)background-color:var\(--control\)(;|$)/);
  assert.match(co.decls, /(^|;)background-color:var\(--u-surf\)(;|$)/);
  assert.ok(ph, "a phone's callout says its own Wrap on");
  assert.match(ph.decls, /(^|;)background-color:var\(--control\)(;|$)/);
  assert.ok(above(spec(ph.sel), spec(co.sel)), "the phone's callout outranks the callout's");
});

test("a callout's keyboard cue on Wrap and Copy: the pointer's fill there, and on Wrap while it is on a step past it that outranks its own fill and every hover, colours alone", () => {
  const H = "[data-markdown=code-header]";
  const EITHER = ":is(button.u-wrap,button.u-copy)";
  const PAST = `.wk .wk-co .wk-md.pz-w ${H} button.u-wrap[data-on][aria-pressed=true]:focus-visible`;
  const TRACKPAD = '.wk:not(.wk-ph) .wk-co .wk-md [data-markdown="code-header"] :is(button.u-wrap, button.u-copy):hover:not(:disabled)';
  const fill = (sel) => all.find((r) => r.sel === sel)?.decls;
  assert.equal(fill(`.wk .wk-co .wk-md.pz-w ${H} ${EITHER}:focus-visible`), "background-color:var(--u-surf)");
  assert.equal(fill(`.wk.wk-ph .wk-co .wk-md.pz-w ${H} ${EITHER}:focus-visible`), "background-color:var(--control)");
  assert.equal(fill(PAST), "background-color:color-mix(in srgb,var(--text) 8%,var(--control))");
  const own = `.wk.wk-ph .wk-co .wk-md.pz-w ${H} button.u-wrap[data-on]`, hover = `.wk.wk-ph .wk-co .wk-md.pz-w ${H} ${EITHER}:hover`;
  // Each it is weighed against is a rule its sheet still has.
  for (const sel of [own, hover]) assert.ok(fill(sel), sel);
  assert.ok(rules(src("design/pointer-hover.css")).some((r) => r.sel === TRACKPAD), TRACKPAD);
  for (const sel of [own, hover, TRACKPAD]) assert.ok(above(spec(PAST), spec(sel)), `the keyboard's fill outranks ${sel}`);
});

test("the specificity counter reads :is() as its most specific argument", () => {
  assert.deepEqual(spec(PHONE), [0, 6, 1]);
  assert.deepEqual(spec(".wk .wk-co .wk-md.pz-w [data-markdown=code-header] button.u-wrap[data-on]"), [0, 7, 1]);
});

test("a state's fill on Wrap or Copy (on, pressed, hovered) is a colour alone, in the wiki and the shared markdown", () => {
  let seen = 0;
  for (const [name, sheet] of [["wiki.css", css], ["structured-content.css", shared]]) {
    for (const r of rules(sheet)) {
      for (const sel of splitTop(r.sel)) {
        if (!/\[data-markdown="?code-header"?\]/.test(sel) || !/button\.u-(wrap|copy)/.test(sel)) continue;
        if (!/\[data-on\]|\[aria-pressed|:hover|:active/.test(sel)) continue;
        seen++;
        assert.doesNotMatch(r.decls, /(^|;)\s*background\s*:/, `${name}: ${sel} fills with the background shorthand (it resets background-clip under a finger)`);
      }
    }
  }
  assert.ok(seen >= 4, `the state rules are still there to guard (${seen})`);
  const pressed = rules(shared).find((r) => r.sel === '.pz-w[data-markdown="root"] [data-markdown="code-header"] button.u-wrap[aria-pressed="true"]');
  assert.match(pressed.decls, /background-color:\s*var\(--step, var\(--control\)\)/);
});

test("a command block's (Play) Wrap and Copy: a 6px clear edge under a finger, and every state's fill a colour alone", () => {
  const all = rules(canvas);
  const EDGE = /box-sizing:border-box;width:44px;height:44px;border:6px solid transparent;background-clip:padding-box/;
  // The phone's frame and any finger (an iPad): a 44px target, its disc 32 inside the clear edge.
  assert.match(all.find((r) => r.sel === ".phn .cbhd .u-ib").decls, EDGE);
  // The coarse one: the \`.cbhd .u-ib\` that sets the clear edge (the base rule, above it, draws the 32px icon).
  const coarse = all.filter((r) => r.sel === ".cbhd .u-ib");
  assert.equal(coarse.length, 2, "the base rule and the coarse rule");
  assert.match(coarse[1].decls, EDGE);
  // Hovered, pressed (Wrap on), held and under the keyboard: each outranks the coarse rule, so each fills with a colour
  // alone. The keyboard on a Wrap that is on is a step past the step it already stands on.
  const PAST = '.cbhd .u-ib[aria-pressed="true"]:focus-visible';
  const seen = [];
  for (const r of all) {
    for (const sel of splitTop(r.sel)) {
      if (!/^\.cbhd \.u-ib(:hover|:active|:focus-visible|\[aria-pressed)/.test(sel) || !/background(-color)?\s*:/.test(r.decls)) continue;
      seen.push(sel);
      assert.doesNotMatch(r.decls, /(^|;)\s*background\s*:/, `canvas.css: ${sel} fills with the background shorthand (it resets background-clip under a finger)`);
      if (sel === PAST) assert.match(r.decls, /background-color:color-mix\(in srgb,var\(--text\) 8%,var\(--step\)\)/, `canvas.css: ${sel} stands a step past the step`);
      else assert.match(r.decls, /background-color:var\(--step\)/, `canvas.css: ${sel} stands on the step`);
      assert.doesNotMatch(r.decls, /outline(?!-offset)|box-shadow/, `canvas.css: ${sel} draws no ring`);
    }
  }
  assert.deepEqual(seen.sort(), [".cbhd .u-ib:active", ".cbhd .u-ib:focus-visible", ".cbhd .u-ib:hover", '.cbhd .u-ib[aria-pressed="true"]', PAST], "hover, active, pressed and the keyboard's: the state rules are still there to guard");
  // High Contrast's own ring (no-focus-outline.css) stands inside: outside, `.cbk`'s overflow would cut it off.
  for (const sel of [".cbhd .u-ib:focus-visible", ".cbhd .cbp:focus-visible"]) assert.ok(all.some((r) => r.sel === sel && /(^|;)outline-offset:-2px(;|$)/.test(r.decls)), `canvas.css: ${sel} keeps High Contrast's ring inside`);
  assert.ok(above(spec(PAST), spec('.cbhd .u-ib[aria-pressed="true"]')) && above(spec(PAST), spec(".cbhd .u-ib:hover")), "the keyboard on a Wrap that is on outranks on and hovered");
  assert.ok(above(spec('.cbhd .u-ib[aria-pressed="true"]'), spec(".cbhd .u-ib")), "pressed outranks the coarse rule");
});

test("a command's output: its Copy and Stop are 44px to a finger and painted 32, on a phone and on an iPad, whatever fills it", () => {
  const DISC = /box-sizing:border-box;width:44px;height:44px;padding:6px;background-clip:content-box/;
  for (const sel of [".phn .cbk .jos .ib", ".cbk .jos .ib"]) {
    assert.match(rules(canvas).find((r) => r.sel === sel)?.decls ?? "", DISC, sel);
    // The older icon button's hover (board9c.css) fills with the shorthand: the clip outranks it.
    assert.ok(above(spec(sel), spec(".ib:hover")), sel);
  }
  // Stop fills the row it stands in: painted whole, it would touch the output's edge.
  for (const sel of [".phn .cbk .jos .btn", ".cbk .jos .btn"]) assert.match(rules(canvas).find((r) => r.sel === sel)?.decls ?? "", /height:44px;border-block:6px solid transparent;background-clip:padding-box/, sel);
  for (const of of ["ib", "btn"]) assert.doesNotMatch(rules(canvas).find((r) => r.sel === `.cbk .jos .${of}:focus-visible`).decls, /(^|;)\s*background\s*:|background-clip/, "the keyboard's fill is a colour alone");
});

const STATES = [":hover", ":active", '[aria-pressed="true"]', ":focus-visible"];
/** The states of a command block's Wrap and Copy no top-level `.cbhd .u-ib…` rule above `floor` clips again
 *  (`missing`), and those rules (`clips`). Top level only: under `@media (hover: hover)` or `(pointer: fine)` the clip
 *  would never reach a finger, where the clear edge is drawn. */
function clipGaps(sheet, floor) {
  const clips = rules(topLevel(sheet))
    .flatMap((r) => splitTop(r.sel).map((sel) => ({ sel, decls: r.decls })))
    .filter((r) => r.sel.startsWith(".cbhd .u-ib") && /background-clip:padding-box/.test(r.decls) && above(spec(r.sel), floor))
    .map((r) => r.sel);
  return { clips, missing: STATES.filter((state) => !clips.some((sel) => sel.includes(state))) };
}

test("a command block's Wrap and Copy keep their clip when pressed, hovered or under the keyboard, above the kit's own .u-ib fills", () => {
  // The kit's icon-button states (unified.css): a press fills with the background shorthand, a hover with its colour alone.
  // Whatever outranks them must say the clip again, or a finger's press paints the clear edge (#41957 Review 2 R1:
  // Play's Wrap and Copy flashed 44px on an iPad while pressed).
  const kitStates = rules(kit).flatMap((r) => splitTop(r.sel).map((sel) => ({ sel, decls: r.decls }))).filter((r) => /^\.u-ib:(hover|active)/.test(r.sel) && /(^|;)\s*background(-color)?\s*:/.test(r.decls));
  assert.ok(kitStates.length >= 2, `the kit's .u-ib hover and active fills are found: ${kitStates.map((r) => r.sel).join(", ")}`);
  const kitTop = kitStates.map((r) => spec(r.sel)).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).at(-1);
  assert.deepEqual(kitTop, [0, 3, 0], "the kit's state fills weigh (0,3,0)");
  const gaps = clipGaps(canvas, kitTop);
  assert.deepEqual(gaps.missing, [], `canvas.css: a top-level .cbhd .u-ib rule above the kit's (0,3,0) says background-clip:padding-box for each state (found: ${gaps.clips.join(" | ") || "none"})`);
});

test("the clip said again counts at the sheet's top level only: wrapped in a hover or fine-pointer @media it fails", () => {
  const R1 = '.cbhd .u-ib:is(:hover,:active,[aria-pressed="true"]):not(:disabled){background-clip:padding-box}\n.cbhd .u-ib:focus-visible:not(:disabled){background-clip:padding-box}';
  const floor = [0, 3, 0];
  assert.ok(topLevel(canvas).includes(R1), "canvas.css says R1 at its top level");
  assert.deepEqual(clipGaps(R1, floor).missing, []);
  for (const media of ["(hover:hover)", "(pointer:fine)", "(hover: hover) and (pointer: fine)"]) {
    const wrapped = `@media ${media}{${R1}}`;
    assert.deepEqual(clipGaps(wrapped, floor).missing, STATES, `R1 under @media ${media} reaches no finger`);
    // In place in canvas.css too: R1 moved under the media, nothing else at the top level stands in for it.
    assert.deepEqual(clipGaps(canvas.replace(R1, wrapped), floor).missing, STATES, `canvas.css with R1 under @media ${media}`);
  }
  // Nested blocks come out whole, and the rules after them are still read.
  assert.deepEqual(clipGaps(`@supports (display:grid){@media (hover:hover){.x{a:b}}}${R1}`, floor).missing, []);
  assert.deepEqual(clipGaps(`@import url(x.css);${R1}`, floor).missing, []);
});
