// Sidebar Pages, kit 3 (wiki `architecture/sidebar-pages/kit-3-workbench`): the workbench's tokens and stylesheet, and the
// box a menu's anchor is sent as. The inks and tints are pinned for every built-in theme, and held to what they are for: each
// reads where it stands, amber is never orange, and nothing here moves a View made for kit 1 or 2. Its helpers are run in a
// real browser by sidebar-pages-kit3-browser.test.mjs, and the stock Views drawn with and without its rules by
// sidebar-pages-kit3-still.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load, loadMany } from "./ts.mjs";
import { Doc, El, Target } from "./sidebar-pages-dom.mjs";
import { FakeChannel, FakePort } from "./sidebar-pages-port.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(resolve(HERE, "../src/sidebar-pages/kit.css"), "utf8");
const [{ colorsFor, semanticFor, PALETTES: KIT, tokensCss, tokensFor }, { PALETTES }, C] = await loadMany(["sidebar-pages/tokens", "appearance/palettes", "appearance/color"]);
const { KIT3_CLASSES, KIT3_HELPERS, KIT3_TOKENS, KIT_API } = await load("sidebar-pages/lint");
const { frameScript } = await load("sidebar-pages/frame");

const INKS = ["ok", "warn", "info", "merged", "added", "deleted"];
const COLUMNS = ["ok", "warn", "info", "merged", "deleted", "text-3", "tint-ok", "tint-warn", "tint-fault", "tint-info", "tint-merged", "tint-deleted"];
/** The spec's table (`tokens` §3), a theme and mode a line, in the order of `COLUMNS`. */
const TABLE = {
  "pill dark": "3DB06C D3C97C 7FAEDB B695EE F86683 86877F 1E3626 343116 452929 1E3244 352D44 44292C",
  "pill light": "196A39 685E04 2B5986 624193 AE2646 666861 C6DBCB D9D7BF EBCFCC C6D8EA D9D2E9 ECCFD1",
  "catppuccin dark": "A6E3A1 F9E2AF 89B4FA CBA6F7 F38BA8 8B90A9 2C3F2A 443920 4F333A 2D3B50 40364D 4F333A",
  "catppuccin light": "196B00 815200 034FDE 7B25DF BB002F 63657B C9DAC6 E3D3BF EBCFCE CAD6EB D7D2E9 EBCFCE",
  "tokyo-night dark": "9ECE6A D9B366 7AA2F7 BB9AF7 F7768E 868BA6 2E3A23 41351D 4B2F33 2C374D 3B334A 4B2F33",
  "tokyo-night light": "3F5B1E 6C4D1F 004FAB 7222C3 A7003D 545A7D BECAB4 D3C4B0 DCC0BE B9C7DB CAC3D9 DBBFC1",
  "gruvbox dark": "B8BB26 F9BE2E 95B8AB C19FF9 FF917F A89C8A 43452A 4E4229 593C37 2A4A3F 483F58 593C37",
  "gruvbox light": "625E00 815200 056577 674698 9D0006 6F6356 D6D6BE E3D2BF EACECA BDD9E1 D9D1E8 EACECA",
  "nord dark": "B2CD9B EBCB8B A8C8EA D1B9FF FFAFB4 A9B0BE 49563E 5D5037 684A4B 405468 564E67 684A4B",
  "nord light": "4A6234 745713 3B5D86 6B4B9D 973E48 5C6578 CBD7C2 DED2BC E9CCCD C5D4E8 D7D0E7 E9CCCD",
  "rose-pine dark": "85C78E EDC674 9CCFD8 C4A7E7 F5789A 8E8AA5 263C29 42361D 4C3036 183C41 3D334A 4C3036",
  "rose-pine light": "2C6B38 865500 286772 6B5682 94465D 6A6680 CBDECC E8D7C4 EED2D8 C1DEE4 DFD5EC EED2D8",
  "dracula dark": "50FA7B EFC263 8BE9FD C8A4FF FF9A92 97A1C3 374D3A 52462D 5D403D 2B4D55 4C435C 5D403D",
  "dracula light": "137008 865600 006792 644AC9 B92617 706A53 CFE0CC E9D9C5 F1D5D0 C7DEED DAD9F1 F1D5D0",
  "solarized dark": "A2B738 D3A738 55B3FD BF9BFC FF8C7F 8A9E9F 3E442A 4B4027 573A36 2E4356 463D55 573A36",
  "solarized light": "576400 775900 00629D 6D4DA0 BF0112 586B71 D4DAC3 E0D6C0 EDD1CD C6DAEB DBD4EB EDD1CD",
  "github dark": "3FB950 CE9C1F 4796FB AB7DF8 FF5E55 7E848D 1F3320 382D14 422723 202F43 322A41 422723",
  "github light": "02732C 875A00 005FCA 7743D2 C61226 656E78 D1E5D3 EDDECA F6DAD7 D3E1F5 E2DDF5 F6DAD7",
  "one dark": "98C379 E4C17B 6DBBFC E697FE FF989D 99A1AF 3D4B34 51452C 5D3F40 33495C 524157 5D3F40",
  "one light": "176E1C 805600 2156CD 793FC1 B52821 666973 CCDECB E5D7C2 EFD3CF CEDAEF DDD6EC EFD3CF",
  "true-black dark": "3DB06C D3C97C 7FAEDB B695EE EF5D7B 7E7F77 162E1E 2D290F 3C2121 172A3C 2D253B 3C2125",
  "true-black light": "1A6B3A 6E6410 2B5986 624193 B42D4B 6C6E67 D0E5D5 E3E0C8 F5D9D6 CFE1F4 E3DCF3 F5D8DA",
  "high-contrast dark": "6BE39A EBE18C A3CEFA D3BCFF FFA4B3 D0D0D0 1C3424 333015 43282B 1E3144 332B42 43282C",
  "high-contrast light": "0B4A22 4C4400 173F68 492776 7D1330 363636 CADFCE DEDBC3 F0D4D2 CBDCEF DDD6ED F0D3D6",
};

/** Every built-in theme in both modes, with the tokens a kit 3 View of it resolves. */
const MODES = PALETTES.flatMap((p) => ["dark", "light"].map((mode) => {
  const t = colorsFor(mode, p);
  const own = p.id === "pill" ? KIT[mode] : null;
  const s = own ? { ground: own["--u-ground"], panel: own["--u-panel"], step: own["--u-step"], text: own["--u-text"], text2: own["--u-text-2"], fault: own["--u-fault"] } : { ground: p[mode].ground, panel: p[mode].panel, step: p[mode].float, text: p[mode].text, text2: p[mode].text_muted, fault: p[mode].fault };
  return { name: `${p.id} ${mode}`, p, mode, s, said: semanticFor(p, mode, s), t: { ...t, "--u-ok": t["--u-added"] } };
}));

test("tokens: all 24 theme modes are the spec's table, and what is pushed is what the formula says", () => {
  assert.equal(MODES.length, 24);
  assert.deepEqual(MODES.map((m) => m.name).sort(), Object.keys(TABLE).sort());
  for (const { name, t, said } of MODES) {
    assert.equal(COLUMNS.map((c) => said[`--u-${c}`].slice(1)).join(" "), TABLE[name], name);
    for (const k of KIT3_TOKENS) assert.equal(t[k], said[k], `${name} ${k}: Pill Default's two literal tables too`);
    assert.equal(said["--u-ok"], said["--u-added"], `${name}: kit.css takes kit 3's --u-ok from --u-added`);
    assert.equal(said["--u-tint-ok"], said["--u-tint-added"], name);
  }
});

test("tokens: a View of kit 1 or 2 keeps its --u-ok; kit 3's is said by one rule over the push", () => {
  assert.deepEqual([colorsFor("dark")["--u-ok"], colorsFor("light")["--u-ok"]], ["#2E9E5B", "#1A6B3A"]);
  for (const { p, mode, name } of MODES) if (p.id !== "pill") assert.equal(colorsFor(mode, p)["--u-ok"], p[mode].added, name);
  assert.match(CSS, /\nhtml\[data-kit="3"\] \{ --u-ok: var\(--u-added\) !important; \}\n/);
});

/** `color-mix(in srgb, <a> <n>%, <b>)` as a browser works it out: never rounded to whole levels, which hides a near miss. */
const blend = (a, b, n) => C.rgbOf(a).map((v, i) => (v * n + C.rgbOf(b)[i] * (100 - n)) / 100);
const lum = (c) => {
  const [r, g, b] = (typeof c === "string" ? C.rgbOf(c) : c).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
/** How much of its own ink each keeps on a row in focus, as the sheet says it: one share for all six. */
const LIT = Number(/--_ok-lit: color-mix\(in srgb, var\(--u-ok\) (\d+)%, var\(--u-text\)\)/.exec(CSS)[1]);

test("contrast: every ink reads on the ground, a panel, a step and its own tint; the third ink on the first two; words on any tint", () => {
  const least = {};
  for (const k of INKS) assert.ok(CSS.includes(`--_${k}-lit: color-mix(in srgb, var(--u-${k}) ${LIT}%, var(--u-text));`), k);
  const hold = (what, ratio, need, name) => {
    if (!(ratio >= (least[what]?.ratio ?? Infinity))) least[what] = { ratio, name };
    assert.ok(ratio >= need, `${name}: ${what} ${ratio.toFixed(2)}, under ${need}`);
  };
  for (const { name, p, mode, s, t } of MODES) {
    const high = p.id === "high-contrast";
    const need = high ? 7 : 4.5;
    const lit = blend(s.text, s.step, mode === "dark" ? 6 : 4);
    for (const k of INKS) {
      const ink = t[`--u-${k}`];
      for (const [on, bg] of [["ground", s.ground], ["panel", s.panel], ["step", s.step], ["its tint", t[`--u-tint-${k}`]]]) hold(high ? "an ink, High Contrast" : "an ink", C.contrast(ink, bg), need, `${name} ${k} on ${on}`);
      hold("an ink on a row in focus", ratio(blend(ink, s.text, LIT), lit), 4.5, `${name} ${k}`);
    }
    hold("the fault's word on its tint", ratio(blend(s.fault, s.text, 76), t["--u-tint-fault"]), 4.5, name);
    // On a step (a row chosen, a file's heading in focus or under the pointer) the third ink is the second.
    hold("the second ink on a step", C.contrast(s.text2, s.step), 4.5, name);
    // What a patch holds unseen is named in it, on a step of its own whatever line it is in.
    if (high) hold("an unseen character's name, High Contrast", C.contrast(s.text2, s.step), 7, name);
    // On a file's heading pointed at or in focus, which is that step, it stands on the panel's: apart from it in each theme.
    hold("an unseen character's name on a heading in focus", C.contrast(s.text2, s.panel), need, name);
    assert.notEqual(s.panel, s.step, name);
    for (const bg of [s.ground, s.panel]) hold("the third ink", C.contrast(t["--u-text-3"], bg), 4.5, name);
    for (const k of ["ok", "warn", "fault", "info", "merged", "added", "deleted"]) hold("the second ink on a tint", C.contrast(s.text2, t[`--u-tint-${k}`]), 4.5, `${name} ${k}`);
    for (const k of ["added", "deleted"]) hold("the text on a changed word", ratio(s.text, blend(t[`--u-${k}`], t[`--u-tint-${k}`], 18)), 4.5, `${name} ${k}`);
  }
  for (const [what, { ratio, name }] of Object.entries(least)) console.log(`  least, ${what}: ${ratio.toFixed(2)} (${name})`);
  for (const on of ['.u-file-h:is(:hover, :focus-visible)', '.u-wrow[aria-selected="true"]:hover']) assert.ok(CSS.includes(`${on} { --u-text-3: var(--u-text-2);`), on);
});

test("amber is amber: warn's hue is 70 to 112 in every theme, and nothing in Pill Default's tables is orange", () => {
  for (const { name, t } of MODES) {
    const h = C.oklch(t["--u-warn"])[2];
    assert.ok(h >= 70 && h <= 112, `${name}: ${h.toFixed(1)}`);
  }
});

test("a member's own palette: its inks read too, and the same palette is worked out once", () => {
  const base = PALETTES.find((p) => p.id === "nord");
  // A blue as its yellow, a grey as its blue, no purple at all: each meaning still has its hue.
  const own = { ...base, id: "custom:x", dark: { ...base.dark, renamed: "#6688CC", modified: "#7F8590", key: "#88C0D0", string: "#A3BE8C", number: "#A3BE8C", name: "#88C0D0", ansi: null, tint_added: null, tint_deleted: null } };
  const t = colorsFor("dark", own);
  assert.deepEqual(KIT3_TOKENS.filter((k) => !/^#[0-9A-F]{6}$/.test(t[k])), []);
  for (const k of ["warn", "info", "merged", "added", "deleted"]) for (const bg of [own.dark.ground, own.dark.panel, own.dark.float, t[`--u-tint-${k}`]]) assert.ok(C.contrast(t[`--u-${k}`], bg) >= 4.5, k);
  const [warn, merged] = [C.oklch(t["--u-warn"])[2], C.oklch(t["--u-merged"])[2]];
  assert.ok(warn >= 70 && warn <= 112 && merged >= 280 && merged <= 330, `${warn} ${merged}`);
  let reads = 0;
  const watched = { ...own, dark: new Proxy(own.dark, { get: (o, k) => (k === "renamed" && reads++, o[k]) }) };
  colorsFor("dark", watched);
  const once = reads;
  for (let i = 0; i < 3; i++) colorsFor("dark", watched);
  assert.ok(once > 0 && reads === once, "worked out once");
});

test("the first paint: the tokens outweigh the kit's own Light and phone fallbacks", () => {
  // Equal weight, and later: `assemble` puts them after the kit (sidebar-pages-sandbox.test.mjs).
  assert.match(tokensCss(tokensFor({ mode: "light", frame: "phone", pointer: "coarse", safeB: 0, kb: 0 })), /^html:root\{--u-ground:#F4F4F1;/);
  assert.match(CSS, /\nhtml\[data-mode="light"\] \{/);
  assert.match(CSS, /\nhtml\[data-frame="phone"\] \{/);
  assert.ok(!/html\[data-(?:mode|frame|pointer)[^{,]*\]:root|html:root/.test(CSS), "no fallback weighs more");
});

// The sheet's kit 3 part, its comments out.
const AT = CSS.indexOf("/* ── Kit 3: the workbench.");
const bare = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const [BEFORE, KIT3] = [bare(CSS.slice(0, AT)), bare(CSS.slice(AT))];
const rulesOf = (css) => [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim().replace(/\s+/g, " "), m[2].trim()]);
/** A selector list's own commas, never those in brackets. */
const each = (sel) => sel.split(/,(?![^(]*\))/).map((s) => s.trim());
const classes = (css) => new Set([...css.matchAll(/\.(u-[\w-]+)/g)].map((m) => m[1]));

test("isolation: each rule of kit 3 is on a class it adds or under html[data-kit=\"3\"], or only sets a value of the kit's own", () => {
  assert.ok(AT > 0);
  const rules = rulesOf(KIT3);
  assert.ok(rules.length > 150, String(rules.length));
  for (const [sel, body] of rules) {
    if (/^(?:from|to|\d+%)$/.test(sel)) continue;
    const decls = body.split(";").map((d) => d.trim()).filter(Boolean);
    const quiet = decls.every((d) => /^--_/.test(d) || KIT3_TOKENS.some((t) => d.startsWith(`${t}:`)));
    for (const s of each(sel)) {
      const own = s.includes('html[data-kit="3"]') || [...classes(s)].some((c) => KIT3_CLASSES.has(c)) || /\.u-(?:timeline\[data-compact\])/.test(s);
      assert.ok(own || quiet, `${s} { ${body.slice(0, 80)} }: would draw on an older View`);
    }
  }
  // One thing alone asks what a page holds: a phone's open detail, whose page is the frame's height, as a filling split's is before kit 3.
  const asks = rules.flatMap(([sel]) => each(sel)).filter((s) => s.includes(":has("));
  assert.ok(asks.length === 3 && asks.every((s) => s.startsWith('html[data-frame="phone"]') && s.includes('.u-split[data-show="detail"]')), `no new :has(): ${asks}`);
  for (const c of KIT3_CLASSES) assert.ok(!classes(BEFORE).has(c), `.${c} was the kit's before`);
});

test("every class both linters call kit 3's is drawn, and the sheet adds none they do not know", () => {
  const added = [...classes(KIT3)].filter((c) => !classes(BEFORE).has(c)).sort();
  assert.deepEqual(added.filter((c) => !KIT3_CLASSES.has(c)), []);
  assert.deepEqual([...KIT3_CLASSES].filter((c) => !added.includes(c)), []);
});

test("kit 3's fallbacks are Pill Default's: a frame before its first push is drawn as after it", () => {
  const said = (sel) => Object.assign({}, ...rulesOf(KIT3).filter(([s]) => s === sel).map(([, b]) => Object.fromEntries(b.split(";").map((d) => d.trim().split(/:\s*/)).filter(([k]) => KIT3_TOKENS.includes(k)))));
  for (const [sel, mode] of [[":root", "dark"], ['html[data-mode="light"]', "light"]]) assert.deepEqual(said(sel), Object.fromEntries(KIT3_TOKENS.map((k) => [k, KIT[mode][k]])), mode);
});

test("a character a patch holds unseen is named quietly: on its own step, in the second ink, its ends its own; in kit 3 alone", () => {
  const rules = rulesOf(CSS.replace(/\/\*[\s\S]*?\*\//g, "")).filter(([s]) => s.includes("[data-unseen]"));
  assert.equal(rules.length, 3, "at rest, on a heading in focus, and where the system's colours are forced");
  for (const at of [0, 2]) assert.equal(rules[at][0], 'html[data-kit="3"] :is(.u-ln, .u-hunk, .u-file-p) [data-unseen]');
  // The heading's own tone there is the one the name has at rest.
  assert.deepEqual(rules[1], ['html[data-kit="3"] .u-file-h:is(:hover, :focus-visible) [data-unseen]', "background: var(--u-panel);"]);
  assert.match(CSS, /\n\.u-file-h:is\(:hover, :focus-visible\) \{[^}]*background: var\(--u-step\);/);
  for (const said of ["direction: ltr", "unicode-bidi: isolate", "background: var(--u-step)", "color: var(--u-text-2)"]) assert.ok(rules[0][1].includes(said), said);
});

test("motion and High Contrast: what turns stands still when asked; what a tone said, an edge says", () => {
  assert.match(KIT3, /@media \(prefers-reduced-motion: reduce\) \{ html\[data-kit="3"\] pill-icon\[data-spin\] > svg \{ animation: none; \} \}/);
  const forced = KIT3.match(/@media \(forced-colors: active\) \{[\s\S]*?\n\}/)[0];
  for (const c of ["u-group-t", "u-agent", "u-file"]) assert.match(forced, new RegExp(`\\.${c}\\b[^{]*\\{ border: 1px solid CanvasText; \\}`), c);
  assert.match(forced, /html\[data-kit="3"\] :is\([^)]*\) \[data-unseen\] \{[^}]*border: 1px solid CanvasText;/);
  assert.match(forced, /\.u-wrow\[aria-selected="true"\] \{[^}]*2px solid Highlight/);
});

test("hairlines: kit 3's are the theme's own rule, so High Contrast's are seen; the default themes' stay as quiet as they were", () => {
  const said = rulesOf(KIT3).find(([, b]) => /^--_hair:/.test(b));
  assert.equal(said[0], 'html[data-kit="3"]');
  const share = Number(/var\(--u-rule\) (\d+)%, transparent/.exec(said[1])[1]) / 100;
  const drawn = (name) => { const { t } = MODES.find((m) => m.name === name); return C.contrast(C.mix(t["--u-ground"], t["--u-rule"], share), t["--u-ground"]); };
  assert.ok(drawn("high-contrast dark") >= 3 && drawn("high-contrast light") >= 2.7, `${drawn("high-contrast dark")} ${drawn("high-contrast light")}`);
  for (const name of ["pill dark", "pill light"]) assert.ok(drawn(name) > 1.1 && drawn(name) < 1.35, `${name}: ${drawn(name)}`);
});

/** A frame booted on a stand-in DOM with `cfg` over the usual: its document, its `window.pill`, and the calls it sent. */
function booted(cfg = {}) {
  const doc = new Doc();
  const script = doc.createElement("script");
  doc.documentElement.append(script);
  doc.currentScript = script;
  const events = new Target();
  const posts = [];
  const g = {
    document: doc, parent: { postMessage: (m, o, transfer) => posts.push(transfer) }, console: { error() {}, warn() {}, log() {} }, scrollY: 0, innerWidth: 390, innerHeight: 800,
    requestAnimationFrame: () => 1, CSS: { escape: (s) => s }, Element: El, HTMLElement: class {}, customElements: { get: () => undefined, define() {} }, MessageChannel: FakeChannel, MessagePort: FakePort,
    addEventListener: (t, f) => events.addEventListener(t, f), removeEventListener() {}, dispatchEvent: () => true, setTimeout, clearTimeout, DOMException, Event, structuredClone,
  };
  const ctx = vm.createContext(g);
  vm.runInContext("window = globalThis;", ctx);
  vm.runInContext(frameScript({ token: "ab".repeat(16), kit: 3, mode: "dark", frame: "desk", pointer: "fine", scrollY: 0, ...cfg }), ctx);
  const pill = vm.runInContext("window.pill", ctx);
  const sent = [];
  posts[0][0].other.sent = { push: (d) => d.t === "call" && sent.push(d.a[0]) };
  return { doc, pill, sent };
}

test("a View made for kit 2 is sent none of kit 3's helpers, as the publish check gives it none; left out, or kit 3, all seven", () => {
  const { pill } = booted({ view: 2 });
  assert.equal(pill.kit, 3, "the runtime's own");
  assert.deepEqual(KIT3_HELPERS.filter((h) => h in pill.ui), []);
  assert.ok(Object.isFrozen(pill.ui) && typeof pill.ui.dataGrid === "function");
  for (const cfg of [{}, { view: 3 }]) {
    const { ui } = booted(cfg).pill;
    assert.deepEqual(Object.keys(ui), KIT_API.ui, "in both linters' order");
    assert.ok(Object.isFrozen(ui));
  }
  const size = (view) => frameScript({ token: "ab".repeat(16), kit: 3, view, mode: "dark", frame: "desk", pointer: "fine", scrollY: 0 }).length;
  assert.ok(size(3) - size(2) > 20_000, "not in the document at all");
});

test("pill.menu: an element for an anchor is sent as its box; one with no box is left out; anything else goes as it is", async () => {
  const { doc, pill, sent } = booted();
  const el = doc.createElement("button");
  const items = [{ id: "a", label: "A" }];
  // A Page that takes the method over after the boot is not asked.
  const was = El.prototype.getBoundingClientRect;
  try {
    El.prototype.getBoundingClientRect = () => assert.fail("the Page's own");
    pill.menu({ items, anchor: el });
  } finally {
    El.prototype.getBoundingClientRect = was;
  }
  const flat = doc.createElement("span");
  flat.clientWidth = 0;
  pill.menu({ items, anchor: flat });
  pill.menu({ items, anchor: { x: 1, y: 2, w: 3, h: 4 } });
  pill.menu(items);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ items, anchor: { x: 10, y: 20, w: 640, h: 30 } }, { items }, { items, anchor: { x: 1, y: 2, w: 3, h: 4 } }, items]);
});
