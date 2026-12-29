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

import { Show, createSignal, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { AreaDef, GoTo } from "./Settings";
import { SettingsAt } from "./Settings";
import { Crumbs } from "../kit/Crumbs";
import { shared, titleOf } from "./shared";
import "../i18n/catalogs/en/fleet";
import { t } from "../i18n/t";

export type { AreaDef, GoTo };
export { shared, titleOf };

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
  const homeName = () => untrack(() => props.areas()[props.home]?.title([]) ?? t("fleet.overlay.back"));
  // Another area's own page: nothing above it in that area, so the way back is to the tab's area.
  const away = () => path()[0] !== props.home && path().length === 1;
  return (
    <div class="uap-host" data-area={path()[0]}>
      <Show when={away()}>
        <Crumbs trail={[{ key: "home", to: null, run: () => go(props.home), label: homeName(), icon: { kind: "sprite", i: "i-gear" }, pending: false }]} />
      </Show>
      <SettingsAt path={path()} go={go} areas={props.areas()} />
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
