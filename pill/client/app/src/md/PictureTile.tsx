// The tile that stands where a picture is not shown (`design/app.css` `.limg-err`): its name, one line under it, and one
// button. A picture that could not be read, one too large to be read by itself, and, in low-bandwidth mode, one held until
// it is asked for and how far it has got since. The button is one whose word changes, so the focus stays on it. What it
// says and does is its caller's (`LocalImage.tsx`, an ask's media in `asks/ReviewBlocks.tsx`).

import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { readoutOf, sizeWords } from "../files/progress";
import type { StreamProgress } from "../files/progress";
import { StreamTrack } from "../kit/StreamProgressBar";
import type { HeldFacts } from "../lowBandwidth";
import { Ic } from "../ui";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/inbox";
import { joinFacts } from "../i18n/join";

/** What is known of one held, in words: `2880 × 1800` and `3.4 MB`, each only while it is known. */
export function heldWords(facts: HeldFacts | null | undefined): string[] {
  if (!facts) return [];
  return [facts.w && facts.h ? `${facts.w} × ${facts.h}` : "", facts.size !== null ? sizeWords(facts.size) : ""].filter(Boolean);
}
/** Its name for a screen reader, with what is known of it: `pricing.png, 2880 × 1800, 3.4 MB`. */
export const heldName = (name: string, facts: HeldFacts | null | undefined): string => joinFacts([name, ...heldWords(facts)]);
/** Its Load, for a screen reader: `Load pricing.png, 3.4 MB`. */
export const heldLoad = (name: string, facts: HeldFacts | null | undefined): string => (facts && facts.size !== null ? t("inbox.media.loadSized", { name, size: sizeWords(facts.size) }) : t("inbox.media.loadNamed", { name }));
/** Where a load asked for starts from: nothing of a size already known, or not known at all. */
export const heldStart = (facts: HeldFacts | null | undefined): StreamProgress | null => (facts && facts.size !== null ? { loaded: 0, total: facts.size } : null);

export function PictureTile(props: {
  name: string;
  /** The group's name for a screen reader: the name and what the tile says. */
  label: string;
  /** Why it is not shown (`data-why`). */
  why: string;
  /** Its second line in words; while it loads, how far it has got takes its place. */
  line: string;
  /** Not read or not drawn: the mark struck through. */
  off?: boolean;
  /** Its mark, where it stands for a clip or a recording: a picture's when left out. */
  icon?: string;
  /** In low-bandwidth mode: its button is as wide whatever its word, so Load, Cancel and Retry move nothing. */
  spared?: boolean;
  /** Loading as asked: how far, null while nothing is known of it. Undefined: not loading. */
  progress?: StreamProgress | null;
  /** Read again in place: its button dimmed and waiting. */
  busy?: boolean;
  /** Its button's word; none, and it has no button. */
  word?: string;
  /** Its button's name for a screen reader, where the word alone does not say it. */
  wordLabel?: string;
  onPress?: () => void;
  noteBase?: string;
  ref?: (el: HTMLElement) => void;
}): JSX.Element {
  const loading = () => props.progress !== undefined;
  return (
    <span
      ref={(el: HTMLElement) => props.ref?.(el)}
      class="limg-err"
      data-note-base={props.noteBase}
      role="group"
      aria-label={props.label}
      data-why={props.why}
      data-loading={loading() ? "" : undefined}
      data-spared={props.spared ? "" : undefined}
      aria-busy={props.busy ? "true" : undefined}
    >
      <Ic i={props.icon ?? (props.off ? "i-img-off" : "i-img")} class="limg-err-i" />
      <span class="limg-err-t">
        <span class="limg-err-n" title={props.name}>
          {props.name}
        </span>
        <Show
          when={loading()}
          fallback={
            <span class="limg-err-s">
              <Show when={props.line}>
                <bdi dir="ltr">{props.line}</bdi>
              </Show>
            </span>
          }
        >
          <span class="limg-err-p">
            <StreamTrack progress={props.progress ?? null} label={props.name} />
            <Show when={props.progress}>
              {(p) => (
                <span class="limg-err-s" aria-hidden="true">
                  <bdi dir="ltr">{readoutOf(p())}</bdi>
                </span>
              )}
            </Show>
          </span>
        </Show>
      </span>
      <Show when={props.word}>
        <span class="limg-err-a">
          <button
            type="button"
            class="limg-err-b"
            aria-label={props.wordLabel}
            aria-disabled={props.busy ? "true" : undefined}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              props.onPress?.();
            }}
          >
            {props.word}
          </button>
        </span>
      </Show>
    </span>
  );
}
