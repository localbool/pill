// Pill's AppImage in a Linux desktop's applications menu, as the page sees it (`pill/desktop/src/appimage.rs`): a typed
// bridge over `window.__PILL_DESKTOP__.appimage`, which the shell offers in its main window alone and only while Pill
// runs from its own AppImage, so nothing of this is drawn on the web, a PWA, the phones, macOS, Windows, a .deb or .rpm,
// or an older shell; and the pure half of what the card on Home and Settings say of it, in fixed words per code
// (`appimage::Code`), never the shell's own.
//
// No page imports: the unit tests (`desktopAppImage.test.mjs`) read it as it is.

import { percent } from "../fleet/progress";
import "../i18n/catalogs/en/panels";
import { t } from "../i18n/t";
import type { Key } from "../i18n/types";
import { appImageMoving } from "./appImageMoving";

export { appImageMoving };

/** Where the add stands (`appimage::Standing`). */
export type AppImageStanding = "not_added" | "adding" | "restart_pending" | "restarting" | "added" | "other_copy" | "external" | "error";
/** What becomes of the file Pill runs from (`appimage::MoveMode`). */
export type MoveMode = "move" | "copy" | "in_place";
/** Why the last try did not go (`appimage::Code`). */
export type AppImageFault = "no_space" | "not_writable" | "source_gone" | "copy_failed" | "start_failed" | "other";

/** What the shell says (`appimage::AppImageState`). */
export interface AppImageState {
  state: AppImageStanding;
  move_mode: MoveMode;
  home: string;
  running_from: string;
  canonical_path: string;
  current_version: string;
  /** Another copy is the one in the menu, whether or not a try to replace it failed. */
  other_copy: boolean;
  /** A copy is where Pill is added, in no menu, that this one may not take the place of: an add only gives it its entry. */
  copy_there: boolean;
  other_version: string | null;
  /** This one is newer than it. */
  can_replace: boolean;
  external_entry: string | null;
  bytes_done: number | null;
  bytes_total: number | null;
  bytes_needed: number | null;
  bytes_free: number | null;
  error_code: string | null;
  error_folder: string | null;
  /** The person has neither turned the prompt off nor put it off. */
  prompt: boolean;
  /** Nothing can be added yet: this version has not come up. The app's own update is the updater's to say. */
  busy: boolean;
  /** Said once, after an add. */
  just_added: boolean;
  /** The folder the original is still in, though it was to be moved. */
  original_kept: string | null;
}

/** The shell's methods (`script.rs`, `appimage`). Each answers the state it left, or rejects. */
export interface AppImageApi {
  version: number;
  getState(): Promise<AppImageState>;
  add(): Promise<AppImageState>;
  restart(): Promise<AppImageState>;
  remove(): Promise<AppImageState>;
  undoRemove(): Promise<AppImageState>;
  dismiss(mode: "later" | "never"): Promise<AppImageState>;
  ackNotice(): Promise<AppImageState>;
  onState(cb: (s: AppImageState) => void): () => void;
}

const METHODS = ["getState", "add", "restart", "remove", "undoRemove", "dismiss", "ackNotice", "onState"] as const;

/**
 * The bridge when this page runs in Pill's own AppImage, else null. A test harness (`__PILL_TEST__`) may stand one in as
 * `__PILL_TEST_APPIMAGE__`; a shipped page never reads it.
 */
export function appImageApi(g: unknown = globalThis): AppImageApi | null {
  const w = (g ?? {}) as { __PILL_DESKTOP__?: { appimage?: unknown }; __PILL_TEST__?: unknown; __PILL_TEST_APPIMAGE__?: unknown };
  let a: unknown = null;
  try {
    a = w.__PILL_DESKTOP__?.appimage ?? (w.__PILL_TEST__ === true ? w.__PILL_TEST_APPIMAGE__ : null);
  } catch {
    return null;
  }
  if (!a || typeof a !== "object") return null;
  const api = a as Record<string, unknown>;
  return METHODS.every((m) => typeof api[m] === "function") ? (a as AppImageApi) : null;
}

const STANDINGS: ReadonlySet<string> = new Set(["not_added", "adding", "restart_pending", "restarting", "added", "other_copy", "external", "error"]);
const MODES: ReadonlySet<string> = new Set(["move", "copy", "in_place"]);

/** What the shell said, when it reads as a state; one a newer shell shapes otherwise is none, never half of one. */
export function readAppImage(v: unknown): AppImageState | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Record<string, unknown>;
  const word = (x: unknown): string | null => (typeof x === "string" && x ? x : null);
  const count = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null);
  const from = word(s.running_from);
  const to = word(s.canonical_path);
  if (!STANDINGS.has(String(s.state)) || !MODES.has(String(s.move_mode)) || !from || !to) return null;
  return {
    state: s.state as AppImageStanding,
    move_mode: s.move_mode as MoveMode,
    home: word(s.home) ?? "",
    running_from: from,
    canonical_path: to,
    current_version: word(s.current_version) ?? "",
    other_copy: s.other_copy === true,
    copy_there: s.copy_there === true,
    other_version: word(s.other_version),
    can_replace: s.can_replace === true,
    external_entry: word(s.external_entry),
    bytes_done: count(s.bytes_done),
    bytes_total: count(s.bytes_total),
    bytes_needed: count(s.bytes_needed),
    bytes_free: count(s.bytes_free),
    error_code: word(s.error_code),
    error_folder: word(s.error_folder),
    prompt: s.prompt === true,
    busy: s.busy === true,
    just_added: s.just_added === true,
    original_kept: word(s.original_kept),
  };
}

// ------------------------------------------------------------------ paths

/** A path as it is shown: the home folder as `~`. */
export function tilde(path: string, home: string): string {
  const root = home.replace(/\/+$/, "");
  if (!root) return path;
  if (path === root) return "~";
  return path.startsWith(`${root}/`) ? `~${path.slice(root.length)}` : path;
}

/** The folder a path lies in. */
export function folderOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at > 0 ? path.slice(0, at) : "/";
}

/** How many of a file name's last characters are never cut: its extension, and what tells two builds apart. */
const TAIL = 16;

/**
 * A path in three parts, by what may be cut where it does not fit: the folder first, then the middle of a file name too
 * long by itself, and never its end (`.AppImage`). The slash between goes with the name (`~/Downl…/Pill.AppImage`).
 * Joined, they are the path.
 */
export function pathParts(path: string): { folder: string; name: string; end: string } {
  const at = Math.max(0, path.lastIndexOf("/"));
  const file = path.slice(at);
  const cut = file.length > TAIL * 2 ? file.length - TAIL : 0;
  return { folder: path.slice(0, at), name: cut ? file.slice(0, cut) : "", end: file.slice(cut) };
}

// ------------------------------------------------------------------ words

/** Each code in words. `not_writable` names the folder that refused (`reasonWords`). */
export const REASONS = {
  no_space: "panels.appImage.why.noSpace",
  not_writable: "panels.appImage.why.notWritable",
  source_gone: "panels.appImage.why.sourceGone",
  copy_failed: "panels.appImage.why.copyFailed",
  start_failed: "panels.appImage.why.startFailed",
  other: "panels.appImage.why.other",
} as const satisfies Record<AppImageFault, Key>;

/** Why a try did not go; a code this app does not know is said as plainly as can be. */
export function reasonWords(s: Pick<AppImageState, "error_code" | "error_folder" | "canonical_path" | "home">): string {
  const code = typeof s.error_code === "string" && Object.hasOwn(REASONS, s.error_code) ? (s.error_code as AppImageFault) : "other";
  const place = tilde(folderOf(s.canonical_path), s.home);
  if (code === "not_writable") return t(REASONS[code], { folder: s.error_folder ? tilde(s.error_folder, s.home) : place });
  return code === "start_failed" ? t(REASONS[code], { folder: place }) : t(REASONS[code]);
}

/**
 * The prompt's second line: what the person cannot see coming. The file leaves its folder (or is copied), and the
 * window closes; not that, while threads run, since the restart waits for them. None where nothing moves.
 */
export function promptLine(s: Pick<AppImageState, "move_mode" | "canonical_path" | "home">, interrupts: boolean): string {
  if (s.move_mode === "in_place") return "";
  const folder = tilde(folderOf(s.canonical_path), s.home);
  if (s.move_mode === "move") return t(interrupts ? "panels.appImage.moves" : "panels.appImage.movesRestarts", { folder });
  return t(interrupts ? "panels.appImage.copies" : "panels.appImage.copiesRestarts", { folder });
}

/** The card's title, by where the add stands. */
export function cardTitle(state: AppImageStanding): string {
  if (state === "adding") return t("panels.appImage.adding");
  if (state === "restarting") return t("panels.appImage.restarting");
  if (state === "restart_pending") return t("panels.appImage.added");
  return t(state === "error" ? "panels.appImage.failed" : "panels.appImage.notAdded");
}

/** How much of the copy is made, as a whole percent: 100 is the end's to say, not the last bytes'. None: not known. */
export const addingPct = (s: Pick<AppImageState, "bytes_done" | "bytes_total">): number | null => (s.bytes_total ? Math.min(99, percent((s.bytes_done ?? 0) / s.bytes_total)) : null);

/** The toast after the restart, and its second line where the original could not be deleted. */
export function addedToast(s: Pick<AppImageState, "original_kept" | "home">): { text: string; subtitle?: string } {
  return { text: t("panels.appImage.added"), ...(s.original_kept ? { subtitle: t("panels.appImage.originalKept", { folder: tilde(s.original_kept, s.home) }) } : {}) };
}

// ------------------------------------------------------------------ when

/**
 * Whether the card may come up: the menu has no Pill (or the last try failed), the person has not turned the prompt off,
 * and nothing keeps Pill from being added now. Where another copy is there already, it is Settings' alone.
 */
export const promptable = (s: AppImageState | null | undefined): boolean => !!s && s.prompt && !s.busy && !s.other_copy && !s.copy_there && (s.state === "not_added" || s.state === "error");

/** Whether a card that is up still has something to say. */
export const cardStands = (s: AppImageState | null | undefined): boolean => !!s && (appImageMoving(s) || s.state === "restart_pending" || ((s.state === "not_added" || s.state === "error") && s.prompt && !s.other_copy && !s.copy_there));

/**
 * What an add pressed here comes to as it is done: Pill restarts by itself only where that interrupts nothing (`held`:
 * what the page would lose, `holdNow`; `interrupts`: threads this app's own hub runs, or it is not known yet).
 */
export const restartsAlone = (f: { interrupts: boolean; held: unknown }): boolean => !f.interrupts && !f.held;
