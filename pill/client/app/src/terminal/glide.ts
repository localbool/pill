// A finger's way through the scrollback, to the pixel: where it stands between two lines (`part`, drawn as a shift of
// the rows), and how it goes on once the finger lifts, slowing by 0.998 a millisecond. Pure: pixels and times are passed
// in, lines come out.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/terminal";

/** What is left of the speed after each millisecond. */
export const DECAY = 0.998;
/** The finger's speed is read over its last moves, this far back. */
export const SPEED_OVER_MS = 80;
/** Slower than this (px a ms) it has stopped; slower than `START` as the finger lifts, it never goes on. */
export const STOP_SPEED = 0.03;
export const START_SPEED = 0.1;
/** From stopping between two lines to standing on one. */
export const SETTLE_MS = 120;

/** Where the view stands: `row` the first line shown, `part` how much of it (px) is above the top. */
export interface At {
  row: number;
  part: number;
}

/** `px` from the scrollback's start, as a line and a part of one, held between the start and the last (`end`). */
export function atOf(px: number, line: number, end: number): At {
  const held = Math.max(0, Math.min(px, end * line));
  const row = Math.min(end, Math.floor(held / line + 1e-6));
  return { row, part: Math.max(0, held - row * line) };
}

/** The finger's moves, for its speed as it lifts. */
export class Speed {
  private seen: { y: number; at: number }[] = [];

  move(y: number, at: number): void {
    this.seen.push({ y, at });
    while (this.seen.length > 2 && at - this.seen[0]!.at > SPEED_OVER_MS) this.seen.shift();
  }

  /** Px a ms, down the screen positive, as of `at`: 0 once the finger has stood still. */
  of(at: number): number {
    const [first, last] = [this.seen[0], this.seen.at(-1)];
    if (!first || !last || at - last.at > SPEED_OVER_MS || last.at - first.at < 1) return 0;
    return (last.y - first.y) / (last.at - first.at);
  }

  clear(): void {
    this.seen = [];
  }
}

/** How far a speed carries in `ms`, and what is left of it. */
export function glideBy(speed: number, ms: number): { px: number; speed: number } {
  const left = speed * DECAY ** ms;
  return { px: (left - speed) / Math.log(DECAY), speed: left };
}

/** A word's place in a line of cells: the characters around `col` that no separator breaks, or `col` alone on one. */
export function wordAt(cells: readonly string[], col: number, separators = " ()[]{}',\"`"): { from: number; to: number } {
  const breaks = (i: number) => cells[i] === undefined || cells[i] === " " || (cells[i] !== "" && separators.includes(cells[i]!));
  if (breaks(col)) return { from: col, to: col + 1 };
  let from = col;
  let to = col + 1;
  while (from > 0 && !breaks(from - 1)) from--;
  while (to < cells.length && !breaks(to)) to++;
  return { from, to };
}

/** The cells from `word` to `cell`, both whole, whichever way the finger went (each counted from the first cell of all). */
export function spanOf(word: { from: number; to: number }, cell: number): { from: number; to: number } {
  return { from: Math.min(word.from, cell), to: Math.max(word.to, cell + 1) };
}

/** What is selected, in few words: its lines, or a single line's characters. */
export function selectedWords(text: string): string {
  const lines = text.replace(/\r?\n$/, "").split(/\r?\n/).length;
  if (lines > 1) return t("terminal.foot.lines", { n: lines });
  const n = [...text.replace(/\r?\n$/, "")].length;
  return n === 1 ? t("terminal.foot.charOne") : t("terminal.foot.charMany", { n });
}
