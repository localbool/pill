// One code block (K1; rulings 16, 24 and 31). A flat panel, 12px round, no border. A header of --u-tap + 8px holds the
// name, an optional second line, and Copy at its end; the thread's plain output is the same frame with no header
// (`bare`). A bare block named for what it copies (`copyLabel`: a pairing link, a line to run) keeps its Copy, at the
// block's top end beside the first line; a bare block with no `copyLabel` (a job's command) has none. Numbered lines
// sit in a sticky gutter on request. A long block shows 24 lines, then "Show all N lines", then "Show less"; the
// compact size (a routine's page) shows 8 lines when there are more than 12; a live job shows its last lines,
// everything else its first.
//
// Copy answers in place (ruling 31): its icon becomes a check for two seconds at the same width, with a polite
// announcement, and no toast on success. A failure is one toast: "Copying did not work. Select it and copy by hand."

import { For, Show, createMemo, createSignal, onCleanup } from "solid-js";
import type { JSX } from "@solidjs/web";
import { copyText } from "../clipboard";
import { Ic } from "../ui";
import { t } from "../i18n/t";
import { AFTER_MS, copiedWord, copyFailedWord, cutLines, showAllLines } from "./say";

export { cutLines, showAllLines };
import { toast } from "./Toast";
import { Btn } from "./Button";
import "./frame";

/**
 * The Copy icon button: named for what it copies ("Copy code", "Copy the script"). `say`: where "Copied" is said, for
 * a button inside a pane that holds no live region of its own (a thread's column: the app's announcer); left out, the
 * button says it itself, politely.
 */
export function CopyButton(props: { text: () => string; label?: string; class?: string; say?: (words: string) => void }): JSX.Element {
  const [done, setDone] = createSignal(false);
  const [said, setSaid] = createSignal("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const copy = async () => {
    const ok = await copyText(props.text());
    if (!ok) {
      toast(copyFailedWord());
      return;
    }
    setDone(true);
    if (props.say) props.say(copiedWord());
    else setSaid(copiedWord());
    clearTimeout(timer);
    timer = setTimeout(() => {
      setDone(false);
      setSaid("");
    }, AFTER_MS);
  };
  const name = () => props.label ?? t("common.kit.copyCode");
  return (
    <button type="button" class={props.class ? `u-ib u-copy ${props.class}` : "u-ib u-copy"} aria-label={name()} title={done() ? copiedWord() : name()} data-done={done() ? "" : undefined} onClick={() => void copy()}>
      <Ic i={done() ? "i-check" : "i-copy"} class="u-ic" />
      <Show when={!props.say}>
        <span class="u-sr" role="status" aria-live="polite">
          {said()}
        </span>
      </Show>
    </button>
  );
}

export interface CodeProps {
  code: string;
  /** The header's name; left out with `bare`, there is no header. */
  title?: string;
  /** A second line under the name (a caption). */
  sub?: string;
  /** No header: the thread's plain output. */
  bare?: boolean;
  /** Numbered lines in a sticky gutter. */
  numbered?: boolean;
  /** The first line's number, when the block is a part of something longer. */
  from?: number;
  /** Copy's name ("Copy the script"); left out, "Copy code". On a `bare` block it is what draws Copy at all. */
  copyLabel?: string;
  compact?: boolean;
  live?: boolean;
  /** Wrap long lines at any character instead of scrolling sideways: a one-line token to read and copy whole (a
   *  pairing link), never code whose line breaks mean something. */
  wrap?: boolean;
  /** The block's name for a screen reader, where there is no header to name it. */
  label?: string;
  class?: string;
}

export function Code(props: CodeProps): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const lines = createMemo(() => props.code.replace(/\n$/, "").split("\n"));
  const cut = createMemo(() => cutLines(lines().length, open(), { compact: props.compact, live: props.live }));
  const shownLines = () => lines().slice(cut().from, cut().to);
  const digits = () => String((props.from ?? 1) + lines().length - 1).length;
  const bareCopy = () => !!props.bare && !!props.copyLabel;
  return (
    <figure
      class={props.class ? `u-code u-kit ${props.class}` : "u-code u-kit"}
      data-lines={props.numbered ? "" : undefined}
      data-wrap={props.wrap ? "" : undefined}
      data-copy={bareCopy() ? "" : undefined}
      aria-label={props.bare || !props.title ? props.label : undefined}
      style={{ "--u-code-from": String((props.from ?? 1) - 1 + cut().from), "--u-code-digits": String(digits()) }}
    >
      <Show when={!props.bare}>
        <div class="u-code-h">
          <span class="u-code-t">
            <Show when={props.title}>
              <span class="u-code-n">{props.title}</span>
            </Show>
            <Show when={props.sub}>
              <span class="u-code-s">{props.sub}</span>
            </Show>
          </span>
          <CopyButton text={() => props.code} label={props.copyLabel} />
        </div>
      </Show>
      <div class="u-code-b" tabindex={0} role="group" aria-label={props.title ?? props.label ?? t("common.kit.code")}>
        <pre>
          <code>
            {/* Each line inline, ended by a real newline: a block copied by hand is the code and nothing else. */}
            <For each={shownLines()}>
              {(l, i) => (
                <>
                  <span class="u-code-l">{l}</span>
                  {i() < shownLines().length - 1 ? "\n" : ""}
                </>
              )}
            </For>
          </code>
        </pre>
      </div>
      {/* After the body, so it is read (and tabbed to) after what it copies; the grid sets it at the top end. */}
      <Show when={bareCopy()}>
        <CopyButton text={() => props.code} label={props.copyLabel} />
      </Show>
      <Show when={cut().cut || open()}>
        <div class="u-code-more">
          <Btn kind="quiet" aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
            {open() ? t("common.showLess") : showAllLines(lines().length)}
          </Btn>
        </div>
      </Show>
    </figure>
  );
}

/**
 * Wrap and its undoing, beside a block's Copy: long lines wrap at any character instead of scrolling sideways. A toggle
 * (`aria-pressed`), its name the same either way, its title what a press does next; on, it stands on the step.
 */
export function WrapButton(props: { wrapped: () => boolean; onToggle: () => void; label?: string; class?: string }): JSX.Element {
  return (
    <button
      type="button"
      class={props.class ? `u-ib u-wrap ${props.class}` : "u-ib u-wrap"}
      aria-label={props.label ?? t("common.kit.wrapLines")}
      aria-pressed={props.wrapped() ? "true" : "false"}
      title={props.wrapped() ? t("common.kit.unwrapLines") : t("common.kit.wrapLines")}
      data-on={props.wrapped() ? "" : undefined}
      onClick={() => props.onToggle()}
    >
      <Ic i="i-wrap" class="u-ic" />
    </button>
  );
}
