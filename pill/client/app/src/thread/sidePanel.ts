// The thread's one side region (DELIVERABLES_UNIFIED_SPEC 11.2), as data: what it shows, and the file panel's width and
// place. Pure, so it is tested with no page; `ThreadLayout.tsx` draws it.

import { BESIDE } from "./lineage";
import type { PanelMode } from "./lineage";

/**
 * What the thread's one side region shows (11.2): the file beside it, else Find's linked results (or another panel of
 * the region's 320px: a session's screenshots, the thread's Deliverables and files), else the lineage when it is open,
 * else nothing.
 */
export function sideShows(i: { fileOpen: boolean; search?: boolean; lineage: PanelMode }): "file" | "search" | "lineage" | "none" {
  if (i.fileOpen) return "file";
  if (i.search) return "search";
  return i.lineage === "closed" ? "none" : "lineage";
}

/**
 * Where Find's linked results stand (wiki engineering/in-thread-search §1.2): beside the pane from 900px of host, over
 * its end under that, and on a phone a sheet from the screen's foot.
 */
export function searchMode(host: number, phone: boolean): "beside" | "over" | "sheet" {
  if (phone) return "sheet";
  return host >= BESIDE ? "beside" : "over";
}

/**
 * Where the thread's Deliverables and files stand (Wave N13, waves/active #38323): as Find's linked results, the one side
 * region's 320px beside the pane from 900px of host, over its end under that, a sheet from the foot on a phone.
 */
export const assetsMode = searchMode;

/** The file panel's width: 440 by default, 360 to 720, never leaving the thread's pane under 420 (11.2). */
export const FILE_PANEL = { default: 440, least: 360, most: 720, paneLeast: 420, step: 16, key: "dl.panel" } as const;

export function panelWidth(want: number, host: number): number {
  const room = host > 0 ? host - FILE_PANEL.paneLeast : FILE_PANEL.most;
  const most = Math.max(FILE_PANEL.least, Math.min(FILE_PANEL.most, room));
  return Math.round(Math.min(most, Math.max(FILE_PANEL.least, Number.isFinite(want) ? want : FILE_PANEL.default)));
}

/** Beside the pane from 900px of host; under it, over the pane's end with the float shadow (11.2, 2.4). */
export function fileMode(host: number, phone: boolean): "beside" | "over" {
  return !phone && host >= BESIDE ? "beside" : "over";
}

/**
 * Whether the thread's one side region covers the pane, so ⌘↑ / ⌘↓ are not the pane's (Wave N13 Follow-up 3): a file
 * Expanded or in Compare, or over the pane under 900px of host (a phone's file too); else Find's linked results or
 * another panel of the region (a session's screenshots, Deliverables and files) over the pane or as a sheet; else the
 * lineage over the pane. Beside the pane, none covers it.
 */
export function sideCovers(i: { host: number; phone: boolean; lineage: PanelMode; fileOpen: boolean; fileExpanded?: boolean; panelOpen: boolean }): boolean {
  if (i.fileOpen) return !!i.fileExpanded || fileMode(i.host, i.phone) !== "beside";
  if (i.panelOpen) return searchMode(i.host, i.phone) !== "beside";
  return i.lineage === "over";
}
