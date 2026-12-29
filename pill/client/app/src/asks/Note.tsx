// The note beside an answer, and the context above an ask (Asks v2). Add a note opens a field under the part, typed
// or spoken; whatever answers the part next (Approve, Choose, Send, Always, Not now) takes the note with it, and the
// asker reads it under that answer. Answer in words stays its own thing: it replaces the choice, a note goes with it.
// The note is kept outside the card (`held.ts`), so the card and the ask's own screen share it and a refusal keeps it.

import { Show, createEffect, createSignal, onSettled, untrack } from "solid-js";
import { useParked } from "../thread/parked";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { Words as MdWords } from "../md/Words";
import { VoiceButton } from "../dictation/VoiceButton";
import { VoiceBar, VoiceNotice, useVoiceHost } from "../dictation/voiceHost";
import { DictatedNote } from "../dictation/DictatedBadge";
import { readDictationSignature } from "../dictation/signature";
import { insertAt } from "../dictation/record";
import { useRow } from "../sync";
import { Ic, str } from "../ui";
import { heldOf, hold } from "./held";
import { LEAD_LINES, takesNote } from "./lead";
import { NoteChips, NoteClip, SavedAttached, noteZone } from "./NoteAttach";
import { putNoteAway } from "./noteAttach";
import { carriesNote, savedNoteFiles, savedRefs } from "./noteWords";
import { isLockedSpendPart } from "./vaultLocked";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/asks";

/** Whether the part's note field is open (set, even empty), or its comment carries a file or a reference. */
export const noting = (ask: string, part: string) => heldOf(ask, part).note !== undefined || carriesNote(heldOf(ask, part));

/** The surface a note was opened from (a card, a sheet): only its field takes the focus. */
export const SURFACE = "article.ask, .sheet";
let opened: { key: string; from: Element | null } | null = null;

/** Whether a part takes a comment now: never one the Vault password answers, whose command carries none (`vault.unlock_for_ask`). */
const takes = (part: Row): boolean => takesNote(str(((part.spec ?? {}) as Row).kind)) && !isLockedSpendPart(part);

/** Opens the note field for a part that takes one. */
export function NoteToggle(props: { ask: string; part: Row }): JSX.Element {
  const id = () => str(props.part.id);
  return (
    <Show when={takes(props.part) && !noting(props.ask, id())}>
      <button
        type="button"
        class="lk anote-o"
        onClick={(e) => {
          opened = { key: `${props.ask}:${id()}`, from: e.currentTarget.closest(SURFACE) };
          hold(props.ask, id(), { note: "" });
        }}
      >
        <Ic i="i-note" class="ic s" />
        {/* A phone's card draws the icon alone (ask-stage.css), these words its name still. */}
        <span class="anote-ow">{t("asks.view.addComment")}</span>
      </button>
    </Show>
  );
}

/** The note field: typed or spoken, kept as it is typed, put away with its ×. */
export function NoteField(props: { ask: string; part: Row }): JSX.Element {
  return (
    <Show when={takes(props.part) && noting(props.ask, str(props.part.id))}>
      <NoteBox ask={props.ask} part={str(props.part.id)} />
    </Show>
  );
}

/**
 * The open field itself, with what the comment carries: Attach, a paste or a drop of files or references, and their
 * chips under it. Its ref only takes the element; what follows the note and the focus run as it mounts.
 */
function NoteBox(props: { ask: string; part: string }): JSX.Element {
  let field: HTMLTextAreaElement | undefined;
  const ask = useRow("ask", () => props.ask);
  const [said, setSaid] = createSignal("", { ownedWrite: true });
  const zone = noteZone({ ask: () => props.ask, part: () => props.part, said: setSaid });
  // Spoken, the bar takes the comment's row over: the field stays, hidden, with what was typed.
  const voice = useVoiceHost();
  // Emptied, the comment is no longer a spoken one.
  const keep = (v: string) => hold(props.ask, props.part, v.trim() || heldOf(props.ask, props.part).words?.trim() ? { note: v } : { note: v, dictated: undefined });
  const grow = (el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
    el.style.overflowY = el.scrollHeight > 160 ? "auto" : "hidden";
  };
  // Words that land while the field is hidden under the bar are measured once it is back.
  createEffect(voice.on, (on) => {
    if (!on && field) grow(field);
  });
  // The same part can be open twice (its card, in two places): each field shows what the other typed.
  createEffect(
    () => heldOf(props.ask, props.part).note ?? "",
    (v) => {
      if (!field) return;
      if (field.value !== v) field.value = v;
      grow(field);
    },
  );
  // Opened from this surface (its card), it takes the focus; the other one does not.
  onSettled(() => {
    if (!field) return;
    if (opened?.key === `${props.ask}:${props.part}` && opened.from === field.closest(SURFACE)) {
      opened = null;
      field.focus();
    }
  });
  return (
    <>
      <div
        class={{ anote: true, "vcb-rec": voice.on() }}
        data-voice-phase={voice.on() ? voice.phase() : undefined}
        data-drag={zone.over() ? "" : undefined}
        onDragEnter={zone.onDragEnter}
        onDragOver={zone.onDragOver}
        onDragLeave={zone.onDragLeave}
        onDrop={zone.onDrop}
        onPaste={zone.onPaste}
      >
        <textarea
          rows="1"
          aria-label={t("asks.note.with")}
          placeholder={t("asks.note.with")}
          ref={(el) => (field = el)}
          onInput={(e) => (grow(e.currentTarget), keep(e.currentTarget.value), voice.clearNotice())}
        />
        <NoteClip ask={props.ask} part={props.part} said={setSaid} />
        <VoiceButton
          id={voice.mic}
          quiet
          onText={(w) => field && (insertAt(field, w), hold(props.ask, props.part, { note: field.value, dictated: true }), grow(field), field.focus())}
          thread={str(ask()?.thread) || undefined}
          project={str(ask()?.project) || undefined}
          scoped
        />
        <button type="button" class="ib" aria-label={t("asks.note.remove")} onClick={() => (setSaid(""), putNoteAway(props.ask, props.part))}>
          <Ic i="i-x" class="ic s" />
        </button>
        <VoiceBar host={voice} field={() => field} />
      </div>
      <VoiceNotice host={voice} class="anote-vcw" />
      <NoteChips ask={props.ask} part={props.part} said={said()} back={() => field} />
    </>
  );
}

/** A note given with an answer, under it, with the files and references it carried. */
export function SavedNote(props: { part: Row; id: string }): JSX.Element {
  // A spoken comment's signature is the agent's to read: shown, its words, and the dictated mark under them.
  const spoken = () => readDictationSignature(str(((props.part.answer ?? {}) as Row).note).trim());
  const note = () => spoken().text.trim();
  const carried = () => !!savedNoteFiles(props.part.answer) || savedRefs(props.part.answer).length > 0;
  return (
    <Show when={note() || carried()}>
      <div class="anote-s">
        <span class="q">{t("asks.comment")}</span>
        <Show when={note()}>
          <MdWords text={note()} id={props.id} class="akm" />
        </Show>
        <DictatedNote when={spoken().dictated && !!note()} />
      </div>
      <Show when={carried()}>
        <SavedAttached part={props.part} id={`${props.id}-a`} />
      </Show>
    </Show>
  );
}

/**
 * The ask's context at the top of the card: its first lines, and the rest on Show more. Whether it runs past them is
 * measured where it is drawn, at the card's width, and again as that changes: Show more and the fade come only when
 * there is more.
 */
export function Lead(props: { text: string; id: string }): JSX.Element {
  return (
    <Show when={props.text}>
      <LeadBox text={props.text} id={props.id} />
    </Show>
  );
}

/** The context drawn. Its ref only takes the element; the watch on its size starts as it mounts and stops as it goes. */
function LeadBox(props: { text: string; id: string }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [more, setMore] = createSignal(false);
  const parked = useParked();
  let box: HTMLDivElement | undefined;
  const measure = () => {
    // Out of sight, or not laid out: what it last measured stands (its size changed meanwhile is told as it is back).
    if (box && !untrack(parked) && box.clientHeight > 0 && !open()) setMore(box.scrollHeight > box.clientHeight + 1);
  };
  onSettled(() => {
    if (!box) return;
    // The words inside grow as they are drawn and as the card's width changes; the box alone keeps its clamped height.
    const seen = new ResizeObserver(measure);
    seen.observe(box);
    if (box.firstElementChild) seen.observe(box.firstElementChild);
    measure();
    return () => seen.disconnect();
  });
  return (
    <>
      <div class={{ alead: true, clip: !open(), fade: !open() && more() }} id={props.id} style={{ "--lead-lines": String(LEAD_LINES) }} ref={(el) => (box = el)}>
        <div class="alead-in">
          <MdWords text={props.text} id={`${props.id}-w`} class="akm" />
        </div>
      </div>
      <Show when={more()}>
        <button
          type="button"
          class="lk alead-t"
          aria-expanded={open() ? "true" : "false"}
          aria-controls={props.id}
          onClick={() => {
            setOpen(!open());
            if (!open()) queueMicrotask(measure);
          }}
        >
          {open() ? t("asks.w.showLess") : t("asks.w.showMore")}
        </button>
      </Show>
    </>
  );
}
