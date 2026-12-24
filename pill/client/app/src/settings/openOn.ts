// Open on (Settings, General, This device): the screen this device opens on when the app starts with no address of its
// own. Kept on the device (`localStorage`, never synced): a phone may open on the assistant's chat while a desktop
// opens on Home. Pure but for the store: `resolveOpenOn` says where a choice leads, falling back to Home when what it
// names is gone (a project archived or removed, the In-app channel off).

import type { Place } from "../route";

/**
 * The address the page was loaded at, read as this module is first run: before anything moves it, and before a
 * pairing link is taken out of it (`main.tsx`). Only a start on no address of its own opens elsewhere.
 */
export const COLD_HASH: string = typeof location !== "undefined" ? location.hash : "";

/** The device's store key. */
export const OPEN_ON_KEY = "pill.open_on";

export type OpenOn = { kind: "home" } | { kind: "new" } | { kind: "inbox" } | { kind: "in_app" } | { kind: "project"; projectId: string };

export const OPEN_ON_DEFAULT: OpenOn = { kind: "home" };

function store(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** A kept choice read back: anything it does not know is Home. */
export function parseOpenOn(raw: string | null | undefined): OpenOn {
  if (!raw) return OPEN_ON_DEFAULT;
  try {
    const v = JSON.parse(raw) as { kind?: unknown; projectId?: unknown };
    if (v?.kind === "new" || v?.kind === "inbox" || v?.kind === "in_app" || v?.kind === "home") return { kind: v.kind };
    if (v?.kind === "project" && typeof v.projectId === "string" && v.projectId) return { kind: "project", projectId: v.projectId };
  } catch {
    // Not ours, or written by hand: Home.
  }
  return OPEN_ON_DEFAULT;
}

export function readOpenOn(): OpenOn {
  try {
    return parseOpenOn(store()?.getItem(OPEN_ON_KEY));
  } catch {
    return OPEN_ON_DEFAULT;
  }
}

export function keepOpenOn(v: OpenOn): void {
  try {
    if (v.kind === "home") store()?.removeItem(OPEN_ON_KEY);
    else store()?.setItem(OPEN_ON_KEY, JSON.stringify(v));
  } catch {
    // A full or blocked store keeps nothing: the app opens on Home.
  }
}

/** A choice as a menu value (`project:<id>`), and back. */
export const openOnValue = (v: OpenOn): string => (v.kind === "project" ? `project:${v.projectId}` : v.kind);
export function openOnOfValue(value: string): OpenOn {
  if (value.startsWith("project:") && value.length > "project:".length) return { kind: "project", projectId: value.slice("project:".length) };
  return parseOpenOn(JSON.stringify({ kind: value }));
}

/** What `resolveOpenOn` needs to know of the workspace: the open projects by id, and whether In-app is on. */
export interface OpenOnWorld {
  projects: ReadonlyArray<{ id: string; archived?: boolean }>;
  hasInApp: boolean;
}

/** Where a choice opens. A project gone, or archived, and In-app off, open Home. */
export function resolveOpenOn(pref: OpenOn, world: OpenOnWorld): Place {
  const home: Place = { project: null, screen: { kind: "none" } };
  switch (pref.kind) {
    case "new":
      return { project: null, screen: { kind: "new" } };
    case "inbox":
      return { project: null, screen: { kind: "needs" } };
    case "in_app":
      return world.hasInApp ? { project: null, screen: { kind: "in-app" } } : home;
    case "project": {
      const p = world.projects.find((x) => x.id === pref.projectId);
      return p && !p.archived ? { project: p.id, screen: { kind: "none" } } : home;
    }
    default:
      return home;
  }
}

/** Whether the choice waits on the device's rows (its project, or whether In-app is on) before it can be resolved. */
export const waitsForRows = (pref: OpenOn): boolean => pref.kind === "project" || pref.kind === "in_app";

/**
 * Whether the app may open somewhere of its own at this start: only a cold start on no address of its own (``, `#`,
 * `#/`) with no link it was opened by.
 */
export const bareAddress = (hash: string): boolean => hash === "" || hash === "#" || hash === "#/";
