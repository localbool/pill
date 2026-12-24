// U5-C's areas as U5-A's shell mounts them (UNIFIED_SPEC 7.12, "The place"; Settings 1 and 2).
//
// Each area file exports one `AreaDef` (`Settings.tsx`): `Area({ path, go })` draws the page's body on the ledger's
// parts (`LPage`, `LSection`, `LRows`, `LRow`... in `DetailParts.tsx` and `Form.tsx`), never its own name or Back;
// `title(path)` names the page, `index()` lists its finds, `says()` and `waits()` what its row on the list says, and
// `wide(path)` puts a list or a table on the 1200 measure (ruling 25). `go(area, path)` opens a page.
//
// Until Settings 1 gives the areas their addresses, the window's tabs host them (`HostedSettings`): U5-A's own
// `SettingsAt` draws the page's name, Back and "Not found" from the defs, with the page's address kept here. An area
// that leaves Settings (a brief opened, the queue) calls `leaveSettings()`, which the host (or Settings 1) answers.

import { Show, createRoot, createSignal, onCleanup, runWithOwner, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { AreaDef, GoTo } from "./Settings";
import { SettingsAt } from "./Settings";
import { Ic } from "../ui";

export type { AreaDef, GoTo };

/** What `Area` is given. */
export interface AreaProps {
  path: string[];
  go: GoTo;
}

let leave: (() => void) | null = null;
/** Leaves Settings for the app (a brief that waits to be sent, a thread, the queue). */
export function leaveSettings(): void {
  leave?.();
}
/** Who answers `leaveSettings`: the window that hosts the areas, or Settings 1. Returns the undo. */
export function setLeave(fn: (() => void) | null): () => void {
  const was = leave;
  leave = fn;
  return () => void (leave === fn && (leave = was));
}

/**
 * Areas hosted in a tab of the window: `start` is the page it opens on (`["places"]`). A page of an area other than
 * the tab's own (`home`) has the way back to it at its root (Updates and Skills from Places).
 */
export function HostedSettings(props: { start: string[]; home: string; areas: () => Record<string, AreaDef>; close?: () => void }): JSX.Element {
  const [path, setPath] = createSignal<string[]>(untrack(() => props.start), { ownedWrite: true });
  const go: GoTo = (area, sub = []) => setPath(area ? [area, ...sub] : [props.home]);
  onCleanup(setLeave(() => props.close?.()));
  const homeName = () => untrack(() => props.areas()[props.home]?.title([]) ?? "Back");
  // Another area's own page: nothing above it in that area, so the way back is to the tab's area.
  const away = () => path()[0] !== props.home && path().length === 1;
  return (
    <div class="uap-host" data-area={path()[0]}>
      <Show when={away()}>
        <button type="button" class="u-btn uap-home" onClick={() => go(props.home)}>
          <Ic i="i-back" class="ic s" />
          {homeName()}
        </button>
      </Show>
      <SettingsAt path={path()} go={go} leave={() => props.close?.()} areas={props.areas()} />
    </div>
  );
}

/** An address's parts made from text a link carries (`places/nod_1/computer-use`): each part kept whole. */
export function parts(address: string): string[] {
  return address
    .split("/")
    .filter(Boolean)
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });
}

/**
 * Rows the shell reads outside an area (a page's title, what the area says on the list): one subscription made the
 * first time it is asked for and kept for the app's life, so a title never stands on what an area read while it was
 * open (P1-1: a connection or a node added while its area was closed is found, never "Nothing at this address").
 */
export function shared<T>(make: () => T): () => T {
  let made: { value: T } | null = null;
  // Owned by no one: the first ask comes from a computation (a title, a list row), and a root made inside it would be
  // that computation's child, disposed when it next runs, its rows then frozen (Solid 2.0). Detached, it lives on.
  return () => (made ??= { value: runWithOwner(null, () => createRoot(() => make())) }).value;
}

/**
 * A page's title by a row's id: its name while the rows say it, the area's own word while they are being read, and
 * "Not found" only once they are read and it is not among them.
 */
export function titleOf(rows: Array<{ id?: unknown; name?: unknown }>, loaded: boolean, id: string, loading: string, name: (row: { id?: unknown; name?: unknown }) => string): string {
  const row = rows.find((r) => String(r.id ?? "") === id);
  if (row) return name(row);
  return loaded ? "Not found" : loading;
}
