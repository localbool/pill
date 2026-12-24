// Pierre's diffs and trees (round 40), each its own chunk, loaded the first
// time a screen needs it. Both are themed by 16a's pill-theme.mjs, Ink or
// Paper as the window is drawn.

import { createSignal } from "solid-js";

type Diffs = typeof import("@pierre/diffs");
type Trees = typeof import("@pierre/trees");
type Theme = typeof import("../design/pill-theme.mjs");

/** No focus ring inside diffs' shadow root, which the page's CSS (design/no-focus-outline.css included) never reaches:
 * a native app draws none. Its custom properties do come through, so the trees need none of this. */
export const SHADOW_NO_RING = ":focus,:focus-visible,:focus::before,:focus::after,:focus-visible::before,:focus-visible::after{outline:none!important}";
/** diffs draws its scrollers' bars with `::-webkit-scrollbar` (no vertical bar, the horizontal one its gutter, a thumb
 * only on hover or as the focus cue): Chromium skips those rules wherever `scrollbar-color` is set, and the page's
 * (unified.css) is inherited into the shadow root. `auto` here gives diffs its own bars back. Not in Firefox, which has
 * no `::-webkit-scrollbar` to give back: there the page's thin bars stay. */
export const SHADOW_NATIVE_BARS = "@supports not (-moz-appearance:none){[data-code]{scrollbar-color:auto}}";
/** Code reads left to right on any page (itm_01MADYCBPSW7G1PF692D8NJ60M): inside diffs' shadow root, which the page's
 * structured-content.css never reaches, a file's lines, a change's and their gutter are a left-to-right isolate under a
 * `dir="rtl"`. A review note slotted into it is the page's own (`.chg .pzn`, `.dla-line-note`) and takes the page's
 * direction back there. */
export const SHADOW_CODE_LTR = "pre,[data-code],[data-gutter]{direction:ltr;unicode-bidi:isolate}";
let noRingSheet: CSSStyleSheet | undefined;

/** Adopts SHADOW_NO_RING, SHADOW_NATIVE_BARS and SHADOW_CODE_LTR into the shadow root diffs drew `node`'s view in, once: call it from
 * every `onPostRender`. */
export function noShadowRing(node: HTMLElement): void {
  const root = node.shadowRoot;
  if (!root) return;
  noRingSheet ??= (() => {
    const s = new CSSStyleSheet();
    s.replaceSync(SHADOW_NO_RING + SHADOW_NATIVE_BARS + SHADOW_CODE_LTR);
    return s;
  })();
  if (!root.adoptedStyleSheets.includes(noRingSheet)) root.adoptedStyleSheets = [...root.adoptedStyleSheets, noRingSheet];
}

/** Ink draws dark, Paper light: the code themes follow the window. */
export const themeType = (): "dark" | "light" => (document.documentElement.dataset.mode === "paper" ? "light" : "dark");

/** Something loaded once: `get()` is set when it is here, `load()` asks for it. */
function once<T>(load: () => Promise<T>): { get: () => T | null; load: () => void } {
  const [got, set] = createSignal<T | null>(null);
  let asked: Promise<unknown> | undefined;
  return {
    get: got,
    load: () => {
      asked ??= load()
        .then((v) => set(() => v))
        .catch(() => (asked = undefined));
    },
  };
}

/** @pierre/diffs, with pill.dev's two themes registered. */
export const diffs = once(async (): Promise<Diffs> => {
  const [d, theme] = await Promise.all([import("@pierre/diffs"), import("../design/pill-theme.mjs")]);
  d.registerCustomTheme("pill-ink", async () => theme.pillInk as never, "diffs");
  d.registerCustomTheme("pill-paper", async () => theme.pillPaper as never, "diffs");
  return d;
});

/** The options every code and diff view shares: the theme, highlighted by @pierre/highlights. */
export const CODE = { theme: { dark: "pill-ink", light: "pill-paper" }, preferredHighlighter: "highlights" } as const;

/** @pierre/trees, and its variables for pill.dev's theme (Ink and Paper in one light-dark() each). */
export const trees = once(async (): Promise<{ t: Trees; style: Record<string, string> }> => {
  const [t, theme] = await Promise.all([import("@pierre/trees"), import("../design/pill-theme.mjs")]);
  return { t, style: treeStyle(t, theme) };
});

function treeStyle(t: Trees, theme: Theme): Record<string, string> {
  const ink = t.themeToTreeStyles(theme.pillInk as never) as Record<string, string>;
  const paper = t.themeToTreeStyles(theme.pillPaper as never) as Record<string, string>;
  const out: Record<string, string> = {};
  for (const [k, dark] of Object.entries(ink)) {
    if (!k.startsWith("--")) continue;
    const light = paper[k] ?? dark;
    out[k] = light === dark ? dark : `light-dark(${light}, ${dark})`;
  }
  Object.assign(out, theme.PILL_TREE_VARS);
  return out;
}
