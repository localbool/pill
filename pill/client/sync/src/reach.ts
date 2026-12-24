// Who may use a resource: an account, a place, a connection, a Git account,
// a line or a resource only so many threads may hold at once. The record
// decides (`Reach` in the hub's rows); this is the same rule, read on the
// device, so a picker offers only what reaches the work and a resource can
// say who uses it.

import type { Row } from "./frames.js";

export type ProjectReach =
  | { kind: "none" }
  | { kind: "all" }
  | { kind: "only"; projects: string[] }
  | { kind: "compartments"; compartments: string[] };

export type ThreadReach = { kind: "none" } | { kind: "all_outside" } | { kind: "only"; threads: string[] };

export interface Reach {
  projects: ProjectReach;
  threads: ThreadReach;
  lines?: string[];
  except?: string[];
}

/** What a reach is set on, as `reach.set` names it. */
export type ReachTarget =
  | { kind: "account"; account: string }
  | { kind: "place"; place: string }
  | { kind: "connection"; connection: string }
  | { kind: "git_account"; git_account: string }
  | { kind: "channel"; channel: string }
  | { kind: "resource"; resource: string }
  /** A machine's Isolated VM (`vm:<node>`), apart from the machine itself (`ReachTarget::NodeVm`). */
  | { kind: "node_vm"; node: string }
  /** A sandbox provider: whose threads and tasks it runs (`ReachTarget::SandboxProvider`). */
  | { kind: "sandbox_provider"; provider: string };

/**
 * What `reach.set` is sent (pill-proto `ReachSet`): a reach, or `inherit` with no reach, for a target that has a reach
 * to fall back on (an Isolated VM follows its machine's again; a sandbox provider serves every work again). `force`
 * unbinds the threads that stand on it now.
 */
export type ReachSet = {
  target: ReachTarget;
  reach?: Reach;
  force?: boolean;
  inherit?: boolean;
};

/** Whether `reach.set` takes `inherit` for a target: only an Isolated VM and a sandbox provider have one to go back to. */
export const inherits = (target: ReachTarget): boolean => target.kind === "node_vm" || target.kind === "sandbox_provider";

/**
 * The arguments of `reach.set`: a reach as the record keeps it (`tidy`), or, with `null`, back to what it inherits
 * (`inherit: true`, no reach: the hub refuses a reach left out otherwise, so one is never widened by omission).
 */
export function reachSetOf(target: ReachTarget, reach: Reach | null, force = false): ReachSet {
  if (reach === null) {
    if (!inherits(target)) throw new Error(`${target.kind} has nothing to inherit`);
    return force ? { target, inherit: true, force } : { target, inherit: true };
  }
  return { target, reach: tidy(reach), force };
}

/** Work as a reach sees it: its project, that project's compartment, its root thread and its line. */
export interface ReachCtx {
  project: string | null;
  compartment: string | null;
  sealed: boolean;
  root: string | null;
  line: string | null;
}

/**
 * A thread as itself, as every project its parents sit in, and as its root:
 * a resource serves it only when it covers all of them.
 */
export interface Reaching {
  own: ReachCtx;
  root: ReachCtx;
  /** The parents between it and its root that sit in a project, each project once, nearest first; none `own` or `root` already is. */
  between: ReachCtx[];
}

/** How the rows a reach reads are found on the device. */
export interface ReachRows {
  thread: (id: string) => Row | undefined;
  project: (id: string) => Row | undefined;
  compartment: (id: string) => Row | undefined;
}

export const EVERYWHERE: Reach = { projects: { kind: "all" }, threads: { kind: "all_outside" } };
export const NOWHERE: Reach = { projects: { kind: "none" }, threads: { kind: "none" } };

/** A row's reach; left out, everywhere, as the record reads it. */
export function reachOf(row: Row | undefined): Reach {
  const r = (row?.reach ?? {}) as Partial<Reach>;
  return {
    projects: (r.projects as ProjectReach | undefined) ?? { kind: "all" },
    threads: (r.threads as ThreadReach | undefined) ?? { kind: "all_outside" },
    lines: r.lines ?? [],
    except: r.except ?? [],
  };
}

export function isEverywhere(reach: Reach): boolean {
  return reach.projects.kind === "all" && reach.threads.kind === "all_outside" && !reach.lines?.length && !reach.except?.length;
}

/** Whether it names this project or its compartment outright. */
export function names(reach: Reach, project: string, compartment: string | null): boolean {
  if (reach.except?.includes(project)) return false;
  const p = reach.projects;
  if (p.kind === "only") return p.projects.includes(project);
  if (p.kind === "compartments") return compartment !== null && p.compartments.includes(compartment);
  return false;
}

/** Whether work may use it: a sealed compartment's projects only by naming. */
export function covers(reach: Reach, at: ReachCtx): boolean {
  if (at.project) {
    if (reach.except?.includes(at.project)) return false;
    if (names(reach, at.project, at.compartment)) return true;
    if (at.sealed) return false;
    if (reach.projects.kind === "all") return true;
  } else if (at.sealed) {
    // Sealed outside every project (a root that could not be found): nothing names it, so nothing reaches it.
    return false;
  } else if (reach.threads.kind === "all_outside") {
    return true;
  }
  if (reach.threads.kind === "only" && at.root && reach.threads.threads.includes(at.root)) return true;
  return at.line !== null && (reach.lines ?? []).includes(at.line);
}

/** Every side a reach must cover: itself, its parents', its root's. */
export function sides(reaching: Reaching): ReachCtx[] {
  return [reaching.own, ...reaching.between, reaching.root];
}

export function coversThread(reach: Reach, reaching: Reaching): boolean {
  return sides(reaching).every((side) => covers(reach, side));
}

/** The side to name when nothing covers it: the nearest sealed one, else the thread's own. */
export function blocker(reaching: Reaching): ReachCtx {
  return sides(reaching).find((side) => side.sealed) ?? reaching.own;
}

/** What the rows say of a project's compartment. */
export function ctxOf(project: string | null, rows: Pick<ReachRows, "project" | "compartment">): ReachCtx {
  if (!project) return { project: null, compartment: null, sealed: false, root: null, line: null };
  const compartment = (rows.project(project)?.compartment as string | undefined) ?? null;
  const sealed = compartment ? rows.compartment(compartment)?.sealed === true : false;
  return { project, compartment, sealed, root: null, line: null };
}

function lineOf(thread: Row): string | null {
  const on = thread.reply_on as Row | undefined;
  if (on?.channel) return String(on.channel);
  const origin = thread.origin as Row | undefined;
  return origin?.kind === "channel" ? String(origin.channel) : null;
}

/** The most parents a thread's root is looked for through, as the record has it. */
export const ROOT_DEPTH = 64;

/**
 * A thread as a reach sees it, through its parents to its root (at most
 * `ROOT_DEPTH`): a thread outside projects is the work of its nearest parent
 * in a project, and every parent in a project between it and its root is a
 * side the reach must cover too. The record's `reaching_of`, read the same.
 *
 * A parent named but absent, or one still named past `ROOT_DEPTH`, makes the root an unknown wall:
 * `{ sealed: true, project: null, compartment: null }`. Then every check that keeps or shows anything by wall
 * reads the work as sealed, never by its known compartments alone.
 */
export function reachingOf(thread: Row, rows: ReachRows): Reaching {
  const chain: Row[] = [thread];
  // A parent named but not found, or past `ROOT_DEPTH`: the root is not known, so it is read as sealed in no
  // compartment and nothing reaches it.
  let missing: string | null = null;
  const nextParent = (at: Row): string | null => {
    const parent = (at.parent as Row | undefined)?.thread as string | undefined;
    return parent && !chain.some((t) => t.id === parent) ? parent : null;
  };
  for (let i = 0; i < ROOT_DEPTH; i++) {
    const parent = nextParent(chain[chain.length - 1]!);
    if (!parent) break;
    const up = rows.thread(parent);
    if (!up) {
      missing = parent;
      break;
    }
    chain.push(up);
  }
  // The walk ran out of steps with a parent still to look for.
  missing ??= nextParent(chain[chain.length - 1]!);
  const root = chain[chain.length - 1]!;
  const rootId = missing ?? String(root.id);
  const projectOf = (t: Row) => (t.project as string | null | undefined) ?? null;
  // A helper outside projects works for its nearest parent in a project.
  const ownProject = chain.map(projectOf).find((p) => p !== null) ?? null;
  const own = { ...ctxOf(ownProject, rows), root: rootId, line: lineOf(thread) };
  const ofRoot: ReachCtx =
    missing !== null
      ? { project: null, compartment: null, sealed: true, root: missing, line: null }
      : { ...ctxOf(projectOf(root), rows), root: rootId, line: lineOf(root) };
  const between: ReachCtx[] = [];
  // With the root missing, every parent found is between.
  for (const up of missing !== null ? chain.slice(1) : chain.slice(1, -1)) {
    const project = projectOf(up);
    if (project === null || project === own.project || project === ofRoot.project || between.some((b) => b.project === project)) continue;
    between.push({ ...ctxOf(project, rows), root: rootId, line: lineOf(up) });
  }
  return { own, root: ofRoot, between };
}

/** Work of a project, or outside projects, with no thread. */
export function reachingWork(project: string | null, rows: Pick<ReachRows, "project" | "compartment">): Reaching {
  const at = ctxOf(project, rows);
  return { own: at, root: at, between: [] };
}

/**
 * Who uses it, in a few words: "Everywhere", "Nowhere", or what it names.
 * `name` turns a project's or compartment's id into its name.
 */
export function reachWords(reach: Reach, name: { project: (id: string) => string; compartment: (id: string) => string }): string {
  if (isEverywhere(reach)) return "Everywhere";
  const parts: string[] = [];
  const p = reach.projects;
  if (p.kind === "all") parts.push(reach.except?.length ? `all projects but ${reach.except.map(name.project).join(", ")}` : "all projects");
  if (p.kind === "only") parts.push(p.projects.length === 1 ? name.project(p.projects[0]!) : `${p.projects.length} projects`);
  if (p.kind === "compartments") parts.push(p.compartments.map(name.compartment).join(", "));
  if (reach.threads.kind === "all_outside") parts.push("outside projects");
  if (reach.threads.kind === "only") parts.push(reach.threads.threads.length === 1 ? "1 thread" : `${reach.threads.threads.length} threads`);
  if (reach.lines?.length) parts.push(reach.lines.join(", "));
  if (!parts.length) return "Nowhere";
  const said = parts.join(", ");
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** The reach with its lists sorted and without repeats, as the record keeps it. */
export function tidy(reach: Reach): Reach {
  const sort = (xs: string[] | undefined) => [...new Set(xs ?? [])].sort();
  const p = reach.projects;
  const projects: ProjectReach =
    p.kind === "only" ? { kind: "only", projects: sort(p.projects) } : p.kind === "compartments" ? { kind: "compartments", compartments: sort(p.compartments) } : p;
  const threads: ThreadReach = reach.threads.kind === "only" ? { kind: "only", threads: sort(reach.threads.threads) } : reach.threads;
  const out: Reach = { projects, threads };
  if (reach.lines?.length) out.lines = sort(reach.lines);
  if (reach.except?.length) out.except = sort(reach.except);
  return out;
}
