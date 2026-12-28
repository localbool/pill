// The notes made on what an ask brings, waiting on one of its parts (`askNotes.ts`): a chip each where the part is
// answered, removable until the answer takes them.

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";
import { Ic } from "../ui";
import { notePlace, notePlaceParts } from "../attach/format";
import { askNotesFor, dropAskNote } from "./askNotes";

export function AskNoteChips(props: { ask: string; part: string }): JSX.Element {
  const notes = () => askNotesFor(props.ask, props.part);
  return (
    <Show when={notes().length > 0}>
      <ol class="ank" aria-label="Notes with your answer">
        <For each={notes()}>
          {(n, i) => {
            // What it is on and where, as tokens: `Q3 chart · Box (35%, 61% · 29%×6%)`, `Q3 chart · Whole image`. A long
            // name gives way; the place on the picture never does.
            const where = () => notePlaceParts(n.anchor, n.title);
            return (
              <li class="ankc">
                <span class="rvln num" aria-hidden="true">
                  {i() + 1}
                </span>
                <span class="ankw" title={notePlace(n.anchor, n.title)}>
                  <Show when={where().name}>
                    <span class="one ankn">{where().name}</span>
                  </Show>
                  <Show when={where().token}>
                    <span class="anks num">{where().name ? ` · ${where().token}` : where().token}</span>
                  </Show>
                </span>
                <span class="one anx">{n.text}</span>
                <button type="button" class="ib" data-tip="Remove" aria-label={`Remove note ${i() + 1}`} onClick={() => dropAskNote(props.ask, props.part, n.id)}>
                  <Ic i="i-x" class="ic s" />
                </button>
              </li>
            );
          }}
        </For>
      </ol>
    </Show>
  );
}
