// A comment on a quote (in the quote's popover, `RichEditor.tsx`) or on a file's note (in place above the composer,
// waves/active #38259): what it is on stays in view above the words (the quoted passage, or the file and place), the
// words wrap and grow in a field of their own, typed or spoken: Save keeps them, Cancel and Escape leave them as they
// were, Remove takes the note off. A file's note stays open on a tap elsewhere (the transcript, the keys going down); a
// quote's popover closes on one, keeping changed words as a flush does.
//
// One open at a time per draft: opening another, or sending the message, first keeps what the open one holds
// (`flushNoteEdits`), so typed words are never lost to a switch or a send; never while its mic records (the switch or
// the send waits). Words typed and left open are kept with the draft as the composer keeps its own (another thread
// opened, the page hidden or left, the draft moved: `persistNoteEdits`), and Cancel still gives back what was there.

import { createEffect, createSignal, onCleanup, onSettled, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import { VoiceButton } from "../dictation/VoiceButton";
import { insertAt } from "../dictation/record";
import { VoiceBar, VoiceNotice, useVoiceHost } from "../dictation/voiceHost";
import { useTouchOnlyPointer } from "./composerKeys";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/threadBoot";

/** The tallest the words grow before they scroll in their field (`.nec-t`'s `max-height`). */
export const NOTE_FIELD_MOST = 160;

/** Who closed an editor: the member (Save, Cancel, a key), or a flush (another opened, a send): only the member's
 *  close gives the focus back to the row. */
export type CloseHow = "user" | "flush";

/** An open editor: the draft it writes to now, whether its mic records, and its keep-and-close and keep-only. */
interface OpenEditor {
  key: () => string;
  recording: () => boolean;
  commit: () => void;
  persist: () => void;
}

const editors = new Set<OpenEditor>();
const of = (draft: string) => [...editors].filter((e) => e.key() === draft);

/**
 * Keeps whatever the draft's open editors hold and closes them: before another note or quote opens, a quote's popover
 * is closed by a press elsewhere, and before the composer reads its words and notes to send. Unchanged ones just close. Refused (false,
 * nothing closed) while one of them records: the recording is the member's to finish first.
 */
export function flushNoteEdits(draft: string): boolean {
  const now = of(draft);
  if (now.some((e) => e.recording())) return false;
  for (const e of now) e.commit();
  return true;
}

/** Keeps what the draft's open editors hold, leaving them open and the focus where it is (the page hidden or left,
 *  another thread opened, the draft moved). */
export function persistNoteEdits(draft: string): void {
  for (const e of of(draft)) e.persist();
}

/** Grows a field to its words, up to `most`, then scrolls (WebKit has no `field-sizing: content`). */
export function growField(el: HTMLTextAreaElement, most = NOTE_FIELD_MOST): void {
  el.style.height = "auto";
  const h = el.scrollHeight + (el.offsetHeight - el.clientHeight);
  el.style.height = `${Math.min(h, most)}px`;
  el.style.overflowY = h > most ? "auto" : "hidden";
}

/** Whether a key in the field keeps the words: ⌘/Ctrl+Enter always; a plain Enter where `enterSaves` and a mouse. */
export function savesOnKey(e: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean; isComposing: boolean; keyCode?: number }, enterSaves: boolean, touchOnly: boolean): boolean {
  if (e.key !== "Enter" || e.isComposing || e.keyCode === 229 || e.altKey) return false;
  if (e.metaKey || e.ctrlKey) return true;
  return enterSaves && !touchOnly && !e.shiftKey;
}

export interface NoteEditProps {
  /** The draft the note is on, read as it is now (a draft moved to another place takes its open editor along). */
  draft: string;
  /** The words as kept. */
  value: string;
  /** What the note is on, drawn above the field: a citation's quote, a file's place. */
  context: JSX.Element;
  /** The field's name, as a screen reader says it. */
  label: string;
  /** What Remove says to a screen reader. */
  removeLabel: string;
  /** A plain Enter keeps the words (with a mouse): a citation's comment is one line when sent. */
  enterSaves?: boolean;
  /** Empty words may be saved (a citation without a comment); else Save waits for words, and Remove is beside it. */
  allowEmpty?: boolean;
  /**
   * Whether the field takes the focus as it opens (default yes). No for one a finger opened: the phone's keyboard is
   * raised only once the field itself is tapped.
   */
  autoFocus?: boolean;
  /** Keeps the words; `spoken`: some were dictated. Closes the editor. */
  onSave: (text: string, spoken: boolean, how: CloseHow) => void;
  /** Closes the editor, the words as they were. */
  onCancel: (how: CloseHow) => void;
  /** Takes the note off. */
  onRemove: () => void;
  /**
   * Keeps the words under `key` and leaves the editor open; `spoken` null: the words as they were when it opened, put
   * back (Cancel after a keep).
   */
  onPersist: (key: string, text: string, spoken: boolean | null) => void;
}

/** The editor itself: what it is on, the words, and Voice · Remove … Cancel · Save. */
export function NoteEditCard(props: NoteEditProps): JSX.Element {
  let card: HTMLDivElement | undefined;
  let field: HTMLTextAreaElement | undefined;
  let spoken = false;
  const voice = useVoiceHost();
  const touchOnly = useTouchOnlyPointer();
  // What it held as it opened: Cancel puts it back after a keep. The draft it writes to, followed as it moves.
  const original = untrack(() => props.value);
  let key = untrack(() => props.draft);
  // Typed words, as a signal: Save waits on them where empty words are not a note.
  const [typed, setTyped] = createSignal(original, { ownedWrite: true });
  const words = () => field?.value ?? typed();
  const dirty = () => words() !== props.value;
  const keepable = (text: string) => !!props.allowEmpty || !!text.trim();
  // Closed by the member or a flush: nothing more is kept as it goes.
  let closed = false;
  // Kept while open (persist): what Cancel has to put back.
  let persisted = false;
  const close = () => (closed = true);
  const save = (how: CloseHow = "user") => {
    // While the mic records or writes down, the bar has Done: nothing is kept from under it.
    if (voice.on() || !keepable(words())) return;
    close();
    props.onSave(words(), spoken, how);
  };
  const cancel = (how: CloseHow = "user") => {
    close();
    if (persisted) props.onPersist(key, original, null);
    props.onCancel(how);
  };
  const persist = (to = key) => {
    if (closed || !dirty() || !keepable(words())) return;
    persisted = true;
    props.onPersist(to, words(), spoken);
  };
  const entry: OpenEditor = {
    key: () => key,
    recording: () => voice.on(),
    // Another opened, a quote's popover pressed away, the message sent: words changed from what it opened with are kept,
    // unchanged ones just closed; emptied words where they are no note are left as they were. Judged against `original`,
    // never the store: a keep while open (the page hidden, the draft moved) already wrote the words there, and only the
    // member's own Cancel or Escape puts the old ones back.
    commit: () => {
      if (closed) return;
      if (words() !== original && keepable(words())) save("flush");
      else cancel("flush");
    },
    persist: () => persist(),
  };
  editors.add(entry);
  // The draft moved (`transferDraft` flushes first, so the words went with it) or another opened: what was typed is
  // kept where it was typed, and the editor follows the draft.
  createEffect(
    () => props.draft,
    (next) => {
      if (next === key) return;
      persist(key);
      key = next;
    },
  );
  onCleanup(() => {
    editors.delete(entry);
    // Gone without Save, Cancel or Remove (another thread opened, the screen left): what was typed is kept, unless a
    // recording was still under way (its words never landed).
    if (!voice.on()) persist();
  });
  // Words that land while the field is hidden under the bar are measured once it is back.
  createEffect(voice.on, (on) => {
    if (!on && field) growField(field);
  });
  onSettled(() => {
    if (!field) return;
    growField(field);
    if (props.autoFocus !== false) {
      field.focus({ preventScroll: true });
      const end = field.value.length;
      field.setSelectionRange(end, end);
    }
    // In view where it opened in place (a file's note in the strip); one in a popover stands where it was placed.
    if (!card?.closest(".upop")) card?.scrollIntoView?.({ block: "nearest" });
  });
  return (
    <div class="nec" role="group" aria-label={props.label} ref={(el) => (card = el)}>
      <div class="nec-c">{props.context}</div>
      <div class={{ "nec-f": true, "vcb-rec": voice.on() }} data-voice-phase={voice.on() ? voice.phase() : undefined}>
        <textarea
          class="nec-t"
          rows="2"
          aria-label={props.label}
          placeholder={t("threadBoot.message.comment")}
          autocomplete="off"
          ref={(el) => {
            field = el;
            // The words at once, so nothing that reads them before the first paint sees an empty field.
            el.value = original;
          }}
          onInput={(e) => (growField(e.currentTarget), setTyped(e.currentTarget.value), voice.clearNotice())}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.isComposing && !voice.on()) {
              e.preventDefault();
              e.stopPropagation();
              return cancel();
            }
            if (savesOnKey(e, !!props.enterSaves, touchOnly())) {
              e.preventDefault();
              save();
            }
          }}
        />
        <div class="nec-a">
          <VoiceButton
            id={voice.mic}
            quiet
            onText={(w) => {
              if (!field) return;
              insertAt(field, w);
              setTyped(field.value);
              spoken = true;
              growField(field);
              field.focus();
            }}
          />
          <button
            type="button"
            class="btn ghost nec-rm"
            aria-label={props.removeLabel}
            onClick={() => {
              close();
              props.onRemove();
            }}
          >
            <Ic i="i-trash" class="ic s" />
            <span>{t("threadBoot.message.remove")}</span>
          </button>
          <span class="nec-sp" />
          <button type="button" class="btn ghost nec-no" onClick={() => cancel()}>
            {t("threadBoot.message.cancel")}
          </button>
          <button type="button" class="btn pri nec-ok" disabled={!keepable(typed())} onClick={() => save()}>
            {t("threadBoot.message.save")}
          </button>
        </div>
        <VoiceBar host={voice} field={() => field} />
      </div>
      <VoiceNotice host={voice} class="nec-vcw" />
    </div>
  );
}
