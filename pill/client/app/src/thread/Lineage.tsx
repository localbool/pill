// The lineage (UNIFIED_SPEC 7.2, "The lineage", rule 5; T6, T7): everything a thread started, as one list of rows that
// open, with the way up above it. Read top to bottom: the head ("Lineage", with "Hide lineage"); "Started by", only
// when something started this thread, the chain as rows with the nearest last and then this thread's own row; then what
// this thread started (named "Started from here" for assistive tech only, with no visible heading), in two groups,
// "Running" (or "Active" while one only waits) and then "Idle" (a group with no rows is left out), each in the order the
// thread started things, or "Nothing started from here yet." The panel (`ThreadLayout.tsx`) and the phone's screen
// (`LineageScreen.tsx`) both draw this.
//
// What is under a thread row at any depth comes from the lineage read (T7, `threads.index` with `descendant_of`): it
// goes out when the lineage is opened and again, at most once a second, when a watched child row changes, and follows
// `next_cursor`, so the counts and "N more inside" are right for levels never opened.

import { For, Show, createEffect, createMemo, createSignal, flush, onCleanup } from "solid-js";
import type { Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { threadsAbove, threadsUnder, useLineage, useRowsOf } from "../sync";
import { cap, str } from "../ui";
import { LineageLevel, LineageRow } from "./LineageRow";
import { peek } from "./threadRows";
import type { RowContext } from "./LineageRow";
import { READ_EVERY_MS, chainShown, childrenByParent, countUnder, indexThread, lineageGroupName, lineageUp, peerNode, peerThreadsOf, runNode, runState, splitLineageNodes, startsOpen, threadNode, threadWho } from "./lineage";
import type { IndexThread, LineageNode, LineageTarget } from "./lineage";
import { focusPlan, restoreLineageFocus, spotAfterRedraw, spotOnFocusIn, spotOnFocusOut, spotOnGroups } from "./lineageFocus";
import type { HeldSpot } from "./lineageFocus";
import { jobSaid } from "./blocks";
import type { BgJob, Turn } from "./blocks";
import { namedJobTitle } from "./actionLanguage";
import { t as say } from "../i18n/t";
import "../i18n/catalogs/en/thread";
import "../i18n/catalogs/en/threadBoot";
import "./thread-lineage.css";

const CONSULT_STATE: Readonly<Record<string, string>> = { running: "running", done: "done", failed: "failed", timed_out: "timed_out", paused: "paused" };
const JOB_STATE: Readonly<Record<string, string>> = { queued: "queued", running: "running", failed: "failed", stopped: "stopped", timed_out: "timed_out" };

/** A child thread's state, by its row: stuck, queued, running, settled, else idle. */
function threadState(r: Row): string {
  if ((r.quiet as Row | null | undefined)?.stuck_at) return "stuck";
  if (r.state === "archived") return "settled";
  if (r.state === "queued") return "queued";
  if (r.state === "running") return "running";
  return "idle";
}

export interface LineageInput {
  thread: Accessor<string>;
  row: Accessor<Row | null | undefined>;
  turns: Accessor<Turn[]>;
  jobs: Accessor<BgJob[]>;
  /** The threads it started, as the copy holds them (helpers, threads for another role, discussions it opened). */
  children: Accessor<Row[]>;
  /** The lineage is on screen: the read goes out when it opens, and again on a watched change. */
  open: Accessor<boolean>;
}

export interface ThreadLineage {
  /** "Started by": the chain, the first first and the nearest last. */
  up: Accessor<LineageNode[]>;
  /** This thread's own row. */
  own: Accessor<LineageNode | null>;
  /** A thread Pill opened: "Started by" with the note "Pill" and nothing to open. */
  byPill: Accessor<boolean>;
  /** "Started from here", in the order it started things. */
  nodes: Accessor<LineageNode[]>;
  /** The read is out and nothing is known yet: skeleton rows. */
  loading: Accessor<boolean>;
  /** What it started directly, tool calls in the background included (the control's spoken count). */
  started: Accessor<number>;
}

/** The rows of a thread's lineage, from its turns, its jobs, the threads it started and the lineage read. */
export function useThreadLineage(i: LineageInput): ThreadLineage {
  // ── T7: the read, when the lineage opens and at most once a second on a watched change ──
  const [under, setUnder] = createSignal<IndexThread[] | null>(null, { ownedWrite: true });
  // When each thread above was started (P2-3): thread rows carry no start of their own.
  const [above, setAbove] = createSignal<ReadonlyMap<string, number>>(new Map(), { ownedWrite: true });
  let asked = 0;
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const readNow = () => {
    const id = i.thread();
    if (!id) return;
    last = Date.now();
    const n = ++asked;
    void threadsUnder(id)
      .then((entries) => n === asked && setUnder(entries.map(indexThread).filter((t): t is IndexThread => !!t)))
      .catch(() => n === asked && setUnder((was) => was ?? []));
    void threadsAbove(id)
      .then((entries) => n === asked && setAbove(new Map(entries.map(indexThread).filter((t): t is IndexThread => !!t).map((t) => [t.thread, t.at] as const))))
      .catch(() => {});
  };
  const watched = createMemo(() => i.children().map((c) => `${str(c.id)}:${str(c.state)}:${str(c.title)}`).join("|"));
  // Keyed on a memo (M1): a resize or a move elsewhere that leaves these as they were reads nothing again.
  const readKey = createMemo(() => (i.open() ? `${i.thread()}\u0001${watched()}` : null));
  createEffect(
    readKey,
    (key, was) => {
      if (key === null) return;
      const fresh = !was || was.split("\u0001")[0] !== key.split("\u0001")[0];
      if (fresh) {
        if (timer) clearTimeout(timer);
        timer = undefined;
        readNow();
        return;
      }
      const since = Date.now() - last;
      if (since >= READ_EVERY_MS) readNow();
      else if (!timer)
        timer = setTimeout(() => {
          timer = undefined;
          if (i.open()) readNow();
        }, READ_EVERY_MS - since);
    },
  );
  createEffect(
    () => i.thread(),
    (_, was) => {
      if (was === undefined) return;
      asked++;
      setUnder(null);
      setAbove(new Map());
    },
  );
  onCleanup(() => timer && clearTimeout(timer));
  const kids = createMemo(() => childrenByParent(under() ?? []));
  const byId = createMemo(() => new Map((under() ?? []).map((t) => [t.thread, t] as const)));

  // ── "Started by" ──
  const parent = () => lineageUp(i.row());
  const hasParent = () => !!str((i.row()?.parent as Row | null | undefined)?.thread);
  const chain = useLineage(parent, i.thread, () => (hasParent() ? undefined : str(i.row()?.project)));
  const up = createMemo<LineageNode[]>(() =>
    [...chain()].reverse().map((a) => ({
      key: `up:${a.id}`,
      kind: "up",
      name: str(a.thread.title) || cap(str(a.role?.name)) || say("threadBoot.note.newThread"),
      who: a.role ? say("threadBoot.note.roleThread", { role: cap(str(a.role.name)) }) : say("thread.lineage.thread"),
      state: threadState(a.thread),
      at: above().get(a.id) ?? 0,
      target: { kind: "thread", thread: a.id, project: str(a.thread.project) || null },
      children: [],
      under: 0,
    })),
  );
  const byPill = () => !up().length && str((i.row()?.origin as Row | null | undefined)?.kind) === "hub";
  const own = createMemo<LineageNode | null>(() => {
    const r = i.row();
    if (!r) return null;
    return { key: `self:${i.thread()}`, kind: "self", name: str(r.title) || say("threadBoot.note.newThread"), who: say("thread.lineage.thisThread"), state: threadState(r), at: 0, target: { kind: "none" }, children: [], under: 0 };
  });

  // ── "Started from here" ──
  // The threads it put questions to, watched here: each question named by its thread's title and leading to that
  // thread's own project, whatever else the device holds. Keyed on the ids alone, so a new turn asks nothing again.
  const peerKey = createMemo(() => peerThreadsOf(i.turns()).join("\u0001"));
  const peerRows = useRowsOf("thread", () => (peerKey() ? peerKey().split("\u0001") : []));
  const peers = createMemo(() => new Map(peerRows().map((r) => [str(r.id), r] as const)));
  // The roles the threads it started name, watched here: a role peeked at in the copy alone was missing on a fresh
  // page (no role name, a discussion with Hive drawn as a made thread) and never read again once it came.
  const childRoleIds = createMemo(() => [...new Set(i.children().map((r) => str(r.role)).filter(Boolean))].sort(), { equals: (a, b) => a.length === b.length && a.every((x, k) => x === b[k]) });
  const childRoles = useRowsOf("role", childRoleIds);
  const childRoleById = createMemo(() => new Map(childRoles().map((r) => [str(r.id), r] as const)));
  const nodes = createMemo<LineageNode[]>(() => {
    const thread = i.thread();
    const project = str(i.row()?.project) || null;
    const out: LineageNode[] = [];
    const roleOf = (id: string) => childRoleById().get(id) ?? peek("role", id);
    const roleName = (id: string) => cap(str(roleOf(id)?.name));
    for (const t of i.turns()) {
      if (t.kind !== "ag") continue;
      for (const b of t.blocks) {
        if (b.kind === "agent") out.push(runNode(b.run, `run:${b.key}`, thread, project, b.at, b.run.state ? runState(b.run) : b.item.state === "running" ? "running" : b.item.state === "failed" ? "failed" : "done", 1));
        else if (b.kind === "consult")
          out.push({ key: `cns:${b.key}`, kind: "consult", name: b.question, question: true, who: b.roleName ? say("thread.lineage.opinionBy", { who: cap(b.roleName) }) : b.model ? say("thread.lineage.opinionBy", { who: b.model }) : say("thread.note.secondOpinion"), state: CONSULT_STATE[b.state] ?? "done", at: b.at, end: b.durationMs ? b.at + b.durationMs : null, target: { kind: "block", block: b.key }, children: [], under: 0 });
        else if (b.kind === "peer_ask" && b.direction === "outgoing") out.push(peerNode(b, b.peerThread ? peers().get(b.peerThread) : undefined));
      }
    }
    for (const j of i.jobs()) {
      if (!j.at) continue;
      out.push({ key: `job:${j.id}`, kind: "job", name: jobSaid(j.label) || j.command, code: !namedJobTitle(j.command), who: say("thread.note.toolCall"), state: JOB_STATE[j.state] ?? "done", at: j.at, end: j.ended, target: { kind: "job", job: j.id }, children: [], under: 0 });
    }
    const seen = new Set<string>([thread]);
    for (const r of i.children()) {
      const id = str(r.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const role = str(r.role);
      const rn = role ? roleName(role) : "";
      const isHive = role ? roleOf(role)?.project_role === "hive" : false;
      const discussion = isHive && str((r.origin as Row | null | undefined)?.thread) === thread && !str((r.parent as Row | null | undefined)?.thread);
      const helper = str((r.parent as Row | null | undefined)?.as) === "helper";
      const read = byId().get(id);
      const base = read ? threadNode({ ...read, title: read.title || str(r.title) }, kids(), 1) : null;
      out.push({
        key: `thr:${id}`,
        kind: discussion ? "discussion" : helper ? "helper" : "made",
        name: str(r.title) || rn || say("threadBoot.note.newThread"),
        who: discussion ? say("thread.lineage.discussionWith", { who: rn || "Hive" }) : threadWho(str((r.parent as Row | null | undefined)?.as) || null, rn),
        state: threadState(r),
        // When it was started, by the lineage read (`registered_at`, P2-3): never by when it last worked, so the rows
        // keep the order the thread started them in. Until the read is in, none (the copy's own order holds).
        at: read?.at || 0,
        target: { kind: "thread", thread: id, project: str(r.project) || null },
        children: base?.children ?? [],
        under: base ? countUnder(id, kids()) : 0,
      });
    }
    return out.sort((a, b) => a.at - b.at);
  });
  const started = () => nodes().length;
  const loading = () => i.open() && under() === null && i.children().length > 0;
  return { up, own, byPill, nodes, loading, started };
}

/** "Started from here"'s groups, in the order drawn: what is live first. */
const GROUPS = [
  { key: "running", name: "Running" },
  { key: "idle", name: "Idle" },
] as const;

/**
 * The lineage's body: "Started by" and what this thread started (its groups, under no visible heading). `current`: the
 * row for where the member is (this thread's own, or a run's), drawn with one tone step and never pressed.
 */
export function LineageBody(props: {
  lineage: ThreadLineage;
  current?: string | null;
  onShow: (target: LineageTarget, from: HTMLElement) => void;
  onFollow?: () => void;
  /** For the label of the lists, and each id: a panel and a screen may both be mounted. */
  scope: string;
}): JSX.Element {
  // Each branch starts open when something in it is live and closed when it is settled; after that it stays as the
  // member left it.
  const [left, setLeft] = createSignal<ReadonlyMap<string, boolean>>(new Map(), { ownedWrite: true });
  const [all, setAll] = createSignal<ReadonlySet<string>>(new Set(), { ownedWrite: true });
  const [chainAll, setChainAll] = createSignal(false, { ownedWrite: true });
  const find = (key: string, list: readonly LineageNode[]): LineageNode | null => {
    for (const n of list) {
      if (n.key === key) return n;
      const k = find(key, n.children);
      if (k) return k;
    }
    return null;
  };
  const ctx: RowContext = {
    get current() {
      return props.current ?? props.lineage.own()?.key ?? null;
    },
    isOpen: (key) => {
      const v = left().get(key);
      if (v !== undefined) return v;
      const n = find(key, props.lineage.nodes());
      return !!n && startsOpen(n);
    },
    toggle: (key) => {
      setLeft((was) => {
        const next = new Map(was);
        next.set(key, !ctx.isOpen(key));
        return next;
      });
      redrawn();
    },
    onShow: (t, from) => props.onShow(t, from),
    onFollow: () => props.onFollow?.(),
    allShown: (key) => all().has(key),
    showAll: (key) => {
      setAll((was) => new Set([...was, key]));
      redrawn();
    },
  };
  const groups = createMemo(() => splitLineageNodes(props.lineage.nodes()));
  const chain = createMemo(() => chainShown(props.lineage.up(), chainAll()));
  const hasUp = () => props.lineage.up().length > 0 || props.lineage.byPill();
  // Focus kept when its row leaves the page (m1, `lineageFocus.ts`): a row that crosses live moves to the other group
  // and is drawn anew there; an archived one goes, and a group left with none goes with it. The spot is where focus is
  // on a row's own target; it is let go when focus leaves for somewhere else, used up once its element is gone and the
  // groups change, and dropped when a fold or "Show N more" took its element (the steps: `spotOn*`, `spotAfterRedraw`).
  let body: HTMLDivElement | undefined;
  let spot: HeldSpot<HTMLElement> | null = null;
  const onFocusIn = (e: FocusEvent) => {
    spot = spotOnFocusIn(e.target as HTMLElement);
  };
  const onFocusOut = (e: FocusEvent) => {
    const el = e.target as HTMLElement;
    queueMicrotask(() => {
      const at = document.activeElement;
      spot = spotOnFocusOut(spot, el, !!(at && body?.contains(at)));
    });
  };
  // A fold or a "Show N more" redraws rows with the groups as they were: drawn at once, a spot whose element went (focus
  // left on a row inside the one folded, as Safari does) is let go here, and nothing is put back.
  const redrawn = () => {
    flush();
    spot = spotAfterRedraw(spot);
  };
  createEffect(groups, () =>
    queueMicrotask(() => {
      const at = document.activeElement;
      const next = spotOnGroups(spot, !at || at === document.body);
      spot = next.spot;
      const s = next.restore;
      if (!s || !body) return;
      restoreLineageFocus({ querySelector: (sel) => body!.querySelector<HTMLElement>(sel) }, s, focusPlan(s, groups(), GROUPS.map((g) => g.key)));
    }),
  );
  return (
    <div class="lnb" ref={(el) => (body = el)} onFocusIn={onFocusIn} onFocusOut={onFocusOut}>
      <Show when={hasUp()}>
        <section class="lnb-sec" aria-labelledby={`${props.scope}-by`}>
          <h3 class="lnb-h" id={`${props.scope}-by`}>
            {say("thread.lineage.startedBy")}
          </h3>
          <Show when={!props.lineage.byPill()} fallback={<p class="lnb-pill q">Pill</p>}>
            <ul class="lnl">
              <For each={chain().first} keyed={(n) => n.key}>
                {(n) => <LineageRow node={n()} depth={1} ctx={ctx} />}
              </For>
            </ul>
            <Show when={chain().hidden > 0}>
              <button type="button" class="lk lnl-all" onClick={() => setChainAll(true)}>
                {say("thread.note.showMore", { n: String(chain().hidden) })}
              </button>
            </Show>
            <Show when={chain().last.length > 0}>
              <ul class="lnl">
                <For each={chain().last} keyed={(n) => n.key}>
                  {(n) => <LineageRow node={n()} depth={1} ctx={ctx} />}
                </For>
              </ul>
            </Show>
          </Show>
          <Show when={props.lineage.own()}>
            {(o) => (
              <ul class="lnl lnl-own">
                <LineageRow node={o()} depth={1} ctx={ctx} />
              </ul>
            )}
          </Show>
        </section>
      </Show>
      {/* No visible heading: the groups' heads lead. Named for assistive tech, and focusable so focus has a last place to
          land when the row it was on leaves (`lineageFocus.ts`). */}
      <section class="lnb-sec" data-sec="from" tabindex="-1" aria-label={say("thread.lineage.fromHere")} aria-busy={props.lineage.loading() ? "true" : undefined}>
        <Show when={props.lineage.nodes().length > 0} fallback={<Show when={props.lineage.loading()} fallback={<p class="lnb-nil q">{say("thread.lineage.none")}</p>}>
          <ul class="lnl" aria-hidden="true">
            <li class="lnr lnr-sk" />
            <li class="lnr lnr-sk" />
            <li class="lnr lnr-sk" />
          </ul>
        </Show>}>
          {/* Each group folds on its own: "Show N more" is keyed by the group, never by the other's rows. */}
          <For each={GROUPS} keyed={false}>
            {(g) => (
              <Show when={groups()[g().key].length > 0}>
                <div class="lnb-grp" data-group={g().key}>
                  {/* Its list is named by the head's word alone, never the word and its count run together. */}
                  <h3 class="lnb-gh" tabindex="-1">
                    <span id={`${props.scope}-${g().key}`}>{lineageGroupName(g().key, groups()[g().key])}</span>
                    <span class="lnb-gn num">{groups()[g().key].length}</span>
                  </h3>
                  <LineageLevel nodes={groups()[g().key]} depth={1} parent={g().key} ctx={ctx} labelledby={`${props.scope}-${g().key}`} />
                </div>
              </Show>
            )}
          </For>
        </Show>
      </section>
    </div>
  );
}

/** The panel's own head: "Lineage", with "Hide lineage". */
export function LineagePanel(props: { lineage: ThreadLineage; current?: string | null; onHide: (e: MouseEvent) => void; onShow: (t: LineageTarget, from: HTMLElement) => void; onFollow?: () => void; id: string }): JSX.Element {
  return (
    <aside class="lnp-in" aria-labelledby={`${props.id}-h`}>
      <header class="lnp-hd">
        <h2 class="lnp-t" id={`${props.id}-h`} tabindex="-1">
          {say("threadBoot.lineage.title")}
        </h2>
        <button type="button" class="btn lnp-x" onClick={(e) => props.onHide(e)}>
          {say("thread.lineage.hide")}
        </button>
      </header>
      <div class="lnp-bd">
        <LineageBody lineage={props.lineage} current={props.current} onShow={props.onShow} onFollow={props.onFollow} scope={props.id} />
      </div>
    </aside>
  );
}
