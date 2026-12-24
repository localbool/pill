// The native keyboard's height as the iOS app tells the page (`PillNativePlugin.keyboardWillChange`, waves/active #30300):
// an iPad's Shortcuts Bar (Undo, Redo, Paste and the suggestions, 44-69pt, shown with a keyboard's case and grown as
// soon as the clipboard holds something) is said, whether it stands flush with the web view's foot or just above it in
// the home indicator's band, so the page lifts the composer above it. A keyboard undocked, split or floating mid-screen
// is still said as 0, and what is said never passes the web view's own height.
//
//   - `standsOnFoot(_:in:safeBottom:)` is read from the Swift with its comments and strings blanked, turned into
//     JavaScript line by line (it is plain arithmetic on rects), and run against the iPad's cases: the rule run here is
//     the one in the file, not a copy of it.
//   - `keyboardWillChange` reports what the keys cover of the web view (`intersection`), through `standsOnFoot`, with
//     the web view's safe area, clamped to [0, the web view's height].
//
// Compiling it is Xcode's (Run Cloud `rcsim xcode-build`, spec #30300 §4.3).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { swiftCode } from "./swift-source.mjs";

const PLUGIN = join(resolve(import.meta.dirname, ".."), "ios/PillNativePlugin/PillNativePlugin.swift");
const code = swiftCode(readFileSync(PLUGIN, "utf8"));

/** The `{ … }` body of the first `func <name>(` in blanked code. */
function body(name) {
  const m = new RegExp(String.raw`\bfunc\s+${name}\s*\(`).exec(code);
  assert.ok(m, `func ${name} is in PillNativePlugin.swift`);
  const open = code.indexOf("{", m.index);
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}" && --depth === 0) return code.slice(open + 1, i);
  }
  throw new Error(`func ${name} has no closing brace`);
}

/** A static Swift func of plain arithmetic on rects as a JavaScript function of `params`. */
function swiftFn(name, sig, label, params) {
  assert.match(code, sig, label);
  const js = body(name)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      let m;
      if ((m = /^guard (.+) else \{ return (true|false) \}$/.exec(line))) return `if (!(${m[1]})) return ${m[2]};`;
      if ((m = /^if (.+) \{ return (true|false) \}$/.exec(line))) return `if (${m[1]}) return ${m[2]};`;
      if ((m = /^let (\w+) = (.+)$/.exec(line))) return `const ${m[1]} = ${m[2]};`;
      if ((m = /^return (.+)$/.exec(line))) return `return ${m[1]};`;
      throw new Error(`a line this test cannot read as plain arithmetic: ${line}`);
    })
    .join("\n")
    .replace(/\b(max|min)\(/g, "Math.$1(");
  return new Function(...params, js);
}

/** Swift's `standsOnFoot` as a JavaScript function `(covered, bounds, safeBottom) => boolean`. */
function standsOnFoot() {
  const sig = /\bstatic\s+func\s+standsOnFoot\s*\(\s*_\s+covered\s*:\s*CGRect\s*,\s*in\s+bounds\s*:\s*CGRect\s*,\s*safeBottom\s*:\s*CGFloat\s*\)\s*->\s*Bool/;
  return swiftFn("standsOnFoot", sig, "standsOnFoot(_ covered: CGRect, in bounds: CGRect, safeBottom: CGFloat) -> Bool", ["covered", "bounds", "safeBottom"]);
}

/** Swift's `isBar` as a JavaScript function `(covered, onFoot) => boolean`. */
function isBar() {
  const sig = /\bstatic\s+func\s+isBar\s*\(\s*_\s+covered\s*:\s*CGRect\s*,\s*onFoot\s*:\s*Bool\s*\)\s*->\s*Bool/;
  return swiftFn("isBar", sig, "isBar(_ covered: CGRect, onFoot: Bool) -> Bool", ["covered", "onFoot"]);
}

/** A CGRect as Swift reads it here. */
const rect = (x, y, width, height) => ({
  width,
  height,
  minY: y,
  maxY: y + height,
  isEmpty: !(width > 0 && height > 0),
});

const foot = standsOnFoot();
const bar = isBar();
// An iPad Pro 11" upright (834x1194 pt) and on its side, with its 20pt home indicator.
const UP = rect(0, 0, 834, 1194);
const SIDE = rect(0, 0, 1194, 834);
const SAFE = 20;

test("the iPad's Shortcuts Bar flush with the foot, or just above it in the home indicator's band, stands on the foot", () => {
  for (const [bounds, at] of [
    [UP, "upright"],
    [SIDE, "on its side"],
  ]) {
    const W = bounds.width;
    const H = bounds.maxY;
    assert.equal(foot(rect(0, H - 55, W, 55), bounds, SAFE), true, `${at}: 55pt flush`);
    assert.equal(foot(rect(0, H - 69, W, 69), bounds, SAFE), true, `${at}: 69pt flush (grown with something to paste)`);
    assert.equal(foot(rect(0, H - 12 - 55, W, 55), bounds, SAFE), true, `${at}: 55pt held 12pt above the foot`);
    assert.equal(foot(rect(0, H - 32 - 55, W, 55), bounds, SAFE), true, `${at}: 55pt held 32pt above (the band: 20 + 12)`);
    assert.equal(foot(rect(0, H - 336, W, 336), bounds, SAFE), true, `${at}: the full keyboard, docked`);
    // A bar held above the foot on a screen with no home indicator: the band's floor (24pt).
    assert.equal(foot(rect(0, H - 20 - 55, W, 55), bounds, 0), true, `${at}: 20pt above, no safe area`);
    assert.equal(foot(rect(0, H - 30 - 55, W, 55), bounds, 0), false, `${at}: 30pt above, no safe area: past the band`);
  }
});

test("a keyboard undocked, split or floating mid-screen, and anything small or narrow, is not on the foot", () => {
  // Undocked or split: lifted well clear of the foot.
  assert.equal(foot(rect(0, 500, 834, 300), UP, SAFE), false, "undocked mid-screen");
  assert.equal(foot(rect(0, 1194 - 40 - 300, 834, 300), UP, SAFE), false, "a keyboard (taller than a bar) held in the band");
  // The floating (phone-sized) keyboard dragged to the foot's band: narrow.
  assert.equal(foot(rect(250, 1194 - 30 - 80, 200, 80), UP, SAFE), false, "the floating keyboard near the foot");
  // A bar taller than any Shortcuts Bar, off the foot.
  assert.equal(foot(rect(0, 1194 - 20 - 120, 834, 120), UP, SAFE), false, "120pt over the band");
  // Past the band.
  assert.equal(foot(rect(0, 1194 - 60 - 55, 834, 55), UP, SAFE), false, "55pt held 60pt above");
  // Nothing at all.
  assert.equal(foot(rect(0, 1194, 834, 0), UP, SAFE), false, "an empty end frame");
});

test("keyboardWillChange reports what the keys cover of the web view, through standsOnFoot, clamped to its height", () => {
  const b = body("keyboardWillChange").replace(/\s+/g, " ");
  assert.match(b, /let covered = view\.convert\(frame, from: screen\.coordinateSpace\)/);
  assert.match(b, /let overlap = covered\.intersection\(view\.bounds\)/);
  assert.match(b, /let onFoot = !overlap\.isEmpty && Self\.standsOnFoot\(covered, in: view\.bounds, safeBottom: view\.safeAreaInsets\.bottom\)/);
  assert.match(b, /let height = onFoot \? Double\(view\.bounds\.maxY - overlap\.minY\) : 0/);
  assert.match(b, /setKeyboardHeight\(max\(0, min\(Double\(view\.bounds\.height\), height\)\), bar: Self\.isBar\(covered, onFoot: onFoot\), durationMs: Self\.animationMs\(note\)\)/);
  // The document stays held at its top for every height said, the bar's 55pt included (DocumentScrollLock's reset).
  const set = body("setKeyboardHeight").replace(/\s+/g, " ");
  // Said again when only the word changes (a bar grown into the keys at the same height says so), with the word.
  assert.match(set, /let saidBar = bar && rounded > 0/);
  assert.match(set, /guard rounded != keyboardHeight \|\| saidBar != keyboardBar else \{ return \}/);
  assert.match(set, /notifyListeners\(" ", data: \[" ": rounded, " ": saidBar, " ": durationMs\]\)/, "strings blanked");
  assert.match(readFileSync(PLUGIN, "utf8"), /notifyListeners\("keyboardInset", data: \["height": rounded, "bar": saidBar, "duration": durationMs\]\)/);
  assert.match(body("keyboardWillHide").replace(/\s+/g, " "), /setKeyboardHeight\(0, bar: false, durationMs: Self\.animationMs\(note\)\)/);
  assert.match(set, /if scrollView\.contentInset != \.zero \{ scrollView\.contentInset = \.zero \}/);
  assert.match(set, /if scrollView\.contentOffset != \.zero \{ scrollView\.setContentOffset\(\.zero, animated: false\) \}/);
});

test("#30300 M3: a bar on the foot is said as one, the gap under a hovering bar never making it the keys", () => {
  for (const [bounds, at] of [
    [UP, "upright"],
    [SIDE, "on its side"],
  ]) {
    const W = bounds.width;
    const H = bounds.maxY;
    for (const [covered, want, what] of [
      [rect(0, H - 55, W, 55), true, "55pt flush"],
      [rect(0, H - 69, W, 69), true, "69pt flush"],
      // Held 20-32pt over the foot: maxY - minY is 89-101pt, over the page's 80pt floor; still a bar.
      [rect(0, H - 20 - 69, W, 69), true, "69pt hovering 20pt over the foot"],
      [rect(0, H - 32 - 69, W, 69), true, "69pt hovering 32pt over the foot"],
      [rect(0, H - 336, W, 336), false, "the full keyboard"],
    ]) {
      const onFoot = foot(covered, bounds, SAFE);
      assert.equal(onFoot, true, `${at}: ${what} stands on the foot`);
      assert.equal(bar(covered, onFoot), want, `${at}: ${what}`);
      // What is said for it, as keyboardWillChange measures it: the gap under a hovering bar included.
      if (want) assert.ok(H - covered.minY <= covered.height + 32, `${at}: ${what}: ${H - covered.minY}pt said`);
    }
  }
  // Off the foot: never a bar.
  assert.equal(bar(rect(0, 500, 834, 55), false), false, "a bar mid-screen is said as 0");
});
