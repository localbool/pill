// The kit's floating menus and popovers (`.bd .upop`) stand off what they float over by a flat tone step and the float
// shadow, never a box edge (rul_01MACWFTBZBF11Q0BDW97AMY11, anti-boxy UI; itm_01MAEZBCNPZ8MSGD20PEA1082F, waves/active
// #50780, #51473, #51483). Read from the source: the rule that took the 1px 12%-ink hairline off every `.upop`, the
// copies of that hairline its kin carried (the mention picker `.mnp`, Start in's `.ntp-pop`), the one float tone every
// popover now paints (`--control`: in Light the frame's #DEDED9, a step off the paper) with its selected rows on the
// ground, and the frame Windows' forced colors keep (they drop shadows). The built app's computed styles, Dark and
// Light, on a desktop, a tablet and a phone, are read by test/upop-tone-step-shots.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, "../src");
const DESIGN = join(SRC, "design");
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const read = (p) => strip(readFileSync(p, "utf8"));

/**
 * Every rule (`selector{body}`) of a stylesheet, at any depth of `@media`/`@scope`/`@supports`, its comments gone, with
 * the at-rules it sits in (`at`: their preludes, outermost first), so a rule in `@media (forced-colors:active)` is told
 * apart from one that always holds.
 */
function rules(css) {
  const out = [];
  const walk = (s, at) => {
    let i = 0;
    while (i < s.length) {
      const open = s.indexOf("{", i);
      if (open < 0) break;
      const sel = s.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < s.length && depth) {
        if (s[j] === "{") depth++;
        else if (s[j] === "}") depth--;
        j++;
      }
      const body = s.slice(open + 1, j - 1);
      if (sel.startsWith("@")) walk(body, [...at, sel.replace(/\s+/g, " ")]);
      else out.push({ sel: sel.replace(/\s+/g, " "), body, at });
      i = j;
    }
  };
  walk(css, []);
  return out;
}
/** A rule that only holds under Windows' forced colors (high contrast), where a frame is wanted. */
const forced = (r) => r.at.some((a) => /forced-colors\s*:\s*active/.test(a));

/** Every stylesheet under src/. */
function sheets(dir = SRC, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) sheets(p, out);
    else if (n.endsWith(".css")) out.push(p);
  }
  return out;
}

/** A rule's declarations, `[property, value]`, lower-cased, `!important` dropped. */
const decls = (body) =>
  body
    .split(";")
    .map((d) => d.trim())
    .filter((d) => d.includes(":"))
    .map((d) => [d.slice(0, d.indexOf(":")).trim().toLowerCase(), d.slice(d.indexOf(":") + 1).replace(/!important/i, "").trim().toLowerCase()]);
/** A width that draws: any non-zero length, or a keyword (`thin`, `medium`, `thick`). */
const WIDTH = /(^|[\s(,])((?:\d*\.)?\d*[1-9]\d*(?:\.\d+)?(?:px|em|rem|pt)|0?\.\d*[1-9]\d*(?:px|em|rem|pt)|thin|medium|thick)(?=$|[\s),])/;
const STYLE = /\b(solid|dashed|dotted|double|groove|ridge|inset|outset)\b/;
/**
 * The box edges a rule draws, any order of the shorthand: a border of any side and any width or style (`border:solid
 * 1px`, `1px dashed`, `.5px`, `thin`), a `border-width` (a style elsewhere makes it draw), an outline, or a ring a shadow
 * draws (`0 0 0 1px`, inset or not). `[]` when it draws none.
 */
function boxEdges(body) {
  const found = [];
  for (const [p, v] of decls(body)) {
    if (/^border(-(top|right|bottom|left|inline|block)(-(start|end))?)?$/.test(p) && WIDTH.test(v) && STYLE.test(v) && !/\bnone\b|\bhidden\b/.test(v)) found.push(`${p}:${v}`);
    else if (/^border(-(top|right|bottom|left|inline|block)(-(start|end))?)?-width$/.test(p) && WIDTH.test(v)) found.push(`${p}:${v}`);
    else if (/^outline(-width)?$/.test(p) && WIDTH.test(v) && !/\bnone\b/.test(v)) found.push(`${p}:${v}`);
    else if (p === "box-shadow" && /(^|,)\s*(inset\s+)?0(px)?\s+0(px)?\s+0(px)?\s+((?:\d*\.)?\d*[1-9]\d*(?:\.\d+)?px|0?\.\d*[1-9]\d*px)/.test(v)) found.push(`${p}:${v}`);
  }
  return found;
}

test("the edge finder: every way of writing a box edge is caught, and nothing that draws none", () => {
  for (const b of ["border:1px solid red", "border:solid 1px red", "border: .5px dashed #000", "border:thin solid", "border-top:1px dotted x", "border-width:1px", "border-inline-start-width:2px", "outline:1px solid", "box-shadow:inset 0 0 0 1px red", "box-shadow:0 0 0 1px red", "box-shadow:0 1px 2px x,0 0 0 1px y"]) {
    assert.ok(boxEdges(b).length, `caught: ${b}`);
  }
  for (const b of ["border:0", "border:none", "border:0 solid red", "border-bottom:0", "outline:0", "box-shadow:0 1px 2px x, 0 8px 16px -8px x", "box-shadow:var(--_sheet-edge,0 0 0 transparent)", "border-radius:12px"]) {
    assert.deepEqual(boxEdges(b), [], `none: ${b}`);
  }
});

test("`.bd .upop` draws no box edge: border 0 (the browser's own [popover] border stays off), box-sizing kept", () => {
  const all = rules(read(join(DESIGN, "app.css"))).filter((r) => r.sel === ".bd .upop" && !forced(r));
  const edge = all.filter((r) => /(^|;)\s*border\s*:/.test(r.body));
  assert.equal(edge.length, 1, "one `.bd .upop` rule says its border");
  assert.match(edge[0].body, /(^|;)\s*border\s*:\s*0\s*(;|$)/, "`border:0`, said outright");
  assert.match(edge[0].body, /box-sizing\s*:\s*border-box/, "box-sizing kept");
  for (const r of all) assert.deepEqual(boxEdges(r.body), [], `${r.sel}{${r.body}} draws a box edge`);
});

test("no rule that paints a `.upop` draws a box edge or a ring, forced colors aside (the sheet's top edge is a token)", () => {
  const found = [];
  for (const p of sheets()) {
    for (const r of rules(read(p))) {
      if (!/\.upop\b/.test(r.sel) || forced(r)) continue;
      // A row's own rule inside a menu (`.upop .mi.sep::before`, a chevron's border) is not the popover's edge: only the
      // compound that ends at the `.upop` itself (the last compound of a selector in its list holds `.upop`).
      const own = r.sel.split(",").some((s) => /\.upop(?![-\w])[^\s>+~]*$/.test(s.trim()) && !/::(before|after)/.test(s));
      if (own && boxEdges(r.body).length) found.push(`${p.slice(SRC.length + 1)}: ${r.sel} ${boxEdges(r.body).join(" ")}`);
    }
  }
  assert.deepEqual(found, [], "a `.upop` with a box edge");
});

test("the kin's own rules draw no edge either: the mention picker, Start in, the board's menu and card, a Help tip", () => {
  const own = [
    ["mentions.css", ".mnp"],
    ["in-app.css", ".ntp.ntp-pop"],
    ["app.css", ".ab-menu"],
    ["app.css", ".ab-card"],
    ["settings2.css", ".us-tip.tipp"],
    ["first-under-settings.css", ".tipp"],
  ];
  for (const [file, sel] of own) {
    const rs = rules(read(join(DESIGN, file))).filter((r) => r.sel === sel && !forced(r));
    assert.ok(rs.length, `${sel} is painted in ${file}`);
    for (const r of rs) assert.deepEqual(boxEdges(r.body), [], `${sel} draws no edge`);
  }
  for (const sel of [".mnp", ".ntp.ntp-pop"]) {
    const file = sel === ".mnp" ? "mentions.css" : "in-app.css";
    assert.ok(rules(read(join(DESIGN, file))).some((r) => r.sel === sel && /box-shadow\s*:/.test(r.body)), `${sel} floats by its shadow`);
  }
});

test("one float tone: the pickers paint --control, their selected and cursor rows the ground", () => {
  const app = rules(read(join(DESIGN, "app.css"))).filter((r) => !forced(r));
  const pick = app.find((r) => r.sel === ".bd :is(.pkp,.mnp,.spk-p).upop:not(.pksh)");
  assert.ok(pick, "the pickers' float rule (a sheet keeps its panel)");
  assert.match(pick.body, /(^|;)\s*background\s*:\s*var\(--control\)/);
  assert.match(pick.body, /--step\s*:\s*var\(--panel\)/);
  const sel = app.find((r) => r.sel.includes(".bd .mnp.upop .mni[data-highlighted]"));
  assert.ok(sel, "the selected and cursor rows' rule");
  for (const s of [".bd .pkp.upop:not(.pksh) .pkl :is([data-selected],[aria-selected=true])", ".bd .mnp.upop .mni[data-highlighted]", ".bd .spk-p.upop .spk-o[data-highlighted]"]) {
    assert.ok(sel.sel.includes(s), `${s} is on the ground`);
  }
  assert.match(sel.body, /background\s*:\s*var\(--ground\)/);
});

test("Settings' search-pick floats a step off --control: its edge holds over the page's own buttons and fields, in both modes", () => {
  const app = rules(read(join(DESIGN, "app.css"))).filter((r) => !forced(r));
  const at = app.findIndex((r) => r.sel === ".bd .spk-p.upop:not(.pksh)");
  assert.ok(at > app.findIndex((r) => r.sel === ".bd :is(.pkp,.mnp,.spk-p).upop:not(.pksh)"), "after the pickers' shared rule, at its weight");
  const mix = app[at].body.match(/--surf\s*:\s*color-mix\(in srgb,\s*var\(--text\) (\d+)%,\s*var\(--control\)\)/);
  assert.ok(mix, "the text's tone mixed into --control, one rule for both modes");
  assert.match(app[at].body, /(^|;)\s*background\s*:\s*var\(--surf\)/);
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const lum = (c) => { const [R, G, B] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * R + 0.7152 * G + 0.0722 * B; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  // --control, --panel, --text, --text-2 (board9c.css; Light's --control, app.css).
  for (const [mode, control, panel, text, second] of [["Dark", "#2A2B27", "#1D1E1B", "#F4F4F1", "#9FA197"], ["Light", "#DEDED9", "#E7E7E2", "#121311", "#5A5C54"]]) {
    const k = Number(mix[1]) / 100, t = hex(text), on = hex(control).map((v, i) => Math.round(v * (1 - k) + t[i] * k));
    assert.ok(ratio(on, hex(control)) >= 1.08, `${mode}: ${ratio(on, hex(control)).toFixed(3)}:1 over a control`);
    assert.ok(ratio(on, hex(panel)) >= 1.08, `${mode}: over a panel`);
    assert.ok(ratio(on, hex(second)) >= 4.5, `${mode}: its second text ${ratio(on, hex(second)).toFixed(2)}:1`);
  }
});

test("the shots' probe reads a mixed colour as drawn: color(srgb) on rgb()'s scale, wherever it reads one", () => {
  const src = readFileSync(new URL("./upop-tone-step-shots.mjs", import.meta.url), "utf8");
  const reads = [...src.matchAll(/const rgb = (\(c\) => \{.*\});$/gm)].map((m) => new Function(`return ${m[1].replaceAll("\\\\", "\\")}`)());
  assert.equal(reads.length, 2);
  for (const rgb of reads) {
    const { R, G, B, A } = rgb("color(srgb 0.830588 0.830784 0.811765)");
    assert.deepEqual([R, G, B, A].map(Math.round), [212, 212, 207, 1]);
    assert.equal(rgb("color(srgb 0.5 0.5 0.5 / 0.4)").A, 0.4);
    assert.deepEqual(rgb("rgb(42, 43, 39)"), { R: 42, G: 43, B: 39, A: 1 });
    assert.equal(rgb("rgba(0, 0, 0, 0)").A, 0);
  }
});

test("Start in (and the Inbox's scope): one rule in both modes, on --control, its search on the ground, its tiles and highlighted row tones of the text", () => {
  const css = rules(read(join(DESIGN, "in-app.css")));
  assert.deepEqual(css.filter((r) => /data-mode/.test(r.sel) && /ntp/.test(r.sel)).map((r) => r.sel), [], "no mode of its own");
  const pop = css.find((r) => r.sel === ".ntp.ntp-pop");
  assert.match(pop.body, /(^|;)\s*background\s*:\s*var\(--control\)/);
  assert.match(pop.body, /--u-surf\s*:\s*var\(--control\)/);
  assert.match(pop.body, /--u-step\s*:\s*var\(--panel\)/);
  assert.ok(css.some((r) => r.sel === ".ntp.ntp-pop .ntp-s" && /background\s*:\s*var\(--ground\)/.test(r.body)), "its search on the ground");
  // Its marks' tile and its highlighted row are the text's own tone laid over whatever they stand on, in both modes.
  const tones = css.find((r) => r.sel.split(",").map((s) => s.trim()).includes(".ntp-pill") && /--ntp-tile/.test(r.body));
  assert.match(tones?.body ?? "", /--ntp-tile\s*:\s*color-mix\(in srgb,\s*var\(--u-text\) 12%,\s*transparent\)/);
  assert.match(tones?.body ?? "", /--ntp-on\s*:\s*color-mix\(in srgb,\s*var\(--u-text\) 8%,\s*transparent\)/);
  assert.ok(css.some((r) => r.sel === ".ntp-lead" && /background\s*:\s*var\(--ntp-tile\)/.test(r.body)), "every mark on the one tile");
  assert.ok(css.some((r) => r.sel === ".ntp-o.on" && /background\s*:\s*var\(--ntp-on\)/.test(r.body)), "the highlighted row");
});

test("the board's menu and card float on --control, and Settings' Help tips a step off it, in both modes", () => {
  const app = rules(read(join(DESIGN, "app.css"))).filter((r) => !forced(r));
  const ab = app.find((r) => r.sel === ".bd .upop:is(.ab-menu,.ab-card)");
  assert.ok(ab, "the board's float rule");
  assert.match(ab.body, /(^|;)\s*background\s*:\s*var\(--control\)/);
  assert.match(ab.body, /--ab-surface\s*:\s*var\(--panel\)/);
  assert.match(ab.body, /border-radius\s*:\s*var\(--u-r-panel\)/);
  assert.ok(app.some((r) => r.sel === ".bd .upop.ab-menu .ab-mi" && /border-radius\s*:\s*var\(--u-r-pill\)/.test(r.body)), "its rows are pills");
  const tip = rules(read(join(DESIGN, "settings2.css"))).find((r) => r.sel === ".us-tip.tipp");
  const mix = tip.body.match(/(?:^|;)\s*background\s*:\s*color-mix\(in srgb,\s*var\(--u-text\) (\d+)%,\s*var\(--control,\s*var\(--u-panel\)\)\)/);
  assert.ok(mix, "a Help tip: the text's tone mixed into the frame's --control");
  // --control, --panel, --text (board9c.css; Light's --control, app.css), as Settings' search-pick is held to above.
  for (const [mode, control, panel, text] of [["Dark", "#2A2B27", "#1D1E1B", "#F4F4F1"], ["Light", "#DEDED9", "#E7E7E2", "#121311"]]) {
    const k = Number(mix[1]) / 100, part = (h, i) => parseInt(h.slice(i, i + 2), 16);
    const on = "#" + [1, 3, 5].map((i) => Math.round(part(control, i) * (1 - k) + part(text, i) * k).toString(16).padStart(2, "0")).join("");
    assert.ok(ratio(on, control) >= 1.08, `${mode}: ${ratio(on, control).toFixed(3)}:1 over a control`);
    assert.ok(ratio(on, panel) >= 1.08, `${mode}: ${ratio(on, panel).toFixed(3)}:1 over a panel`);
    assert.ok(ratio(on, text) >= 4.5, `${mode}: its words ${ratio(on, text).toFixed(2)}:1`);
  }
});

test("forced colors: every floating surface keeps a CanvasText frame (shadows are dropped there); a sheet stays open at its foot", () => {
  const fc = rules(read(join(DESIGN, "app.css"))).filter(forced);
  const frame = fc.find((r) => r.sel.split(",").map((s) => s.trim()).includes(".bd .upop"));
  assert.ok(frame, "a forced-colors rule for `.bd .upop`");
  for (const s of [".mnp", ".ntp.ntp-pop"]) assert.ok(frame.sel.split(",").map((x) => x.trim()).includes(s), `${s} framed too`);
  assert.match(frame.body, /border\s*:\s*1px solid CanvasText/);
  assert.ok(fc.some((r) => r.sel === ".bd .upop.pksh" && /border-bottom\s*:\s*0/.test(r.body)), "a sheet's foot open");
});

test("the internal row rules stay (a separator inside a menu is not its box), 4px over a group's first row", () => {
  const app = rules(read(join(DESIGN, "app.css")));
  const sep = app.find((r) => r.sel === ".upop .mi.sep::before");
  assert.ok(sep && /height\s*:\s*1px/.test(sep.body), "`.upop .mi.sep::before`");
  assert.match(sep.body, /top\s*:\s*-4px/);
  assert.match(app.find((r) => r.sel === ".upop .mi.sep").body, /margin-top\s*:\s*7px;\s*padding-top\s*:\s*0/);
  const lineage = rules(read(join(SRC, "thread/thread-lineage.css")));
  assert.ok(lineage.some((r) => r.sel === ".upop .mi-lbl::before" && /height\s*:\s*1px/.test(r.body)), "`.upop .mi-lbl::before`");
});

test("a sheet keeps its shape: 20px top corners, no bottom edge, its --_sheet-edge and its grab", () => {
  const app = rules(read(join(DESIGN, "app.css")));
  const sheet = app.find((r) => r.sel === ".bd .pkp.upop.pksh,.bd .hp.upop.pksh");
  assert.ok(sheet, "the pickers' and Health's sheet rule");
  assert.match(sheet.body, /border-radius\s*:\s*var\(--_sheet-r,20px\) var\(--_sheet-r,20px\) 0 0/);
  assert.match(sheet.body, /box-shadow\s*:\s*var\(--_sheet-edge/);
  assert.ok(app.some((r) => r.sel === ".bd :is(.pkp,.hp).upop.pksh::before" && /width\s*:\s*36px/.test(r.body)), "the grab");
});

/** WCAG's relative luminance of a `#rrggbb`, and the ratio of two. */
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

test("Light: with no edge, a menu stands off the paper by a tone step (the frame's --control is not the ground)", () => {
  const app = read(join(DESIGN, "app.css"));
  const step = app.match(/\.bd \.scr\.pd\[data-mode=paper\]\{--control:(#[0-9A-Fa-f]{6})\}/);
  assert.ok(step, "Light's raised --control in the app's frame");
  const uni = read(join(DESIGN, "unified.css"));
  const paper = uni.match(/--u-paper:\s*(#[0-9a-f]{6})/i)[1];
  assert.ok(ratio(step[1], paper) >= 1.2, `--control ${step[1]} on the ground ${paper}: ${ratio(step[1], paper).toFixed(2)}:1`);
  // The shadows a menu floats by are the kit's tokens, drawn from the mode's shade (their exact shape is the kit's).
  for (const t of ["--u-shadow-pop", "--u-shadow-float"]) assert.match(uni, new RegExp(`${t}:\\s*[^;]*var\\(--u-shade\\)`), `${t} is said`);
});

// ── The follow-up (itm_01MAFMEE2ZN5R105VJAHY0E3P0; waves/active #50780, #51473, #52813, #52822): the kit's own menus,
// the context menu, the search window, the board card's button, Light's menu rows, Start in's phone sheet and the @ list.

test("one float tone in Light too: the kit's menu and model picker paint --u-float (#DEDED9), the boards' --control", () => {
  const uni = read(join(DESIGN, "unified.css"));
  const app = read(join(DESIGN, "app.css"));
  const paper3 = uni.match(/--u-paper-3:\s*(#[0-9a-f]{6})/i)?.[1];
  const control = app.match(/\.bd \.scr\.pd\[data-mode=paper\]\{--control:(#[0-9A-Fa-f]{6})\}/)?.[1];
  assert.ok(paper3 && control, "Light's float and the frame's --control are said");
  assert.equal(paper3.toLowerCase(), control.toLowerCase(), "the kit's Light float is the boards' Light --control");
  const rs = rules(uni);
  const block = (sel) => rs.find((r) => r.sel === sel && !forced(r))?.body ?? "";
  assert.match(block(":root"), /--u-float:\s*var\(--u-ink-3\);\s*--u-float-step:\s*var\(--u-ink-2\)/, "Dark: ink-3, its cursor the panel");
  assert.match(block('html[data-mode="paper"], .pd[data-mode="paper"]'), /--u-float:\s*var\(--u-paper-3\);\s*--u-float-step:\s*var\(--u-paper\)/, "Light: #DEDED9, its cursor the paper");
  assert.match(block('html[data-mode="paper"] .pd[data-mode="ink"]'), /--u-float:\s*var\(--u-ink-3\);\s*--u-float-step:\s*var\(--u-ink-2\)/, "a Dark frame under a Light root: Dark's");
  const menu = rs.find((r) => r.sel === ".u-menu" && /position\s*:\s*fixed/.test(r.body));
  assert.match(menu.body, /background:\s*var\(--u-float\)/);
  const ctx = block('.u-menu.u-on-float:not(.u-menu-sheet, [data-presentation="sheet"]), .u-mp.u-on-float:not(.u-mp-sheet, [data-presentation="sheet"])');
  for (const d of [/--u-surf:\s*var\(--u-float\)/, /--u-step:\s*var\(--u-float-step\)/, /--u-hover:\s*var\(--u-float-step\)/]) assert.match(ctx, d);
  // The sheet stands on the panel: its cursor a step off the panel, never the panel itself.
  const sheet = block('.u-menu[data-presentation="sheet"], .u-menu.u-menu-sheet');
  assert.match(sheet, /--u-step:\s*var\(--u-control\)/);
  // No hairline outside forced colours; inside, an outline (no size of its own).
  const surface = (r) => !/:is\(/.test(r.sel) && r.sel.split(",").some((x) => /^(html\[[^\]]+\] )?\.(u-menu|u-mp)(?![-\w])[^\s>+~]*$/.test(x.trim()) && !/::(before|after)/.test(x));
  const surfaces = rs.filter((r) => surface(r) && !forced(r));
  assert.ok(surfaces.length >= 3, "the menu's and the picker's own rules are read");
  for (const r of surfaces) assert.deepEqual(boxEdges(r.body), [], `${r.sel} draws no edge`);
  assert.ok(rs.some((r) => forced(r) && /\.u-menu:not/.test(r.sel) && /outline:\s*1px solid CanvasText !important/.test(r.body)), "forced colours keep a frame, the picker's while it holds the focus too");
  const tone = (a, b) => ratio(a, b);
  assert.ok(tone(paper3, "#f4f4f1") >= 1.2 && tone("#f4f4f1", paper3) >= 1.2, "the Light float stands 1.2:1 off the paper, and its cursor off it");
});

test("the context menu, its preview card and the search window draw no hairline, forced colours aside", () => {
  for (const [file, sels] of [["context-menu.css", [".cxm", ".cxm-pv"]], ["app.css", [".app>.srw .pal"]]]) {
    const rs = rules(read(join(DESIGN, file)));
    for (const sel of sels) {
      const own = rs.filter((r) => r.sel.split(",").map((s) => s.trim().replace(/^html\[data-mode="paper"\] /, "")).includes(sel));
      assert.ok(own.length, `${sel} is painted in ${file}`);
      for (const r of own.filter((r) => !forced(r))) assert.deepEqual(boxEdges(r.body), [], `${r.sel} draws no edge`);
      assert.ok(own.some((r) => forced(r) && /border:\s*1px solid CanvasText/.test(r.body)), `${sel}: a frame in forced colours`);
    }
  }
  const cxm = rules(read(join(DESIGN, "context-menu.css"))).find((r) => r.sel === ".cxm");
  assert.match(cxm.body, /background:var\(--u-float\)/);
  assert.match(cxm.body, /--u-step:var\(--u-float-step\)/);
  assert.doesNotMatch(readFileSync(join(DESIGN, "context-menu.css"), "utf8"), /the \.upop hairline/, "no comment names a hairline that is gone");
});

test("Light's menu rows step to the paper; the board card's second button steps at rest and again under the pointer", () => {
  const app = rules(read(join(DESIGN, "app.css"))).filter((r) => !forced(r));
  assert.ok(app.some((r) => r.sel === ".bd .scr.pd[data-mode=paper] .pop.upop:not(.pksh)" && /--step:var\(--ground\)/.test(r.body)), "Light: --step on the ground");
  assert.ok(app.some((r) => r.sel === ".bd .scr.pd[data-mode=paper] .upop.ab-menu" && /--ab-raised:var\(--ground\)/.test(r.body)), "the board's menu with them");
  assert.ok(app.some((r) => /\.upop\.ab-menu:has\(\.ab-mi:hover\) \.ab-mi:focus-visible:not\(:hover\)$/.test(r.sel) && /background:var\(--panel\)/.test(r.body)), "a focused row quieter than the hovered one");
  assert.ok(!app.some((r) => /^\.bd \.pop\.upop:not\(\.pksh\)$/.test(r.sel)), "Dark keeps the panel");
  const card = (sel) => app.find((r) => r.sel === sel)?.body ?? "";
  assert.match(card(".bd .upop.ab-card"), /--ab-raised:var\(--ground\)/);
  assert.match(card(".bd .upop.ab-card .ab-btn.sec"), /background:var\(--ab-surface\)/, "at rest: the panel");
  assert.match(card(".bd .upop.ab-card .ab-btn.sec:hover"), /background:var\(--ab-raised\)/, "hovered: the ground");
});

test("the phone sheets: Open on's tiles on the ground, on the selected row the panel; Start in and the Inbox's scope keep the one tile and row tone everywhere", () => {
  const css = rules(read(join(DESIGN, "in-app.css")));
  const has = (sel, re) => assert.match(css.find((r) => r.sel === sel)?.body ?? "", re, sel);
  has(".u-menu.oo-menu.u-menu-sheet .oo-lead .pic.ltr", /background:\s*var\(--u-ground\)/);
  has(".u-menu.oo-menu.u-menu-sheet .u-menu-i[data-highlighted] .oo-lead .pic.ltr", /background:\s*var\(--u-panel\)/);
  // The letter itself paints nothing, over the boards' own `.pd .pic.ltr`: the tile under it (`.ntp-lead`) does.
  has(".ntp-lead.ntp-lead > .ntp-pic.ltr", /background:\s*none/);
  // A tone of the text reads on the popover and on the sheet alike: no rule paints a tile or a lit row for one of them.
  for (const r of css) if (/\.(ntp|isp)-(sheet|pop)/.test(r.sel) && /\.ntp-(pic|lead)|\.ntp-o\.on/.test(r.sel)) assert.doesNotMatch(r.body, /background/, r.sel);
});

test("a menu's group headings start where its rows' words do: Open on, the kit's menu, Start in and its phone sheet", () => {
  /** The start inset a rule's padding gives (its longhand, else the shorthand's inline part), of the last rule that says one. */
  const inset = (file, sel) => {
    let got = null;
    for (const r of rules(read(join(DESIGN, file)))) {
      if (r.at.length || !r.sel.split(",").some((s) => s.trim() === sel)) continue;
      const short = /(?:^|[;\s])padding:\s*([^;]+)/.exec(r.body)?.[1].trim().split(/\s+/);
      if (short) got = short[3] ?? short[1] ?? short[0];
      const long = /padding-inline(?:-start)?:\s*(\S+?)(?:;|\s|$)/.exec(r.body)?.[1];
      if (long) got = long;
    }
    return got;
  };
  assert.equal(inset("unified.css", ".u-menu-i"), "10px");
  for (const [file, sel] of [["unified.css", ".u-menu .u-menu-t"], ["unified.css", ".u-menu .u-menu-g"], ["in-app.css", ".u-menu .oo-lbl"], ["in-app.css", ".u-menu .oo-title"]]) assert.equal(inset(file, sel), "10px", sel);
  assert.match(rules(read(join(DESIGN, "unified.css"))).find((r) => r.sel === ".u-menu-r").body, /margin:\s*4px 10px/);
  for (const sel of [".ntp-o", ".ntp .ntp-lbl", ".ntp .ntp-none"]) assert.equal(inset("in-app.css", sel), "8px", sel);
  for (const sel of [".ntp-sheet .ntp .ntp-o", ".ntp-sheet .ntp .ntp-lbl", ".ntp-sheet .ntp .ntp-none"]) assert.equal(inset("in-app.css", sel), "10px", sel);
  // The kit's phone rows keep their own 16, headings and rules with them.
  for (const sel of [".u-menu-rows .u-menu-i", ".u-menu-rows .u-menu-g"]) assert.equal(inset("unified.css", sel), "16px", sel);
});

test("the pickers' search keeps its words and its key caps off its round ends: 12 and 8px with a mouse, 16 at both under a finger", () => {
  /** Each `padding-inline` said for exactly `.ntp-s`, in the sheet's order, with the at-rules it holds in. */
  const said = rules(read(join(DESIGN, "in-app.css"))).flatMap((r, i) => (r.sel.split(",").some((s) => s.trim() === ".ntp-s") ? [...r.body.matchAll(/(?:^|[;\s])padding-inline:\s*([^;]+);/g)].map((m) => ({ i, at: r.at, v: m[1].trim() })) : []));
  assert.deepEqual(said.map(({ at, v }) => [at.join(" "), v]), [["", "12px 8px"], ["@media (pointer: coarse)", "16px"]], "the finger's after the mouse's, so it holds");
  // Nothing else insets the field: not the popover's rule for it, not the sheet's.
  for (const r of rules(read(join(DESIGN, "in-app.css")))) if (r.sel.split(",").some((s) => /\S\.ntp-s$|\s\.ntp-s$/.test(s.trim()))) assert.doesNotMatch(r.body, /padding/, r.sel);
});

test("rows are pills: Start in, the @ list, the kit's menu the model picker and the context menu, as Where it runs and the board menus", () => {
  const pill = /border-radius:\s*var\(--u-r-pill(,999px)?\)/;
  const find = (file, sel) => rules(read(join(DESIGN, file))).filter((r) => r.sel === sel && /border-radius/.test(r.body));
  for (const [file, sel] of [["in-app.css", ".ntp-o"], ["in-app.css", ".ntp-s"], ["mentions.css", ".mni"], ["unified.css", ".u-menu-i"], ["../kit/model-picker.css", ".u-mp-row"], ["context-menu.css", ".cxm-i"]]) {
    const rs = find(file, sel).filter((r) => !/phone/.test(r.sel));
    assert.ok(rs.length, `${sel} has a corner`);
    for (const r of rs) assert.match(r.body, pill, `${sel} is a pill`);
  }
  // The phone sheet's 48px rows, Start in's and the Inbox's scope's: the window's 16px.
  assert.match(find("in-app.css", ".ntp-sheet .ntp .ntp-o")[0]?.body ?? "", /border-radius:\s*var\(--u-r-window\)/);
});

test("the @ list: its marks centred on their rows, its list scrolling inside the rounded box", () => {
  const css = rules(read(join(DESIGN, "mentions.css")));
  assert.ok(css.some((r) => r.sel === ".bd .mnp .mni>.mnm>.ab-av" && /place-items:center/.test(r.body)), "a role's capsule centred, not on the stage's floor");
  const box = css.find((r) => r.sel === ".mnp");
  assert.match(box.body, /overflow:hidden/);
  assert.doesNotMatch(box.body, /overflow-y:auto/, "the box clips; it does not scroll");
  assert.ok(css.some((r) => r.sel === ".mnp>.mnli" && /max-height:var\(--mnp-h\);padding:4px;/.test(r.body) && /overflow-y:auto/.test(r.body)), "the list scrolls, to the box's own room and its very edge");
});

test("Settings' picker stops over a phone's Dock, or opens above its field; every other popover keeps the shared room", () => {
  const css = rules(read(join(DESIGN, "r5a-settings.css")));
  const own = css.find((r) => r.sel === '.bd .spk-p.upop[data-side="bottom"]');
  assert.ok(own, "its rule below its field");
  // The root's Dock, which the page around the list does not zero (popover-viewport-clamp.test.mjs computes it there).
  assert.match(own.body, /--u-pop-edge:max\(0px,max\(var\(--u-safe-b,0px\),var\(--u-dock-room,0px\)\) - 8px\)/);
  assert.match(read(join(DESIGN, "unified.css")), /^:root \{[^}]*--u-dock-room: var\(--u-dock\);/m, "resolved on the root");
  const over = css.find((r) => r.sel === '.bd .spk-p.upop[data-side="top"]');
  assert.match(over.body, /translate:0 calc\(-1\*var\(--spk-lift,0px\)\)/, "above, clear of the field's name; below, no lift");
  assert.match(over.body, /--u-pop-edge:calc\(max\(0px,var\(--u-safe-t,0px\) - 8px\) \+ var\(--spk-lift,0px\)\)/, "taken off its room");
  const form = readFileSync(join(SRC, "settings/Form.tsx"), "utf8");
  assert.match(form, /onOpenChange=\{\(open: boolean\) => open && setAt\(placeOf\(wrap\(\), document\.getElementById\(props\.id\), props\.options\.length\)\)\}/, "its side is chosen as it opens");
  assert.match(form, /<ComboboxContent class="spk-p upop" style=\{\{ "--spk-lift": `\$\{at\(\)\.lift\}px` \}\} side=\{at\(\)\.side\} align="start" sideOffset=\{8\}/, "one offset on either side: ui-sdk keeps it when it flips");
  assert.doesNotMatch(read(join(DESIGN, "app.css")), /--u-pop-edge:[^}]*--u-dock/, "the shared room does not read the Dock");
});
