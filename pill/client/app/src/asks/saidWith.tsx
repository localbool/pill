// A sentence of the catalogs with something drawn in it (a name in its own `<bdi>`, a word in bold): the whole sentence is
// one key, so each language puts what is drawn where its own order has it. `t()` fills the sentence first, so the space
// Chinese takes beside a Latin name is there as in any other.

import { For } from "solid-js";
import type { JSX } from "@solidjs/web";
import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";

/** A label inside an English sentence takes small letters; Chinese has none, and its Latin names keep their own. */
export const midSentence = (label: string): string => (localeNow() === "en" ? label.toLowerCase() : label);

/** Marks `t()` looks through (`i18n/spacing.ts`), which no name holds two of: they stand round what is drawn. */
const EDGE = "\ufeff";
const STEP = "\u2060";

/** `text`, marked as the `at`th thing drawn in its sentence (from 0): what is given to `t()` in its place. */
export const marked = (at: number, text: string): string => `${EDGE}${STEP.repeat(at + 1)}${EDGE}${text.replaceAll(EDGE, "")}${EDGE}`;

/** A sentence filled with `marked` texts, in pieces: its own words (`at` null) and what is drawn, in order. Pure. */
export function piecesOf(said: string): Array<{ at: number | null; text: string }> {
  const out: Array<{ at: number | null; text: string }> = [];
  const parts = said.split(EDGE);
  for (let i = 0; i < parts.length; i++) {
    const own = parts[i]!;
    const mark = parts[i + 1];
    if (own) out.push({ at: null, text: own });
    if (mark === undefined || !/^\u2060+$/.test(mark)) continue;
    out.push({ at: mark.length - 1, text: parts[i + 2] ?? "" });
    i += 2;
  }
  return out;
}

/** The sentence drawn: `said` as `t()` filled it, each marked text drawn by its own `draw`. */
export function SaidWith(props: { said: string; draw: ReadonlyArray<(text: string) => JSX.Element> }): JSX.Element {
  return <For each={piecesOf(props.said)}>{(piece) => (piece.at === null ? piece.text : (props.draw[piece.at]?.(piece.text) ?? piece.text))}</For>;
}
