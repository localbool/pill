// The Terminal's colours, Dark and Light, from the brand's own theme (`design/pill-theme.mjs`, board 16a): Ink 2 under
// Paper on Dark, Paper 2 under Ink on Light (the code-block surfaces), and the palette's quiet hues for the ANSI eight.
// No orange (Signal is the logo's): yellow is the palette's olive, magenta a mix of its rose and blue. Every colour a
// program prints text in reads at 4.5:1 or more on its ground (`terminal-theme.test.mjs` checks them).

import { BRAND, PALETTE } from "../design/pill-theme.mjs";

/** The colours xterm.js takes (`ITheme`), without importing it here: the Terminal's screen loads xterm.js alone. */
export interface TermColors {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  selectionInactiveBackground: string;
  scrollbarSliderBackground: string;
  scrollbarSliderHoverBackground: string;
  scrollbarSliderActiveBackground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

const hex = (c: string): [number, number, number] => {
  const h = c.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
};
const toHex = (rgb: [number, number, number]): string => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("").toUpperCase()}`;

/** `a` moved `t` of the way to `b`. */
export function mix(a: string, b: string, t: number): string {
  const [x, y] = [hex(a), hex(b)];
  return toHex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t]);
}

/** `#RRGGBB` with an alpha (0–1), as xterm.js takes a translucent selection. */
const alpha = (c: string, a: number) => `${c}${Math.round(a * 255).toString(16).padStart(2, "0").toUpperCase()}`;

const lum = (c: string): number => {
  const v = hex(c).map((x) => {
    const s = x / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
};

/** WCAG's contrast ratio of two colours. */
export function contrast(a: string, b: string): number {
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (l1 + 0.05) / (l2 + 0.05);
}

/**
 * A pane's ground: the panel's tone; beside another in Split, the one without the keyboard stands halfway back to the
 * page's own. Its words keep their colours, and gain contrast: the ground moves away from them in both modes.
 */
export function termGround(mode: "ink" | "paper", back = false): string {
  const [panel, page] = mode === "ink" ? [BRAND.ink2!, BRAND.ink!] : [BRAND.paper2!, BRAND.paper!];
  return back ? mix(panel, page, 0.5) : panel;
}

/** The Terminal's colours for the page's mode: `ink` Dark, `paper` Light (`back`: on the quieter ground). */
export function termColors(mode: "ink" | "paper", back = false): TermColors {
  const dark = mode === "ink";
  const p = PALETTE[dark ? "dark" : "light"]!;
  const bg = termGround(mode, back);
  const fg = dark ? BRAND.paper! : BRAND.ink!;
  const magenta = mix(p.deleted!, p.modified!, 0.5);
  // A bright colour leans to the text's tone: lighter on Dark, deeper on Light.
  const bright = (c: string) => mix(c, fg, dark ? 0.3 : 0.25);
  return {
    background: bg,
    foreground: fg,
    cursor: fg,
    cursorAccent: bg,
    selectionBackground: alpha(p.muted!, dark ? 0.38 : 0.32),
    selectionInactiveBackground: alpha(p.muted!, dark ? 0.22 : 0.18),
    scrollbarSliderBackground: alpha(p.muted!, 0.28),
    scrollbarSliderHoverBackground: alpha(p.muted!, 0.42),
    scrollbarSliderActiveBackground: alpha(p.muted!, 0.55),
    // Black and white are the grounds' neighbours: Dark's black a step above its ground, Light's white a step below
    // its text, so a program's "black on default" or "white on default" still reads.
    black: BRAND.ink3!,
    red: p.deleted!,
    // Light's green, deepened a tenth toward the ink: as the palette has it, 4.3:1 on Paper 2.
    green: dark ? p.added! : mix(p.added!, fg, 0.1),
    yellow: p.renamed!,
    blue: p.modified!,
    magenta,
    cyan: p.name!,
    white: dark ? p.key! : p.muted!,
    brightBlack: p.muted!,
    brightRed: bright(p.deleted!),
    brightGreen: dark ? p.string! : bright(mix(p.added!, fg, 0.1)),
    brightYellow: bright(p.renamed!),
    brightBlue: dark ? p.number! : bright(p.modified!),
    brightMagenta: bright(magenta),
    brightCyan: bright(p.name!),
    brightWhite: dark ? BRAND.paper! : p.key!,
  };
}

/** The colours a program prints text in, by name: each must read on the ground (black on Dark is a ground of its own). */
export const TEXT_COLORS = ["foreground", "red", "green", "yellow", "blue", "magenta", "cyan", "white", "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite"] as const;

/** The Terminal's type: the brand's mono, at a size the member chooses (percent of 13px, kept on this device). */
export const TERM_FONT = BRAND.mono ?? '"JetBrains Mono", ui-monospace, monospace';
export const FONT_BASE_PX = 13;
export const FONT_STEPS = [70, 80, 90, 100, 110, 125, 140, 160, 180] as const;
const FONT_KEY = "pill.terminal.font";

export function keptFontPct(): number {
  try {
    const v = Number(localStorage.getItem(FONT_KEY));
    return (FONT_STEPS as readonly number[]).includes(v) ? v : 100;
  } catch {
    return 100;
  }
}
export function keepFontPct(v: number): void {
  try {
    localStorage.setItem(FONT_KEY, String(v));
  } catch {
    // Kept for this visit only.
  }
}
/** The next step up (`+1`) or down (`-1`) from `pct`, held at the ends. */
export function fontStep(pct: number, dir: 1 | -1): number {
  const i = Math.max(0, (FONT_STEPS as readonly number[]).indexOf(pct));
  return FONT_STEPS[Math.max(0, Math.min(FONT_STEPS.length - 1, i + dir))]!;
}
