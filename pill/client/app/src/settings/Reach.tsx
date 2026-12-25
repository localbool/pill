// Who may use a resource (`reach.set`): one picker for accounts, places,
// connections, Git accounts, channels and resources only so many threads may
// hold at once, a sheet that sets it, and the few words a row says of it. The
// record decides; the picker only offers what the record takes, and the
// device reads a reach the same way (@pill/sync).

import { For as ForEach, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";
import { coversThread, inherits, isEverywhere, reachOf, reachSetOf, reachingWork, tidy } from "@pill/sync";
import type { Reach, ReachTarget, Reaching, Row } from "@pill/sync";
import { hydrator, link, the, usePage, useReachParents, useRows, useRowsOf, workingSetActive } from "../sync";
import type { PageHandle } from "../sync";
import { str } from "../ui";
import { FormRow, Picks, SearchPicks, SelectIn, Sheet, uid, useAct } from "./Form";
import type { Wrote } from "./Form";
import { Btn } from "../kit/Button";
import { Row as LRow, Sec } from "../kit/Row";
import { Confirm as AskFirst, Sheet as Pane } from "../kit/Sheet";
import { Select } from "../Select";
import { toast } from "../kit/Toast";
import { offersUnbind, reachRefusal, reachSetArgs, targetedRefusal, type TargetedRefusal } from "./resourceReach";
import { oncePending, placeLane, wholeWriter } from "./writeLane";
import { onHubSwitch } from "../shell/hubSwitch";
import { parentStateFrom, resolveThreadReaching, sameReaching } from "./threadReach";

/** The rows a reach reads, kept current: projects, compartments, threads and lines. */
export function useReachRows() {
  const projects = useRows("project", () => ({ kind: "project", order: [{ field: "name" }] }));
  const compartments = useRows("compartment", () => ({ kind: "compartment", order: [{ field: "name" }] }));
  const byId = createMemo(() => new Map([...projects(), ...compartments()].map((r) => [str(r.id), r])));
  const look = {
    project: (id: string) => byId().get(id),
    compartment: (id: string) => byId().get(id),
  };
  const name = {
    project: (id: string) => str(byId().get(id)?.name) || "A project",
    compartment: (id: string) => str(byId().get(id)?.name) || "A compartment",
  };
  return { projects, compartments, look, name };
}

/** What sealed means, said once wherever a compartment is sealed or a reach is picked. */
export const SEALED = "A sealed compartment's projects use only what names it.";

/** Threads in no project, as a reach names them. */
export const PERSONAL = "Personal & Home";

/**
 * A reach in a few words, the way the screens name its parts: "Everywhere", "All projects, Personal & Home", "All projects
 * · −2, Personal & Home", "Personal & Home", "3 projects".
 */
export function usedByWords(reach: Reach, name: { project: (id: string) => string; compartment: (id: string) => string }): string {
  if (isEverywhere(reach)) return "Everywhere";
  const p = reach.projects;
  const parts: string[] = [];
  // Projects left out as a count after a minus ("All projects · −2"), or the one by its name: never a sentence.
  const left = reach.except ?? [];
  if (p.kind === "all") parts.push(left.length ? `all projects · −${left.length === 1 ? name.project(left[0]!) : left.length}` : "all projects");
  if (p.kind === "only") parts.push(p.projects.length === 1 ? name.project(p.projects[0]!) : `${p.projects.length} projects`);
  if (p.kind === "compartments") parts.push(p.compartments.map(name.compartment).join(", "));
  if (reach.threads.kind === "all_outside") parts.push(PERSONAL);
  if (reach.threads.kind === "only") parts.push(reach.threads.threads.length === 1 ? "1 thread" : `${reach.threads.threads.length} threads`);
  if (reach.lines?.length) parts.push(reach.lines.join(", "));
  if (!parts.length) return "Nowhere";
  const said = parts.join(", ");
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** Who uses a row, in a few words, as a row's "Used by" value. */
export function UsedBy(props: { row: Row }): JSX.Element {
  const { name } = useReachRows();
  return <span class="vt">{usedByWords(reachOf(props.row), name)}</span>;
}

/** Who uses it where the row has no "Used by" of its own: "Everyone", as Skills says it, else "Used by Cobalt". */
export function UsedByValue(props: { row: Row }): JSX.Element {
  const { name } = useReachRows();
  const words = () => usedByWords(reachOf(props.row), name);
  return <span class="vt">{words() === "Everywhere" ? "Everyone" : `Used by ${words()}`}</span>;
}

const PROJECTS = [
  { value: "all", name: "All projects" },
  { value: "only", name: "Some projects" },
  { value: "compartments", name: "Compartments" },
  { value: "none", name: "None" },
];
/**
 * Home's listed threads, read a page at a time (Wave S3c) only while a list of them is open ("Which threads"): a picker
 * that is closed reads no page.
 */
export const HOME_LISTED = { homeOnly: true, bucket: "listed" as const };
/** How many of Home's latest threads a list offers before any page of them is read. */
export const THREADS_OFFERED = 40;

/**
 * The Home threads a list offers: the latest 40, and every one held once a page of them has been read (the cap lifts as
 * pages load, so a press of Load more always adds to the list).
 */
export function offeredThreads(roots: readonly Row[], paged: boolean): Row[] {
  return roots.slice(0, Math.max(THREADS_OFFERED, paged ? roots.length : 0));
}

/**
 * Whether the hub's `listed` bucket holds a thread (`mirror.rs` `listed`): never a hidden check-in, a worker the hub
 * dispatched on an item, a routine's unlisted run, nor a helper. What a list held counts against the hub's total.
 */
export function listedByHub(t: Row): boolean {
  const o = (t.origin ?? {}) as Record<string, unknown>;
  const scope = (o.scope ?? {}) as Record<string, unknown>;
  if (o.kind === "hub" && (o.hidden === true || scope.kind === "item")) return false;
  if (o.kind === "routine" && o.listed !== true) return false;
  return ((t.parent ?? {}) as Record<string, unknown>).as !== "helper";
}

/**
 * The chosen Home threads, kept current, each one the working set lacks asked for by id (`hydrator`), so a thread named
 * long ago never reads "Untitled". Keyed on a memo of the line and the ids: a busier row never asks again.
 */
export function useChosenThreads(ids: () => readonly string[]): () => Map<string, Row> {
  const keys = createMemo(() => [...ids()], { equals: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]) });
  const rows = useRowsOf("thread", keys);
  const want = createMemo(() => (workingSetActive() && keys().length ? `${link()}\u0000${keys().join(",")}` : ""));
  createEffect(want, (w) => {
    if (!w) return;
    for (const id of w.slice(w.indexOf("\u0000") + 1).split(",")) if (id) hydrator.want("thread", id);
  });
  return createMemo(() => new Map(rows().map((r) => [str(r.id), r] as const)));
}

const THREADS = [
  { value: "all_outside", name: "All" },
  { value: "only", name: "Some" },
  { value: "none", name: "None" },
];

/** The fields of a reach: projects (or compartments), Personal & Home threads, channels, and projects left out. */
export function ReachPicker(props: { value: Reach; onChange: (r: Reach) => void }): JSX.Element {
  const { projects, compartments } = useReachRows();
  const channels = useRows("channel", () => ({ kind: "channel", order: [{ field: "name" }] }));
  const outside = useRows("thread", () => ({ kind: "thread", where: { project: null }, order: [{ field: "last_at", desc: true }] }));
  const id = uid("rp");
  const live = () => projects().filter((p) => p.state !== "archived");
  const roots = () => outside().filter((t) => t.state !== "archived" && !t.parent);
  const p = () => props.value.projects;
  const t = () => props.value.threads;
  // Home's listed threads a page at a time, only while "Some" threads are picked from (its list drawn).
  const page = usePage("threads", () => (t().kind === "only" ? HOME_LISTED : null), { held: () => roots().filter(listedByHub).length });
  const chosen = useChosenThreads(() => (t().kind === "only" ? (t() as { threads: string[] }).threads : []));
  // The latest threads to pick from, and every thread already named, so one named long ago can be seen and taken out.
  const threadOptions = (named: string[]) => {
    const latest = offeredThreads(roots(), page.state().started);
    const shown = new Set(latest.map((x) => str(x.id)));
    const more = named.filter((n) => !shown.has(n)).map((n) => chosen().get(n) ?? the().row("thread", n) ?? ({ id: n } as Row));
    return [...latest, ...more].map((x) => ({ value: str(x.id), name: str(x.title) || "Untitled" }));
  };
  const set = (patch: Partial<Reach>) => props.onChange({ ...props.value, ...patch });
  const setProjects = (kind: string) =>
    set({
      projects: kind === "only" ? { kind, projects: [] } : kind === "compartments" ? { kind, compartments: [] } : (({ kind }) as Reach["projects"]),
      except: kind === "all" ? props.value.except : [],
    });
  const setThreads = (kind: string) => set({ threads: kind === "only" ? { kind, threads: [] } : (({ kind }) as Reach["threads"]) });
  const kinds = () => PROJECTS.filter((k) => k.value !== "compartments" || compartments().length || p().kind === "compartments");
  return (
    <>
      <FormRow label="Projects" id={`${id}-p`} help={SEALED}>
        <SelectIn id={`${id}-p`} value={p().kind} options={kinds()} onChange={setProjects} />
      </FormRow>
      <Show when={p().kind === "only" ? (p() as { projects: string[] }) : null}>
        {(only) => (
          <FormRow label="Which" id={`${id}-pw`}>
            <SearchPicks id={`${id}-pw`} what="projects" placeholder="Search projects" value={only().projects} onChange={(v) => set({ projects: { kind: "only", projects: v } })} options={live().map((x) => ({ value: str(x.id), name: str(x.name) }))} />
          </FormRow>
        )}
      </Show>
      <Show when={p().kind === "compartments" ? (p() as { compartments: string[] }) : null}>
        {(of) => (
          <FormRow label="Which" id={`${id}-pc`}>
            <Picks
              label="Compartments"
              value={of().compartments}
              onChange={(v) => set({ projects: { kind: "compartments", compartments: v } })}
              options={compartments().map((c) => ({ value: str(c.id), name: str(c.name) }))}
            />
          </FormRow>
        )}
      </Show>
      <Show when={p().kind === "all" && live().length > 1}>
        <FormRow label="Except" id={`${id}-x`}>
          <SearchPicks id={`${id}-x`} what="projects" placeholder="Search projects" value={props.value.except ?? []} onChange={(v) => set({ except: v })} options={live().map((x) => ({ value: str(x.id), name: str(x.name) }))} />
        </FormRow>
      </Show>
      <FormRow label={PERSONAL} id={`${id}-t`}>
        <SelectIn id={`${id}-t`} value={t().kind} options={THREADS} onChange={setThreads} />
      </FormRow>
      <Show when={t().kind === "only" ? (t() as { threads: string[] }) : null}>
        {(only) => (
          <FormRow label="Which" id={`${id}-tw`}>
            <Picks
              label="Threads"
              value={only().threads}
              onChange={(v) => set({ threads: { kind: "only", threads: v } })}
              options={threadOptions(only().threads)}
              more={page}
            />
          </FormRow>
        )}
      </Show>
      <Show when={channels().length}>
        <FormRow label="Channels" id={`${id}-l`}>
          <Picks label="Channels" value={props.value.lines ?? []} onChange={(v) => set({ lines: v })} options={channels().map((c) => ({ value: str(c.name), name: str(c.name) }))} />
        </FormRow>
      </Show>
    </>
  );
}

/** Whether a picked reach is one the record takes: a list it names is not empty. */
const complete = (r: Reach) =>
  !(r.projects.kind === "only" && !r.projects.projects.length) &&
  !(r.projects.kind === "compartments" && !r.projects.compartments.length) &&
  !(r.threads.kind === "only" && !r.threads.threads.length);

/**
 * Sets who uses one resource. Refused for threads that only stand on it (`stranded`), it offers to unbind them,
 * for the reach that was refused only: any edit takes the offer back. Refused because work holds it or waits on it
 * (`conflict`, as a resource is), it says so and offers nothing to force.
 */
export function ReachSheet(props: { target: ReachTarget; row: Row; name: string; done: () => void }): JSX.Element {
  const [value, setValue] = createSignal<Reach>(reachOf(props.row));
  // The hub names each thread it would leave out by its title and its id: said by the title alone.
  const { why, busy, act, setWhy, rejected } = useAct("Not changed", (r) => reachRefusal(r));
  const [stranded, setStranded] = createSignal(false);
  const edit = (r: Reach) => {
    setValue(r);
    setStranded(false);
    setWhy("");
  };
  const save = async (force: boolean) => {
    const ok = await act("reach.set", reachSetArgs(props.target, value(), force));
    if (ok) props.done();
    else setStranded(offersUnbind(rejected(), force));
  };
  return (
    <Sheet label={`Who uses ${props.name}`} class="rch" ok="Save" why={why()} busy={busy()} can={complete(value())} onSubmit={() => void save(false)} onCancel={props.done}>
      <ReachPicker value={value()} onChange={edit} />
      <Show when={stranded()}>
        <button type="button" class="btn ton" disabled={busy()} onClick={() => void save(true)}>
          Unbind them and save
        </button>
      </Show>
    </Sheet>
  );
}

/**
 * A project's work as a reach sees it, read from the device's rows, and whether a row's reach covers it. A thread's own
 * reach is `useThreadReaching`'s: it watches the thread's parents as they come.
 */
export function useReaching() {
  const { look } = useReachRows();
  const ofProject = (project: string | null): Reaching => reachingWork(project, look);
  return { ofProject, covers: (row: Row | undefined, at: Reaching) => coversThread(reachOf(row), at) };
}

/**
 * A thread's reach, kept current as its parents come (`useReachParents`, up to `ROOT_DEPTH`), for the composer's
 * picker. `incomplete`: a parent has not come yet, or is none the device holds, so the picker reads the hub's
 * `reaching` where it has it. With no thread, the work of `fallbackProject`.
 */
export function useThreadReaching(thread: () => Row | null | undefined, fallbackProject: () => string | null): Accessor<{ reaching: Reaching; incomplete: boolean }> {
  const { look } = useReachRows();
  const parents = useReachParents(thread);
  return createMemo(
    () => {
      const t = thread();
      if (!t) return { reaching: reachingWork(fallbackProject(), look), incomplete: false };
      const r = resolveThreadReaching(t, parentStateFrom(parents(), str(t.id)), look);
      return { reaching: r.reaching, incomplete: r.loading || r.missing };
    },
    { equals: (a, b) => a.incomplete === b.incomplete && sameReaching(a.reaching, b.reaching) },
  );
}

// ======================================================== "Access", the first kind (section 7.12, A page is a ledger)
//
// Who may use a thing the hub binds (a provider, a machine or a place, a Git account, a connection), as a section of
// its page: "Projects", "Except", "Which projects", "Which compartments", "Personal & Home", "Which threads" and
// "Channels". Each change holds at once (`reach.set`). A choice of "some" opens its list first and holds once one is
// named. A change the hub refuses because it would take the thing from threads that stand on it now asks first ("{name}
// is in use", "Unbind them"), and its yes sends the change with `force`; until then nothing has changed. The window's
// `ReachPicker` and `ReachSheet` above stay for the pages that still draw them, until those move here.


/** Names joined as a row says them: "Atlas", "Atlas and Northwind", "3 projects". */
export function namedWords(names: string[], many: string, none: string): string {
  if (!names.length) return none;
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.length} ${many}`;
}

/** A choice: the row's name and, at its end, the pill that opens its list; applied at once. */
function ChoiceRow(props: { name: string; second?: string; value: string; options: Array<{ value: string; name: string }>; disabled?: boolean; reset?: number; onChange: (v: string) => void }): JSX.Element {
  const id = uid("rc");
  return (
    <li>
      <div class="u-row u-set-choice">
        <span class="u-row-t">
          <label class="u-row-n" for={id}>
            {props.name}
          </label>
          <Show when={props.second}>
            <span class="u-row-s">{props.second}</span>
          </Show>
        </span>
        <span class="u-row-e">
          {/* Drawn again on `reset`: a change refused or called off puts the row back to what is saved. */}
          <Show when={String(props.reset ?? 0)} keyed>
            {(_drawn) => <Select id={id} value={props.value} options={props.options} disabled={props.disabled} onChange={(v) => props.onChange(v)} />}
          </Show>
        </span>
      </div>
    </li>
  );
}

/**
 * Some of a list: a row that says which are chosen and opens a sheet where each is ticked, with "Done". "Done" waits
 * until the fewest it needs are chosen; a list past eight has a search field. Close changes nothing.
 */
export function SubsetRow(props: {
  name: string;
  options: Array<{ value: string; name: string }>;
  value: string[];
  many: string;
  none: string;
  least?: number;
  search?: string;
  /** Opened as it is drawn: a choice of "some" asks which first. */
  open?: boolean;
  onDone: (v: string[]) => void;
  onClose?: () => void;
  /** The name of a chosen one that is no longer offered (an archived project): never its id. */
  nameOf?: (v: string) => string;
  /** The list read a page at a time: "Load more" under it while the hub has more. */
  more?: PageHandle;
  /** Its sheet opened or closed (a list read a page at a time reads only while it is open). */
  onOpenChange?: (open: boolean) => void;
}): JSX.Element {
  const [open, setOpen] = createSignal(!!props.open);
  createEffect(open, (o) => void props.onOpenChange?.(o));
  onCleanup(() => props.onOpenChange?.(false));
  const [ticked, setTicked] = createSignal<string[]>(props.value);
  const [q, setQ] = createSignal("");
  const names = () => props.value.map((v) => props.options.find((o) => o.value === v)?.name ?? props.nameOf?.(v) ?? "Untitled");
  const shown = () => {
    const w = q().trim().toLowerCase();
    return w ? props.options.filter((o) => o.name.toLowerCase().split(/\s+/).some((x) => x.startsWith(w)) || o.name.toLowerCase().startsWith(w)) : props.options;
  };
  const enough = () => ticked().length >= (props.least ?? 0);
  const start = () => (setTicked(props.value), setQ(""), setOpen(true));
  const close = () => (setOpen(false), props.onClose?.());
  const done = () => {
    if (!enough()) return;
    setOpen(false);
    props.onDone(ticked());
  };
  const toggle = (v: string) => setTicked((t) => (t.includes(v) ? t.filter((x) => x !== v) : [...t, v]));
  return (
    <li>
      <LRow name={props.name} trail={<span class="u-set-v">{namedWords(names(), props.many, props.none)}</span>} chevron onClick={start} />
      <Pane
        open={open()}
        title={props.name}
        onClose={close}
        foot={
          <Btn kind="pri" disabled={!enough()} onClick={done}>
            Done
          </Btn>
        }
      >
        <Show when={props.options.length > 8}>
          <label class="u-set-find">
            <span class="sr">{props.search ?? "Search"}</span>
            <input class="u-input" type="search" autocorrect="off" spellcheck="false" value={q()} placeholder={props.search ?? "Search"} onInput={(e) => setQ(e.currentTarget.value)} />
          </label>
        </Show>
        <Show when={shown().length} fallback={<p class="u-set-none">No match</p>}>
          <ul class="u-list u-set-ticks" aria-label={props.name}>
            <ForEach each={shown()}>
              {(o) => (
                <li>
                  <label class="u-row u-set-tick">
                    <span class="u-row-t">
                      <span class="u-row-n">{o.name}</span>
                    </span>
                    <span class="u-row-e">
                      <input type="checkbox" checked={ticked().includes(o.value)} onChange={() => toggle(o.value)} />
                    </span>
                  </label>
                </li>
              )}
            </ForEach>
          </ul>
        </Show>
        <Show when={props.more?.hasMore()}>
          <button type="button" class="pgm" aria-busy={props.more!.state().loading ? "true" : "false"} onClick={() => props.more!.more()}>
            {props.more!.label()}
          </button>
        </Show>
      </Pane>
    </li>
  );
}

/**
 * The question's lead: who would be unbound. Only the stand-in for a thread with no title is given a capital ("A thread
 * uses it now…"): a title keeps its own case ("iOS release checklist uses it now…"), as the button says it.
 */
export function strandedLead(lost: string[]): string {
  const said = `${namedWords(lost, "threads", "")} ${lost.length === 1 ? "uses" : "use"} it now and would be unbound.`;
  // Three or more are counted ("3 threads"): no name leads then, so nothing takes the capital.
  return lost.length <= 2 && lost[0] === "a thread" ? `A${said.slice(1)}` : said;
}

/**
 * A change the hub refused for the threads that stand on the thing now, held for the question: what and whom. `next`
 * null: back to what it inherits (an Isolated VM's machine, a provider's everywhere).
 */
type Asked = { next: Reach | null; lost: string[]; clears?: boolean; keeps?: "all" | "some" };

/**
 * The question's lead and its yes, for both ways a page draws Access: threads that stand on the thing (unbound), or,
 * for an Isolated VM or a sandbox provider, threads set to run there (where they run is cleared, `clears`). Forcing
 * keeps a thread blocked there, rather than clear where it runs, when that would take it out of its isolation or right
 * back there: every one (`keeps: "all"`) or the rest of those that can move (`keeps: "some"`).
 */
export function askedLead(h: Asked | null): string {
  if (!h?.lost.length) {
    if (!h?.clears) return "Threads use it now and would be unbound.";
    if (h.keeps === "all") return "Threads set to run there will stay blocked there until moved.";
    if (h.keeps === "some") return "Threads set to run there that can move will go back to their default place; the rest will stay blocked there until moved.";
    return "Threads set to run there would go back to their default place.";
  }
  if (!h.clears) return strandedLead(h.lost);
  // The hub names at most 8: as many said, the rest may be more.
  const who = h.lost.length >= TARGETED_AT_MOST ? `${h.lost.length} or more threads` : namedWords(h.lost, "threads", "");
  const one = h.lost.length === 1;
  const said =
    h.keeps === "all"
      ? `${who} ${one ? "is" : "are"} set to run there and will stay blocked there until moved.`
      : h.keeps === "some"
        ? `${who} are set to run there. Threads that can move will go back to their default place; the rest will stay blocked there until moved.`
        : `${who} ${one ? "is" : "are"} set to run there and would go back to ${one ? "its" : "their"} default place.`;
  return h.lost.length <= 2 && h.lost[0] === "a thread" ? `A${said.slice(1)}` : said;
}
/** The most threads the hub names in a refusal for threads set to run there (`thread_targets_left_out`). */
export const TARGETED_AT_MOST = 8;
export function askedOk(h: Asked | null): string {
  if (h?.clears) return h.keeps ? "Save anyway" : h.lost.length === 1 ? "Clear where it runs" : "Clear where they run";
  return h?.lost.length === 1 ? `Unbind ${h.lost[0]}` : "Unbind them";
}

/**
 * Access set row by row, shared by the two ways a page draws it (`ReachSection`, `LReachSection`): what each row reads,
 * and each change. One change goes at a time, each built on the one before it: until the row's own echo of a change
 * comes back, the next is built on what was sent, never on the row as it was, so two rows changed in quick succession
 * never undo each other, and no row waits disabled (it keeps the focus). The rows read what was sent until then too: a
 * row back at its old value between the hub's answer and its echo would take a pick of that value for no change.
 * A change the hub refuses because it would take the thing from threads that stand on it now is held (`held`) for the
 * question; any other refusal puts the rows back (`reset`) and comes back as its words, said through `reachRefusal`
 * (a dotted name, an untitled thread, never an id).
 * A row put back after it was picked (Cancel, Close, a refusal) has the focus again.
 */
export function useReachEdit(props: { target: ReachTarget; row: Row; name: string; inherit?: { inheriting: boolean; from: Reach } }) {
  const { projects, compartments, name } = useReachRows();
  const channels = useRows("channel", () => ({ kind: "channel", order: [{ field: "name" }] }));
  const outside = useRows("thread", () => ({ kind: "thread", where: { project: null }, order: [{ field: "last_at", desc: true }] }));
  // The threads the hub's last refusal names, read from its words while they still carry each thread's id.
  let named: string[] = [];
  // An Isolated VM's or a provider's threads set to run there, which a forced reach clears or keeps blocked there
  // (`targetedRefusal`): null when the refusal is not that one.
  let targeted: TargetedRefusal | null = null;
  const { why, busy, act, setWhy, rejected, rev: actRev } = useAct("Not changed", (reason) => ((named = strandedNames(reason)), (targeted = targetedRefusal(reason)), reachRefusal(reason)));
  // One lane per thing (writeLane.ts): a place's is shared with every other row that writes the place (Work, At once,
  // On). Each change is built on the last reach of this section that held until the row reaches the revision the hub
  // applied it at (its answer's), never on the row as it was, so a later change never undoes the one before it.
  const rev = () => Number(props.row.rev ?? 0);
  const saved = () => reachOf(props.row);
  // A thing that inherits (an Isolated VM, a provider) and sets none of its own is `null` in the lane: a change built on
  // it starts from what it inherits (`inherit.from`).
  const lane = wholeWriter<Reach | null>(props.target.kind === "place" ? placeLane(props.target.place) : `reach:${JSON.stringify(props.target)}`, rev, () => (props.inherit?.inheriting ? null : saved()));
  // What the rows read: the lane's latest. The lane is no signal, so each write that answers says so (`answered`).
  const [answered, setAnswered] = createSignal(0, { ownedWrite: true });
  const latest = () => (answered(), lane.now());
  // Another hub, or the copy gone back: the lane forgets what was sent (`resetWriteLanes`), and the rows read the row.
  onCleanup(onHubSwitch(() => setAnswered((n) => n + 1)));
  /** It sets none of its own now, as last sent. */
  const inheriting = () => !!props.inherit && latest() === null;
  const r = () => latest() ?? props.inherit?.from ?? saved();
  const p = () => r().projects;
  const t = () => r().threads;
  const live = () => projects().filter((x) => x.state !== "archived").map((x) => ({ value: str(x.id), name: str(x.name) }));
  const comps = () => compartments().map((c) => ({ value: str(c.id), name: str(c.name) }));
  const roots = () => outside().filter((x) => x.state !== "archived" && !x.parent);
  // "Which threads" open (its sheet or the ledger's): only then are Home's listed threads read a page at a time.
  const [threadsOpen, setThreadsOpen] = createSignal(false, { ownedWrite: true });
  const threadsPage = usePage("threads", () => (threadsOpen() ? HOME_LISTED : null), { held: () => roots().filter(listedByHub).length });
  const chosenThreads = useChosenThreads(() => (t().kind === "only" ? (t() as { threads: string[] }).threads : []));
  const threads = () => {
    const chosen = t().kind === "only" ? (t() as { threads: string[] }).threads : [];
    const latest = offeredThreads(roots(), threadsPage.state().started);
    const seen = new Set(latest.map((x) => str(x.id)));
    const more = chosen.filter((n) => !seen.has(n)).map((n) => chosenThreads().get(n) ?? the().row("thread", n) ?? ({ id: n } as Row));
    return [...latest, ...more].map((x) => ({ value: str(x.id), name: str(x.title) || "Untitled" }));
  };
  const sealed = () => compartments().some((c) => c.sealed === true);
  const except = () => r().except ?? [];
  const only = () => (p().kind === "only" ? (p() as { projects: string[] }).projects : []);
  const inComps = () => (p().kind === "compartments" ? (p() as { compartments: string[] }).compartments : []);
  const someThreads = () => (t().kind === "only" ? (t() as { threads: string[] }).threads : []);
  const kinds = () => [
    { value: "all", name: "All projects" },
    { value: "only", name: "Some projects" },
    ...(compartments().length || p().kind === "compartments" ? [{ value: "compartments", name: "Compartments" }] : []),
    { value: "none", name: "None" },
  ];
  // A change the hub refused for what stands on the thing now: held here until it is answered.
  const [held, setHeld] = createSignal<Asked | null>(null);
  // A choice of "some" with none named yet: its list opens first, and the choice holds once one is named.
  const [asking, setAsking] = createSignal<"" | "which" | "compartments" | "threads">("");
  // Bumped when a change is refused or called off: each choice is drawn again from what is saved, so its native
  // select never keeps a value the member picked and nothing saved.
  const [reset, setReset] = createSignal(0);
  // The section's own element (its screen-reader summary's), and the choice last picked in it, by its row's name
  // ("Mode", "Projects", "Personal & Home"): drawn again, that choice has the focus back where the focus was lost with it.
  let root: HTMLElement | undefined;
  let picked: string | null = null;
  const putBack = () => {
    setReset((n) => n + 1);
    // Taken once: a later refusal (from Except, Channels) never sends the focus to a choice picked long before.
    const at = picked;
    picked = null;
    if (at === null || typeof requestAnimationFrame !== "function") return;
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body && a.isConnected && !a.closest("dialog, [role=dialog], [role=alertdialog]")) return;
      choiceIn(root?.closest("section") ?? null, at)?.focus();
    });
  };
  /**
   * Sends a reach: `true` once it holds or is held for the member to answer; else the refusal's words. `force`: the
   * question this is the yes of (its `held()`), sent forced only while that question is still the one open.
   */
  const send = async (next: Reach | null, force: Asked | null): Promise<{ ok: boolean; rev: number; out: Wrote }> => {
    const quiet = (out: Wrote) => ({ ok: false, rev: 0, out });
    // The yes of a question called off (Cancel, Escape, the backdrop, the page left) while it waited in the lane behind
    // another write of the thing, or of one since asked again: dropped, so nothing is unbound that the member took back
    // (#23779 Minor 2). Cancel has put the row back already; `oncePending` lets go as this answers.
    if (force && held() !== force) return quiet(true);
    // A change that waited behind one now held for the question: dropped, and its row put back, so it never closes the
    // question unanswered nor says its words in it. The question's own yes (`force`) still goes.
    if (!force && held()) return (putBack(), quiet(true));
    setWhy("");
    // Back to what it inherits goes as `inherit: true` with no reach (`reachSetOf`); any other, the reach tidied.
    const ok = next === null ? await act("reach.set", reachSetOf(props.target, null, !!force)) : await act("reach.set", { target: props.target, reach: tidy(next), force: !!force });
    if (ok) {
      picked = null;
      setHeld(null);
      return { ok: true, rev: actRev(), out: true };
    }
    if (!force && rejected() === "stranded") {
      setWhy("");
      setHeld({ next, lost: named });
      return quiet(true);
    }
    // Threads set to run on an Isolated VM or a provider that its own reach leaves out: forced, where they run is cleared
    // (or, where that would take them out of isolation, they are kept blocked there: `keeps`).
    // Only for a thing that keeps a reach of its own (an Isolated VM, a provider): a machine's or a place's forced reach
    // would also unbind the threads that stand on it, whom this question never names.
    if (!force && rejected() === "conflict" && targeted && inherits(props.target)) {
      setWhy("");
      setHeld({ next, lost: targeted.names, clears: true, ...(targeted.keeps ? { keeps: targeted.keeps } : {}) });
      return quiet(true);
    }
    // Refused from the question: said in it, which stays open.
    if (held()) return quiet(true);
    putBack();
    return quiet(why() || "Not changed");
  };
  /**
   * A change, after any still out in its lane: a whole reach (the question's yes), `null` (back to what it inherits), or
   * one built on the latest (`now`; what it inherits while it sets none of its own).
   */
  const set = (next: Reach | null | ((from: Reach) => Reach), force: Asked | null = null): Promise<Wrote> =>
    lane
      .write(typeof next === "function" ? (from: Reach | null) => next(from ?? r()) : next, (v) => send(v, force))
      .then((out) => (setAnswered((n) => n + 1), out));
  // The question's yes, once until it answers (#23132 N2): the Confirm's own `busy` comes only once the write leaves
  // the lane, so a second press while it waits behind another write of the place would queue a second forced write.
  const [answering, setAnswering] = createSignal(false, { ownedWrite: true });
  const unbind = oncePending(
    () => {
      const h = held();
      return h ? set(h.next, h) : Promise.resolve<Wrote>(true);
    },
    (out) => setAnswering(out),
  );
  /** A change from a list (Except, Which…, Channels): no choice was picked for it, so none takes the focus back. */
  const patch = (change: Partial<Reach>) => ((picked = null), set((from) => ({ ...from, ...change })));
  const pickProjects = (kind: string): Promise<Wrote> | Wrote => {
    picked = "Projects";
    if (kind === "only") return (setAsking("which"), true);
    if (kind === "compartments") return (setAsking("compartments"), true);
    return set((from) => ({ ...from, projects: { kind } as Reach["projects"], except: kind === "all" ? from.except : [] }));
  };
  const pickHome = (kind: string): Promise<Wrote> | Wrote => {
    picked = PERSONAL;
    return kind === "only" ? (setAsking("threads"), true) : set((from) => ({ ...from, threads: { kind } as Reach["threads"] }));
  };
  return {
    name,
    channels,
    why,
    busy,
    inheriting,
    r,
    p,
    t,
    live,
    comps,
    threads,
    threadsPage,
    setThreadsOpen,
    sealed,
    except,
    only,
    inComps,
    someThreads,
    kinds,
    held,
    answering,
    unbind,
    asking,
    setAsking,
    reset,
    set,
    patch,
    pickProjects,
    pickHome,
    /** A choice picked in a row of the page's own (a section's "Mode"): refused, the focus goes back to it. */
    picking: (row: string) => void (picked = row),
    /** A list left by Close with nothing named: its choice goes back. */
    dismiss: () => (setAsking(""), putBack()),
    /** The question called off: nothing changed, and the choice goes back. */
    cancel: () => (setHeld(null), setWhy(""), putBack()),
    /** The section's element, for the focus put back. */
    root: (el: HTMLElement) => void (root = el),
  };
}

/** The section "Access" of a thing the hub binds: who may use it, each row holding at once (`useReachEdit`). */
export function ReachSection(props: { target: ReachTarget; row: Row; name: string }): JSX.Element {
  const { name, channels, why, busy, r, p, t, live, comps, threads, threadsPage, setThreadsOpen, sealed, kinds, held, answering, unbind, asking, setAsking, reset, patch, pickProjects, pickHome, dismiss, cancel, root } = useReachEdit(props);
  // Its rows are no ledger rows (which say a refusal themselves): a refusal is said in a toast ("Writes").
  const said = (w: Promise<Wrote> | Wrote) => void Promise.resolve(w).then((x) => x === true || toast({ text: typeof x === "string" && x ? x : "Not changed", tone: "fault" }));
  const sid = uid("ra");
  return (
    <Sec title="Access" id={sid} class="u-set-sec">
      <ul class="u-list" aria-labelledby={sid}>
        <ChoiceRow
          name="Projects"
          second={sealed() && (p().kind === "all" || p().kind === "only") ? SEALED : undefined}
          value={asking() === "which" ? "only" : asking() === "compartments" ? "compartments" : p().kind}
          options={kinds()}
          reset={reset()}
          onChange={(v) => said(pickProjects(v))}
        />
        <Show when={p().kind === "all" && live().length > 1}>
          <SubsetRow name="Except" options={live()} value={r().except ?? []} many="projects" none="None" search="Search projects" nameOf={name.project} onDone={(v) => said(patch({ except: v }))} />
        </Show>
        <Show when={p().kind === "only" || asking() === "which"}>
          <SubsetRow
            name="Which projects"
            options={live()}
            value={p().kind === "only" ? (p() as { projects: string[] }).projects : []}
            many="projects"
            none="None"
            least={1}
            search="Search projects"
            nameOf={name.project}
            open={asking() === "which"}
            onDone={(v) => (setAsking(""), said(patch({ projects: { kind: "only", projects: v }, except: [] })))}
            onClose={dismiss}
          />
        </Show>
        <Show when={p().kind === "compartments" || asking() === "compartments"}>
          <SubsetRow
            name="Which compartments"
            options={comps()}
            value={p().kind === "compartments" ? (p() as { compartments: string[] }).compartments : []}
            many="compartments"
            none="None"
            least={1}
            nameOf={name.compartment}
            open={asking() === "compartments"}
            onDone={(v) => (setAsking(""), said(patch({ projects: { kind: "compartments", compartments: v }, except: [] })))}
            onClose={dismiss}
          />
        </Show>
        <ChoiceRow
          name={PERSONAL}
          value={asking() === "threads" ? "only" : t().kind}
          options={[
            { value: "all_outside", name: "All threads" },
            { value: "only", name: "Some threads" },
            { value: "none", name: "None" },
          ]}
          reset={reset()}
          onChange={(v) => said(pickHome(v))}
        />
        <Show when={t().kind === "only" || asking() === "threads"}>
          <SubsetRow
            name="Which threads"
            options={threads()}
            value={t().kind === "only" ? (t() as { threads: string[] }).threads : []}
            many="threads"
            none="None"
            least={1}
            open={asking() === "threads"}
            more={threadsPage}
            onOpenChange={setThreadsOpen}
            onDone={(v) => (setAsking(""), said(patch({ threads: { kind: "only", threads: v } })))}
            onClose={dismiss}
          />
        </Show>
        <Show when={channels().length}>
          <SubsetRow name="Channels" options={channels().map((c) => ({ value: str(c.name), name: str(c.name) }))} value={r().lines ?? []} many="channels" none="None" onDone={(v) => said(patch({ lines: v }))} />
        </Show>
      </ul>
      <AskFirst
        open={!!held()}
        title={`${props.name} is in use`}
        lead={askedLead(held())}
        ok={askedOk(held())}
        danger
        busy={busy() || answering()}
        why={held() ? why() : ""}
        onCancel={cancel}
        onOk={() => held() && void unbind()}
      />
      <span class="sr" ref={root}>
        {usedByWords(r(), name)}
      </span>
    </Sec>
  );
}

/** A section's choice by its row's name (the select in the row whose name it is), for the focus put back. */
function choiceIn(section: Element | null, row: string): HTMLSelectElement | null {
  if (!section) return null;
  for (const sel of section.querySelectorAll<HTMLSelectElement>("select")) {
    const li = sel.closest("li");
    const named = li?.querySelector(".us-row-n, .u-row-n")?.textContent?.trim();
    if (named === row) return sel;
  }
  return null;
}

/**
 * The threads a refused reach would leave out, as the question names them: the hub says each "the thread {title} ({id})
 * through its place" (or its account, …), and one with no title by its id alone, said "a thread". Read by the id, so a
 * title with a comma in it stays one name; never the id itself.
 */
export function strandedNames(reason: string): string[] {
  const id = "[a-z]+_[0-9A-Za-z]{10,}";
  // The untitled shape first: else a title's lazy match would run on over it to the next thread's id.
  return [...reason.matchAll(new RegExp(`the thread (?:${id} through |(.+?) \\(${id}\\) through )`, "g"))].map((m) => m[1] || "a thread");
}
