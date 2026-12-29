// A Mac's Spotlight section (Settings, Places, a Mac's page), the parts that need no page: which folders are to be kept
// out of Spotlight (`Node.spotlight`) and how the Mac last said they stand (`Node.spotlight_status`), read whole whatever
// is left out; the rows drawn, which are the settings laid over that report; every count, each of the rows drawn; and
// what is wrong with a folder as it is typed. The bounds and the folders too broad to exclude are the hub's
// (`pill/crates/proto/src/spotlight.rs`).

import { plainWords } from "../shell/refusals";
import { machineWords } from "./nodeStorageModel";
import { notFound } from "./shared";
import "../i18n/catalogs/en/settings";
import "../i18n/catalogs/en/settingsInline";
import { t } from "../i18n/t";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const words = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);

export const MOST_FOLDERS = 64;
/** The longest path taken, in bytes. */
export const MOST_PATH_BYTES = 1024;

export interface Settings {
  enabled: boolean;
  /** Folders the member added. */
  extra: string[];
  /** Folders the Mac finds that stay in Spotlight. */
  keep: string[];
  /** Raised by each change; the report says the one it went by. */
  rev: number;
}
export function settingsOf(v: unknown): Settings {
  const s = obj(v);
  return { enabled: s.enabled === true, extra: texts(s.extra_paths), keep: texts(s.keep_indexed_paths), rev: count(s.rev) };
}

export type Category = "pill" | "project" | "ai" | "code" | "custom";
export type EntryState = "excluded_by_pill" | "already_excluded" | "kept_indexed" | "covered" | "skipped" | "error" | "still_excluded";
export interface Entry {
  path: string;
  category: Category;
  state: EntryState;
  /** A folder macOS refused, why, in plain words or "" for none; else the word or the folder the Mac named. */
  reason: string;
}
export interface Report {
  available: boolean;
  /** Why not: the words for it, or "". */
  unavailable: string;
  enabled: boolean;
  rev: number;
  /** The folders Pill has excluded there: with it off, those it could not give back. */
  managed: number;
  /** The folders it left out of `entries`. */
  more: number;
  entries: Entry[];
  home: string;
  checkedAt: number;
  error: string;
}
const CATEGORIES: readonly Category[] = ["pill", "project", "ai", "code", "custom"];
const STATES: readonly EntryState[] = ["excluded_by_pill", "already_excluded", "kept_indexed", "covered", "skipped", "error", "still_excluded"];
/** Those macOS refused, either way: what `1 failed` counts. */
const refused = (state: EntryState): boolean => state === "error" || state === "still_excluded";
const UNAVAILABLE: Record<string, string> = { get needs_update() { return t("settings.harnesses.needsNewerPill"); }, get not_supported() { return t("settings.nodeSpotlightModel.notSupportedMacos"); } };

/** `Node.spotlight_status` as this page reads it; null until the Mac, or the hub for it, has said anything. */
export function reportOf(v: unknown): Report | null {
  if (!v || typeof v !== "object") return null;
  const r = obj(v);
  const available = r.available === true;
  return {
    available,
    unavailable: available ? "" : (UNAVAILABLE[words(r.unavailable_reason)] ?? UNAVAILABLE.not_supported!),
    enabled: r.enabled === true,
    rev: count(r.settings_rev),
    managed: count(r.managed_count),
    more: count(r.more_count),
    // One of a kind this app does not know is one from a newer Mac: left out, never drawn as something it is not.
    entries: (Array.isArray(r.entries) ? r.entries : [])
      .map(obj)
      .filter((e) => words(e.path) && CATEGORIES.includes(e.category as Category) && STATES.includes(e.state as EntryState))
      .map((e) => ({ path: words(e.path), category: e.category as Category, state: e.state as EntryState, reason: refused(e.state as EntryState) ? machineWords(plainWords(e.reason, "")) : words(e.reason) })),
    home: words(r.home),
    checkedAt: count(r.checked_at),
    error: words(r.last_error),
  };
}

// --------------------------------------------------------------------- a change on its way

/** One press: what it sends beside the machine, and what the settings are with it. */
export type Change = { enabled: boolean } | { add_extra_paths: [string] } | { remove_extra_paths: [string] } | { add_keep_indexed: [string] } | { remove_keep_indexed: [string] };
/** The settings with a change laid over them, as the hub makes it: a folder is in one list at most. */
export function changed(was: Settings, c: Change): Settings {
  // Newer than any report so far, as the hub's own will be.
  const s = { ...was, rev: was.rev + 1 };
  const without = (list: string[], path: string) => list.filter((p) => p !== path);
  const withIt = (list: string[], path: string) => (list.includes(path) ? list : [...list, path]);
  if ("enabled" in c) return { ...s, enabled: c.enabled };
  if ("add_extra_paths" in c) return { ...s, extra: withIt(s.extra, c.add_extra_paths[0]), keep: without(s.keep, c.add_extra_paths[0]) };
  if ("remove_extra_paths" in c) return { ...s, extra: without(s.extra, c.remove_extra_paths[0]) };
  if ("add_keep_indexed" in c) return { ...s, keep: withIt(s.keep, c.add_keep_indexed[0]), extra: without(s.extra, c.add_keep_indexed[0]) };
  return { ...s, keep: without(s.keep, c.remove_keep_indexed[0]) };
}

/** Whether the Mac has yet to go by the settings as the hub has them. */
export const pending = (s: Settings, r: Report | null): boolean => (r?.rev ?? 0) < s.rev;

// --------------------------------------------------------------------- the rows

/** The groups, in the order they are drawn, whatever state their folders are in. */
export const GROUPS: ReadonlyArray<{ id: Category; name: string; fact: (n: number) => string }> = [
  { id: "project", get name() { return t("settingsInline.settings.projects"); }, fact: (n) => t(n === 1 ? "settings.nodeSpotlightModel.projects.one" : "settings.nodeSpotlightModel.projects.many", { n }) },
  { id: "code", get name() { return t("settingsInline.nodeSpotlightModel.code"); }, fact: (n) => t("settings.nodeSpotlightModel.code2", { n }) },
  { id: "ai", get name() { return t("settings.nodeSpotlightModel.aiTools"); }, fact: (n) => t("settings.nodeSpotlightModel.ai", { n }) },
  { id: "custom", get name() { return t("settingsInline.nodeSpotlightModel.added"); }, fact: (n) => t("settings.nodeSpotlightModel.added2", { n }) },
  { id: "pill", name: "Pill", fact: (n) => t("settings.nodeSpotlightModel.pill", { n }) },
];

export interface FolderRow {
  path: string;
  group: Category;
  /** Out of Spotlight, or to be: what the folded row counts. */
  excluded: boolean;
  /** Its mark: a check, none, or none for one macOS refused ("mixed" to a screen reader). One added has Remove in its place. */
  mark: "true" | "false" | "mixed";
  /** What a press sends; none where the row is no control. A folder the member added is removed by its own button. */
  press?: Change;
  remove?: Change;
  words: string;
  /** The words, in the fault colour. */
  fault: boolean;
  /** Under the path. */
  line: string;
  /** Excluded in macOS before Pill: its check is the second colour. */
  quiet: boolean;
  /** Its path is the second colour: kept indexed, or not there to be excluded. One inside an excluded folder is out with it. */
  dim: boolean;
}

const SKIPPED: Record<string, string> = { get missing() { return notFound(); }, get link() { return t("settings.nodeSpotlightModel.symlink"); }, get protected() { return t("settings.nodeSpotlightModel.tooBroad"); } };
export const KEPT = () => t("settings.nodeSpotlightModel.keptIndexed");
const NOT_EXCLUDED = () => t("settings.nodeSpotlightModel.notExcluded");
/** One macOS would not put back into Spotlight: it is excluded, so never said to be "Not excluded". */
const STILL_EXCLUDED = () => t("settings.nodeSpotlightModel.stillExcluded");

const inside = (path: string, folder: string) => path !== folder && path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);
/** A path as the Mac says it: from the home where it is under it. */
export const underHome = (path: string, home: string): string => (home && path === home ? "~" : home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);

/**
 * The rows as they stand: the settings laid over the last report, so a press shows at once and no row moves. None while
 * it is off. `again`: the folders macOS would not give back that were checked again here since that report. Without it
 * one reads as let go of by its project, which the settings do not tell apart.
 */
export function rowsOf(s: Settings, r: Report | null, again: ReadonlySet<string> = new Set()): FolderRow[] {
  if (!s.enabled) return [];
  const home = r?.home ?? "";
  const keep = new Set(s.keep.map((p) => underHome(p, home)));
  const extra = new Map(s.extra.map((p) => [underHome(p, home), p]));
  const rows: FolderRow[] = [];
  const row = (path: string, group: Category, more: Partial<FolderRow>): void => {
    const words = more.words ?? "";
    rows.push({ path, group, excluded: false, mark: "false", fault: false, line: "", quiet: false, ...more, words, dim: words === KEPT() || Object.values(SKIPPED).includes(words) });
  };
  // What was said with it off names only what could not be given back.
  const entries = r?.enabled ? r.entries : [];
  for (const e of entries) {
    if (e.category === "custom") {
      const own = extra.get(e.path);
      const stuck = e.state === "still_excluded";
      // Removed: gone at once, unless macOS would not give it back.
      if (own === undefined) {
        if (stuck) row(e.path, "custom", { mark: "mixed", words: STILL_EXCLUDED(), fault: true, line: e.reason });
        continue;
      }
      const failed = e.state === "error";
      row(e.path, "custom", {
        excluded: stuck || e.state === "excluded_by_pill" || e.state === "already_excluded",
        mark: failed ? "mixed" : e.state === "skipped" ? "false" : "true",
        remove: { remove_extra_paths: [own] },
        words: failed ? NOT_EXCLUDED() : e.state === "skipped" ? (SKIPPED[e.reason] ?? NOT_EXCLUDED()) : "",
        fault: failed,
        line: failed ? e.reason : e.state === "covered" && e.reason ? t("settings.nodeSpotlightModel.in", { reason: e.reason }) : "",
      });
    } else if (e.state === "already_excluded") row(e.path, e.category, { excluded: true, mark: "true", words: t("settings.nodeSpotlightModel.alreadyExcluded"), quiet: true });
    else if (e.state === "skipped") row(e.path, e.category, { words: SKIPPED[e.reason] ?? NOT_EXCLUDED() });
    else if (keep.has(e.path)) {
      const stuck = e.state === "still_excluded";
      row(e.path, e.category, { press: { remove_keep_indexed: [e.path] }, mark: stuck ? "mixed" : "false", words: stuck ? STILL_EXCLUDED() : KEPT(), fault: stuck, line: stuck ? e.reason : "" });
    } else if (e.state === "still_excluded" && !again.has(e.path)) row(e.path, e.category, { mark: "mixed", words: STILL_EXCLUDED(), fault: true, line: e.reason });
    else if (e.state === "error") row(e.path, e.category, { press: { add_keep_indexed: [e.path] }, mark: "mixed", words: NOT_EXCLUDED(), fault: true, line: e.reason });
    else row(e.path, e.category, { press: { add_keep_indexed: [e.path] }, excluded: true, mark: "true" });
  }
  // One added since the report, or on its way: excluded with the folder around it, else to be excluded.
  for (const [path, own] of extra) {
    if (rows.some((x) => x.path === path)) continue;
    const around = rows.find((x) => x.excluded && inside(path, x.path));
    row(path, "custom", { excluded: !around, mark: "true", remove: { remove_extra_paths: [own] }, line: around ? t("settings.nodeSpotlightModel.in2", { path: around.path }) : "" });
  }
  const at = (group: Category) => GROUPS.findIndex((g) => g.id === group);
  // By path as a person reads down it, capitals and small letters together; one spelled two ways, as written.
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return rows.sort((a, b) => at(a.group) - at(b.group) || order(a.path.toLowerCase(), b.path.toLowerCase()) || order(a.path, b.path));
}

/** The folded row in short: how many are excluded, how many failed, and the facts under its name, none of them 0. */
export function summed(rows: readonly FolderRow[]): { excluded: number; failed: number; facts: string[] } {
  const of = (group: Category) => rows.filter((x) => x.group === group && x.excluded).length;
  const kept = rows.filter((x) => x.words === KEPT()).length;
  return {
    excluded: rows.filter((x) => x.excluded).length,
    failed: rows.filter((x) => x.words === NOT_EXCLUDED() || x.words === STILL_EXCLUDED()).length,
    facts: [...GROUPS.filter((g) => of(g.id)).map((g) => g.fact(of(g.id))), ...(kept ? [t("settings.nodeSpotlightModel.keptIndexed2", { kept })] : [])],
  };
}

/** What the folded row says, and whether there is a list to open. */
export function foldOf(s: Settings, r: Report | null, rows: readonly FolderRow[], online: boolean): { value: string; opens: boolean } {
  const opens = rows.length > 0;
  // Not looked at since it was turned on: any row is one added here, and how many the Mac finds is not known.
  if (!r?.enabled || (r.error && !opens)) return { value: online && pending(s, r) ? t("settingsInline.updates.checking") : t("settingsInline.harnesses.notCheckedYet"), opens };
  return { value: opens ? t("settings.nodeSpotlightModel.excluded", { excluded: summed(rows).excluded }) : t("settings.nodeSpotlightModel.noneFound"), opens };
}

// --------------------------------------------------------------------- a folder as it is typed

/** Folders of a home, and of the machine, that are never excluded: the hub's own lists (`HOME_PROTECTED`, `ROOTS_PROTECTED`). */
export const HOME_PROTECTED = ["desktop", "documents", "downloads", "library", "library/application support", "pictures", "movies", "music", "applications"];
export const ROOTS_PROTECTED = ["/applications", "/library", "/network", "/private", "/private/etc", "/private/tmp", "/private/var", "/tmp", "/users", "/var", "/volumes"];

/** A person's own folders, a home, a volume, the machine's roots: too much to take out of Spotlight. */
export function tooBroad(path: string): boolean {
  let p = path.toLowerCase();
  if (p.startsWith("~")) return p.length < 3 || HOME_PROTECTED.includes(p.slice(2));
  if (p === "/system/volumes/data") p = "/";
  else if (p.startsWith("/system/volumes/data/")) p = p.slice("/system/volumes/data".length);
  if (p === "/" || p === "/system" || p.startsWith("/system/") || ROOTS_PROTECTED.includes(p)) return true;
  const [, root, name, ...rest] = p.split("/");
  if (!name || (root !== "volumes" && root !== "users")) return false;
  return !rest.length || (root === "users" && HOME_PROTECTED.includes(rest.join("/")));
}

/** A typed folder in the form it is kept in, or what is wrong with it. */
export function typed(text: string, s: Settings, rows: readonly FolderRow[], home: string): { path: string; fault: string } {
  const given = text.trim();
  const no = (fault: string) => ({ path: "", fault });
  if (!given) return no(t("settingsInline.projectPage.enterFolder"));
  if (new TextEncoder().encode(given).length > MOST_PATH_BYTES) return no(t("settings.nodeSpotlightModel.pathTooLong"));
  // eslint-disable-next-line no-control-regex -- the hub's own `char::is_control`, the C1 controls with it.
  if (/[\u0000-\u001f\u007f-\u009f]/.test(given)) return no(t("settings.nodeSpotlightModel.noHiddenCharactersPath"));
  if (!given.startsWith("/") && given !== "~" && !given.startsWith("~/")) return no(t("settingsInline.projectPage.start"));
  const parts = given.replace(/^~/, "").split("/").filter((p) => p && p !== ".");
  if (parts.includes("..")) return no(t("settingsInline.projectPage.noPath"));
  const path = underHome(`${given.startsWith("~") ? "~" : ""}/${parts.join("/")}`, home);
  if (tooBroad(path.replace(/^~\/$/, "~"))) return no(t("settings.nodeSpotlightModel.tooBroadPickFolderInside"));
  // One that is kept indexed is excluded again by adding it, not refused.
  const listed = rows.some((x) => x.path === path && x.words !== KEPT() && x.words !== STILL_EXCLUDED());
  if (listed || s.extra.some((p) => underHome(p, home) === path)) return no(t("settingsInline.projectPage.alreadyList"));
  if (s.extra.length >= MOST_FOLDERS) return no(t("settings.nodeSpotlightModel.mostFolders", { mostFolders: MOST_FOLDERS }));
  return { path, fault: "" };
}
