// UI/UX Audit Wave F1/F2a Residuals (waves/active #35339): a sideways phone's overlays clear its notch or camera
// (`--u-safe-l/r`, physical sides), one Stop where a question holds a thread with a composer, one theme rule for every
// picker, and the dead `.comp` gone. The rules read from the source, the theme's pure part compiled; with a Chrome
// (CHROME=…) the same measured in a browser (ux-audit-wave-f1-f2a-residuals-shots.mjs pictures them).

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { asEnglish } from "./i18n-english.mjs";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (rel) => asEnglish(readFileSync(resolve(SRC, rel), "utf8"), { tr: "" });
const flat = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
/** A selector list split at its top-level commas only: `.a:not(.b,.c), .d` is two selectors, never three. */
const topSplit = (list) => {
  const out = [];
  let depth = 0, cur = "";
  for (const c of list) {
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    if (c === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
};
/** A selector with every `:not(…)` taken out, nested parentheses and all: what it excludes is never what it is. */
const stripNot = (sel) => {
  let out = "";
  for (let i = 0; i < sel.length; i++) {
    if (sel.startsWith(":not(", i)) {
      let depth = 0, j = i + 4;
      for (; j < sel.length; j++) {
        if (sel[j] === "(") depth++;
        else if (sel[j] === ")" && --depth === 0) break;
      }
      i = j;
    } else out += sel[i];
  }
  return out;
};
/** A selector's last compound part (after its last top-level combinator): the element the rule styles. */
const lastPart = (sel) => {
  let depth = 0, at = 0;
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (depth === 0 && /[\s>~+]/.test(c)) at = i + 1;
  }
  return sel.slice(at).trim();
};
/** Every rule's body whose selector list holds exactly `sel` (comments dropped), joined. */
const rules = (css, sel) => {
  const out = [];
  for (const m of flat(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (topSplit(m[1]).includes(sel)) out.push(m[2]);
  return out.join("\n");
};
const UNI = source("design/unified.css");
const APP = flat(source("design/app.css"));
const CHROME = !!process.env.CHROME;

/** Every rule of a stylesheet with its whole selector: a nested rule's selector under each of its blocks' (`&` or not). */
function flatRules(css) {
  const out = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const heads = [];
  let at = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{") {
      heads.push(text.slice(at, i).trim());
      at = i + 1;
    } else if (c === "}") {
      const body = text.slice(at, i);
      const head = heads.pop() ?? "";
      if (!head.startsWith("@") && /:/.test(body)) {
        const outer = heads.filter((h) => !h.startsWith("@"));
        let sels = topSplit(head);
        for (const o of outer.reverse()) sels = sels.flatMap((x) => topSplit(o).map((y) => (x.includes("&") ? x.replaceAll("&", y) : `${y} ${x}`)));
        out.push({ sel: sels.join(", "), body });
      }
      at = i + 1;
    } else if (c === ";" && heads.length === 0) at = i + 1;
  }
  return out;
}
const cssFiles = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? cssFiles(join(dir, e.name)) : e.name.endsWith(".css") ? [join(dir, e.name)] : []));
/** The surfaces the wave pads by the side insets: a rule on one of them (its last part) on a phone. */
const SURFACE = /\.(u-sheet-in|u-menu-sheet|u-mp-sheet|srp|rfs|dlw|pksh)(?![\w-])|\[data-presentation="sheet"\]/;
const PHONE = /data-u-at="phone"|\.phn\b|\.phw\b|\.rfs\b|\.u-menu-sheet|\.u-mp-sheet|\.pksh(?![\w-])|\[data-presentation="sheet"\]/;
/** A declaration's values split at the top level: a `calc(8px + var(--x))` stays one value. */
const values = (v) => {
  const out = [];
  let depth = 0, cur = "";
  for (const c of v) {
    if (c === "(") depth++;
    else if (c === ")") depth--;
    if (/\s/.test(c) && depth === 0) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur) out.push(cur);
  return out;
};
const sideZero = (body) => {
  for (const d of body.split(";")) {
    const m = /^\s*(padding(?:-left|-right|-inline)?)\s*:\s*([^;]+)$/.exec(d);
    if (!m) continue;
    const v = values(m[2].replace(/!important/, "").trim());
    const zero = (x) => x === "0" || x === "0px";
    if (m[1] !== "padding" && v.some(zero)) return d.trim();
    if (m[1] === "padding" && (zero(v[1] ?? v[0]) || zero(v[3] ?? v[1] ?? v[0]))) return d.trim();
  }
  return null;
};
/**
 * A phone surface the wave pads (its last part one of SURFACE, the selector a phone's by PHONE) that puts a side back
 * to 0, in one stylesheet's text: each as `selector { declaration }`. Read with every `:not(…)` taken out (a desktop
 * popover's `.hp.upop:not(.pksh)` is no phone sheet) and the list split at its top-level commas only (#37535 M2).
 */
const phoneSideZeros = (css) => {
  const found = [];
  for (const r of flatRules(css)) {
    for (const sel of topSplit(r.sel)) {
      const bare = stripNot(sel);
      if (!SURFACE.test(lastPart(bare)) || !PHONE.test(bare)) continue;
      const z = sideZero(r.body);
      if (z) found.push(`${sel} { ${z} }`);
    }
  }
  return found;
};
/**
 * A keyboard-up rule on a `.pksh` sheet (`data-u-kb` and `.pksh` both outside any `:not(…)`) that sets a side: only its
 * foot may change with the keys up, its sides keep their insets (#37535 M3). Each as `selector { declaration }`.
 */
const kbSheetSides = (css) => {
  const found = [];
  for (const r of flatRules(css)) {
    for (const sel of topSplit(r.sel)) {
      const bare = stripNot(sel);
      if (!/data-u-kb(?![\w-])/.test(bare) || !/\.pksh(?![\w-])/.test(bare)) continue;
      for (const d of r.body.split(";")) if (/^\s*padding(?:-left|-right|-inline(?:-start|-end)?)?\s*:/.test(d)) found.push(`${sel} { ${d.trim()} }`);
    }
  }
  return found;
};

// ------------------------------------------------------------------ 2.1 a sideways phone's overlays

test("menu sheet: its rows clear the side insets, physical sides, the surface edge to edge (0 upright)", () => {
  for (const sel of ['.u-menu[data-presentation="sheet"]', ".u-menu.u-menu-sheet"]) {
    const r = rules(UNI, sel);
    assert.match(r, /box-sizing: border-box;/, sel);
    assert.match(r, /padding: 8px var\(--u-safe-r, 0px\) max\(12px, var\(--u-safe-b\)\) var\(--u-safe-l, 0px\);/, sel);
    assert.match(r, /width: 100%;/, sel);
  }
});

test("model picker sheet: physical side padding of the insets, its foot kept, nothing else moved", () => {
  const css = source("kit/model-picker.css");
  const r = rules(css, ".u-mp.u-mp-sheet");
  assert.match(r, /padding-right: var\(--u-safe-r, 0px\);\s*padding-left: var\(--u-safe-l, 0px\);/);
  assert.match(r, /width: 100%;/);
  assert.doesNotMatch(r, /padding-inline/, "never logical sides: the notch is the hardware's");
  // The foot (12, or the home indicator) is inside what scrolls (#50620): never a blank strip under a cut dock.
  assert.doesNotMatch(r, /padding-bottom/, "the sheet's own box keeps no foot outside what scrolls");
  for (const sel of [".u-mp.u-mp-sheet > .u-mp-in", '.u-mp[data-presentation="sheet"] > .u-mp-in'])
    assert.match(rules(css, sel), /padding-bottom: max\(12px, var\(--u-safe-b\)\);/, `${sel} carries the foot`);
  // m3 (#34850): the size comment says a search grows the box and never shrinks it while typing.
  assert.match(css, /a search grows it to its results, up to the longest\s+view, and never shrinks it as the words narrow them/);
  assert.doesNotMatch(css, /Sized once, at open, to its longest view/);
});

test("kit sheet on a phone: border-box, its head, body and foot clear the side insets", () => {
  const phone = UNI.slice(UNI.indexOf('html[data-u-at="phone"] {\n  /* The sheet stands on the keyboard'));
  const block = phone.slice(0, phone.indexOf("\n}\n"));
  const r = rules(block.slice(block.indexOf("{") + 1), ".u-sheet-in");
  assert.match(r, /box-sizing: border-box;/);
  assert.match(r, /padding-right: var\(--u-safe-r, 0px\);/);
  assert.match(r, /padding-left: var\(--u-safe-l, 0px\);/);
  assert.match(r, /padding-bottom: max\(12px, var\(--u-safe-b\)\);/);
});

test("no phone surface the wave pads puts a side back to 0: every stylesheet, nested phone blocks too (Minor 6)", () => {
  const found = cssFiles(SRC).flatMap((f) => phoneSideZeros(readFileSync(f, "utf8")).map((z) => `${relative(SRC, f)}: ${z}`));
  assert.deepEqual(found, []);
  // The reader sees nested blocks: the phone's kit sheet rule is found under `html[data-u-at="phone"]`.
  const nested = flatRules(source("design/unified.css")).filter((r) => /html\[data-u-at="phone"\] \.u-sheet-in/.test(r.sel) && /padding-left: var\(--u-safe-l/.test(r.body));
  assert.equal(nested.length, 1, "the nested phone rule is read");
  assert.equal(sideZero("padding: 0 16px"), null);
  assert.equal(sideZero("padding: 8px 0 12px"), "padding: 8px 0 12px");
  assert.equal(sideZero("padding-left: 0"), "padding-left: 0");
  assert.equal(sideZero("padding: 8px calc(8px + var(--u-safe-r,0px)) 0 calc(8px + var(--u-safe-l,0px))"), null, "a calc is one value");
  assert.equal(sideZero("padding: 8px 0 calc(8px + var(--u-safe-b,0px)) calc(8px + var(--u-safe-l,0px))"), "padding: 8px 0 calc(8px + var(--u-safe-b,0px)) calc(8px + var(--u-safe-l,0px))");
  // `.pksh` is read too: the picker, Health and workbook filter sheets are among the surfaces scanned.
  const sheets = cssFiles(SRC).flatMap((f) => flatRules(readFileSync(f, "utf8"))).filter((r) => topSplit(r.sel).some((x) => SURFACE.test(lastPart(stripNot(x))) && /\.pksh/.test(stripNot(x))));
  for (const want of [/\.bd \.pkp\.upop\.pksh/, /\.bd \.hp\.upop\.pksh/, /\.pop\.upop\.dlv-filter-pop\.pksh/]) assert.ok(sheets.some((r) => want.test(r.sel)), `the .pksh sheets are scanned: ${want}`);
});

test("#37535 M2: a desktop popover's `:not(.pksh)` is no phone sheet; selector lists split at their top-level commas only", () => {
  assert.deepEqual(phoneSideZeros(".hp.upop:not(.pksh){padding:4px 0}"), [], "the desktop Health popover is never read as a phone sheet");
  assert.deepEqual(phoneSideZeros(".pop.upop.dlv-filter-pop.pksh{padding:8px 0}"), [".pop.upop.dlv-filter-pop.pksh { padding:8px 0 }"], "a phone sheet's side put back to 0 is caught");
  assert.deepEqual(phoneSideZeros(".bd .pkp.upop:not(.pksh,.hdp),.x{padding:4px 0}"), [], "a comma inside :not(…) splits nothing");
  assert.deepEqual(phoneSideZeros(".a:not(.b,.c),.bd .hp.upop.pksh{padding-left:0}"), [".bd .hp.upop.pksh { padding-left:0 }"], "the list's own comma still splits it");
  assert.deepEqual(phoneSideZeros("@media (pointer:coarse){.x:not(.pksh){.y{padding:0}}}"), [], "a nested rule under a :not(.pksh) is no phone sheet");
  assert.deepEqual(topSplit(".a:not(.b, .c) .d, .e[x=\"1,2\"]"), [".a:not(.b, .c) .d", '.e[x="1,2"]']);
  assert.equal(stripNot(".a:not(.b:not(.c), .d) .e:not(.f)"), ".a .e");
  assert.equal(lastPart(".bd .upop:not(.x .y) > .dlv-filter-pop.pksh"), ".dlv-filter-pop.pksh");
});

test("#37535 M3: with the keyboard up a .pksh sheet changes its foot alone; no rule anywhere sets its sides", () => {
  const found = cssFiles(SRC).flatMap((f) => kbSheetSides(readFileSync(f, "utf8")).map((x) => `${relative(SRC, f)}: ${x}`));
  assert.deepEqual(found, []);
  // The reader sees the keyboard-up foot rules it lets through.
  const feet = cssFiles(SRC).flatMap((f) => flatRules(readFileSync(f, "utf8"))).filter((r) => topSplit(r.sel).some((x) => /data-u-kb(?![\w-])/.test(stripNot(x)) && /\.pksh(?![\w-])/.test(stripNot(x))));
  assert.ok(feet.some((r) => /\.pkp\.upop\.pksh/.test(r.sel) && /padding-bottom/.test(r.body)) && feet.some((r) => /\.hp\.upop\.pksh/.test(r.sel) && /padding-bottom/.test(r.body)), "the keyboard-up foot rules are read");
  assert.deepEqual(kbSheetSides("html[data-u-kb] .bd .hp.upop.pksh{padding-bottom:16px}"), [], "the foot alone is allowed");
  assert.deepEqual(kbSheetSides("html[data-u-kb] .bd .hp.upop.pksh{padding-left:8px}"), ["html[data-u-kb] .bd .hp.upop.pksh { padding-left:8px }"]);
  assert.deepEqual(kbSheetSides("html[data-u-kb] .bd .pkp.upop.pksh{padding:8px}"), ["html[data-u-kb] .bd .pkp.upop.pksh { padding:8px }"]);
  assert.deepEqual(kbSheetSides("html[data-u-kb] .bd .dlv-filter-pop.pksh{padding-inline:16px}"), ["html[data-u-kb] .bd .dlv-filter-pop.pksh { padding-inline:16px }"]);
  assert.deepEqual(kbSheetSides("html:not([data-u-kb]) .bd .hp.upop.pksh{padding:0}"), [], "a :not([data-u-kb]) is no keyboard-up rule");
  assert.deepEqual(kbSheetSides("html[data-u-kb] .bd .hp.upop:not(.pksh){padding:0}"), [], "a :not(.pksh) is no sheet");
  assert.deepEqual(kbSheetSides("html[data-u-kb-bar] .bd .hp.upop.pksh{padding-left:8px}"), [], "an iPad's Shortcuts Bar (data-u-kb-bar) is no keyboard-up rule (#38513 m1)");
  assert.deepEqual(kbSheetSides("html:is([data-u-kb],[data-u-kb-bar]) .bd .hp.upop.pksh{padding-left:8px}"), ["html:is([data-u-kb],[data-u-kb-bar]) .bd .hp.upop.pksh { padding-left:8px }"], "data-u-kb itself beside it still is");
  assert.deepEqual(kbSheetSides("html[data-u-kb]{.bd .hp.upop.pksh{padding-right:0}}"), ["html[data-u-kb] .bd .hp.upop.pksh { padding-right:0 }"], "nested too");
});

test("picker and Health sheets (.pksh): physical side padding of the insets, their foot kept, 8px upright", () => {
  const pk = rules(APP, ".bd .pkp.upop.pksh");
  assert.match(pk, /padding:8px calc\(8px \+ var\(--u-safe-r,0px\)\) calc\(8px \+ var\(--u-safe-b,0px\)\) calc\(8px \+ var\(--u-safe-l,0px\)\)/);
  const hp = rules(APP, ".bd .hp.upop.pksh");
  assert.match(hp, /padding:8px calc\(8px \+ var\(--u-safe-r,0px\)\) calc\(16px \+ var\(--u-safe-b,0px\)\) calc\(8px \+ var\(--u-safe-l,0px\)\)/);
  for (const r of [pk, hp]) {
    assert.doesNotMatch(r, /padding-inline/, "never logical sides: the notch is the hardware's");
    assert.doesNotMatch(r, /env\(safe-area-inset/, "the insets come from --u-safe-*, never env()");
  }
  // With the keyboard up only the foot changes: the sides keep their insets (and no rule sets them: #37535 M3 below).
  assert.match(APP, /html\[data-u-kb\] \.bd \.pkp\.upop\.pksh\{padding-bottom:8px\}/);
  assert.match(APP, /html\[data-u-kb\] \.bd \.hp\.upop\.pksh\{padding-bottom:16px\}/);
});

test("workbook filter sheet (.dlv-filter-pop.pksh): physical side padding 16px past the insets, its foot kept, 16px upright", () => {
  const css = flat(source("deliverables/office/css/sheet-po2b.css"));
  const r = rules(css, ".pop.upop.dlv-filter-pop.pksh");
  assert.match(r, /padding:8px calc\(16px \+ var\(--u-safe-r,0px\)\) max\(16px,var\(--u-safe-b,env\(safe-area-inset-bottom,0px\)\)\) calc\(16px \+ var\(--u-safe-l,0px\)\)/);
  assert.match(r, /box-sizing:border-box;/);
  assert.match(r, /inset:auto 0 var\(--kb,0px\) 0 !important;/, "edge to edge, on the keys");
  assert.doesNotMatch(r, /padding-inline/, "never logical sides: the notch is the hardware's");
  // No later rule puts its sides back (the scan above reads every stylesheet); off a phone the popover keeps its 12px.
  assert.match(rules(css, ".pop.upop.dlv-filter-pop"), /padding:12px/);
});

test("phone toasts: 12px past each side's inset (12px upright), the desktop's corner untouched", () => {
  const r = rules(UNI, 'html[data-u-at="phone"] .u-toast-stack');
  assert.match(r, /right: calc\(12px \+ var\(--u-safe-r\)\);/);
  assert.match(r, /left: calc\(12px \+ var\(--u-safe-l\)\);/);
  assert.match(rules(UNI, ".u-toast-stack"), /right: calc\(16px \+ var\(--u-safe-r\)\);/);
});

test("phone Search, system modal and Attach sheet: physical side insets; the pinned rules they extend unchanged", () => {
  // The base rules stay as mobile-safe-area.test.mjs pins them; the sides are a rule of their own after each.
  assert.ok(APP.includes(".bd .app.r27.phn>.srw .srp{inset:var(--vv-top,0px) 0 auto;box-sizing:border-box;height:var(--app-h,min(100%,100dvh));border-top:var(--u-safe-t) solid var(--ground)}"));
  assert.ok(APP.includes(".bd .app.r27.phn>.srw .srp{padding-left:var(--u-safe-l,0px);padding-right:var(--u-safe-r,0px)}"));
  assert.ok(APP.includes(".dlw.phw{padding:max(56px,calc(var(--u-safe-t,env(safe-area-inset-top,0px)) + 12px)) 6px 6px;place-items:stretch}"));
  assert.ok(APP.includes(".dlw.phw{padding-right:max(6px,var(--u-safe-r,0px));padding-left:max(6px,var(--u-safe-l,0px))}"));
  // The foot's inset is counted once (P2-2): every sheet in the veil holds it itself, the veil keeps its 6px.
  assert.doesNotMatch(APP, /\.dlw\.phw(\.stpw)?\{[^}]*padding-bottom:max\(6px,var\(--u-safe-b/);
  assert.ok(!APP.includes(".dlw.phw.stpw{padding-bottom"), "no veil foot of Stops' own (Step 4b)");
  for (const own of [/\.bd \.dlw\.phw \.dp\.prd\{[^}]*padding:12px 16px calc\(20px \+ var\(--u-safe-b,0px\)\)/, /\.dlw\.phw \.db\{padding:4px 12px calc\(24px \+ var\(--u-safe-b,0px\)\)\}/]) assert.match(APP, own);
  // Stops (Step 4b): its veil fixed to the window, never the sidebar row or page that opened it; on a phone a sheet on
  // the foot that holds the home indicator itself.
  assert.ok(APP.includes(".dlw.stpw{position:fixed;z-index:9}"));
  assert.ok(APP.includes(".bd .dlw.phw.stpw .dp.stp{align-self:end;grid-template-rows:auto minmax(0,1fr) auto;width:100%;height:auto;max-height:100%;padding:16px 16px calc(16px + var(--u-safe-b,0px))}"));
  assert.match(flat(source("design/whats-new.css")), /\.dlw\.phw \.wn-f\{padding:12px 16px calc\(16px \+ var\(--u-safe-b,0px\)\)\}/);
  assert.ok(APP.indexOf(".dlw.phw{padding-right") > APP.indexOf(".dlw.phw{padding:max(56px"), "the sides after the base, so they win");
  const fixes = flat(source("design/mobile-composer-fixes.css"));
  assert.match(fixes, /\.bd \.rfw \.srp\.rfs\{[^}]*padding:0 var\(--u-safe-r,0px\) max\(8px,var\(--u-safe-b,0px\)\) var\(--u-safe-l,0px\);/);
});

test("a phone's Deliverable Surface (and its opening/failed shell): physical side padding of the insets, the ground edge to edge, its top kept", () => {
  const css = flat(source("deliverables/deliverables.css"));
  for (const sel of [".dlv-state-shell[data-placement=mobile]", ".dlv[data-placement=mobile]"]) {
    const r = rules(css, sel);
    assert.match(r, /position:fixed;top:var\(--vv-top,0px\);right:0;bottom:auto;left:0;/, `${sel}: fixed to the window's edges`);
    assert.match(r, /box-sizing:border-box;padding-right:var\(--u-safe-r,0px\);padding-left:var\(--u-safe-l,0px\);padding-top:var\(--u-safe-t\)/, sel);
    assert.doesNotMatch(r, /padding-inline/, `${sel}: never logical sides, the notch is the hardware's`);
  }
  // The overlay's box, and an ask's pin over the window, add nothing under a phone's surface (never twice): only
  // Expanded and Compare take the insets, and give them up again while what they hold is the phone's surface. On a
  // phone the overlay's own box is still `fullpage` (`PinFrame`, DeliverableOverlay.tsx); only the surface in it is
  // `mobile`. That surface is `position:fixed` to the window (above), so its box's padding never moves it: the `:has()`
  // rule is a safeguard, for a surface that would one day stand in its box's flow.
  assert.match(source("deliverables/DeliverableOverlay.tsx"), /<PinFrame placement="fullpage"/, "the overlay's own box is Expanded, on a phone too");
  assert.match(source("deliverables/DeliverableOverlay.tsx"), /const placement = \(\): DeliverablePlacement => \(phone\(\) \? "mobile" : "fullpage"\);/);
  const over = ':is([data-placement="compare"],[data-placement="fullpage"])';
  for (const [file, box] of [["deliverables/DeliverableOverlay.css", ".dlo>.akp-file"], ["asks/ask-view.css", ".akp-file"]]) {
    const sheet = flat(source(file));
    const insets = sheet.indexOf(`${box}${over}{`);
    const none = sheet.indexOf(`${box}${over}:has([data-placement="mobile"]){padding:0}`);
    assert.ok(insets >= 0 && none > insets, `${file}: the insets, then none over a phone's surface`);
    assert.match(sheet.slice(insets, sheet.indexOf("}", insets)), /padding:var\(--u-safe-t,0px\) var\(--u-safe-r,0px\) 0 var\(--u-safe-l,0px\)/, `${file}: Expanded and Compare take them`);
    for (const r of flatRules(source(file)).filter((x) => /(?:^|[;\s])padding/.test(x.body)))
      for (const sel of topSplit(r.sel).filter((x) => /\.akp-file(?![\w-])/.test(lastPart(x)))) assert.ok(sel.includes(over), `${file}: no other rule pads the box: ${sel}`);
  }
});

test("every side inset the wave adds is physical, never logical (the hardware's sides, whatever the direction)", () => {
  for (const f of ["design/unified.css", "kit/model-picker.css", "design/mobile-composer-fixes.css", "design/app.css", "deliverables/office/css/sheet-po2b.css", "deliverables/deliverables.css"]) {
    assert.doesNotMatch(flat(source(f)), /padding-inline[^;}]*--u-safe-[lr]/, f);
  }
});

test("narrow Board's foot: the home indicator on the wide frame only; a phone's dock already holds it (#35520 m5)", () => {
  // The narrow board's block, read whole (it holds no foot rule of its own any more).
  const blocks = flatRules(source("design/app.css"));
  const at = APP.indexOf("@container board (max-width:859px)");
  assert.ok(at >= 0, "the narrow board's block");
  const raw = source("design/app.css");
  const start = raw.indexOf("@container board (max-width:859px)");
  let depth = 0, end = -1;
  for (let i = raw.indexOf("{", start); i < raw.length; i++) {
    if (raw[i] === "{") depth++;
    else if (raw[i] === "}" && --depth === 0) { end = i; break; }
  }
  const narrow = raw.slice(start, end + 1);
  assert.ok(end > start && narrow.includes(".s10m .ab-ib"), "the block read to its end");
  assert.doesNotMatch(narrow, /\.ab-foot\{[^}]*--u-safe-b/, "no foot rule of the narrow board's own");
  // One rule holds the foot's room: the wide frame's, which a phone (`.phn`, whose dock holds it) never takes.
  const feet = blocks.filter((r) => /\.ab-foot$/.test(r.sel) && /--u-safe-b/.test(r.body));
  assert.deepEqual(feet.map((r) => r.sel), [".app.r27:not(.phn)>.main.s10m .ab-foot"]);
});

// ------------------------------------------------------------------ 2.2 one Stop

test("the live end's Stop only where the thread has no composer", () => {
  const th = source("thread/Thread.tsx");
  const le = th.slice(th.indexOf('<div class="live in le" data-le={said().kind}>'));
  const end = le.slice(0, le.indexOf("</div>"));
  assert.match(end, /<Show\s+when=\{live\(\) && !messageable\(\)\}\s+fallback=\{\s*<Show when=\{live\(\) && stopping\(\)\}>\s*<span class="q" role="status">\s*Stopping\s*<\/span>\s*<\/Show>\s*\}\s*>\s*<button type="button" class="btn" aria-label="Stop this turn"/);
  assert.doesNotMatch(end, /<Show when=\{live\(\)\}>\s*<button/);
});

// ------------------------------------------------------------------ 2.4 one theme rule, no dead .comp

test("themeChoice.ts: the pure rule every picker reads; appearance.ts gone", async () => {
  const T = await load("themeChoice");
  assert.equal(T.resolveMode("light", "ink"), "paper");
  assert.equal(T.resolveMode("dark", "paper"), "ink");
  assert.equal(T.resolveMode("system", "paper"), "paper");
  assert.equal(T.shownThemeFor("dark", "paper", "ink"), "light");
  assert.equal(T.shownThemeFor("system", "ink", "ink"), "system");
  assert.equal(T.shownThemeFor("system", "paper", "ink"), "light", "the device dark, the address Paper");
  assert.equal(T.shownThemeFor("system", "paper", "paper"), "system", "the device flipped to light under ?mode=paper");
  assert.ok(!existsSync(resolve(SRC, "settings/appearance.ts")));
  assert.doesNotMatch(source("themeChoice.ts"), /document|window|localStorage|matchMedia|solid-js/, "no page, no signals");
  const theme = source("theme.ts");
  assert.match(theme, /const \[systemMode, setSystemMode\] = createSignal<Mode>\(deviceMode\(\)/);
  assert.match(theme, /export const shownTheme = \(\): Theme => shownThemeFor\(theme\(\), mode\(\), systemMode\(\)\);/);
  // P2-1: the device's scheme read again wherever it is (WebKit may change it with no `change`), first thing once the
  // native app answers, before any early return.
  assert.match(theme, /\.then\(\(\) => \{\s*(\/\/[^\n]*\n\s*)*syncDeviceMode\(\);\s*if \(!follows \|\| !followsSystem\(\)\) return;/);
  assert.match(theme, /function apply\(m: Mode\) \{\s*syncDeviceMode\(\);/);
  const settings = source("settings/Settings.tsx");
  assert.match(settings, /<LChoice seg name="Appearance" value=\{shownTheme\(\)\} /);
});

/** A page enough for theme.ts (as ux-audit-wave-a.test.mjs has it), the device's scheme `mq`, the native app's `plat`. */
function themePage({ search = "", stored = null, mq, plat }) {
  const head = { metas: [{ name: "theme-color", content: "#121311" }], append(m) { this.metas.push(m); } };
  const doc = { documentElement: { dataset: {} }, head, querySelectorAll: (sel) => (sel === 'meta[name="theme-color"]' ? head.metas : []), createElement: () => ({ name: "", content: "" }) };
  const store = new Map(stored ? [["pill.theme", stored]] : []);
  const was = { document: globalThis.document, location: globalThis.location, localStorage: globalThis.localStorage, window: globalThis.window, __plat: globalThis.__plat };
  Object.assign(globalThis, { document: doc, location: { search }, localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) }, window: { matchMedia: () => mq }, __plat: plat });
  return () => Object.assign(globalThis, was);
}

test("P2-1: the native app unpinning its style changes the device's scheme with no `change`: a kept System still reads System", async () => {
  const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
  const { flush } = await import(SOLID);
  const tick = () => new Promise((r) => setTimeout(r, 0));
  // With no address the iteration pins the whole fix. With `?mode=paper` it pins only that `syncDeviceMode()` runs, a
  // refresh before the early return (`follows` is false, so the early return is taken): a native shell never loads
  // `?mode=`, so this is no real path of its own.
  for (const [search, what] of [["", "no address"], ["?mode=paper", "?mode=paper, refresh before the early return"]]) {
    // The device dark as the page opens; the app pins its style, and once it lets go the device reads light, with no
    // `change` from WebKit (`mq` changes under it, its listener never called).
    const mq = { matches: false, addEventListener() {} };
    const pending = [];
    const plat = { appearance: { setMode: () => new Promise((r) => pending.push(r)) } };
    const restore = themePage({ search, stored: "system", mq, plat });
    try {
      const T = await load("theme", {
        "solid-js": `import { createSignal } from ${JSON.stringify(SOLID)};`,
        "./platform": "const getPlatform = () => globalThis.__plat; const isConnectOnly = () => true;",
      });
      flush();
      assert.equal(T.shownTheme(), search ? "light" : "system", `${what}: as it opens, the device dark`);
      assert.ok(pending.length >= 1, "the app was told the mode");
      mq.matches = true;
      for (const r of pending.splice(0)) r();
      await tick();
      flush();
      assert.equal(T.mode(), "paper", `${what}: the page draws Light`);
      assert.equal(T.shownTheme(), "system", `${what}: System, as kept, never a stale Light`);
    } finally {
      restore();
    }
  }
});

test("#34810 m2: the device turning light under ?mode=paper with System kept: the picker reads System, no reload", async () => {
  const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
  const { flush } = await import(SOLID);
  const heard = [];
  const mq = { matches: false, addEventListener: (k, f) => k === "change" && heard.push(f) };
  const restore = themePage({ search: "?mode=paper", stored: "system", mq, plat: {} });
  try {
    const T = await load("theme", {
      "solid-js": `import { createSignal } from ${JSON.stringify(SOLID)};`,
      "./platform": "const getPlatform = () => globalThis.__plat; const isConnectOnly = () => false;",
    });
    flush();
    assert.equal(T.shownTheme(), "light", "the device dark: Light, as drawn");
    assert.equal(heard.length, 1, "theme.ts listens to the device");
    mq.matches = true;
    heard[0]();
    flush();
    assert.equal(T.mode(), "paper", "the address still draws Light");
    assert.equal(T.shownTheme(), "system", "the device light: System, as kept and as drawn");
  } finally {
    restore();
  }
});

test("the pane's column rule names the composer by its root (.cmp), never a dead .comp", () => {
  assert.ok(APP.includes("html .bd .app.r27:not(.phn)>.th>:is(.tf-strip,.tf-dock,.sy-off:not(.sy-fix),.hv-chips,.th-slot,.tf-foot,.desk,.th-foot,.cmp){margin-inline:var(--th-x)}"));
  assert.ok(!APP.includes(",.comp){margin-inline:var(--th-x)}"), "no dead .comp");
});

// ------------------------------------------------------------------ in a browser

test("in a browser: a sideways phone's overlays keep every control between its insets; upright, nothing moves", { skip: !CHROME && "CHROME not set", timeout: 600_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const S = await import("./ux-audit-wave-f1-f2a-residuals-shots.mjs");
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const thread = await S.idleThread(app);
    const attach = S.askToComment(app);
    const where = await S.whereThread(app);
    assert.ok(where, "a project thread with a place chip (Where it runs)");
    await S.toMode(app, "ink");
    const faults = [];
    const facts = [];
    for (const d of S.DEVICES.filter((x) => x.phone)) {
      await S.size(app, d);
      const r = await S.overlays(app, d, "ink", thread, null, app.world.projects[0], attach, where);
      faults.push(...r.faults);
      facts.push(...r.facts);
    }
    // The faults first, whole; then the facts of the windows that have one, as much as fits.
    const faulted = new Set(faults.map((f) => f.split(" ")[0]));
    const near = facts.filter((f) => faulted.has(String(f.where).split(" ")[0]));
    assert.deepEqual(faults, [], `${faults.length} fault(s):\n  ${faults.join("\n  ")}\nfacts of those windows: ${JSON.stringify(near).slice(0, 4000)}`);
  } finally {
    await app.close();
  }
});

test("in a browser: a workbook on a sideways phone keeps its top bar, the tools in it, Notes' Hide and the send tray (a note waiting; no Steer bar, idle no foot) between the insets, its filter list's checkboxes and Reset/Apply 16px past them; upright 16px; the tablet's and desktop's popover as it was", { skip: !CHROME && "CHROME not set", timeout: 600_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const S = await import("./ux-audit-wave-f1-f2a-residuals-shots.mjs");
  const { seedShowcase } = await import("../demo/deliverables-showcase.mjs");
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const w = await seedShowcase(app.hub);
    const xlsx = { project: w.project, deliverable: w.files.xlsx.deliverable };
    await S.toMode(app, "ink");
    const faults = [];
    const facts = [];
    for (const d of S.FILTER_DEVICES) {
      await S.size(app, d);
      const r = await S.filterList(app, d, "ink", xlsx);
      faults.push(...r.faults);
      facts.push(...r.facts);
    }
    assert.deepEqual(faults, [], JSON.stringify(facts).slice(0, 4000));
  } finally {
    await app.close();
  }
});

test("in a browser: a question holding a running thread with a composer leaves one Stop; a helper's own question, passed on to the member, keeps 'Stop this turn'", { skip: !CHROME && "CHROME not set", timeout: 300_000 }, async (t) => {
  // Its turns wait 30 s each (`stops`): room on This Mac, or they queue behind the seed's own first turns.
  const { openAppWithRoom: openApp } = await import("./browser.mjs");
  const S = await import("./ux-audit-wave-f1-f2a-residuals-shots.mjs");
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    await S.toMode(app, "ink");
    const r = await S.stops(app, "ink");
    assert.deepEqual(r.faults, [], JSON.stringify(r.facts));
  } finally {
    await app.close();
  }
});

test("in a browser: Settings > General's Appearance reads Light under ?mode=paper over a kept Dark, and System kept turns System as the device turns light", { skip: !CHROME && "CHROME not set", timeout: 180_000 }, async (t) => {
  const { openApp } = await import("./browser.mjs");
  const S = await import("./ux-audit-wave-f1-f2a-residuals-shots.mjs");
  const { withHubEnv } = await import("./integrations-live-node.mjs");
  // On any release track, a hub with no Appearance area: General keeps the row.
  const app = await withHubEnv({ PILL_HUB_FEATURES: "-appearance_customization" }, () => openApp({ width: 1440, height: 900, hover: true, signal: t.signal }));
  try {
    const r = await S.appearance(app);
    assert.deepEqual(r.faults, [], JSON.stringify(r.facts));
  } finally {
    await app.close();
  }
});
