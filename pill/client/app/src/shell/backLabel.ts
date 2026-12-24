// What Back and Forward say: the screen they go to, by the name the app gives it (the locked glossary), so a button
// never says "Back" while it lands somewhere the member did not expect. "Back to Inbox", "Back to Home", "Back to
// <thread title>", "Back to Models", "Forward to <place>". Pure over a resolver of names (`Names`); `liveNames` reads
// them from the device's copy, kept current while a screen reads them. Every Back's `aria-label` and `title` (and its
// words where it shows them) reads here.

import { createSignal, getObserver, onCleanup, runWithOwner } from "solid-js";
import type { Accessor } from "solid-js";
import type { Row } from "@pill/sync";
import type { Place } from "../route";
import { the } from "../sync";
import { inboxHistoryActive } from "../asks/historyOffered";
import { terminalAway } from "../terminal/offered";
import { chatTitle } from "../chat/names";
import { settingsPageName } from "./settingsPageNames";
import { shownPreviousPlace, shownUpOf } from "./shownPlace";
import { viewName } from "../views/model";

/** Settings names its pages here as it loads (the leaf `settingsPageNames.ts`, which imports nothing of the app). */
export { nameSettingsPages } from "./settingsPageNames";

/** Names of things the device holds, by id; an empty string when it does not hold the row (yet). */
export interface Names {
  project?: (id: string) => string;
  thread?: (id: string) => string;
  /** A run's task, by its thread and its address there (a run is no row of its own). */
  run?: (thread: string, run: string) => string;
  outcome?: (id: string) => string;
  item?: (id: string) => string;
  routine?: (id: string) => string;
  contact?: (id: string) => string;
  deliverable?: (id: string) => string;
  /** A View's title, by its slug in its project (Home's: `null`). */
  view?: (slug: string, project: string | null) => string;
  /** A wiki doc's title, by its slug in its wiki (a project's, or a contact's). */
  wiki?: (slug: string, scope: { project: string } | { contact: string }) => string;
  /** The assistant's name, as the In-app chat and its sidebar row say it. */
  assistant?: () => string;
  /** A board channel's name, by its address part (a path, or an id). */
  channel?: (channel: string) => string;
  /** A page of Settings by its area and its path there, as the page's own bar names it ("Claude Code", "pill-router"). */
  settings?: (area: string, path: string[]) => string;
}

/** The assistant's name when the workspace names none (`ui.tsx` `ASSISTANT_NAME`). */
const ASSISTANT_FALLBACK = "Pill-E";

/** The owner's own lines in the Assistant (`you-0`, `you-1`: one per channel address): drawn as "You", never as a contact. */
const isYou = (id: string | null | undefined): boolean => /^you-\d+$/.test(id ?? "");

/** An id as the hub writes one (`bch_01…`, `prj_01…`): never a name. */
const isId = (part: string): boolean => /^[a-z]{2,5}_[0-9A-Za-z]{6,}$/.test(part);

/** Settings' areas by their address part, as the list of areas names them. */
const AREA_NAMES: Readonly<Record<string, string>> = {
  general: "General",
  notifications: "Notifications",
  models: "Models",
  skills: "Skills",
  integrations: "Integrations",
  memory: "Memory",
  voice: "Voice",
  places: "Places",
  devices: "Devices",
  updates: "Updates",
  projects: "Projects",
};

/** The Assistant's tabs as drawn. */
const TAB_NAMES: Readonly<Record<string, string>> = { approved: "Approved", lines: "Channels", requests: "Requests" };

/** A word of an address read as a name ("prices" → "Prices"); none for an id (`int_01…`). */
const wordName = (part: string): string => (isId(part) ? "" : part.charAt(0).toUpperCase() + part.slice(1).replace(/[-_]+/g, " "));

/** A path's last name: a folder's or a file's. */
const lastName = (path: string): string => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

/** A wiki page's or folder's name from its slug: its last part, words spaced. */
const slugName = (slug: string): string => wordName(slug.split("/").pop() || slug);

/**
 * The name of the screen a place opens, as a Back or Forward says it. Never an id: what the device does not hold yet
 * falls back to the kind of screen it is ("Thread", "Outcome").
 */
export function placeLabel(p: Place, names: Names = {}): string {
  const s = p.screen;
  const projectName = () => (p.project ? names.project?.(p.project) || "Project" : "Home");
  switch (s.kind) {
    case "none":
      return projectName();
    case "thread":
      if (s.lineage) return "Lineage";
      return (s.run && names.run?.(s.id, s.run)) || names.thread?.(s.id) || "Thread";
    case "new":
      return p.project ? "New discussion" : "New thread";
    case "needs":
      if (s.ask) return "Ask";
      if (s.notice) return "Notice";
      if (inboxHistoryActive(s)) return "Inbox history";
      return "Inbox";
    case "runs":
      if (s.id) return names.routine?.(s.id) || "Routine";
      return "Routines";
    case "outcome":
      if (s.item) return names.item?.(s.item) || "Task";
      if (s.id === "other") return "Other";
      return names.outcome?.(s.id) || "Outcome";
    case "board":
      if (s.post) return "Post";
      // A channel by its name; one addressed by its id with no name held yet is the Board, never the id.
      if (s.channel) return names.channel?.(s.channel) || (isId(s.channel) ? "Board" : s.channel);
      return "Board";
    case "wiki":
      if (s.slug) return names.wiki?.(s.slug, s.contact ? { contact: s.contact } : { project: p.project ?? "" }) || slugName(s.slug) || "Wiki doc";
      if (s.folder) return slugName(s.folder) || "Wiki";
      if (isYou(s.contact)) return "Your wiki";
      if (s.contact) return `${names.contact?.(s.contact) || "Contact"}'s wiki`;
      return "Wiki";
    case "files":
      if (s.path) return lastName(s.path) || "Files";
      return "Files";
    case "terminal":
      return terminalAway(s) ? "Home" : "Terminal";
    case "deliverable":
      return names.deliverable?.(s.id) || "Deliverable";
    case "settings-page": {
      if (s.unknown || !s.area) return "Settings";
      if (s.area === "projects" && s.path?.length) return names.project?.(s.path[0]!) || "Project settings";
      // A page under an area by the name its own bar draws; the address's last word only while that name is not known.
      const named = s.path?.length ? names.settings?.(s.area, s.path) : "";
      if (named) return named;
      const last = s.path?.at(-1);
      return (last && wordName(last)) || AREA_NAMES[s.area] || "Settings";
    }
    case "settings":
      return "Settings";
    case "assistant":
      if (isYou(s.sel) && s.tab === "approved") return "You";
      if (s.sel && s.tab === "approved") return names.contact?.(s.sel) || "Contact";
      if (s.tab) return TAB_NAMES[s.tab] ?? "Assistant";
      return "Assistant";
    case "chat":
      return isYou(s.contact) ? "You" : names.contact?.(s.contact) || "Chat";
    case "usage":
      return "Usage";
    case "roles":
      return "Roles";
    case "queue":
      return "Queue";
    case "overview":
      return "Overview";
    case "agent-discussions":
      return "Agent Activity";
    case "deliverables":
      return "Deliverables";
    case "views":
      return "Views";
    case "view":
      return names.view?.(s.slug, p.project) || "View";
    case "onboarding":
      return "Setup";
    case "in-app":
      // The In-app chat is named as its sidebar row names it: the assistant's own name (`ui.tsx` ASSISTANT_NAME else).
      return names.assistant?.() || ASSISTANT_FALLBACK;
  }
}

/** "Back to <place>", or plain "Back" when there is nowhere named to go. */
export function backLabelFor(to: Place | null, names: Names = {}): string {
  return to ? `Back to ${placeLabel(to, names)}` : "Back";
}

/** "Forward to <place>", or plain "Forward". */
export function forwardLabelFor(to: Place | null, names: Names = {}): string {
  return to ? `Forward to ${placeLabel(to, names)}` : "Forward";
}

/** A row a Back's name reads, kept current while a screen reads it: watched for as long as one reader holds it. */
interface HeldRow {
  /** The copy it is watched in: a copy started since (another hub, signed in again) watches its own. */
  pill: object;
  value: Accessor<unknown>;
  stop: () => void;
  readers: number;
}

/** Rows read by names on screen, by kind and id: none is kept once its last reader is gone. */
const heldRows = new Map<string, HeldRow>();

/** Stops a row's watch; one in a copy stopped already (signed out) has nothing left to stop. */
const unwatch = (held: HeldRow): void => {
  try {
    held.stop();
  } catch {
    // Its copy is gone.
  }
};

/** Lets go of a row nobody reads any more: after the reader's own run, so a reader read again keeps its watch. */
const release = (key: string, held: HeldRow): void => {
  if (held.readers > 0) return;
  queueMicrotask(() => {
    if (held.readers > 0 || heldRows.get(key) !== held) return;
    heldRows.delete(key);
    unwatch(held);
  });
};

/**
 * A row from the device's copy. Read by what a screen tracks (a label in its markup, a memo, an effect), it is watched
 * until that reader runs again or is gone, so a name drawn before its row arrives is drawn again once it lands ("Back
 * to Noor", never stuck on "Back to Contact"); read untracked (a click, a component's body), it is the copy as it is.
 * Throws when the app is not started.
 */
const heldRow = (kind: string, id: string): unknown => {
  const p = the();
  if (!getObserver() || typeof p.watchRow !== "function") return p.row(kind, id);
  const key = `${kind}\u0000${id}`;
  let held = heldRows.get(key);
  if (held && held.pill !== p) {
    heldRows.delete(key);
    unwatch(held);
    held = undefined;
  }
  if (!held) {
    // Made and watched outside the reader: the row outlives one run of it, and the watch may tell its value at once.
    held = runWithOwner(null, () => {
      const [value, set] = createSignal<unknown>(p.row(kind, id), { ownedWrite: true });
      const made: HeldRow = { pill: p, value, stop: () => {}, readers: 0 };
      made.stop = p.watchRow(kind, id, (row) => void set(() => row));
      return made;
    });
    heldRows.set(key, held);
  }
  const mine = held;
  try {
    onCleanup(() => {
      mine.readers--;
      release(key, mine);
    });
  } catch {
    // A scope that takes no cleanup (Solid's dev build throws for one inside `createTrackedEffect` or a ref callback):
    // the copy as it is, and nothing held for it.
    release(key, mine);
    return p.row(kind, id);
  }
  mine.readers++;
  return mine.value();
};

/** A row's name or title from the device's copy; empty when it is not held (or the app is not started). */
const rowName = (kind: string, field: string) => (id: string): string => {
  try {
    const v = (heldRow(kind, id) as Record<string, unknown> | null | undefined)?.[field];
    return typeof v === "string" ? v.trim() : "";
  } catch {
    return "";
  }
};

/** The title of the row of `kind` listed under `where` whose fields match `match`; empty when none is held. */
const listedTitle = (kind: string, where: Record<string, string> | undefined, match: (row: Record<string, unknown>) => boolean): string => {
  try {
    const ids = the().list({ kind, ...(where ? { where } : {}) }) ?? [];
    for (const id of ids) {
      const row = the().row(kind, id) as Record<string, unknown> | null | undefined;
      if (row && match(row) && typeof row.title === "string" && row.title.trim()) return row.title.trim();
    }
  } catch {
    // Not started yet: the slug's own words.
  }
  return "";
};

/** Runs' tasks the screens shown know (a nested run's parent run), by thread and run address; each kept with who named it. */
const [runTasks, setRunTasks] = createSignal<ReadonlyMap<string, { task: string; by: object }>>(new Map(), { ownedWrite: true });
const runKey = (thread: string, run: string): string => `${thread} ${run}`;

/**
 * Names a run by its task while the screen that knows it is shown; the function returned takes the name back, unless a
 * screen shown since has named it again (a sibling run opened from this one, whose parent is the same).
 */
export function nameRun(thread: string, run: string, task: string): () => void {
  const key = runKey(thread, run);
  const by = {};
  setRunTasks((m) => new Map(m).set(key, { task, by }));
  return () =>
    setRunTasks((m) => {
      if (m.get(key)?.by !== by) return m;
      const left = new Map(m);
      left.delete(key);
      return left;
    });
}

/** The names the device's copy holds. */
export const liveNames: Names = {
  project: rowName("project", "name"),
  thread: rowName("thread", "title"),
  run: (thread, run) => runTasks().get(runKey(thread, run))?.task ?? "",
  outcome: rowName("outcome", "title"),
  item: rowName("item", "title"),
  routine: rowName("routine", "name"),
  // A contact's name as its page draws it: a group with no title of its own, or one that is only a member's number or
  // a provider's id, is "Group chat" (G44, `chat/names.ts`), never "Back to +1 (555) 010-0199".
  contact: (id) => {
    try {
      const c = heldRow("contact", id) as Row | null | undefined;
      return c ? chatTitle(c) : "";
    } catch {
      return "";
    }
  },
  deliverable: rowName("deliverable", "title"),
  // An address its area does not know ("Not found") is named by its words instead.
  settings: settingsPageName,
  // A View's title as the app shows it (`views/model.ts`): hidden characters dropped, so one of only those is "View".
  view: (slug, project) => viewName(listedTitle("sidebar_page", undefined, (r) => r.slug === slug && ((r.project as string | null | undefined) ?? null) === project)),
  wiki: (slug, scope) => listedTitle("wiki_page", scope, (r) => r.slug === slug),
  assistant: () => {
    try {
      const ws = the().list({ kind: "workspace" })?.[0];
      const v = ws ? (heldRow("workspace", ws) as Record<string, unknown> | null | undefined)?.assistant_name : undefined;
      return typeof v === "string" ? v.trim() : "";
    } catch {
      return "";
    }
  },
};

/**
 * Where the app's one Back goes from the screen shown: the screen behind it in this session, else the one above. Read
 * from the frame shown (`shownPlace`), so a Back drawn while a move waits on its thread keeps its words and its place.
 */
export function backTarget(): Place | null {
  return shownPreviousPlace() ?? shownUpOf();
}

/** What the app's one Back says from the screen shown, reactive: "Back to Inbox". */
export function backLabel(): string {
  return backLabelFor(backTarget(), liveNames);
}
