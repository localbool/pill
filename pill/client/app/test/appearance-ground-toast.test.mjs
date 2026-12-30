// Two things drawn by a palette's own surfaces, never by Pill Default's names or the mode's: the toasts' deck
// (design/unified.css `.u-toasts`, read here as it is written) and the pill.dev wordmark, one of two drawings by the
// tone of the ground it stands on (src/appearance/groundTone.ts, said on the root by src/theme.ts as `data-ground`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SRC, load, random, randomHex } from "./appearance-lib.mjs";

const attrs = new Map();
const root = {
  dataset: {},
  getAttribute: (k) => attrs.get(k) ?? null,
  setAttribute: (k, v) => void attrs.set(k, v),
  removeAttribute: (k) => void attrs.delete(k),
  toggleAttribute: () => {},
  style: { getPropertyValue: () => "", setProperty() {}, removeProperty() {} },
};
const store = new Map();
const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
Object.assign(globalThis, {
  document: { documentElement: root, head: { append() {} }, createElement: () => ({ textContent: "", remove() {} }), getElementById: () => null, querySelectorAll: () => [{ content: "" }] },
  location: { search: "" },
  localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, String(v)), removeItem: (k) => void store.delete(k) },
  matchMedia,
  requestAnimationFrame: (f) => setTimeout(f, 0),
});
globalThis.window = { matchMedia, document: globalThis.document, addEventListener() {} };

const { PALETTES, PILL, paletteOfCustom } = await load("appearance/palettes.ts");
const { contrast, luminance, mix, toneOf: groundToneOf } = await load("appearance/color.ts");
const { lookOf, paletteVars, sheetCss } = await load("appearance/sheet.ts");
const { groundTone } = await load("appearance/groundTone.ts");
const S = await load("appearance/store.ts");
const { setTheme } = await load("theme.ts");

const read = (f) => readFileSync(join(SRC, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const SHADES = ["dark", "light"];
const half = (ground, panel, control, text, text_muted) => ({ ground, panel, control, text, text_muted });
const NIGHT = half("#10141F", "#181D2B", "#252C3F", "#E6EAF4", "#A3ACC2");
const DAY = half("#FBF7EF", "#EFE8DA", "#E0D6C2", "#2B2419", "#5F5545");
/** A member's own theme with one ground for both its halves. */
const both = (id, colors) => ({ id, name: id, base: "pill", dark: colors, light: colors });

// ------------------------------------------------------------------------------------------- The toasts

/** The deck's three surfaces as the sheet says them for a ground's tone: a light one's own rule over the shared one. */
const DECK = ["--u-toast-bg", "--u-toast-bg-1", "--u-toast-bg-2"];
const sheet = read("design/unified.css");
const PAPER = 'html[data-ground="paper"] .u-toasts';
const bodyOf = (sel) => [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === sel).map((m) => m[2]).join(";");
const said = (sel) => {
  const body = bodyOf(sel);
  return Object.fromEntries(DECK.map((k) => [k, body.match(new RegExp(`${k}:\\s*([^;]+);`))?.[1].trim()]));
};
const RULE = { ink: said(".u-toasts"), paper: said(PAPER) };
const toneOf = (p, shade) => groundTone(shade === "dark" ? "ink" : "paper", p[shade].ground);
/** What a surface comes to on a palette: a role, or a mix of two of them. */
function drawn(value, vars) {
  const one = value.match(/^var\((--[\w-]+)\)$/);
  if (one) return vars[one[1]] ?? assert.fail(`${one[1]} is no role a palette says`);
  const m = value.match(/^color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, var\((--[\w-]+)\) (\d+)%\)$/);
  assert.ok(m && Number(m[2]) + Number(m[4]) === 100, value);
  for (const k of [m[1], m[3]]) assert.ok(vars[k], `${k} is no role a palette says`);
  return mix(vars[m[1]], vars[m[3]], Number(m[4]) / 100);
}
const deckOf = (p, shade) => DECK.map((k) => drawn(RULE[toneOf(p, shade)][k], paletteVars(p, shade)));

test("the toasts' deck on Pill Default is the one it always was", () => {
  assert.deepEqual(deckOf(PILL, "dark"), ["#222320", "#1D1E1B", "#181917"]);
  assert.deepEqual(deckOf(PILL, "light"), ["#F4F4F1", "#EEEEEA", "#E7E7E2"]);
});

test("on every other palette the deck is that palette's own surfaces, and its words read on all three cards", () => {
  const own = [paletteOfCustom(both("night", NIGHT)), paletteOfCustom(both("day", DAY))];
  const olive = new Set(SHADES.flatMap((shade) => deckOf(PILL, shade)));
  for (const p of [...PALETTES.filter((x) => x !== PILL), ...own])
    for (const shade of SHADES) {
      const deck = deckOf(p, shade);
      const at = `${p.id} ${shade} ${deck.join(" ")}`;
      assert.ok(!deck.some((c) => olive.has(c)), `none of Pill Default's: ${at}`);
      for (const bg of deck) assert.ok(contrast(p[shade].text, bg) >= 4.5, `${at}: the words on ${bg} are ${contrast(p[shade].text, bg).toFixed(2)}`);
    }
  assert.deepEqual(deckOf(PALETTES.find((p) => p.id === "catppuccin"), "light")[0], "#EFF1F5", "Light's card is the page's own ground");
});

test("each card behind is a step darker than the one before it, on every palette and on a ground of the other tone", () => {
  const own = [paletteOfCustom(both("night", NIGHT)), paletteOfCustom(both("day", DAY))];
  for (const p of [...PALETTES, ...own])
    for (const shade of SHADES) {
      const deck = deckOf(p, shade);
      const [front, next, last] = deck.map(luminance);
      assert.ok(front > next && next > last, `${p.id} ${shade} ${deck.join(" ")}: a card behind comes forward`);
    }
  assert.doesNotMatch(sheet, /data-mode="?paper"?\][^{},]*\.u-toasts/, "never by the mode");
});

test("a light ground's shadow is the palette's own ink, and Pill Default's is the one it always was", () => {
  const body = bodyOf(PAPER);
  const inks = [...body.matchAll(/--u-toast-shadow(?:-back)?:\s*([^;]+);/g)].flatMap((m) => [...m[1].matchAll(/color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, transparent\)/g)].map((x) => [x[1], Number(x[2])]));
  assert.deepEqual(inks, [["--u-text", 10], ["--u-text", 18], ["--u-text", 10], ["--u-text", 14]]);
  assert.doesNotMatch(body, /var\(--u-(ink|paper|shade)/, "none of Pill Default's own names, nor a shade made for the mode");
  assert.equal(PILL.light.text, "#121311");
});

test("the deck is said in one place: a palette's sheet writes no toast color of its own", () => {
  for (const p of PALETTES) assert.doesNotMatch(sheetCss(lookOf(p, null)), /--u-toast/, p.id);
});

// ------------------------------------------------------------------------------------------- The wordmark

test("a ground's tone is the mode's while the mode's own drawing has 3:1 on it, and the other's under that", () => {
  // By the drawings' own inks: #121311 has 3:1 on #616161 (3.01) and not on #606060; #F4F4F1 on #8D8D8D (3.01), not on #8E8E8E.
  assert.deepEqual(["#616161", "#606060"].map((g) => groundTone("paper", g)), ["paper", "ink"]);
  assert.deepEqual(["#8D8D8D", "#8E8E8E"].map((g) => groundTone("ink", g)), ["ink", "paper"]);
  const INK = { paper: "#121311", ink: "#F4F4F1" };
  for (const [tone, f] of [["paper", "light"], ["ink", "dark"]]) assert.ok(read(`design/pill-dev-lockup-on-${f}.svg`).includes(`fill="${INK[tone]}"`), `the drawing on ${f} is in ${INK[tone]}`);
  for (let v = 0; v < 256; v++) {
    const grey = `#${v.toString(16).padStart(2, "0").repeat(3)}`;
    for (const mode of ["ink", "paper"]) assert.ok(contrast(INK[groundTone(mode, grey)], grey) >= 3, `the wordmark on ${grey} in ${mode}`);
  }
  // The page's own colors go by the same measure: no grey, and no other ground, is dark to one and light to the other.
  const rnd = random(20261231);
  const grounds = [...Array.from({ length: 256 }, (_, v) => `#${v.toString(16).padStart(2, "0").repeat(3)}`), ...Array.from({ length: 4000 }, () => randomHex(rnd))];
  for (const g of grounds) for (const [mode, shade] of [["ink", "dark"], ["paper", "light"]]) assert.equal(groundTone(mode, g), groundToneOf(g, shade) === "dark" ? "ink" : "paper", `${g} in ${mode}`);
  for (const p of PALETTES) assert.deepEqual([groundTone("ink", p.dark.ground), groundTone("paper", p.light.ground)], ["ink", "paper"], `${p.id}: a preset's ground is its mode's`);
});

test("the root says the ground's tone as the mode, the palette or the theme's own colors change", async () => {
  const at = () => [root.dataset.mode, root.dataset.ground];
  S.startAppearance();
  assert.deepEqual(at(), ["ink", "ink"]);
  setTheme("light");
  assert.deepEqual(at(), ["paper", "paper"]);
  await S.changeAppearance({ theme: "custom:own", custom_themes: [both("own", NIGHT)] });
  assert.deepEqual(at(), ["paper", "ink"], "a dark ground for Light");
  await S.changeAppearance({ custom_themes: [both("own", DAY)] });
  assert.deepEqual(at(), ["paper", "paper"], "edited in place");
  setTheme("dark");
  assert.deepEqual(at(), ["ink", "paper"], "a light ground for Dark");
  await S.changeAppearance({ theme: "catppuccin", custom_themes: null });
  assert.deepEqual(at(), ["ink", "ink"]);
  await S.changeAppearance({ theme: null });
  assert.deepEqual(at(), ["ink", "ink"]);
});

test("every wordmark goes by the ground: the shared rule, the guide's and the secret form's, which says its ground itself", () => {
  const squash = (f) => read(f).replace(/\s+/g, "").replaceAll('"', "");
  const shown = (css, sel, first, last) => assert.ok(css.includes(`${sel}${first}`) && css.includes(`${sel}${last}`), sel);
  const side = squash("design/sidebar-ux.css");
  for (const tone of ["ink", "paper"]) shown(side, `html[data-ground=${tone}].wmk.wmk`, ">svg:first-child", ">svg:last-child");
  for (const [f, sel] of [["onboarding/onboarding.css", "html[data-ground=paper].onb.onb-logo.wmk>"], ["design/vault.css", "html[data-ground=paper].vf-page.vf-foot.vf-wmk"]]) {
    const css = squash(f);
    shown(css, sel, "svg:first-child", "svg:last-child");
    assert.doesNotMatch(css, /data-mode=paper\][^{},]*wmk/, `${f}: none by the mode`);
  }
  assert.match(read("secret-form/standalone.tsx"), /dataset\.ground = mode;/);
});
