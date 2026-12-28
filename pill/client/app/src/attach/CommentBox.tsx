// The one place a comment is written, wherever it is anchored: words typed
// or spoken (the mic is Dictation's), Add to put it on the message being
// written, Cancel or Escape to leave it. Where adding waits on the hub (a
// note on a page), the words stay until it is taken: refused (`false`), they
// are there to send again, never lost; while it is sent, a second Add waits.

import { createSignal, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { VoiceButton } from "../dictation/VoiceButton";
import { insertAt } from "../dictation/record";
import { VoiceBar, VoiceNotice, useVoiceHost } from "../dictation/voiceHost";
import { shouldSubmitOnEnter, useTouchOnlyPointer } from "../thread/composerKeys";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/thread";
import "../i18n/catalogs/en/threadBoot";

/** `noun`: what is written, as the box names it ("Comment" on a message, "Note" on a page or a picture under review). */
export function CommentBox(props: {
  where: string;
  /** False, or a promise of false: not taken, and the words stay. */
  onAdd: (text: string, voice: boolean) => void | boolean | Promise<void | boolean>;
  onCancel: () => void;
  class?: string;
  noun?: "Comment" | "Note";
  /** What the comment is on, for the mic: where it is spoken from. */
  project?: string;
  thread?: string;
  /** The comment's target is all there is: the mic never takes the screen's. */
  scoped?: boolean;
  /** Words already written (and whether any were spoken), when a box is drawn again for a comment still open. */
  initialText?: string;
  initialSpoken?: boolean;
  /** Told the words as they change, so whoever holds the box can draw it again with them. */
  onDraftChange?: (text: string, spoken: boolean) => void;
}): JSX.Element {
  const noun = () => t(props.noun === "Note" ? "thread.attach.note.word" : "thread.attach.comment.word");
  let field: HTMLTextAreaElement | undefined;
  // What is written is told on as it changes, from the values written (a signal read straight after it is set may
  // still give the one before).
  let now = { text: untrack(() => props.initialText) ?? "", spoken: untrack(() => props.initialSpoken) ?? false };
  const [text, setTextNow] = createSignal(now.text);
  const [spoken, setSpokenNow] = createSignal(now.spoken);
  const setText = (words: string) => {
    now = { ...now, text: words };
    setTextNow(words);
    props.onDraftChange?.(now.text, now.spoken);
  };
  const setSpoken = (on: boolean) => {
    now = { ...now, spoken: on };
    setSpokenNow(on);
    props.onDraftChange?.(now.text, now.spoken);
  };
  const [saving, setSaving] = createSignal(false);
  const touchOnly = useTouchOnlyPointer();
  // Spoken, the bar takes the field's place and its buttons', what it is on staying above it.
  const voice = useVoiceHost();
  let disposed = false;
  onCleanup(() => (disposed = true));
  const add = async () => {
    const typed = text().trim();
    // While the mic records or writes down, Enter belongs to the bar (Done): nothing is added from under it.
    if (!typed || saving() || voice.on()) return;
    setSaving(true);
    let taken: void | boolean = undefined;
    try {
      taken = await props.onAdd(typed, spoken());
    } catch {
      taken = false;
    } finally {
      if (!disposed) setSaving(false);
    }
    // A box its host closed while the note was added (and one drawn in its place, with words of its own) is gone: it
    // says nothing more, so its emptying never reaches the words its host now holds for the next one.
    if (disposed || taken === false) return;
    // Taken: the box empties, unless more was typed while it was sent (that stays).
    if (text().trim() !== typed) return;
    setText("");
    setSpoken(false);
  };
  return (
    <form
      class={`cmb ${props.class ?? ""}${voice.on() ? " vcb-rec" : ""}`}
      data-voice-phase={voice.on() ? voice.phase() : undefined}
      aria-label={t(props.noun === "Note" ? "thread.attach.note.on" : "threadBoot.attach.comment.on", { where: props.where })}
      onSubmit={(e) => (e.preventDefault(), void add())}
      onKeyDown={(e) => {
        // Escape while it records is the recording's (dropped, the words kept; or a menu's over it); the next one
        // leaves the box.
        if (e.key === "Escape" && !voice.on()) (e.preventDefault(), e.stopPropagation(), props.onCancel());
      }}
    >
      <span class="cmw q one">{props.where}</span>
      <textarea
        rows="2"
        aria-label={noun()}
        placeholder={noun()}
        value={text()}
        ref={(el) => ((field = el), queueMicrotask(() => el.focus()))}
        onInput={(e) => (setText(e.currentTarget.value), voice.clearNotice())}
        enterkeyhint={touchOnly() ? "enter" : undefined}
        onKeyDown={(e) => {
          // On a phone Enter starts a new line and Add adds (`composerKeys.ts`).
          if (shouldSubmitOnEnter(e, touchOnly())) (e.preventDefault(), void add());
        }}
      />
      <span class="cma">
        <VoiceButton
          id={voice.mic}
          quiet
          thread={props.thread}
          project={props.project}
          scoped={props.scoped}
          onText={(words) => {
            if (field) setText(insertAt(field, words));
            else setText(`${now.text} ${words}`.trim());
            setSpoken(true);
          }}
        />
        <button type="button" class="btn ghost" onClick={() => props.onCancel()}>
          {t("thread.attach.comment.cancel")}
        </button>
        <button type="submit" class="btn pri" disabled={!text().trim() || saving()}>
          {t(props.noun === "Note" ? "thread.attach.note.add" : "thread.attach.comment.add")}
        </button>
      </span>
      <VoiceBar host={voice} field={() => field} />
      <VoiceNotice host={voice} />
    </form>
  );
}
