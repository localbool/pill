// The Unified UX tokens a Page is drawn with (`--u-*`), as the app pushes them into the frame. The warm monochrome
// palette of board 9c (`--pd-ink*` / `--pd-paper*`); no orange anywhere. Density follows the frame the app is drawn in
// (`desk` / `phone`) and the pointer (`fine` / `coarse`), never the width.

import { activeLocale } from "../i18n/store";
import { cjkTail } from "../viz/cjkFonts";
import { contrast, fixEither, fromLch, lineTint, mix, oklch, toneOf, withAlpha } from "../appearance/color";
import { fontPx } from "../appearance/typeScale";
import type { AccentFill, Hex, Palette, Shade } from "../appearance/types";
import type { ThemeState } from "./types";

/** The tokens the app pushes into a frame as it is drawn (Dark / Light, frame, pointer, safe area, keyboard). */
export const PUSHED_TOKENS = [
  "--u-ground",
  "--u-panel",
  "--u-step",
  "--u-rule",
  "--u-text",
  "--u-text-2",
  "--u-fault",
  "--u-ok",
  "--u-focus",
  "--u-select",
  "--u-safe-b",
  "--u-kb",
  "--u-gutter",
  "--u-row",
  "--u-tap",
  "--u-fs",
  "--u-fs-input",
  // Kit 3's: inks that each mean one thing, and the grounds they stand on (`semanticFor`).
  "--u-warn",
  "--u-info",
  "--u-merged",
  "--u-added",
  "--u-deleted",
  "--u-text-3",
  "--u-tint-ok",
  "--u-tint-warn",
  "--u-tint-fault",
  "--u-tint-info",
  "--u-tint-merged",
  "--u-tint-added",
  "--u-tint-deleted",
] as const;

/** Every token a Page may use (kit 3's under kit 3 alone, lint.ts; wiki `architecture/sidebar-pages` v2): the pushed ones and the kit's fixed type and radii. */
export const TOKEN_NAMES = [...PUSHED_TOKENS, "--u-sans", "--u-mono", "--u-r", "--u-r-s", "--u-r-pill"] as const;

const DARK = {
  "--u-ground": "#121311",
  "--u-panel": "#1D1E1B",
  "--u-step": "#2A2B27",
  "--u-rule": "#2A2B27",
  "--u-text": "#F4F4F1",
  "--u-text-2": "#9FA197",
  "--u-fault": "#FF5C6C",
  "--u-ok": "#2E9E5B",
  "--u-focus": "#F4F4F1",
  "--u-select": "rgba(244, 244, 241, 0.22)",
  "--u-warn": "#D3C97C",
  "--u-info": "#7FAEDB",
  "--u-merged": "#B695EE",
  "--u-added": "#3DB06C",
  "--u-deleted": "#F86683",
  "--u-text-3": "#86877F",
  "--u-tint-ok": "#1E3626",
  "--u-tint-warn": "#343116",
  "--u-tint-fault": "#452929",
  "--u-tint-info": "#1E3244",
  "--u-tint-merged": "#352D44",
  "--u-tint-added": "#1E3626",
  "--u-tint-deleted": "#44292C",
};

const LIGHT = {
  "--u-ground": "#F4F4F1",
  "--u-panel": "#E7E7E2",
  "--u-step": "#DCDCD6",
  "--u-rule": "#D6D6D0",
  "--u-text": "#121311",
  "--u-text-2": "#5A5C54",
  "--u-fault": "#B81528",
  "--u-ok": "#1A6B3A",
  "--u-focus": "#121311",
  "--u-select": "rgba(18, 19, 17, 0.18)",
  "--u-warn": "#685E04",
  "--u-info": "#2B5986",
  "--u-merged": "#624193",
  "--u-added": "#196A39",
  "--u-deleted": "#AE2646",
  "--u-text-3": "#666861",
  "--u-tint-ok": "#C6DBCB",
  "--u-tint-warn": "#D9D7BF",
  "--u-tint-fault": "#EBCFCC",
  "--u-tint-info": "#C6D8EA",
  "--u-tint-merged": "#D9D2E9",
  "--u-tint-added": "#C6DBCB",
  "--u-tint-deleted": "#ECCFD1",
};

export const PALETTES = { dark: DARK, light: LIGHT } as const;

/** What a Page's kit draws on and writes in, for {@link semanticFor}. */
export interface Surfaces {
  ground: Hex;
  panel: Hex;
  /** A control's tone, and a chosen row's (`--u-step`). */
  step: Hex;
  text: Hex;
  text2: Hex;
  fault: Hex;
}

/** The palettes in Pill's own colours: their amber stands at 102, as Pill Default's does, and their purple is never the
 *  terminal's (`semanticFor`). */
const PILL_OWN = new Set(["pill", "true-black", "high-contrast"]);

/**
 * Kit 3's inks and tints for a palette (wiki `architecture/sidebar-pages/kit-3-workbench/tokens` §2). A hue is a meaning:
 * each ink is the palette's own colour for it, moved in lightness alone until it reads (4.5, High Contrast 7) on the
 * ground, a panel, a step and its own tint. `--u-ok` is among them for kit 3 alone (kit.css takes it from `--u-added`,
 * the same colour): a Page of kit 1 or 2 keeps its own, so `colorsFor` leaves it out. All of it goes by the ground's own
 * tone, never the mode's name: a member's theme may have a dark ground for its Light.
 */
export function semanticFor(p: Palette, shade: Shade, s: Surfaces): Record<string, Hex> {
  const m = p[shade];
  const tone = toneOf(s.ground, shade);
  const need = p.id === "high-contrast" ? 7 : 4.5;
  // Amber, never orange: the palette's yellow, its hue held to 84 or more on a dark ground and 72 on a light one.
  const floor = PILL_OWN.has(p.id) ? 102 : tone === "dark" ? 84 : 72;
  const [yl, yc, yh] = oklch(m.renamed);
  const warn = yh >= floor && yh <= 112 ? m.renamed : fromLch(yl, Math.max(yc, 0.09), floor);
  // Purple: the palette's own nearest hue 300 (285 to 325, and no grey); with none, its blue turned to 300. In Pill's own
  // colours the terminal's are a program's alone, and never asked.
  const off = (c: Hex) => Math.abs(oklch(c)[2] - 300);
  const printed = PILL_OWN.has(p.id) ? null : m.ansi;
  const own = [m.key, m.string, m.number, m.name, printed?.magenta, printed?.blue]
    .filter((c): c is Hex => !!c && oklch(c)[1] >= 0.05 && oklch(c)[2] >= 285 && oklch(c)[2] <= 325)
    .sort((a, b) => off(a) - off(b))[0];
  const [bl, bc] = oklch(m.modified);
  const merged = own ?? fromLch(bl, Math.max(bc, 0.13), 300);
  // `info` is `modified`, never the terminal's blue: Dracula's is purple, and would read as `merged`.
  const from = { ok: m.added, warn, info: m.modified, merged, added: m.added, deleted: m.deleted };
  const given: Record<string, Hex | null> = { ok: m.tint_added, added: m.tint_added, deleted: m.tint_deleted };
  const out: Record<string, Hex> = { "--u-tint-fault": lineTint(s.panel, s.fault, tone) };
  for (const [k, c] of Object.entries(from)) {
    const tint = given[k] ?? lineTint(s.panel, c, tone);
    out[`--u-tint-${k}`] = tint;
    out[`--u-${k}`] = fixEither(c, tone, [s.ground, s.panel, s.step, tint].map((bg) => [bg, need] as const)) ?? s.text;
  }
  // The third ink: the second stepped toward the ground, 1% at a time, for as long as it reads on the ground and a panel.
  let text3 = s.text2;
  if (p.id !== "high-contrast")
    for (let i = 1; i <= 60; i++) {
      const x = mix(s.text2, s.ground, i / 100);
      if (![s.ground, s.panel].every((bg) => contrast(x, bg) >= need + 0.05)) break;
      text3 = x;
    }
  out["--u-text-3"] = text3;
  return out;
}

/** Each palette's, worked out once a mode: `fixEither` walks up to 400 steps each way, and a push comes with every resize. */
const worked = new WeakMap<Palette, Partial<Record<Shade, Record<string, Hex>>>>();
function semanticOf(p: Palette, shade: Shade): Record<string, Hex> {
  const kept = worked.get(p) ?? {};
  if (!worked.has(p)) worked.set(p, kept);
  const m = p[shade];
  const { "--u-ok": _kit3, ...said } = (kept[shade] ??= semanticFor(p, shade, { ground: m.ground, panel: m.panel, step: m.float, text: m.text, text2: m.text_muted, fault: m.fault }));
  return said;
}

/**
 * A palette's own values for a Page, by the same names: `--u-ok` is its added, `--u-step` its control's tone, chosen
 * words take the accent's wash. Pill Default with no accent is the two tables above, to the letter.
 */
export function colorsFor(mode: "dark" | "light", palette?: Palette | null, accent?: AccentFill | null): Record<string, string> {
  const said: Record<string, string> = { ...(mode === "light" ? LIGHT : DARK) };
  if (palette && palette.id !== "pill") {
    const p = palette[mode];
    Object.assign(said, {
      "--u-ground": p.ground,
      "--u-panel": p.panel,
      "--u-step": p.float,
      "--u-rule": p.line,
      "--u-text": p.text,
      "--u-text-2": p.text_muted,
      "--u-fault": p.fault,
      "--u-ok": p.added,
      "--u-focus": p.text,
      "--u-select": withAlpha(p.text, toneOf(p.ground, mode) === "dark" ? 0.22 : 0.18),
      ...semanticOf(palette, mode),
    });
  }
  if (accent) said["--u-select"] = withAlpha(accent.fill, 0.24);
  return said;
}

const px = (n: number) => `${Math.max(0, Math.round(Number.isFinite(n) ? n : 0))}px`;

/** The `--u-*` values for how the app is drawn now. */
export function tokensFor(s: ThemeState): Record<string, string> {
  const phone = s.frame === "phone";
  const coarse = s.pointer === "coarse";
  const scale = s.scale ?? 1;
  const tail = cjkTail(activeLocale());
  return {
    ...colorsFor(s.mode, s.palette, s.accent),
    "--u-safe-b": px(s.safeB),
    "--u-kb": px(s.kb),
    "--u-gutter": "16px",
    "--u-row": phone ? "52px" : coarse ? "44px" : "36px",
    "--u-tap": phone || coarse ? "44px" : "32px",
    "--u-fs": `${fontPx(phone ? 15 : 13, scale)}px`,
    // The frame's own size: the app's viewport never scales (index.html), so iOS never zooms into a field on focus.
    "--u-fs-input": `${fontPx(phone ? 15 : 13, scale)}px`,
    // The kit's own two lists (kit.css) end in the system's Chinese faces while the app speaks Chinese.
    ...(tail ? { "--u-sans": `"Instrument Sans", ${tail.sans}`, "--u-mono": `"JetBrains Mono", ${tail.mono}` } : {}),
  };
}

/** A token value the frame's style can take as it is: no way out of the declaration it sits in. */
export function safeValue(v: string): boolean {
  return typeof v === "string" && v.length <= 200 && !/[<>{};\\]|\/\*/.test(v);
}

/**
 * The tokens as a block on the root, for the page as it is first assembled. `html:root`, not `:root`: the kit says its
 * Light and phone fallbacks on `html[data-mode="light"]` and `html[data-frame="phone"]`, which outweigh a bare `:root`, so
 * a View on another palette in Light, or at another text size on a phone, first drew in Pill Default at 100%.
 */
export function tokensCss(vars: Record<string, string>): string {
  const lines = Object.entries(vars)
    .filter(([k, v]) => /^--u-[a-z0-9-]+$/.test(k) && safeValue(v))
    .map(([k, v]) => `${k}:${v}`);
  return `html:root{${lines.join(";")}}`;
}
