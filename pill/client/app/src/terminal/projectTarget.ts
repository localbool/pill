// Where a project's Terminal opens (its menu's Terminal, on every frame): on the machine and in the folder its work runs
// in, in the terminal already open there, or below it (a shell says the folder it is in now, `cd` and all), if there is
// one, so pressing it again goes back to a shell and never makes a second. A project with no machine of its own, or whose
// machine is away, opens the Terminal as Home's menu does.
// Pure but for the one word `reuse` leaves for the Terminal's screen.

import type { TerminalSessionInfo } from "@pill/sync";
import { folderShownOn, folderUnsupported, pathKey, projectFolders } from "../settings/projectFolders";
import type { Place } from "../route";

type Session = Pick<TerminalSessionInfo, "node" | "id" | "cwd" | "exited">;

/** `open`: a new shell there; `session`: one already open there; `fallback`: nowhere of its own. */
export type ProjectTerminal = { kind: "open"; node: string; cwd?: string } | { kind: "session"; node: string; session: string } | { kind: "fallback" };

/** A home folder as the machine writes it, before what is under it. */
const HOME = /^(?:\/(?:Users|home)\/[^/]+|(?:\/var)?\/root|[A-Za-z]:\/Users\/[^/]+)(?=\/|$)/;

/**
 * Whether `is` holds of two folders of one machine. A project's may be written under `~`, where a terminal's is always
 * whole: which home that is only the machine knows, so any home does.
 */
function compared(a: string, b: string, is: (x: string, y: string) => boolean): boolean {
  const [x, y] = [pathKey(a), pathKey(b)];
  if (is(x, y)) return true;
  const tilde = (p: string) => p === "~" || p.startsWith("~/");
  return tilde(x) !== tilde(y) && is(x.replace(HOME, "~"), y.replace(HOME, "~"));
}

/** The same folder. */
export const sameFolder = (a: string, b: string): boolean => compared(a, b, (x, y) => x === y);

/** `a` is a folder somewhere below `b`: `/work/app/src` of `/work/app`, and `/work/app2` not. */
export const folderBelow = (a: string, b: string): boolean => compared(a, b, (x, y) => !!y && x !== y && x.startsWith(y.endsWith("/") ? y : `${y}/`));

/**
 * The terminal running on `node` in `cwd`, else in a folder below it (in any folder, with none), the newest of several;
 * never one that has ended.
 */
export function openAt<T extends Session>(sessions: readonly T[], node: string, cwd?: string): T | null {
  const there = sessions.filter((t) => t.node === node && !t.exited);
  if (!cwd) return there.at(-1) ?? null;
  return there.filter((t) => sameFolder(t.cwd ?? "", cwd)).at(-1) ?? there.filter((t) => folderBelow(t.cwd ?? "", cwd)).at(-1) ?? null;
}

/**
 * Where `project`'s Terminal opens, `online` saying which machines are up and `sessions` what is open now: its first
 * folder bound to a machine that is, else the machine it runs on, in the first folder it has there. The list of terminals
 * is read again only while the Terminal is on screen: from anywhere else, `sessions` is none, and the screen looks for one
 * already open once it has the list as it is now (`askReuse`), never at one that has since been closed.
 */
export function resolveProjectTerminalTarget(project: { target?: unknown; settings?: unknown }, online: (node: string) => boolean, sessions: readonly Session[]): ProjectTerminal {
  // A folder no work reads any more is not opened either.
  const folders = projectFolders(project).filter((f) => !folderUnsupported(f.path));
  const bound = folders.find((f) => f.node && online(f.node));
  const target = typeof project.target === "string" ? project.target : "";
  const on = /^(?:node|vm):(.+)$/.exec(target)?.[1];
  const node = bound?.node ?? (on && online(on) ? on : null);
  if (!node) return { kind: "fallback" };
  const cwd = (bound ?? folders.find((f) => folderShownOn(f, target, node)))?.path.trim();
  const there = openAt(sessions, node, cwd);
  return there ? { kind: "session", node, session: there.id } : { kind: "open", node, ...(cwd ? { cwd } : {}) };
}

/** The Terminal's address for it. */
export function projectTerminalPlace(to: ProjectTerminal): Place {
  if (to.kind === "fallback") return { project: null, screen: { kind: "terminal" } };
  if (to.kind === "session") return { project: null, screen: { kind: "terminal", node: to.node, session: to.session } };
  return { project: null, screen: { kind: "terminal", node: to.node, ...(to.cwd ? { cwd: to.cwd } : {}) } };
}

// A machine and folder in an address ask for a new shell, whoever made it (Files' Open in Terminal, New terminal). From a
// project's menu one already open there will do, and which are open may not be known yet (the Terminal not visited): the
// screen looks once it has the list. Said beside the address and not in it, for that one move alone.
let reuse = "";
const asKey = (node: string, cwd?: string) => `${node}\u0000${cwd ?? ""}`;
/** The move being made may end at a terminal already open there. */
export function askReuse(to: ProjectTerminal): void {
  reuse = to.kind === "open" ? asKey(to.node, to.cwd) : "";
}
/** Whether the move to this machine and folder said so. */
export const reuseAsked = (node: string, cwd?: string): boolean => reuse === asKey(node, cwd);
/** The page is at `to` now. Anywhere but where that move went, it was left before it was answered, and its word goes too. */
export function reuseLeft(to: Place): void {
  const s = to.screen;
  if (reuse && !(s.kind === "terminal" && s.node && !s.session && reuseAsked(s.node, s.cwd))) reuse = "";
}
/** Answered: the next address that names them opens a new one. */
export function reuseDone(): void {
  reuse = "";
}
