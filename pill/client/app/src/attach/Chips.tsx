// Above a composer: the references and comments its draft carries, each a
// chip taken off in place, a comment's words changed in place. The Attach
// window is RefPicker.tsx's: no part of the first screen, which these are.

import { For, Show, createSignal, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { useModel } from "../model";
import { go } from "../route";
import { Ic, str } from "../ui";
import { NoteEditCard, flushNoteEdits, persistNoteEdits } from "../thread/NoteEditCard";
import { onPark, useParked } from "../thread/parked";
import { addRef, changeNote, dropNote, dropRef, notesFor, refsFor } from "./batch";
import { notePlace } from "./format";
import type { PendingNote, PendingRef } from "./format";
import { RefMark } from "./RefMark";
import { openEntity } from "./entities";
import { raisesKeyboard } from "../shell/focusBack";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/threadBoot";
import type { Key } from "../i18n/types";

/** A new discussion in a project (a new thread from Home) that starts with a reference. */
export function startWith(project: string | null, ref: PendingRef): void {
  addRef(`new:${project ?? "home"}`, ref);
  go({ project, screen: { kind: "new" } });
}

/**
 * A comment on a file's place: a chip beside the references; pressed, it opens full width in place (`NoteEditCard`),
 * the file and place kept above its words. Its words are never saved empty (Remove takes it off).
 */
function NoteChip(props: { draft: string; note: PendingNote }): JSX.Element {
  const [editing, setEditing] = createSignal(false);
  // Its thread out of sight: what is typed is kept, and it is a chip again.
  onPark(useParked(), () => {
    if (!untrack(editing)) return;
    persistNoteEdits(props.draft);
    setEditing(false);
  });
  let chip: HTMLLIElement | undefined;
  const where = () => notePlace(props.note.anchor, props.note.title);
  // Once the chip is drawn again: its own button takes the focus back.
  const back = () => setTimeout(() => chip?.querySelector<HTMLElement>(".acb")?.focus({ preventScroll: true }));
  // Whether it was spoken as it opened: what Cancel puts back after a keep.
  let wasVoice = false;
  /** Taken off: the focus goes to the chip after it, else the one before, else the composer's words (no keyboard raised). */
  const remove = () => {
    const li = chip;
    const host = li?.closest(".cmp");
    const next = (li?.nextElementSibling ?? li?.previousElementSibling)?.querySelector<HTMLElement>(".acb");
    dropNote(props.draft, props.note.id);
    setTimeout(() => {
      const to = next?.isConnected ? next : host?.querySelector<HTMLElement>("#msg");
      if (to && !raisesKeyboard(to)) to.focus({ preventScroll: true });
    });
  };
  return (
    <li class={{ ach: true, chn: true, "is-editing": editing() }} ref={(el) => (chip = el)}>
      <Show
        when={editing()}
        fallback={
          <>
            <button
              type="button"
              class="acb"
              aria-label={t("threadBoot.attach.comment.edit", { where: where() })}
              onClick={() => {
                // What another open comment holds is kept before this one opens; never from under a recording.
                if (!flushNoteEdits(props.draft)) return;
                wasVoice = !!props.note.voice;
                setEditing(true);
              }}
            >
              <Ic i={props.note.voice ? "i-mic" : "i-note"} class="ic s" />
              {/* The file's own name and its line: a path cut at its end lost the line, which is what tells two apart. */}
              <span class="acw" title={where()}>
                {where().replace(/^.*\//, "")}
              </span>
              <span class="acm">{props.note.text}</span>
            </button>
            <button type="button" class="ib" data-tip={t("threadBoot.attach.remove")} aria-label={t("threadBoot.attach.comment.remove", { where: where() })} onClick={remove}>
              <Ic i="i-x" class="ic s" />
            </button>
          </>
        }
      >
        <NoteEditCard
          draft={props.draft}
          value={props.note.text}
          context={
            <span class="nec-at">
              <Ic i={props.note.voice ? "i-mic" : "i-note"} class="ic s" />
              <span class="nec-w">{where()}</span>
            </span>
          }
          label={t("threadBoot.attach.comment.on", { where: where() })}
          removeLabel={t("threadBoot.attach.comment.remove", { where: where() })}
          onSave={(text, spoken, how) => {
            changeNote(props.draft, props.note.id, text, spoken ? true : undefined);
            setEditing(false);
            // A flush (another opened, a send) leaves the focus where the member put it.
            if (how === "user") back();
          }}
          onCancel={(how) => (setEditing(false), how === "user" && back())}
          onRemove={() => (setEditing(false), remove())}
          onPersist={(key, text, spoken) => changeNote(key, props.note.id, text, spoken === null ? wasVoice : spoken ? true : undefined)}
        />
      </Show>
    </li>
  );
}

function RefChip(props: { draft: string; item: PendingRef }): JSX.Element {
  const m = useModel();
  const title = () => shownTitle(props.item) || (props.item.kind === "project" ? str(m.projects().find((p) => p.id === props.item.id)?.name) : "") || t(KIND_WORDS[props.item.kind]);
  return (
    <li class="ach chr">
      <button type="button" class="acb" title={title()} onClick={() => void openEntity(props.item.kind, props.item.id)}>
        <RefMark kind={props.item.kind} id={props.item.id} />
        <span class="acw">{title()}</span>
      </button>
      <button type="button" class="ib" data-tip={t("threadBoot.attach.remove")} aria-label={t("threadBoot.attach.ref.remove", { title: title() })} onClick={() => dropRef(props.draft, props.item)}>
        <Ic i="i-x" class="ic s" />
      </button>
    </li>
  );
}

const KIND_WORDS = {
  project: "threadBoot.attach.a.project",
  thread: "threadBoot.attach.a.thread",
  outcome: "threadBoot.attach.a.outcome",
  item: "threadBoot.attach.a.task",
  ask: "threadBoot.attach.a.ask",
  page: "threadBoot.attach.a.deliverable",
  wiki: "threadBoot.attach.a.wiki",
  routine: "threadBoot.attach.a.routine",
  board_post: "threadBoot.attach.a.post",
  notice: "threadBoot.attach.a.notice",
  view: "threadBoot.attach.a.view",
} as const satisfies Record<PendingRef["kind"], Key>;

/** What a reference to a thread with no title is kept as; drawn in the app's language. */
export const UNTITLED = "New thread";
export const shownTitle = (r: PendingRef): string => (r.title === UNTITLED ? t("threadBoot.attach.newThread") : r.title);

/** Whether a draft carries chips (`AttachedChips` draws them). */
export const carriesChips = (draft: string): boolean => refsFor(draft).length + notesFor(draft).length > 0;

/** The chips a draft carries, or nothing. */
export function AttachedChips(props: { draft: string }): JSX.Element {
  const refs = () => refsFor(props.draft);
  const notes = () => notesFor(props.draft);
  return (
    <Show when={carriesChips(props.draft)}>
      <ul class="acs" aria-label={t("threadBoot.attach.attached")}>
        <For each={refs()} keyed={(r) => `${r.kind}:${r.id}`}>
          {(r) => <RefChip draft={props.draft} item={r()} />}
        </For>
        <For each={notes()} keyed={(n) => n.id}>
          {(n) => <NoteChip draft={props.draft} note={n()} />}
        </For>
      </ul>
    </Show>
  );
}
