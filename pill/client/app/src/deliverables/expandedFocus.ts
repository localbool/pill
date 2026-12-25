// A file Expanded or in Compare takes the window (canvas first): the app's sidebar folds for as long as it is, and its
// bar's start has the toggle. One rule for every host of it: a deliverable at its own address (`DeliverablePage`), a
// file Expanded in place over its thread (`thread/Thread.tsx`), and one Expanded in Files (`files/Files.tsx`).

import { createEffect, createMemo, createRenderEffect, createSignal, onCleanup } from "solid-js";
import { phone } from "../route";
import { isPopoutWindow } from "../shell/popoutDesktop";
import { dropSidebarPeek, holdSidebarFocus, sidebarOff, toggleSidebar } from "../shell/SidebarResize";
import type { DlvViewPhase } from "./DeliverableView";
import { holdDlvEdge, type DlvEdgeKind } from "./dlvEdgeRoot";

export interface ExpandedFocus {
  /** The surface's `onPhase`: where the file is, always handed on, Expanded or not. */
  onPhase: (phase: DlvViewPhase) => void;
  /** The surface's `appSidebar`: the toggle in its bar's start; none while the file folds nothing. */
  appSidebar: () => { open: boolean; onToggle: () => void } | null;
}

/**
 * Folds the sidebar while `on` says the file is Expanded (or in Compare): ephemeral, never kept, and back as the member
 * had it once `on` is false or the host is gone. Never on a phone (it keeps its drawer); a pop-out has no column, so
 * no toggle and no edge there. `on` is read as the sidebar is drawn, so the file and the column change in one frame.
 *
 * With it the window's edge (`data-u-dlv-edge`, sidebar-ux.css): folded, no strip and no room for one while the bar's
 * own toggle is drawn, no room while the file opens, the strip as ever once it failed (its trouble has no toggle). Let
 * go with the host, at once: never left on the root while the surface waits, parked, for its next host (`HANDOFF_MS`).
 */
export function useExpandedFocus(on: () => boolean = () => true): ExpandedFocus {
  const pop = isPopoutWindow();
  const folds = () => !pop && !phone() && on();
  // A window of its own has no column, but counts as folded: no rule at its start, and the paid sessions' pill in its bar.
  onCleanup(holdSidebarFocus(() => !phone() && on()));
  // Peeked out, then left: the next time it folds afresh.
  createEffect(folds, (now) => (now ? dropSidebarPeek : undefined));
  const [viewPhase, setViewPhase] = createSignal<DlvViewPhase>("opening", { ownedWrite: true });
  const edgeKind = createMemo<DlvEdgeKind | null>(() => (!folds() ? null : viewPhase() === "ready" ? "toggle" : viewPhase() === "opening" ? "opening" : null));
  // Said as the page is drawn, before any effect measures it: the file grows into the room it will have (`FileFrame`),
  // never one with the strip's 16px (44px under a finger) still kept beside it.
  createRenderEffect(edgeKind, (kind) => (kind ? holdDlvEdge(kind) : undefined));
  return {
    onPhase: (phase) => void setViewPhase(phase),
    appSidebar: () => (folds() ? { open: !sidebarOff(), onToggle: toggleSidebar } : null),
  };
}
