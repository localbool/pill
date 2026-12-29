// A member's own theme whose ground is the other tone than its mode's name: a dark ground for Light, a light one for Dark
// (src/appearance/palettes.ts `wholeCustom`, sheet.ts `paletteVars`, color.ts `toneOf` and `fixEither`). What the theme
// does not say goes by the ground, never by the mode's name: the shade dims, shadows are dark, a fault is red, code and
// names keep their hues, an accent is drawn.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load, random, randomHex } from "./appearance-lib.mjs";

const C = await load("appearance/color.ts");
const P = await load("appearance/palettes.ts");
const S = await load("appearance/sheet.ts");
const { ansiFor } = await load("appearance/terminalColors.ts");
const { contrast, luminance, oklch } = C;

const NIGHT = { ground: "#10141F", panel: "#181D2B", control: "#252C3F", text: "#E6EAF4", text_muted: "#A3ACC2" };
const DAY = { ground: "#FBF7EF", panel: "#EFE8DA", control: "#E0D6C2", text: "#2B2419", text_muted: "#5F5545" };
/** Each theme in the mode that is not its tone, from every preset it may be started from and from none. */
const INVERTED = [["dark ground in Light", NIGHT, "light", "dark"], ["light ground in Dark", DAY, "dark", "light"]];
const BASES = [undefined, ...P.PALETTES.map((p) => p.id)];
const own = (c, base) => P.paletteOfCustom({ id: "x", name: "x", ...(base ? { base } : {}), dark: c, light: c });
const each = (f) => {
  for (const [what, c, shade, tone] of INVERTED) for (const base of BASES) f(own(c, base), shade, tone, `${what}, from ${base ?? "none"}`, base);
};
/** `rgb(r g b / a)` over `under`, as the page paints it. */
const over = (css, under) => {
  const [, r, g, b, a] = /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/.exec(css);
  return C.mix(under, C.hexOf([+r, +g, +b]), +a);
};

test("a ground's tone is its mode's wherever the mode's ink reads on it, so every preset is drawn as it was", () => {
  assert.deepEqual([C.toneOf("#10141F", "light"), C.toneOf("#10141F", "dark"), C.toneOf("#FBF7EF", "dark"), C.toneOf("#FBF7EF", "light")], ["dark", "dark", "light", "light"]);
  // In the middle, where both inks read, the mode's own name says.
  assert.deepEqual([C.toneOf("#7A7A7A", "dark"), C.toneOf("#7A7A7A", "light")], ["dark", "light"]);
  for (const p of P.PALETTES) for (const shade of ["dark", "light"]) for (const on of ["ground", "panel"]) assert.equal(C.toneOf(p[shade][on], shade), shade, `${p.id} ${shade} ${on}`);
});

test("the mode's name changes nothing: a theme is worked out the same in Light as in Dark", () => {
  each((p, shade, tone, at) => {
    assert.deepEqual(p[shade], p[tone], at);
    assert.deepEqual(S.paletteVars(p, shade), S.paletteVars(p, tone), at);
    assert.deepEqual(ansiFor(p, shade), ansiFor(p, tone), at);
    for (const accent of ["teal", "amber", "#7A1FA2", "#101010"]) {
      const got = S.accentVars(accent, p, shade);
      assert.deepEqual(got, S.accentVars(accent, p, tone), `${at} ${accent}`);
      for (const on of ["ground", "panel", "float"]) assert.ok(contrast(got["--u-button"], p[shade][on]) >= 3, `${at} ${accent} on ${on}`);
    }
  });
});

test("the scrim dims the page and a shadow is dark, as strong as that ground needs", () => {
  each((p, shade, tone, at) => {
    const m = p[shade];
    const v = S.paletteVars(p, shade);
    assert.equal(m.shade, C.mix(tone === "dark" ? m.ground : m.text, "#000000", 0.6), at);
    assert.ok(v["--u-shade"].endsWith(tone === "dark" ? "/ 0.4)" : "/ 0.1)") && v["--u-scrim"].endsWith(tone === "dark" ? "/ 0.56)" : "/ 0.32)"), `${at}: ${v["--u-shade"]} ${v["--u-scrim"]}`);
    for (const on of ["ground", "panel", "float"]) for (const k of ["--u-scrim", "--u-shade"]) assert.ok(luminance(over(v[k], m[on])) < luminance(m[on]), `${at}: ${k} on ${on}`);
  });
});

test("a fault is red and reads on every surface; code, changes, names and a job's output keep their hues", () => {
  const hue = (c) => oklch(c)[1] >= 0.04;
  each((p, shade, _tone, at, base) => {
    const m = p[shade];
    const v = S.paletteVars(p, shade);
    const [, chroma, h] = oklch(m.fault);
    assert.ok(chroma >= 0.09 && (h <= 40 || h >= 340), `${at}: fault ${m.fault}`);
    for (const on of ["ground", "panel", "control", "float"]) assert.ok(contrast(m.fault, m[on]) >= 4.5, `${at}: fault on ${on}`);
    // A quiet preset's keywords have no hue to keep.
    for (const k of ["string", "number", "name", ...(base && p.style === "hued" ? ["key"] : [])]) assert.ok(hue(m[k]), `${at}: ${k} ${m[k]}`);
    for (const k of ["key", "string", "number", "name"]) assert.ok(contrast(m[k], m.panel) >= 4.5, `${at}: ${k}`);
    for (const k of ["added", "deleted", "modified", "renamed"]) assert.ok(hue(m[k]) && contrast(m[k], m.panel) >= 4.5 && contrast(m[k], m.ground) >= 4.5, `${at}: ${k} ${m[k]}`);
    // Magenta is a mix of the rose and the blue: all but grey in some presets' own modes too.
    for (const k of ["red", "green", "yellow", "blue", "magenta", "cyan"]) assert.ok((k === "magenta" || hue(m.ansi[k])) && contrast(m.ansi[k], m.panel) >= 4.5, `${at}: ${k} ${m.ansi[k]}`);
    for (let i = 0; i < 10; i++) for (const on of ["ground", "panel", "float"]) assert.ok(hue(v[`--u${i}`]) && contrast(v[`--u${i}`], m[on]) >= 4.5, `${at}: --u${i} on ${on}`);
    // A changed line's ground is a tint of its own hue that can be told from the panel, with the text on it readable.
    for (const k of ["tint_added", "tint_deleted"]) assert.ok(contrast(m[k], m.panel) >= 1.17 && contrast(m.text, m[k]) >= 4.5, `${at}: ${k} ${m[k]}`);
  });
});

test("the surfaces it leaves out step the way its own do", () => {
  each((p, shade, tone, at) => {
    const m = p[shade];
    assert.equal(m.float_step, tone === "dark" ? m.panel : m.ground, at);
    assert.ok(contrast(m.line, m.panel) >= 1.08 && luminance(m.line) > luminance(m.panel) === (tone === "dark"), `${at}: line ${m.line}`);
    // A control that is the panel's own tone is no float: the step past the panel is.
    const flat = P.wholeCustom({ ...(tone === "dark" ? NIGHT : DAY), control: m.panel }, shade);
    assert.ok(contrast(flat.float, m.panel) >= 1.08 && luminance(flat.float) > luminance(m.panel) === (tone === "dark"), `${at}: float ${flat.float}`);
  });
});

test("any theme at all: its shade is never lighter than its page, and a fault that can be red is", () => {
  const rnd = random(20261229);
  let kept = 0;
  for (let i = 0; i < 1200; i++) {
    const shade = i % 2 ? "dark" : "light";
    const c = { ground: randomHex(rnd), text: randomHex(rnd), text_muted: randomHex(rnd) };
    // Its panel and control near its page, as a theme's are.
    c.panel = C.mix(c.ground, randomHex(rnd), 0.08);
    c.control = C.mix(c.ground, randomHex(rnd), 0.14);
    const m = P.wholeCustom(c, shade, P.PALETTES[i % 12]);
    assert.ok(luminance(m.shade) <= luminance(m.ground), `${i}: ${m.shade} on ${m.ground}`);
    const surfaces = [m.ground, m.panel, m.control, m.float];
    if (m.fault === m.text) continue;
    kept++;
    for (const s of surfaces) assert.ok(contrast(m.fault, s) >= 4.5, `${i}: ${m.fault} on ${s}`);
  }
  assert.ok(kept >= 1000, `${kept} of 1200 keep their own fault`);
});
