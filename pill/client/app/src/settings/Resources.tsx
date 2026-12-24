// General's section "Resources": each thing only so many threads may hold at once, how much of it is held, and who
// uses it ("Used by"), the row opening the sheet that sets that (`reach.set`, `ReachTarget::Resource`). Resources are
// made by the work that needs them, so with none the section is not drawn.

import { For, Show, createMemo, createRoot, createSignal, runWithOwner } from "solid-js";
import type { JSX } from "@solidjs/web";
import { useRows } from "../sync";
import { str } from "../ui";
import { LRow, LRows, LSection } from "./DetailParts";
import { ReachSheet, UsedBy } from "./Reach";
import { resourceLow, resourceTarget, resourceUse } from "./resourceReach";

/** The row's key, as its button carries it (`data-detail-key`): focus goes back to it when its sheet closes. */
const rowKey = (id: string) => `resource:${id}`;

/** A resource's name as the section says it. */
const nameOf = (r: { name?: unknown }) => str(r.name) || "Resource";

/** After the next frame (the swap drawn): the first of what `pick` finds, focused. */
function focusSoon(pick: () => HTMLElement | null | undefined): void {
  requestAnimationFrame(() => pick()?.focus());
}

export function ResourcesSection(): JSX.Element {
  const resources = useRows("resource", () => ({ kind: "resource", order: [{ field: "name" }] }));
  const [editing, setEditing] = createSignal("");
  // The one being edited, kept current; gone (removed elsewhere) closes the sheet.
  const open = createMemo(() => (editing() ? resources().find((r) => str(r.id) === editing()) : undefined));
  const start = (id: string) => setEditing(id);
  // Closed by Save or Cancel: back on its row, if it is still there.
  const done = () => {
    const id = editing();
    setEditing("");
    focusSoon(() => document.querySelector<HTMLElement>(`[data-detail-key="${CSS.escape(rowKey(id))}"]`));
  };
  return (
    <Show when={resources().length}>
      <LSection name="Resources">
        <Show
          when={open()}
          fallback={
            <LRows label="Resources">
              {/* By id: a holder taken or given back changes the row, never the line it is drawn on (or its focus). */}
              <For each={resources()} keyed={(r) => str(r.id)}>
                {(r) => (
                  <LRow
                    name={nameOf(r())}
                    line={resourceUse(r())}
                    lineFault={resourceLow(r())}
                    value={
                      <>
                        Used by <UsedBy row={r()} />
                      </>
                    }
                    onOpen={() => start(str(r().id))}
                    detailKey={rowKey(str(r().id))}
                  />
                )}
              </For>
            </LRows>
          }
        >
          {/* Not keyed: the row moving on (a holder given back) keeps the reach being picked. Its own row, no button,
              stays above the sheet and names what it sets; opened, the sheet's first control takes the focus the
              row's button had. */}
          {(r) => (
            <>
              <LRows label="Resources">
                <LRow
                  name={nameOf(r())}
                  line={resourceUse(r())}
                  lineFault={resourceLow(r())}
                  value={
                    <>
                      Used by <UsedBy row={r()} />
                    </>
                  }
                />
              </LRows>
              <div ref={(el: HTMLElement) => focusSoon(() => el.querySelector<HTMLElement>("select, input, button:not(.inf)"))}>
                <ReachSheet target={resourceTarget(r())} row={r()} name={nameOf(r())} done={done} />
              </div>
            </>
          )}
        </Show>
      </LSection>
    </Show>
  );
}

// The resources' names, read once outside any page, for Settings search (`generalIndex`).
let namesLook: (() => string[]) | null = null;
export function resourceNames(): string[] {
  namesLook ??= runWithOwner(null, () =>
    createRoot(() => {
      const resources = useRows("resource", () => ({ kind: "resource", order: [{ field: "name" }] }));
      return createMemo(() => resources().map((r) => nameOf(r)));
    }),
  )!;
  return namesLook();
}
