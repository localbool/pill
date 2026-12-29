// What the key bar and the Controls deck hold, how they are laid out, and how tall the deck stands (wiki
// architecture/standalone-terminal/wave-3-ux-v3/controls-deck-and-clipboard-ux). Pure: sizes in, sizes and keys out.
//
// - The bar: 8 keys that never scroll; more of them from the pane's width, never the device's (an iPad's terminal beside
//   its open sidebar is about 494px).
// - The deck stands in the keyboard's own room, so letters and Controls swap with the terminal's height unchanged: as
//   tall as the keyboard was last seen to be, this way up, on this device; its own height until one has been.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/terminal";
import type { Key as Said } from "../i18n/types";
import type { NamedKey } from "./input";

/** One key. What it sends: a named key, or text (a sign, or a control character). */
export interface Key {
  k: string;
  /** Its legend; an icon's name where that is what it shows. */
  label: string;
  icon?: string;
  /** Under the legend: what it does (Ctrl's set). */
  caption?: string;
  /** Over the legend, small: what is held with it (Shift Tab). */
  over?: string;
  /** Its name aloud, where the legend is a sign. */
  said?: string;
  name?: NamedKey;
  text?: string;
  shift?: true;
  repeat?: true;
  /** Quieter (the F keys). */
  soft?: true;
}

type KeySaid = Extract<Said, `terminal.deck.key.${string}`>;
type SignSaid = Extract<Said, `terminal.deck.sign.${string}`>;
type CtrlSaid = Exclude<Extract<Said, `terminal.deck.ctrl.${string}`>, "terminal.deck.ctrl.said">;

// What is said of a key is read as it is drawn (a getter), so it follows the language.
const named = (k: string, name: NamedKey, more: Partial<Key> = {}, said?: KeySaid): Key =>
  said ? { k, label: name, name, ...more, get said() { return t(said); } } : { k, label: name, name, ...more };
const sign = (text: string, k: string, said: SignSaid): Key => ({ k: `sign-${k}`, label: text, text, get said() { return t(said); } });
const ctrl = (c: string, does: CtrlSaid): Key => ({
  k: `ctrl-${c.toLowerCase()}`,
  label: `^${c}`,
  get caption() { return t(does); },
  text: String.fromCharCode(c.charCodeAt(0) - 64),
  get said() { return t("terminal.deck.ctrl.said", { key: c === "\\" ? t("terminal.deck.sign.backslash") : c, does: t(does) }); },
});

export const ESC = named("esc", "Esc");
export const TAB = named("tab", "Tab");
export const ARROWS: readonly Key[] = [
  named("left", "Left", { icon: "i-arrow-l", repeat: true }, "terminal.deck.key.left"),
  named("up", "Up", { icon: "i-up", repeat: true }, "terminal.deck.key.up"),
  named("down", "Down", { icon: "i-arrow-d", repeat: true }, "terminal.deck.key.down"),
  named("right", "Right", { icon: "i-go", repeat: true }, "terminal.deck.key.right"),
];
/** The signs the widest bar holds beside its keys. */
export const BAR_SIGNS: readonly Key[] = [sign("/", "slash", "terminal.deck.sign.slash"), sign("-", "dash", "terminal.deck.sign.dash"), sign("|", "pipe", "terminal.deck.sign.pipe"), sign("~", "tilde", "terminal.deck.sign.tilde")];

const SHIFT_TAB: Key = { k: "shift-tab", label: "Tab", over: "Shift", said: "Shift Tab", name: "Tab", shift: true };
const HOME = named("home", "Home");
const END = named("end", "End");
const PGUP = named("pgup", "PgUp", { repeat: true }, "terminal.deck.key.pageUp");
const PGDN = named("pgdn", "PgDn", { repeat: true }, "terminal.deck.key.pageDown");
const INS = named("ins", "Ins", {}, "terminal.deck.key.insert");
const DEL = named("del", "Del", { repeat: true }, "terminal.deck.key.delete");
const BKSP = named("bksp", "Bksp", { repeat: true }, "terminal.deck.key.backspace");
const ENTER = named("enter", "Enter");
const F = Array.from({ length: 12 }, (_, i) => named(`f${i + 1}`, `F${i + 1}` as NamedKey, { soft: true }));

const CTRL: readonly Key[] = [
  ctrl("C", "terminal.deck.ctrl.interrupt"), ctrl("D", "terminal.deck.ctrl.eof"), ctrl("Z", "terminal.deck.ctrl.suspend"), ctrl("L", "terminal.deck.ctrl.clear"),
  ctrl("R", "terminal.deck.ctrl.history"), ctrl("A", "terminal.deck.ctrl.lineStart"), ctrl("E", "terminal.deck.ctrl.lineEnd"), ctrl("G", "terminal.deck.ctrl.cancel"),
  ctrl("W", "terminal.deck.ctrl.delWord"), ctrl("U", "terminal.deck.ctrl.delLine"), ctrl("K", "terminal.deck.ctrl.delToEnd"), ctrl("\\", "terminal.deck.ctrl.quit"),
];

const SIGNS: readonly Key[] = (
  [
    ["/", "slash", "terminal.deck.sign.slash"],
    ["\\", "backslash", "terminal.deck.sign.backslash"],
    ["|", "pipe", "terminal.deck.sign.pipe"],
    ["~", "tilde", "terminal.deck.sign.tilde"],
    ["`", "backtick", "terminal.deck.sign.backtick"],
    ["-", "dash", "terminal.deck.sign.dash"],
    ["_", "underscore", "terminal.deck.sign.underscore"],
    ["{", "open-brace", "terminal.deck.sign.openBrace"],
    ["}", "close-brace", "terminal.deck.sign.closeBrace"],
    ["[", "open-bracket", "terminal.deck.sign.openBracket"],
    ["]", "close-bracket", "terminal.deck.sign.closeBracket"],
    ["<", "less-than", "terminal.deck.sign.lessThan"],
    [">", "greater-than", "terminal.deck.sign.greaterThan"],
    ["=", "equals", "terminal.deck.sign.equals"],
    ["$", "dollar", "terminal.deck.sign.dollar"],
    ["&", "ampersand", "terminal.deck.sign.ampersand"],
    ["*", "asterisk", "terminal.deck.sign.asterisk"],
    ["^", "caret", "terminal.deck.sign.caret"],
    [":", "colon", "terminal.deck.sign.colon"],
    ["'", "quote", "terminal.deck.sign.quote"],
    ['"', "double-quote", "terminal.deck.sign.doubleQuote"],
  ] as const
).map(([text, k, said]) => sign(text, k, said));

export type SetName = "keys" | "ctrl" | "symbols" | "tools";
export const SETS: readonly { set: SetName; label: string }[] = [
  { set: "keys", get label() { return t("terminal.deck.set.keys"); } },
  { set: "ctrl", label: "Ctrl" },
  { set: "symbols", get label() { return t("terminal.deck.set.symbols"); } },
  { set: "tools", get label() { return t("terminal.deck.set.tools"); } },
];

/** How the deck is laid out: every set at once, one at a time, or one at a time in two rows (a phone on its side). */
export type Lay = "all" | "short" | "pages";

const split = (keys: readonly Key[], n: number): Key[][] => Array.from({ length: Math.ceil(keys.length / n) }, (_, i) => keys.slice(i * n, i * n + n));

/**
 * A set's keys in their rows. `tiny`: Left and Right, which the narrowest bar has no room for, stand in Keys, and Ins and
 * Del beside Ctrl's own three that delete: no row is wider than 7 keys of 44px, and none is left out.
 */
export function rowsOf(set: Exclude<SetName, "tools">, lay: Lay, tiny = false): Key[][] {
  if (set === "ctrl") return tiny ? [[...CTRL.slice(0, 4), INS], [...CTRL.slice(4, 8), DEL], CTRL.slice(8)] : split(CTRL, lay === "short" ? 6 : 4);
  if (set === "symbols") return lay === "short" ? split(SIGNS, 11) : split(SIGNS, 7);
  if (lay === "short") return [[SHIFT_TAB, HOME, END, PGUP, PGDN, INS, DEL, BKSP, ENTER], F];
  const rows = [
    [SHIFT_TAB, HOME, END, PGUP, PGDN, INS, DEL],
    [...F.slice(0, 6), BKSP],
    [...F.slice(6), ENTER],
  ];
  return tiny ? [[SHIFT_TAB, ARROWS[0]!, ARROWS[3]!, HOME, END, PGUP, PGDN], ...rows.slice(1)] : rows;
}

/** What the bar holds, by the pane's width. */
export type Tier = "tiny" | "base" | "wide" | "full";
export const tierOf = (width: number): Tier => (width < 352 ? "tiny" : width < 560 ? "base" : width < 736 ? "wide" : "full");

/** Each layout's own height, without what the device keeps at the foot. */
export const LAY_PX: Record<Lay, number> = { all: 352, pages: 248, short: 152 };

/** The layout for a pane this wide with this much height to use. */
export const layOf = (width: number, usable: number): Lay => (width >= 720 && usable >= LAY_PX.all ? "all" : usable < LAY_PX.pages && width >= 640 ? "short" : "pages");

export interface Footprint {
  lay: Lay;
  /** The deck's height, the device's own strip at the foot (`safe`) in it. */
  k: number;
}

/**
 * The deck's footprint: the keyboard's (`kb`, 0 where none has been seen this way up), or taller where its layout needs
 * it. With none seen: every set at once on a wide pane held sideways, two rows on a phone on its side, else one at a time.
 */
export function footprintOf(at: { width: number; full: number; sideways: boolean; safe: number; kb: number }): Footprint {
  const usable = at.kb > 0 ? at.kb - at.safe : at.full < 500 ? LAY_PX.short : at.sideways ? LAY_PX.all : LAY_PX.pages;
  const lay = layOf(at.width, usable);
  return { lay, k: Math.max(Math.round(at.kb), LAY_PX[lay] + at.safe) };
}

// ------------------------------------------------------------------ kept on this device

const KEPT_KEYS = "pill.terminal.keyboard";
const KEPT_SET = "pill.terminal.deck";
type Turn = "up" | "side";

/** How tall the keyboard was last seen to be, each way up. */
export function keptKeyboard(): Record<Turn, number> {
  try {
    const v = JSON.parse(localStorage.getItem(KEPT_KEYS) ?? "{}") as Partial<Record<Turn, unknown>>;
    const px = (n: unknown) => (typeof n === "number" && n > 100 && n < 1000 ? n : 0);
    return { up: px(v.up), side: px(v.side) };
  } catch {
    return { up: 0, side: 0 };
  }
}
export function keepKeyboard(v: Record<Turn, number>): void {
  try {
    localStorage.setItem(KEPT_KEYS, JSON.stringify(v));
  } catch {
    // Kept for this visit only.
  }
}
export function keptSet(): SetName {
  try {
    const v = localStorage.getItem(KEPT_SET);
    return SETS.find((s) => s.set === v)?.set ?? "keys";
  } catch {
    return "keys";
  }
}
export function keepSet(v: SetName): void {
  try {
    localStorage.setItem(KEPT_SET, v);
  } catch {
    // Kept for this visit only.
  }
}
