// How tall a turn not drawn yet is likely to be, from what it holds and how wide the pane is: no page read for it. The
// long thread's list (virtual.ts) stands each turn not measured yet by it, so the spacer above the turns drawn is near
// what they come to once drawn, and scrolling up through a long thread draws them with little to take up. Erring a
// little tall: what the spacer is short of is taken from it, what it has over is given back once the scroll rests.

import type { Block, Turn } from "./blocks";

/** What one turn adds to the list beyond its own box (the grid's gap and a turn's margin: virtual.ts `BETWEEN`). */
const BETWEEN = 20;
/** Between two blocks of a reply (board 9a `.ag` gap). */
const GAP = 12;
/** Reading words: a line's height, and the width of a character on average (px; `--t-read`, 14/22 to 15/24). */
const LINE = 23;
const CHAR = 7.4;
/** Code, output: a line's height (never wrapped: a long one scrolls sideways), and a block's padding. */
const CODE_LINE = 20;
const CODE_PAD = 24;
/** The pane's padding and scrollbar beside the turns (px), and its width before it is laid out. */
const PANE_PAD = 24;
const WIDTH = 720;
/** A message's bubble: at most this wide, its share of the pane, and its padding. */
const ME_MAX = 560;
const ME_SHARE = 0.88;
const ME_PAD_X = 32;
const ME_PAD_Y = 24;
/** A file sent with a message, as its chip or picture is drawn. */
const FILE = 64;
/** Erring tall, by this share. */
const OVER = 1.08;
/** The widths a turn is worked out for, in steps this wide (px). */
const STEP = 16;
/** Words past this many characters are taken as they average so far: a huge reply is not read through for a guess. */
const READ_MAX = 40_000;

/** How tall `text` is drawn as markdown `width` wide (px). */
export function textHeight(text: string, width: number): number {
  const cols = Math.max(16, Math.floor(Math.max(1, width) / CHAR));
  const cut = text.length > READ_MAX ? text.slice(0, READ_MAX) : text;
  let h = 0;
  let code = false;
  let gap = false;
  for (const raw of cut.split("\n")) {
    const line = raw.trimEnd();
    if (/^\s*(```|~~~)/.test(line)) {
      // A fence: its padding and the gap before it once, on the way in.
      if (!code) h += CODE_PAD + (h > 0 ? GAP : 0);
      code = !code;
      gap = false;
      continue;
    }
    if (code) {
      h += CODE_LINE;
      continue;
    }
    if (line.trim() === "") {
      gap = h > 0;
      continue;
    }
    if (gap) h += GAP;
    gap = false;
    if (/^\s*#{1,6}\s/.test(line)) h += 30;
    else if (/^\s*\|/.test(line)) h += /^\s*\|[\s:|-]+\|?\s*$/.test(line) ? 0 : 36;
    else h += Math.max(1, Math.ceil(line.length / cols)) * LINE;
  }
  if (text.length > cut.length && cut.length > 0) h *= text.length / cut.length;
  return Math.max(LINE, h);
}

/** How tall one block of a reply is drawn `width` wide (px). */
function blockHeight(b: Block, width: number): number {
  switch (b.kind) {
    case "text":
      return textHeight(b.text, width);
    case "work":
      // A run of work folds into one row; opened, a row an item.
      return b.open ? 36 + Math.min(b.items.length, 40) * 28 : 36;
    case "agent":
      return 104;
    case "ask":
      return 180;
    case "changes":
      return 76;
    case "note":
    case "compaction":
      return 36;
    case "helper":
      return 56;
    case "background":
    case "discussion":
      return 30;
    case "integration_suggest":
    case "integration_request":
      return 160;
    default:
      // A question between threads, its answer, a second opinion: a card.
      return 140;
  }
}

/** How tall `turn` is likely to be drawn in a pane `width` wide, with what one turn adds to the list (px). */
export function turnHeight(turn: Turn, width: number): number {
  const w = Math.max(200, (width > 0 ? width : WIDTH) - PANE_PAD);
  let h: number;
  switch (turn.kind) {
    case "me": {
      const inner = Math.min(ME_MAX, w * ME_SHARE) - ME_PAD_X;
      const text = turn.text.trim() ? textHeight(turn.text, inner) : 0;
      const files = Math.min(turn.files?.length ?? 0, 6) * FILE;
      h = text || files ? text + files + ME_PAD_Y : 0;
      break;
    }
    case "sys":
    case "agent":
      h = 36;
      break;
    case "divider":
      h = 44;
      break;
    case "ag": {
      // Its line above (who answered, when), then its blocks a gap apart.
      h = 24;
      for (const b of turn.blocks) h += GAP + blockHeight(b, w);
      break;
    }
    default:
      h = 60;
  }
  return Math.round(h * OVER) + BETWEEN;
}

/** What a turn holds, as far as its height goes: the same turn drawn the same way is not guessed again. */
function shape(turn: Turn): string {
  switch (turn.kind) {
    case "me":
      return `me:${turn.text.length}:${turn.files?.length ?? 0}`;
    case "ag": {
      let s = `ag:${turn.blocks.length}`;
      for (const b of turn.blocks) s += b.kind === "text" ? `:t${b.text.length}` : b.kind === "work" ? `:w${b.open ? b.items.length : 0}` : `:${b.kind[0]}`;
      return s;
    }
    default:
      return turn.kind;
  }
}

/**
 * `turnHeight`, kept by turn and width: a thread's turns are made anew as each piece streams in, and the guesses for the
 * thousands above the screen are not worked out again for it.
 */
export function turnEstimator(): (turn: Turn, width: number) => number {
  const known = new Map<string, { shape: string; width: number; h: number }>();
  return (turn, at) => {
    // In steps of 16px (as the list asks, virtual.ts `estimateWidth`): a pane resized a pixel at a time works out no turn
    // again until it crossed one.
    const width = at > 0 ? Math.max(STEP, Math.round(at / STEP) * STEP) : at;
    const s = shape(turn);
    const was = known.get(turn.key);
    if (was && was.width === width && was.shape === s) return was.h;
    const h = turnHeight(turn, width);
    known.set(turn.key, { shape: s, width, h });
    return h;
  };
}
