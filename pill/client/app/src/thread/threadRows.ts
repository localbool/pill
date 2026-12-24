// The other threads a thread pane reads (the ones it started and opened, the helpers and peers its turns name, the
// thread it waits on) and the roles they name, watched by the pane itself: `the().row` holds a row only while some view
// watches it, so a row read there alone was missing on a fresh page (a live discussion with Hive drawn in the
// background group, its labels falling back to the kind, a peer named "another thread") and never read again once it
// came. What the background group (`Tray`) and the live end's peer line are drawn from is derived here, as rows come.
//
// Two halves, as the pane reads them: `useChildRoles` before its discussion lines (`started`, which the turns are
// paired with), `useTrayRows` after its turns (whose helper and peer blocks name more threads).

import { createEffect, createMemo } from "solid-js";
import type { Accessor } from "solid-js";
import type { Row } from "@pill/sync";
import { hydrator, link, the, useRowsOf, workingSetActive } from "../sync";
import { runsNow } from "../shell/grouping";
import { cap, str } from "../ui";
import { backgroundOf, backgroundThreadLabels, helperMode, peerMode, trayOrder } from "./blocks";
import type { BgJob, TrayItem, Turn } from "./blocks";
import { peerTitle } from "./PeerCard";

/** Two sorted id lists alike: a memo of ids keyed on this wakes only when the set it names changes. */
export const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** A thread this one started or opened, as its discussion lines read it (`withDiscussions`). */
export type StartedLine = { thread: string; title: string; project: string | null; discussion: boolean };

/** Two lists of started threads alike in all the lines read: a child row's last line or state changes nothing. */
export const sameStarted = (a: readonly StartedLine[], b: readonly StartedLine[]) =>
  a.length === b.length && a.every((x, i) => x.thread === b[i]!.thread && x.title === b[i]!.title && x.project === b[i]!.project && x.discussion === b[i]!.discussion);

/**
 * The threads `self` started and opened, oldest first: a discussion is one opened from it (`origin.thread`) for a role
 * that is its project's Hive, as `roleOf` reads the role (none yet: not a discussion, until it comes).
 */
export function startedLines(children: Iterable<Row>, roleOf: (role: string) => Row | null | undefined, self: string): StartedLine[] {
  return [...children]
    .filter((t) => str(t.id) && str(t.id) !== self)
    .sort((a, b) => (Number(a.created_rev) || 0) - (Number(b.created_rev) || 0))
    .map((t) => {
      const role = str(t.role);
      const r = role ? roleOf(role) : null;
      return { thread: str(t.id), title: str(t.title), project: str(t.project) || null, discussion: !!role && r?.project_role === "hive" && str((t.origin as Row | null | undefined)?.thread) === self };
    });
}

/**
 * The threads the turns or the row name that `known` does not hold and the pane may draw: a helper it delegated to
 * that its entry still says is alive (a settled one is never a row of the background group, `helperMode`), a thread a
 * question this one asked went to while it waits on a reply (the only kind the live end's peer line names, `peerMode`;
 * one asked of this thread is never named), the thread it waits on (`waitingOn`). Sorted, never `self`.
 */
export function extraThreadIdsOf(turns: readonly Turn[], waitingOn: string, self: string, known: ReadonlyMap<string, unknown>): string[] {
  const ids = new Set<string>();
  if (waitingOn) ids.add(waitingOn);
  for (const t of turns) {
    if (t.kind !== "ag") continue;
    for (const b of t.blocks) {
      if (b.kind === "helper" && b.thread && helperMode(b.thread, b.state, null, false)) ids.add(b.thread);
      else if (b.kind === "peer_ask" && b.peerThread && b.direction !== "incoming" && peerMode(b, null, false)) ids.add(b.peerThread);
    }
  }
  ids.delete(self);
  return [...ids].filter((id) => !known.has(id)).sort();
}

/** A background thread's state as the group says it, from its row (`fallback` while none is held). */
export function threadStateOf(r: Row | null | undefined, fallback: string): string {
  if (!r) return fallback;
  if ((r.quiet as Row | null | undefined)?.stuck_at) return "stuck";
  if (r.state === "queued") return "queued";
  return runsNow(r) ? "running" : "done";
}

/**
 * A row the copy holds now, read as `the().row` reads it: none before the app has a line. Only for a row some view
 * watches already, or as the fallback while a watched one comes: it is never read again when the row comes.
 */
export function peek(kind: string, id: string): Row | null | undefined {
  try {
    return the().row(kind, id);
  } catch {
    return undefined;
  }
}

/** The threads a pane started and opened, by id, and the roles they name, each watched. */
export function useChildRoles(children: Accessor<Row[]>) {
  const childById = createMemo(() => new Map(children().map((t) => [str(t.id), t] as const)));
  const childRoleIds = createMemo(() => [...new Set([...childById().values()].map((t) => str(t.role)).filter(Boolean))].sort(), { equals: sameIds });
  const childRoles = useRowsOf("role", childRoleIds);
  const childRoleById = createMemo(() => new Map(childRoles().map((r) => [str(r.id), r] as const)));
  /** A role by id: watched here, else the copy's (watched elsewhere). */
  const roleOf = (role: string): Row | null | undefined => childRoleById().get(role) ?? peek("role", role);
  return { childById, childRoleIds, childRoles, roleOf };
}
export type ChildRoles = ReturnType<typeof useChildRoles>;

/**
 * What the background group and the live end's peer line read, kept current as rows come: the threads the turns and
 * the row name besides the started ones (`watchedThreads`, on a working set asked for by id), their roles' names, and
 * from them the group's rows (`trayItems`) and the peer a question holds the turn on (`peerHolding`).
 */
export function useTrayRows(o: {
  id: Accessor<string>;
  row: Accessor<Row | null | undefined>;
  turns: Accessor<Turn[]>;
  jobs: Accessor<BgJob[]>;
  running: Accessor<boolean>;
  waitingByAction: Accessor<boolean>;
  startedRows: Accessor<Row[]>;
  started: Accessor<StartedLine[]>;
  children: ChildRoles;
}) {
  const { childById, childRoleIds, childRoles } = o.children;
  const extraThreadIds = createMemo(() => extraThreadIdsOf(o.turns(), str((o.row()?.waiting_on as Row | null | undefined)?.thread), o.id(), childById()), { equals: sameIds });
  const extraThreadRows = useRowsOf("thread", extraThreadIds);
  const extraThreadsWanted = createMemo(() => (workingSetActive() && extraThreadIds().length ? `${link()}\u0000${extraThreadIds().join(",")}` : ""));
  createEffect(extraThreadsWanted, (w) => {
    if (!w) return;
    for (const id of w.slice(w.indexOf("\u0000") + 1).split(",")) if (id) hydrator.want("thread", id);
  });
  const watchedThreads = createMemo(() => {
    const all = new Map(childById());
    for (const r of extraThreadRows()) all.set(str(r.id), r);
    return all;
  });
  // Their roles, watched apart from the started threads' (`childRoles`), which the discussion lines read before the
  // turns are.
  const extraRoleIds = createMemo(
    () => {
      const have = new Set(childRoleIds());
      return [...new Set(extraThreadRows().map((t) => str(t.role)).filter((r) => r && !have.has(r)))].sort();
    },
    { equals: sameIds },
  );
  const extraRoles = useRowsOf("role", extraRoleIds);
  const roleNames = createMemo(() => new Map([...childRoles(), ...extraRoles()].map((r) => [str(r.id), cap(str(r.name))] as const)));
  /** A thread by id: watched here, else the copy's (watched elsewhere). */
  const threadOf = (id: string): Row | null | undefined => watchedThreads().get(id) ?? peek("thread", id);
  const threadState = (id: string, fallback: string) => threadStateOf(threadOf(id), fallback);
  // A background thread's title and role name (S6): a rename or a role change redraws the group.
  const threadTitleRole = (id: string) => {
    const r = threadOf(id);
    const role = str(r?.role);
    return { title: str(r?.title), role: role ? (roleNames().get(role) ?? cap(str(peek("role", role)?.name))) : "" };
  };
  // The thread a blocking question waits on (gap G6). What else holds the turn is the background group's blocking rows
  // (`trayHolding`), counted there once.
  const peerHolding = createMemo(() => {
    let peer: string | null = null;
    const r = o.row();
    const running = o.running();
    const on = r?.waiting_on as Row | null | undefined;
    if (on && running) peer = peerTitle(threadOf(str(on.thread)), "", "another thread");
    if (!on)
      for (const t of o.turns()) {
        if (t.kind !== "ag") continue;
        for (const b of t.blocks) if (b.kind === "peer_ask" && peerMode(b, r, running) === "holds") peer = peerTitle(threadOf(b.peerThread), b.peerLabel, "another thread");
      }
    return peer;
  });
  // The background group's rows: everything alive it delegated, what holds the turn first (`blocking`), then tool calls
  // (`backgroundOf`); a thread it made that no helper block names is counted too, by its row. A discussion with Hive is
  // a line in the flow, never a row here.
  const trayItems = createMemo<TrayItem[]>(() => {
    const row = o.row();
    const waiting = o.waitingByAction();
    const items = backgroundOf(
      o.turns(),
      o.jobs(),
      (id, fallback) => {
        const r = threadOf(id);
        return { state: threadState(id, fallback), ...threadTitleRole(id), made: str((r?.parent as Row | null | undefined)?.as) !== "helper", project: str(r?.project) || null };
      },
      row,
      o.running(),
      waiting,
    );
    const have = new Set(items.map((i) => i.thread).filter(Boolean));
    const discussions = new Set(o.started().filter((d) => d.discussion).map((d) => d.thread));
    for (const t of o.startedRows()) {
      const id = str(t.id);
      if (have.has(id) || discussions.has(id)) continue;
      const state = threadState(id, "done");
      const mode = helperMode(id, state, row, waiting);
      if (!mode) continue;
      // A fork is a thread of its own: it never waits in its source's background.
      if (str((t.parent as Row | null | undefined)?.as) === "fork") continue;
      const helper = str((t.parent as Row | null | undefined)?.as) === "helper";
      const { title, role } = threadTitleRole(id);
      items.push({ key: `thr:${id}`, kind: helper ? "helper" : "made", ...backgroundThreadLabels(title, role, !helper), blocking: mode === "holds", state, at: Number(t.running_since) || Number(t.last_at) || 0, thread: id, project: str(t.project) || null });
    }
    return trayOrder(items);
  });
  return { watchedThreads, peerHolding, trayItems };
}

/** The most rows `keptRows` holds for one key: past it, the longest unseen goes first. */
export const KEPT_ROWS_MOST = 64;

/**
 * Rows kept for one key (a composer's draft) past the watch that brought them: a send clears the draft's references
 * at once, and the rows they named (no longer watched) are still read when a refusal of them comes back. `take` adds
 * what the watch holds now, and lets everything go when the key changes; at most `most` are kept.
 */
export function keptRows(most = KEPT_ROWS_MOST) {
  let key: string | null = null;
  const rows = new Map<string, Row>();
  return {
    take(k: string, got: Iterable<readonly [string, Row]>): void {
      if (k !== key) {
        key = k;
        rows.clear();
      }
      for (const [id, r] of got) {
        rows.delete(id);
        rows.set(id, r);
        if (rows.size > most) rows.delete(rows.keys().next().value!);
      }
    },
    get: (id: string): Row | undefined => rows.get(id),
    get size(): number {
      return rows.size;
    },
  };
}

/**
 * Who has the screen, as a queued computer use's wait line names it: its title, else its role's name. The watched
 * role (`role`) lags a change of the holder by an effect: until it is the holder's own, the copy's is read (`peekRole`).
 */
export function holderName(holder: Row | null | undefined, role: Row | null | undefined, peekRole: (id: string) => Row | null | undefined): string {
  const title = str(holder?.title);
  if (title) return title;
  const id = str(holder?.role);
  if (!id) return "";
  return cap(str((role && str(role.id) === id ? role : peekRole(id))?.name));
}

/**
 * Find's press on a thread: opened at once in its project when a row is held (`known`), else its row read (`fetch`:
 * the copy's, or the hub's by id) before it opens in its own project, this pane's (`here`, read at the press) when it
 * is known nowhere. A press made since (`gen`, shared by every pane) or a screen moved to meanwhile (`onLeave`) wins:
 * the late answer opens nothing. Resolves once it opened or gave up.
 */
export function findThreadOpener(o: {
  gen: { next(): number; isLatest(n: number): boolean };
  known: (thread: string) => Row | null | undefined;
  fetch: (thread: string) => Promise<Row | null | undefined>;
  here: () => string | null;
  open: (thread: string, project: string | null) => void;
  onLeave: (fn: () => void) => () => void;
}) {
  return async (t: string): Promise<void> => {
    const known = o.known(t);
    if (known) return o.open(t, str(known.project) || null);
    const n = o.gen.next();
    let left = false;
    const off = o.onLeave(() => void (left = true));
    const here = o.here();
    let r: Row | null | undefined = null;
    try {
      r = await o.fetch(t);
    } catch {
      // Not started: opened in this pane's project.
    } finally {
      off();
    }
    if (!o.gen.isLatest(n) || left) return;
    o.open(t, str(r?.project) || here);
  };
}
