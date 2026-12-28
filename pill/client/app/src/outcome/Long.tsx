// Long words on an outcome or a task: its title as written (a line break kept, never a run of empty lines), and
// its statement or brief as Markdown, folded to a few lines when long, so the tasks under it stay in sight.

import { Show, createEffect, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Words } from "../md/Words";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/project";

/**
 * A title as it is drawn: each line trimmed and empty ones dropped, so a title written over two lines shows as two
 * (where it is drawn `white-space: pre-line`) and one that was pasted with blank lines does not stretch a row.
 */
export const lines = (s: string): string =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");

/** How much of long words is shown folded (seven lines), and how much more there must be to fold (two more). */
const FOLD = 140;
const SLACK = 40;

let seq = 0;

/**
 * Markdown words that fold when long: whole when they are a few lines, else cut at `foldHeight` (`FOLD`) under a fade,
 * with Show more and Show less; they fold only when `slack` (`SLACK`) more is hidden. `reset`: folded again when it
 * changes (another outcome in the same screen). An outcome's statement folds to two or three lines (56 and 20), so its
 * tasks lead the screen.
 */
export function LongText(props: { text: string; class: string; reset?: string; foldHeight?: number; slack?: number }): JSX.Element {
  const id = `lt-${++seq}`;
  const [long, setLong] = createSignal(false);
  const [open, setOpen] = createSignal(false);
  let inner: HTMLDivElement | undefined;
  let toggle: HTMLButtonElement | undefined;
  let watch: ResizeObserver | undefined;
  const fold = () => props.foldHeight ?? FOLD;
  const measure = () => inner && setLong(inner.offsetHeight > fold() + (props.slack ?? SLACK));
  onSettled(() => {
    measure();
    if (inner && typeof ResizeObserver === "function") {
      watch = new ResizeObserver(measure);
      watch.observe(inner);
    }
    return () => watch?.disconnect();
  });
  createEffect(
    () => props.reset,
    () => {
      setOpen(false);
    },
  );
  const flip = () => {
    const was = open();
    setOpen(!was);
    // Folded again from far down: the toggle stays where the eye is.
    if (was) requestAnimationFrame(() => toggle?.scrollIntoView({ block: "nearest" }));
  };
  return (
    <div class={`ltx ${props.class}`} data-long={long() ? "" : undefined} data-open={open() ? "" : undefined} style={{ "--ltx-fold": `${fold()}px` }}>
      {/* Folded, a link or a code block reached by Tab opens it: nothing focused is ever under the fade. */}
      <div class="ltxb" id={id} onFocusIn={() => long() && !open() && setOpen(true)}>
        <div class="ltxi" ref={(el) => (inner = el)}>
          <Words text={props.text} id={id} />
        </div>
      </div>
      <Show when={long()}>
        <button type="button" class="lk ltxm" aria-expanded={open() ? "true" : "false"} aria-controls={id} ref={(el) => (toggle = el)} onClick={flip}>
          {open() ? t("project.w.showLess") : t("project.w.showMore")}
        </button>
      </Show>
    </div>
  );
}
