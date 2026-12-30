// The small parts every drawer is made of: a fact, a pill, a list that shows its first rows, a block that shows its
// first lines.

import { For, Show, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { copyText } from "../../../clipboard";
import { Ic } from "../../../ui";
import { outputClip } from "../../blocks";
import type { Fact, RowChip } from "../types";
import { W } from "../words";

/** The collapsed line's chip: what it was about, then how much came back. Where both do not fit, what it was about is left
 * out whole, never cut (`.na-chip`). Read out with the line it is on. */
export function LineChip(props: { chip: RowChip }): JSX.Element {
  return (
    <Show when={props.chip.delta} fallback={
      <span class="na-chip">
        <Show when={props.chip.target}>{(t) => <span class="na-chip-t"><bdi>{t()}</bdi></span>}</Show>
        <Show when={props.chip.count}>{(c) => <span class="na-chip-n"><bdi>{c()}</bdi></span>}</Show>
      </span>
    }>
      {(d) => (
        <span class="na-chip">
          <span class="na-chip-n">
            <Delta added={d().added} removed={d().removed} />
          </span>
        </span>
      )}
    </Show>
  );
}

/** A change's lines, as Git writes them; said in words to who hears them. */
export function Delta(props: { added: number; removed: number }): JSX.Element {
  return (
    <span class="na-delta" dir="ltr">
      <span class="na-add" aria-hidden="true">{`+${props.added}`}</span>
      <span class="na-del" aria-hidden="true">{`−${props.removed}`}</span>
      <span class="sr">{`${W.added(props.added)}, ${W.removed(props.removed)}`}</span>
    </span>
  );
}

/** What it was given, each its name and its value. */
export function Facts(props: { facts: Fact[] }): JSX.Element {
  return (
    <For each={props.facts}>
      {(f) => (
        <span class="na-fact">
          <Show when={f.k}>
            <span class="na-k">{f.k}</span>
          </Show>
          <Show when={f.mono} fallback={<bdi class="na-v">{f.v}</bdi>}>
            <bdi class="na-v na-mono" dir="ltr">{f.v}</bdi>
          </Show>
        </span>
      )}
    </For>
  );
}

/** A quiet pill under a list or a block: the rest of it, or less again. */
export function More(props: { open: boolean; all: string; onPress: () => void }): JSX.Element {
  return (
    <button type="button" class="na-btn na-more" aria-expanded={props.open ? "true" : "false"} onClick={() => props.onPress()}>
      {props.open ? W.less : props.all}
    </button>
  );
}

/** The first `most` of a list and the rest a tap away; one or two past it are simply shown. */
export function useFirst<T>(rows: () => readonly T[], most: number) {
  const [open, setOpen] = createSignal(false);
  const long = createMemo(() => rows().length > most + 2);
  const shown = createMemo(() => (long() && !open() ? rows().slice(0, most) : rows()));
  return { shown, long, open, toggle: () => setOpen(!open()) };
}

/** Copies a block whole, and says so in its place for a moment. */
export function Copy(props: { text: string }): JSX.Element {
  const [done, setDone] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const press = async () => {
    const ok = await copyText(props.text);
    clearTimeout(timer);
    setDone(ok);
    if (ok) timer = setTimeout(() => setDone(false), 1600);
  };
  return (
    <button type="button" class="na-btn na-copy" onClick={() => void press()}>
      <Ic i={done() ? "i-check" : "i-copy"} class="ic s" />
      {done() ? W.copied : W.copy}
    </button>
  );
}

/** Words as a program wrote them, cut to a screen: its last lines where `tail`, as a command says how it went there. */
export function Block(props: { text: string; most?: number; tail?: boolean; prompt?: boolean }): JSX.Element {
  const [all, setAll] = createSignal(false);
  const clip = createMemo(() => outputClip(props.text, props.tail === true, props.most ?? 12));
  return (
    <div class="na-code">
      <pre class="na-pre" data-prompt={props.prompt ? "" : undefined} dir="ltr">
        {all() ? props.text : clip().text}
      </pre>
      <Show when={clip().cut}>
        <More open={all()} all={W.allLines(clip().lines)} onPress={() => setAll(!all())} />
      </Show>
    </div>
  );
}
