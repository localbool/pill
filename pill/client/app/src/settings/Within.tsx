// A sentence with a part of it drawn (a name in bold, a link): the sentence is one key, so each language puts that part
// where its own order has it, spaced as `t()` spaces any value.
//
//   <Within words={t("fleet.overlay.typeToConfirm", { words: asPart(name) })} draw={(v) => <b>{v}</b>} />

import { For, createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";

/** A value of `t()` that `Within` draws. The marks are the unseen ones `t()` spaces through, and are never drawn. */
export const asPart = (value: string): string => `\u2068${value.replace(/[\u2068\u2069]/g, "")}\u2069`;

/** `words` with each `asPart` value in them drawn by `draw`, in the order the sentence has them. */
export function Within(props: { words: string; draw: (value: string) => JSX.Element }): JSX.Element {
  const parts = createMemo(() => props.words.split(/(\u2068[^\u2069]*\u2069)/).filter(Boolean));
  return <For each={parts()}>{(part) => (part.startsWith("\u2068") ? props.draw(part.slice(1, -1)) : part)}</For>;
}
