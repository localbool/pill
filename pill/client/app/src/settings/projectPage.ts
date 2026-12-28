// A project's settings page (UNIFIED_SPEC 7.12, Projects; Settings 13), its words with no page: the choices and what a
// saved value not listed adds to them, the state in one word, the two "Disable when inactive" switches (R16) and "Can
// notify you" as the record keeps them (on unless turned off), the memory interests in a few words, the confirms that
// list what stops. `ProjectParts.tsx` draws them.

import { folderUnsupported, pathKey } from "./projectFolders";
import type { SentFolder } from "./projectFolders";

export { folderOf, folderShownOn, folderUnsupported, foldersOf, projectFolders } from "./projectFolders";
export type { SentFolder } from "./projectFolders";

/** "Stuck if silent for", in minutes. */

import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";
export const QUIET = [10, 30, 60, 120] as const;
/** Hive check-in, in minutes apart; 0 is off. */
export const CHECK_INS = [0, 5, 10, 30, 60] as const;

export const mins = (n: number) => (n % 60 ? t("settingsInline.projectPage.min", { n }) : t("settingsInline.projectPage.h", { n: n / 60 }));
export const checkInName = (n: number) => (n === 0 ? t("settingsInline.advancedWords.off") : mins(n));

/** A choice's options, with a saved value the list does not have put in its place. */
export const withSaved = (list: readonly number[], n: number): number[] => (list.includes(n) ? [...list] : [...list, n].sort((a, b) => a - b));

/** The row "State": "Running", "Paused" or "Stopped". */
export const stateWord = (state: unknown) => (state === "paused" ? t("settingsInline.projectPage.paused") : state === "stopped" ? t("settingsInline.projectPage.stopped") : t("settingsInline.projectPage.running"));

/** A switch the record keeps only when it is off: none kept reads as on ("Disable when inactive", "Can notify you"). */
export const onUnlessOff = (v: unknown) => v !== false;

/**
 * Whether a project may notify the member at all (`settings.notifications.can_notify`); an older record's `notices`
 * switch read the same way, and none kept reads as on.
 */
export function projectCanNotify(project: { settings?: unknown } | null | undefined): boolean {
  const s = (project?.settings ?? {}) as { notifications?: { can_notify?: unknown } | null; notices?: unknown };
  const can = s.notifications?.can_notify;
  return typeof can === "boolean" ? can : onUnlessOff(s.notices);
}

/** The help marks and lines of the page, in the spec's words. */
export const WORDS = {
  get canNotify() { return t("settingsInline.projectPage.offSilencesNotificationsProjectQuestions"); },
  get agentPings() { return t("settingsInline.projectPage.agentsMayAskAttention"); },
  get checkIn() { return t("settingsInline.projectPage.hiveLooksOverOpenWork"); },
  get checkInSkip() { return t("settingsInline.projectPage.skipsCheckWhileProjectInactive"); },
  get events() { return t("settingsInline.projectPage.alsoChecksWhenSeveralTasks"); },
  get review() { return t("settingsInline.projectPage.hiveReadsWikiFixesWhat"); },
  get reviewSkip() { return t("settingsInline.projectPage.skipsScheduledReviewWhileProject"); },
  get stuck() { return t("settingsInline.projectPage.taskWhoseAgentSaysNothing"); },
  get memory() { return t("settingsInline.projectPage.offSessionsArentRememberedFound"); },
  get filterOut() { return t("settingsInline.projectPage.otherProjectsAssistantSkipMemory"); },
  get interests() { return t("settingsInline.projectPage.whereThreadsLookWhenThey"); },
  get onePlace() { return t("settingsInline.projectPage.onePlaceStays"); },
} as const;

export const INTEREST_MODES = (): ReadonlyArray<readonly [string, string]> => [
  ["all", t("settingsInline.projectPage.allProjects")],
  ["only", t("settingsInline.projectPage.onlySelected")],
  ["except", t("settingsInline.projectPage.allExceptSelected")],
];

/**
 * "Interested in" or "Not interested in": some of a list, said in a few words ("None" with none). "Personal & Home"
 * is not a project: it is named beside the count, never counted.
 */
export function pickedWords(projects: string[], home = false): string {
  const named = [...projects, ...(home ? [t("settingsInline.projectPage.personalHome")] : [])];
  if (!named.length) return t("settingsInline.projectPage.none");
  if (named.length === 1) return named[0]!;
  if (named.length === 2) return t("settingsInline.projectPage.and", { named: named[0]!, named2: named[1]! });
  return home ? t("settingsInline.projectPage.projectsPersonalHome", { n: projects.length }) : t("settingsInline.projectPage.projects", { n: projects.length });
}

/** Memory switched off or on, asked in the section's last row. */
export function memoryAsk(name: string, turningOff: boolean, threads?: number): { title: string; lead: string; yes: string; no: string } {
  return turningOff
    ? {
        title: t("settingsInline.projectPage.memoryOff", { name }),
        lead: threads
          ? t(threads === 1 ? "settingsInline.projectPage.whatRememberedForgotten.one" : "settingsInline.projectPage.whatRememberedForgotten.many", { n: threads })
          : t("settingsInline.projectPage.nothingMoreKeptAcrossThreads"),
        yes: t("settingsInline.projectPage.forget"),
        no: t("settingsInline.projectPage.keep"),
      }
    : { title: t("settingsInline.projectPage.memory", { name }), lead: t("settingsInline.projectPage.whatThreadsDoNowRemembered"), yes: t("settingsInline.projectPage.turn"), no: t("settingsInline.projectPage.keepOff") };
}

/** The three confirms of the page; each lists what stops under its sentence. */
export type Life = "pause" | "stop" | "archive";
export const LIFE_PAGE: Record<Life, { title: (name: string) => string; lead: string; ok: string; danger: boolean }> = {
  pause: { title: (n) => t("settingsInline.projectPage.pause", { n }), get lead() { return t("settingsInline.projectPage.runningTurnsFinishCleanlyNothing"); }, get ok() { return t("settingsInline.projectPage.pause2"); }, danger: false },
  stop: { title: (n) => t("settingsInline.projectPage.stop", { n }), get lead() { return t("settingsInline.projectPage.interruptsActiveThreadsImmediatelyParks"); }, get ok() { return t("settingsInline.projectPage.stop2"); }, danger: true },
  archive: { title: (n) => t("settingsInline.projectPage.archive", { n }), get lead() { return t("settingsInline.projectPage.archivesProjectHidesActiveSidebar"); }, get ok() { return t("settingsInline.projectPage.archive2"); }, danger: true },
};
export const archivedToast = (name: string) => t("settingsInline.projectPage.archived", { name });

/** A project's name, as its text refuses an empty one. */
export const nameFault = (v: string) => (v.trim() ? "" : t("settingsInline.projectPage.enterName"));

/** The most a project's description holds, in characters, as the hub counts them (`PROJECT_DESCRIPTION_MAX`). */
export const DESCRIPTION_MAX = 300;
/** A project's description's words: what its field asks for, and why it matters. */
export const DESCRIPTION = {
  get placeholder() { return t("settingsInline.projectPage.whatProjectCovers"); },
  get hint() { return t("settingsInline.projectPage.otherProjectsReadKnowWhen"); },
} as const;
/** A description as typed: one line, a line break or tab pasted or typed in it a space (the hub keeps one line). */
export const oneLine = (v: string) => v.replace(/[\r\n\t\u2028\u2029]+/g, " ");
/** The description to send: trimmed, one line; empty, none (`project.set_description` without it clears it). */
export const descriptionSent = (v: string) => oneLine(v).trim();
/** Its length as the hub counts it, as sent: in characters, never in UTF-16 halves (an emoji is one). */
export const descriptionLength = (v: string) => [...descriptionSent(v)].length;
/** What is wrong with a description as typed: empty is fine (none), over the most is not. */
export const descriptionFault = (v: string) => {
  const n = descriptionLength(v);
  return n > DESCRIPTION_MAX ? t("settingsInline.projectPage.mostCharacters", { descriptionMax: String(DESCRIPTION_MAX), n: String(n) }) : "";
};

/**
 * Whether the hub's command takes a field, as the hub's record of settings says (each setting with its commands and
 * their arguments' schema; UNIFIED_SPEC 8.3): a row that sends a field only some hubs know is drawn only where the
 * hub's command takes it, and never sent to see. On main, `project.set_hive_heartbeat` drops an unknown
 * `skip_when_inactive` and keeps its missing `minutes` as every 10 minutes; `wiki.review_schedule_set` refuses it.
 */
export function takes(settings: ReadonlyArray<Record<string, unknown>>, command: string, field: string): boolean {
  const spec = settings.flatMap((s) => (Array.isArray(s.commands) ? (s.commands as Array<Record<string, unknown>>) : [])).find((c) => c.name === command);
  return hasProperty(spec?.args, field, 0);
}

function hasProperty(schema: unknown, field: string, depth: number): boolean {
  if (!schema || typeof schema !== "object" || depth > 12) return false;
  const o = schema as Record<string, unknown>;
  const props = o.properties;
  if (props && typeof props === "object" && Object.prototype.hasOwnProperty.call(props, field)) return true;
  for (const v of Object.values(o)) {
    if (Array.isArray(v) ? v.some((x) => hasProperty(x, field, depth + 1)) : hasProperty(v, field, depth + 1)) return true;
  }
  return false;
}

// ------------------------------------------------------------ folders sent with the work (RF-2)

/** A folder entry as the wire holds it. */
export type SentFolderWire = string | { path: string; node: string };

/** The words of the Folders section and its sheet. */
export const FOLDER_WORDS = {
  get anyMachine() { return t("settingsInline.projectPage.anyMachine"); },
  get unavailable() { return t("settingsInline.projectPage.unavailableMachine"); },
  get unsupported() { return t("settingsInline.projectPage.unsupported"); },
  placeholder: "~/work/app",
} as const;

/** A folder as sent: its path trimmed, a bare path when unbound. */
export const folderWire = (f: SentFolder): SentFolderWire => (f.node ? { path: f.path.trim(), node: f.node } : f.path.trim());

/** Whether a node is one of the owner's machines a folder may be bound to: not revoked, no sandbox, not Agent-Managed. */
export const isMachine = (n: { revoked?: unknown; sandbox?: unknown; agent_managed?: unknown }) => n.revoked !== true && !n.sandbox && !n.agent_managed;

/** The machines a folder may be bound to, by name. */
export function machineChoices(nodes: ReadonlyArray<Record<string, unknown>>): Array<{ value: string; name: string }> {
  return nodes
    .filter(isMachine)
    .map((n) => ({ value: String(n.id ?? ""), name: String(n.name ?? "") || t("settingsInline.projectPage.machine") }))
    .filter((c) => c.value)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A folder's row value: "Unsupported" for one no work reads now, else its machine: "Any machine", its name, or "Unavailable machine" (a fault). */
export function folderWord(f: SentFolder, nodes: ReadonlyArray<Record<string, unknown>>): { word: string; fault: boolean } {
  return folderUnsupported(f.path) ? { word: FOLDER_WORDS.unsupported, fault: true } : machineWord(f.node, nodes);
}

/** A folder's machine alone, whatever its path. */
export function machineWord(node: string | null, nodes: ReadonlyArray<Record<string, unknown>>): { word: string; fault: boolean } {
  if (!node) return { word: FOLDER_WORDS.anyMachine, fault: false };
  const n = nodes.find((x) => x.id === node);
  return n && isMachine(n) ? { word: String(n.name ?? "") || t("settingsInline.projectPage.machine"), fault: false } : { word: FOLDER_WORDS.unavailable, fault: true };
}

/** The machine a new folder starts on: the one machine when there is only one, else any machine (""). */
export const firstMachine = (choices: ReadonlyArray<{ value: string }>) => (choices.length === 1 ? choices[0]!.value : "");

/**
 * What is wrong with a folder as typed, before it is sent (the hub says the rest): empty, not absolute nor under `~`,
 * climbing out with `..`, or the same path on the same machine as another entry (`at`: the one being edited).
 */
export function folderFault(path: string, node: string | null, list: ReadonlyArray<SentFolder>, at: number | null): string {
  const p = path.trim();
  if (!p) return t("settingsInline.projectPage.enterFolder");
  if (!(p.startsWith("/") || p === "~" || p.startsWith("~/"))) return t("settingsInline.projectPage.start");
  if (p.split("/").includes("..")) return t("settingsInline.projectPage.noPath");
  if (list.some((f, i) => i !== at && pathKey(f.path) === pathKey(p) && (f.node ?? null) === (node ?? null))) return t("settingsInline.projectPage.alreadyList");
  return "";
}

/** The list with one entry added (`at` null), replaced, or taken out (`next` null). */
export function foldersAfter(list: ReadonlyArray<SentFolder>, at: number | null, next: SentFolder | null): SentFolder[] {
  if (at === null) return next ? [...list, next] : [...list];
  return next ? list.map((f, i) => (i === at ? next : f)) : list.filter((_, i) => i !== at);
}

/** The Folders sheet's ground, taken as it opens: the list and the project's row then, and the entry it edits (null: a new one). */
export type FolderSnap = { folders: SentFolder[]; row: Record<string, unknown>; at: number | null };

/** The ground the Folders sheet opens on for entry `i` (-1: a new folder), copied so a later sync never moves it. */
export function folderSnap(row: Record<string, unknown>, folders: ReadonlyArray<SentFolder>, i: number): FolderSnap {
  return { folders: folders.map((f) => ({ ...f })), row, at: i >= 0 && i < folders.length ? i : null };
}

/**
 * The sheet's ground taken again, once the hub refused a save because the list changed elsewhere: the list and the row as
 * they are now, and where the folder it edits (`was`, by its path and machine) stands in it. Null: that folder was
 * removed there meanwhile, so there is nothing left to edit. A new folder (`was` null) is still new.
 */
export function folderResnap(row: Record<string, unknown>, folders: ReadonlyArray<SentFolder>, was: SentFolder | null): FolderSnap | null {
  if (!was) return folderSnap(row, folders, -1);
  const at = folders.findIndex((f) => pathKey(f.path) === pathKey(was.path) && (f.node ?? null) === (was.node ?? null));
  return at < 0 ? null : folderSnap(row, folders, at);
}

/** What `project.set_sent` is sent: `next`, with the credentials and connections the row held, as held. */
export function sentWire(row: Record<string, unknown>, next: ReadonlyArray<SentFolder>): { folders: SentFolderWire[]; credentials: unknown[]; connections: unknown[] } {
  const sent = (((row.settings ?? {}) as { sent?: unknown }).sent ?? {}) as { credentials?: unknown; connections?: unknown };
  return {
    folders: next.map(folderWire),
    credentials: Array.isArray(sent.credentials) ? sent.credentials : [],
    connections: Array.isArray(sent.connections) ? sent.connections : [],
  };
}

/** A refusal of `project.set_sent`, in the folder's words where the record's are about a task's path. */
export function folderRefusal(reason: string): string {
  const r = reason.toLowerCase();
  if (r.includes("too broad")) return t("settingsInline.projectPage.tooBroadPickProjectFolder");
  if (r.includes("keys, logins") || r.includes("pill's own state")) return t("settingsInline.projectPage.holdsKeysLoginsPillsOwn");
  if (r.includes("climbs out")) return t("settingsInline.projectPage.noPath");
  if (r.includes("absolute")) return t("settingsInline.projectPage.start");
  if (r.includes("control characters")) return t("settingsInline.projectPage.noControlCharacters");
  if (/at most \d+ (paths|folders)/.test(r)) return t("settingsInline.projectPage.most32Folders");
  if (/at most \d+ characters/.test(r)) return t("settingsInline.projectPage.most1024Characters");
  if (r.includes("machine") || r.includes("node")) return t("settingsInline.projectPage.machineNotAvailable");
  return "";
}
