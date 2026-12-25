// Routines (spec 7.11; Routines 3 to 7 and N6 of section 9). What runs without being asked: on a schedule, on an
// event, or when a watching program says so. Four screens in one pane, each on the pane's own width (ruling 4):
//
// - The list (`#/runs`), on the wide column: a row is one link that reads the routine's name, its trigger, what it
//   does, its watcher's health and its last run, in that order. It folds under 960px and 680px of pane; on the phone it
//   is the kit's two-line row ending in one word, and its name is in the bar with no large title.
// - A routine's page (`#/runs/<routine>`), on the reading column: the top row (the switch, "Run now", "Change",
//   "More"), then Trigger, Check first, Script, Wakes, Limits and Runs. Every fact the shipped page showed stays (the
//   owner's point F): a value that is not set is a word or its row is left out, never a dash (`words.ts`). The ledger
//   shows ten runs at a time; a run opens in place on the desktop and as its own screen on the phone.
// - The form, made or changed, with each refusal at its field; and for a new routine that runs programs, the review
//   step (N6): every program shown word for word in the script approval card (N4's, `asks/ReviewBlocks.tsx`), whose
//   "Approve and turn on" (on from the start, nothing to read first) is what sends `routine.create`.
//
// A thread a routine opens for itself is never among Threads or Discussions, so it is read here: its page lists them
// under Runs, headed "Threads", as the shipped page did (`RunThreads`, also the Assistant's).

import { For, Show, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Json, Row } from "@pill/sync";
import { isMachine } from "@pill/sync";
import { go, goBack, hashOf, openThread, phone, place } from "../route";
import { shownPreviousPlace, shownScreen } from "../shell/shownPlace";
import type { Place } from "../route";
import { liveNames, placeLabel } from "../shell/backLabel";
import { wideDetailBack } from "../shell/wideBack";
import { uid, useAct } from "../settings/Form";
import { link, status, useListLoaded, usePage, useRow, useRows, useRowsLoaded, useRowsOf } from "../sync";
import { sendSaid } from "../shell/sendSaid";
import { hubExhaustion } from "../paging";
import { Ic, str } from "../ui";
import { useModel } from "../model";
import { Picker } from "../thread/Picker";
import type { Choice } from "../thread/Picker";
import { hubCheckIn } from "../thread/messageable";
import { dragProps, refuseOurs } from "../attach/drag";
import { ThreadActions, restore, settleSaid, snoozedUntil, wakeLabel } from "../shell/settle";
import { keepListScroll } from "../shell/listScroll";
import { closeSwipedRow, swipeable } from "../shell/swipe";
import { wakeNow } from "../shell/wake";
import { runsNow } from "../shell/grouping";
import { Page } from "../kit/Page";
import { PhoneFoot } from "../kit/PhoneFoot";
import { Btn, IconBtn } from "../kit/Button";
import { Empty, Fail, Live, Note, Skeleton } from "../kit/States";
import { Seg, Toggle } from "../kit/Field";
import { Menu } from "../kit/Menu";
import { Confirm } from "../kit/Sheet";
import { Row as KitRow } from "../kit/Row";
import { toast } from "../kit/Toast";
import { ago } from "../kit/say";
import { Select } from "../Select";
import { ScriptCard, usePlaces } from "../asks/ReviewBlocks";
import { programsOf } from "../asks/sweepApprove";
import {
  CHECK_TIP,
  INTERPRETERS,
  REVIEW_NEXT,
  WEEKDAYS,
  doesLine,
  draftArgs,
  draftOf,
  draftSlots,
  listedRoutine,
  pollsWithoutCheck,
  refusals,
  rotateHint,
  rotateLabel,
  rotates,
  runsOnOf,
  saveLabel,
  scheduleWords,
  targetOf,
  targetWords,
  toFix,
  turnOf,
} from "./target";
import type { Draft, ProgDraft, Refusal, Slot, Target, TargetKind } from "./target";
import {
  ACTORS,
  DAYS,
  EVENTS,
  LEDGER_PAGE,
  SHOW_MORE,
  at,
  eventWords,
  failingRuns,
  hubText,
  ledgerCount,
  ledgerTotal,
  listRow,
  outcome,
  pageSections,
  runDetail,
  runError,
  setOffBy,
  where,
} from "./words";
import type { Names, PageNames } from "./words";
import { Block, HealthLine, KeyedFacts, OUTCOME_ICON, PickRow, Section, hintId, invalid } from "./RoutineParts";
import "./runs2.css";
import { outcomeLabel, pickableOutcomes } from "../outcome/pickable";

/** When it runs, as the board writes it (`scheduleWords`, shared with an entity's hover card). */
export function when(r: Row): string {
  return scheduleWords(r.when);
}

/** A list that has not answered in this long did not load (ruling 30). */
const LOAD_MS = 8_000;

/** The words the screens name things by, from the device's copy: machines, places, projects, roles, connections. */
function useNames(): () => PageNames {
  const m = useModel();
  const nodes = useRows("node", () => ({ kind: "node", order: [{ field: "name" }] }));
  const roles = useRows("role", () => ({ kind: "role" }));
  const connections = useRows("connection", () => ({ kind: "connection" }));
  const byId = (rows: () => Row[]) => createMemo(() => new Map(rows().map((x) => [str(x.id), str(x.name) || str(x.title)])));
  const node = byId(nodes);
  const role = byId(roles);
  const conn = byId(connections);
  const plc = byId(m.places);
  const proj = byId(m.projects);
  return () => ({
    machine: (id) => node().get(id) || undefined,
    place: (id) => plc().get(id) || undefined,
    project: (id) => proj().get(id) || undefined,
    role: (id) => role().get(id) || undefined,
    connection: (id) => conn().get(id) || undefined,
  });
}

/** The address of the list, or of one routine, in the place shown. */
const addr = (id?: string, project: string | null = place().project) => hashOf({ project, screen: id ? { kind: "runs", id } : { kind: "runs" } });
/** The list in the place shown. */
const listPlace = (): Place => ({ project: place().project, screen: { kind: "runs" } });
/**
 * To the list in place of a routine that is gone (removed, or never found): written over its entry, a step back when
 * the list is right behind it, so Back never opens it again.
 */
const toList = () => go(listPlace(), { replace: true });
/** Where a routine's Back goes, by name: the screen it was opened from (a thread, Home), else "Routines". */
const listWhere = () => placeLabel(shownPreviousPlace() ?? listPlace(), liveNames);
/** A project's Routines, on a phone: pushed from the project's page, so Back goes there (or to where it was opened from). */
const projectHome = (project: string | null = place().project): Place => ({ project, screen: { kind: "none" } });

/** Where a program runs, from the form's picker value, in words with a capital: "Any Mac", "Sam's Mac Studio". */
function runsOnWordsOf(v: string, scope: Row, n: Names): string {
  const w = where(runsOnOf(v), { scope }, n);
  return w.charAt(0).toUpperCase() + w.slice(1);
}


/** Whether a routine's runs go to threads it opens itself (a new one each run, or the same one kept): read from here, never listed with the member's threads. */
export function ownsThreads(r: Row): boolean {
  const k = targetOf(r.does)?.kind;
  return k === "new_thread" || k === "same_thread";
}

/**
 * The newest threads a routine opened, newest first, `n` of them (none when `routine` is null). A larger `n` is a
 * new list the worker has not answered yet: until it does, the threads already read stay (`loading` says so), so a
 * page of them never empties and takes the focus with it while the next is read.
 */
function useRunThreads(routine: () => string | null, n: () => number): { rows: () => Row[]; count: () => number; loading: () => boolean; hubMore: () => boolean; readMore: () => void } {
  // On a working set (Wave S3b) the threads routines opened are read a page at a time: once every one held is shown,
  // Show more reads the next page. A hub that narrows pages (Wave S3c, `threadsPageFilters`) is asked for this routine's
  // threads alone (`routinePage`); an older one is read through the `agent` bucket of the routine's project or Home's.
  const r = useRow("routine", routine);
  const filtered = () => status()?.threadsPageFilters === true;
  const page = usePage("threads", () => {
    if (filtered() || !routine() || !r()) return null;
    const project = str((r()?.scope as Row | undefined)?.project);
    return project ? { project, bucket: "agent" as const } : { homeOnly: true, bucket: "agent" as const };
  });
  const keys = useListLoaded(() => {
    const id = routine();
    return id ? { kind: "thread", where: { "origin.kind": "routine", "origin.routine": id }, order: [{ field: "created_rev", desc: true }], limit: n() } : null;
  });
  let held: { routine: string | null; keys: string[] } = { routine: null, keys: [] };
  const shown = () => {
    const k = keys();
    const id = routine();
    if (k !== undefined || held.routine !== id) held = { routine: id, keys: k ?? [] };
    return held.keys;
  };
  // The bucket holds every agent thread of the place, not only this routine's: a press that read on and brought none of
  // its threads ends the hub path for this routine on this line (`hubExhaustion`), and Show more goes.
  const target = () => `${link()}\u0000${routine() ?? ""}`;
  const spent = hubExhaustion();
  const [spentAt, setSpentAt] = createSignal("", { ownedWrite: true });
  const reading = createMemo(() => page.state().loading);
  createEffect(
    reading,
    (on) => {
      const k = untrack(target);
      if (spent.loading(k, on) !== "settle") return;
      // The rows a page brought land in the copy a moment after it is read.
      const t = setTimeout(() => {
        if (spent.settle(k, untrack(shown).length)) setSpentAt(k);
      }, 400);
      return () => clearTimeout(t);
    },
  );
  // This routine's threads alone, every state, of its project or Home's: Show more goes once every one the hub counts
  // is held.
  const routinePage = usePage(
    "threads",
    () => {
      if (!filtered() || !routine() || !r()) return null;
      const project = str((r()?.scope as Row | undefined)?.project);
      return { ...(project ? { project } : { homeOnly: true }), bucket: "all" as const, routine: routine()! };
    },
    { held: () => shown().length },
  );
  // `count`: how many the list holds, its rows still coming in or not.
  return {
    rows: useRowsOf("thread", shown),
    count: () => shown().length,
    loading: () => !!routine() && keys() === undefined,
    hubMore: () => (filtered() ? routinePage.hasMore() : spentAt() !== target() && page.hasMore()),
    readMore: () => {
      if (filtered()) return routinePage.more();
      spent.pressed(target(), shown().length);
      page.more();
    },
  };
}

/** A routine's runs, newest first. */
export function runsOf(runs: Row[], routine: string): Row[] {
  return runs.filter((x) => x.routine === routine).sort((a, b) => Number(b.started) - Number(a.started));
}

/** How many of its last runs failed, one after another, and since when; a run its machine failed is passed over. */
export function failing(runs: Row[]): { n: number; since: number; error: string } | null {
  return failingRuns(runs);
}

/** A time today by its clock, another day with its date. */
function stamp(at: number): string {
  const d = new Date(at);
  const today = d.toDateString() === new Date().toDateString();
  const t = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  return today ? t : `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${t}`;
}

/** How many of a routine's threads it lists when open, and how many more each Show more adds. */
export const RUN_THREADS = 8;
export const MORE_THREADS = 16;

/** One of a routine's threads: running ones say so, it opens its thread, and it settles or snoozes as any thread does. */
function RunThread(props: { t: Row }): JSX.Element {
  const t = () => props.t;
  const wake = () => snoozedUntil(t(), wakeNow());
  const settled = () => t().state === "archived";
  // The row stays listed as its thread settles or comes back, Restore where Settle stood: left swiped, or still under
  // the finger, it closes, so letting go never undoes what just happened.
  let swiped: HTMLElement | undefined;
  createEffect(settled, (is, was) => {
    if (swiped && was !== undefined && is !== was) closeSwipedRow(swiped);
  });
  return (
    <li
      class="swr"
      data-held={settled() ? "settled" : wake() ? "snoozed" : undefined}
      {...dragProps(() => ({ kind: "thread", id: str(t().id), title: str(t().title) || "Run" }))}
      ref={(li: HTMLLIElement) => {
        swiped = li;
        swipeable(li, { full: () => (settled() ? restore(str(t().id)) : settleSaid(str(t().id))) });
      }}
    >
      <button type="button" class="rtr" data-thread-id={str(t().id)} onClick={() => openThread(str(t().id), str(t().project) || null)}>
        {/* A run waiting in the queue for a slot is not running yet. */}
        <Show when={runsNow(t())}>
          <span class="run mv" role="img" aria-label="Running">
            <i />
          </span>
        </Show>
        <span class="one">{str(t().title) || "Run"}</span>
        <Show when={settled()}>
          <span class="q">Settled</span>
        </Show>
        <Show when={!settled() && wake()} fallback={<Show when={!settled() && Number(t().last_at)}>{(at) => <span class="q num">{stamp(at() as number)}</span>}</Show>}>
          {(w) => (
            <span class="q num rwk">
              <Ic i="i-clock" class="ic s" />
              <span class="sr">Snoozed until </span>
              {wakeLabel(w(), wakeNow())}
            </span>
          )}
        </Show>
      </button>
      <ThreadActions id={str(t().id)} project={str(t().project) || null} name={str(t().title) || "Run"} wake={wake()} settled={settled()} />
    </li>
  );
}

/**
 * The threads a routine opened, newest first. For a routine that still opens its own, the newest is its Latest and
 * the rest its History; for one that now goes elsewhere, all of them are History. `RUN_THREADS` at first, then
 * `MORE_THREADS` more at each Show more, till every one is in: one more than shown is read to know there are more.
 * While the next page is read, the threads shown stay and so does Show more, the focus on it; the last page read,
 * Show more goes and the focus moves to the first thread it brought. Nothing at all before its first thread.
 * `class` joins the wrapper's (the Assistant's section); `heading` names the block "Threads" (a routine's page, under its runs).
 */
export function RunThreads(props: { routine: string; owns: boolean; class?: string; heading?: boolean }): JSX.Element {
  const [shown, setShown] = createSignal(RUN_THREADS);
  const read = useRunThreads(() => props.routine, () => shown() + 1);
  const threads = read.rows;
  const listed = () => threads().slice(0, shown());
  const more = () => read.loading() || read.count() > shown() || read.hubMore();
  // Show more pressed: how many were shown, the first new one's place. Once the last page is read and that thread
  // is in, the focus goes to it (Show more is gone); while there are more, it stays on Show more.
  let from: number | null = null;
  let box: HTMLDivElement | undefined;
  createEffect(
    () => (read.loading() ? -2 : more() ? -1 : listed().length),
    (n) => {
      if (n === -1) from = null;
      if (from === null || n <= from) return;
      const at = from;
      from = null;
      requestAnimationFrame(() => box?.querySelectorAll<HTMLElement>(".rtr")[at]?.focus());
    },
  );
  // One row or none, its thread's own as History's are: a run that starts while it is swiped open brings a new row, so
  // Settle never lands on a run that was not there when the finger went down.
  const latest = () => (props.owns ? listed().slice(0, 1) : []);
  const history = () => (props.owns ? listed().slice(1) : listed());
  const ids = { latest: uid("rtl"), history: uid("rth") };
  return (
    <Show when={listed().length}>
      <div class={props.class ? `rth ${props.class}` : "rth"} ref={(el: HTMLDivElement) => (box = el)}>
        <Show when={props.heading}>
          <h3 class="rt-th-h">Threads</h3>
        </Show>
        <Show when={latest().length}>
          <p class="rtk" id={ids.latest}>
            Latest
          </p>
          <ul class="rtu" aria-labelledby={ids.latest}>
            <For each={latest()} keyed={(t) => str(t.id)}>
              {(t) => <RunThread t={t()} />}
            </For>
          </ul>
        </Show>
        <Show when={history().length}>
          <p class="rtk" id={ids.history}>
            History
          </p>
          <ul class="rtu" aria-labelledby={ids.history}>
            <For each={history()} keyed={(t) => str(t.id)}>
              {(t) => <RunThread t={t()} />}
            </For>
          </ul>
        </Show>
        <Show when={more()}>
          <button
            type="button"
            class="rmo"
            aria-busy={read.loading() ? "true" : undefined}
            onClick={() => {
              if (read.loading()) return;
              from = listed().length;
              // Every thread held is shown: the hub's next page first (a working set).
              if (read.count() <= shown() && read.hubMore()) read.readMore();
              setShown(shown() + MORE_THREADS);
            }}
          >
            Show more
          </button>
        </Show>
      </div>
    </Show>
  );
}


// ------------------------------------------------------------------------------------------------- the screen

/** `project`: the one it is shown in (App's `shownProject`; left out, the place's), as the Queue's. */
export function Runs(props: { project?: string | null } = {}): JSX.Element {
  const project = () => (props.project === undefined ? place().project : props.project);
  // "Try again" waits on the list again from the start: the copy answers it as soon as the connection is back (an equal
  // spec is the same read, so it is not sent twice).
  const [attempt, setAttempt] = createSignal(0);
  const routines = useRowsLoaded("routine", () => {
    attempt();
    return { kind: "routine", where: project() ? { "scope.project": project() } : ({} as Record<string, Json>) };
  });
  const runs = useRows("run", () => ({ kind: "run" }));
  const names = useNames();
  const [making, setMaking] = createSignal(false);
  // At Home, the routines outside projects.
  const shown = () => routines.rows().filter((r) => listedRoutine(r, project()));
  const opened = () => {
    const s = shownScreen();
    return s.kind === "runs" && s.id ? s.id : null;
  };
  // A new routine's form closes when the address moves on (a routine opened, the list again).
  createEffect(opened, () => void setMaking(false));
  const loaded = () => status()?.caughtUp === true && routines.loaded();
  const [late, setLate] = createSignal(false);
  createEffect(
    () => [attempt(), loaded()] as const,
    ([, done]) => {
      setLate(false);
      if (done) return;
      const t = setTimeout(() => setLate(true), LOAD_MS);
      return () => clearTimeout(t);
    },
  );
  const failed = () => late() && !loaded() && shown().length === 0;
  return (
    <div class="main rt-host">
      <Show
        when={making()}
        fallback={
          <Show
            when={opened()}
            keyed
            fallback={<RoutineList project={project()} rows={shown()} runs={runs()} names={names()} loaded={loaded()} failed={failed()} retry={() => setAttempt(attempt() + 1)} make={() => setMaking(true)} />}
          >
            {(id) => <RoutinePage id={id} routines={routines.rows()} loaded={loaded()} failed={failed()} retry={() => setAttempt(attempt() + 1)} names={names()} />}
          </Show>
        }
      >
        <RoutineForm project={project()} done={() => setMaking(false)} />
      </Show>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- Routines 3: the list

function RoutineList(props: { project: string | null; rows: Row[]; runs: Row[]; names: Names; loaded: boolean; failed: boolean; retry: () => void; make: () => void }): JSX.Element {
  const rows = createMemo(() => props.rows.map((r) => ({ r, w: listRow(r, runsOf(props.runs, str(r.id)), props.names) })));
  const open = (e: MouseEvent, id: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button > 0) return;
    e.preventDefault();
    go({ project: props.project, screen: { kind: "runs", id } });
  };
  // Back from a routine finds the list where it was scrolled.
  const kept = keepListScroll(`runs ${untrack(() => props.project) ?? ""}`);
  return (
    <Page
      title="Routines"
      titleId="b-h"
      layout="wide"
      class="rt-pane rt-listpg"
      back={props.project != null && phone() ? () => void goBack(projectHome(props.project)) : undefined}
      backLabel={placeLabel(shownPreviousPlace() ?? projectHome(props.project), liveNames)}
      tools={
        <Show when={phone()} fallback={<Btn icon="i-plus" onClick={props.make}>New routine</Btn>}>
          <IconBtn icon="i-plus" label="New routine" onClick={props.make} />
        </Show>
      }
    >
      <Show when={!props.failed} fallback={<Fail text="Routines did not load. Check the connection and try again." onRetry={props.retry} />}>
        <Show when={props.loaded || props.rows.length > 0} fallback={<Skeleton lines={6} />}>
          <Show
            when={props.rows.length > 0}
            fallback={
              <Empty
                icon="i-rout"
                title="No routines yet"
                text="A routine does something for you at set times, when something happens, or when a watcher sees a change."
                actions={
                  <Btn kind={phone() ? "pri" : ""} icon="i-plus" onClick={props.make}>
                    New routine
                  </Btn>
                }
              />
            }
          >
            <Show
              when={!phone()}
              fallback={
                <ul class="u-list rl rt-phl" aria-labelledby="b-h" ref={(el: HTMLUListElement) => kept(el)}>
                  <For each={rows()} keyed={(x) => str(x.r.id)}>
                    {(x) => (
                      <li>
                        <KitRow
                          href={addr(str(x().r.id), props.project)}
                          onClick={(e) => open(e, str(x().r.id))}
                          name={<span class="rn">{x().w.name}</span>}
                          second={x().w.trigger}
                          trail={<span data-fault={x().w.end.fault ? "word" : undefined}>{x().w.end.word}</span>}
                        />
                      </li>
                    )}
                  </For>
                </ul>
              }
            >
              <div class="rt-head" data-watching={rows().some((x) => x.w.health) ? "" : undefined} aria-hidden="true">
                <span>Routine</span>
                <span>Does</span>
                <span>Watcher</span>
                <span>Last run</span>
              </div>
              <ul class="rl rt-list" data-watching={rows().some((x) => x.w.health) ? "" : undefined} aria-labelledby="b-h" ref={(el: HTMLUListElement) => kept(el)}>
                <For each={rows()} keyed={(x) => str(x.r.id)}>
                  {(x) => {
                    const w = () => x().w;
                    return (
                      <li data-s={str(x().r.state)}>
                        <a class="rt-row" href={addr(str(x().r.id), props.project)} onClick={(e) => open(e, str(x().r.id))} data-watch={w().health ? "" : undefined}>
                          <span class="rt-c1">
                            <span class="rt-n">
                              <span class="rn">{w().name}</span>
                              <Show when={w().state}>
                                <span class="rt-off">{w().state}</span>
                              </Show>
                            </span>
                            <Show when={w().trigger}>
                              <span class="rt-q">{w().trigger}</span>
                            </Show>
                          </span>
                          <span class="rt-c2">
                            <Show when={w().does}>
                              <span class="u-sr">Does: </span>
                              {w().does}
                            </Show>
                          </span>
                          <span class="rt-c3">
                            <Show when={w().health}>{(h) => <HealthLine health={h()} mark="icon" />}</Show>
                          </span>
                          <span class="rt-c4">
                            <span data-fault={w().last.fault ? "word" : undefined} data-none={w().last.started ? undefined : ""}>
                              <span class="u-sr">Last run: </span>
                              {w().last.word}
                            </span>
                            <Show when={w().last.started && w().last.word !== "Running now" ? ago(w().last.started) : ""}>{(t) => <span class="rt-q">{t()}</span>}</Show>
                          </span>
                        </a>
                      </li>
                    );
                  }}
                </For>
              </ul>
            </Show>
          </Show>
        </Show>
      </Show>
    </Page>
  );
}

// --------------------------------------------------------------------------------------------- Routines 4: the page

/** "Goes to" with the titles of what it names (a thread, a task, an outcome), as the shipped page said it. */
function useGoesTo(r: () => Row | undefined): { words: (x: Row) => string; tag: () => string; has: (id: string) => boolean } {
  const t = () => targetOf(r()?.does);
  const thread = useRow("thread", () => t()?.thread ?? null);
  const item = useRow("item", () => t()?.item ?? null);
  const outcome_ = useRow("outcome", () => t()?.outcome ?? null);
  const names = (id: string) => (id === t()?.thread ? str(thread()?.title) : id === t()?.item ? str(item()?.title) : id === t()?.outcome ? str(outcome_()?.title) : "");
  return {
    words: (x) => targetWords(targetOf(x.does), !!str(((x.scope ?? {}) as Row).project), names),
    // A task filed in an outcome put off for later waits there: said beside its name, as the pickers say it.
    tag: () => (outcome_()?.state === "later" ? "Later" : ""),
    // A thread that is gone is said, never linked.
    has: (id) => id === t()?.thread && !!thread(),
  };
}

function RoutinePage(props: { id: string; routines: Row[]; loaded: boolean; failed: boolean; retry: () => void; names: PageNames }): JSX.Element {
  const r = () => props.routines.find((x) => str(x.id) === props.id);
  const [editing, setEditing] = createSignal(false);
  const [runOpen, setRunOpen] = createSignal<string | null>(null);
  const [ledgerShown, setLedgerShown] = createSignal(LEDGER_PAGE);
  const back = () => void goBack(listPlace());
  return (
    <Show
      when={r()}
      fallback={
        <Page title="Routine" layout="reading" class="rt-pane" back={back} backLabel={listWhere()} deskBack={wideDetailBack()}>
          <Show when={!props.failed} fallback={<Fail text="This routine did not load. Check the connection and try again." onRetry={props.retry} />}>
            <Show when={props.loaded} fallback={<Skeleton lines={6} />}>
              <Empty icon="i-rout" title="Routine not found" text="It may have been removed." actions={<Btn onClick={toList}>Back to Routines</Btn>} />
            </Show>
          </Show>
        </Page>
      }
    >
      {(row) => (
        <Show when={!editing()} fallback={<RoutineForm r={row()} done={() => setEditing(false)} />}>
          <Show when={runOpen()} keyed fallback={<RoutineView r={row()} names={props.names} back={back} change={() => setEditing(true)} push={setRunOpen} shown={ledgerShown} setShown={setLedgerShown} />}>
            {(run) => <RunScreen r={row()} run={run} names={props.names} back={() => setRunOpen(null)} />}
          </Show>
        </Show>
      )}
    </Show>
  );
}

/** Whether the form can change what a routine does: a wake or a script (one that reads or reports is not the form's). */
const changeable = (r: Row) => {
  const k = str(((r.does ?? {}) as Row).kind);
  return k === "turn" || k === "script";
};

function RoutineView(props: { r: Row; names: PageNames; back: () => void; change: () => void; push: (run: string) => void; shown: () => number; setShown: (n: number) => void }): JSX.Element {
  const id = () => str(props.r.id);
  const goes = useGoesTo(() => props.r);
  const sections = createMemo(() => pageSections(props.r, { ...props.names, goesTo: goes.words, goesToTag: goes.tag, hasThread: goes.has }));
  const on = () => props.r.state === "on";
  const [said, setSaid] = createSignal("");
  const run = useAct("Not run", (why) => hubText(why));
  const act = useAct("Not done", (why) => hubText(why));
  // Removing asks first and says its own refusal inside that question; it never shows another action's.
  const rm = useAct("Not removed", (why) => hubText(why));
  const [removing, setRemoving] = createSignal(false);
  const busyId = uid("rt-busy");
  // While a run is going: what it is doing, beside the buttons ("Running the check").
  const going = () => (props.r.running ? outcome({ id: str(((props.r.running ?? {}) as Row).run), ended: null }, props.r, props.names).line : "");
  const turn = (v: boolean) => {
    setSaid(v ? "Turned on" : "Turned off");
    void sendSaid(v ? "routine.turn_on" : "routine.turn_off", { routine: id() } as Record<string, Json>, v ? "Couldn't turn it on" : "Couldn't turn it off");
  };
  const runNow = () => {
    if (props.r.running) return toast("A run is going. Run it again when that one ends.");
    // Waiting on the hub: the button keeps the focus (K21) and a second press sends nothing.
    if (run.busy()) return;
    void run.act("routine.run_now", { routine: id() });
  };
  // A crashed watcher starts again when its routine is turned off and on: on only once off was taken, and said once
  // both were; a refusal of either is said on the page.
  const restart = async () => {
    if (act.busy()) return;
    if (!(await act.act("routine.turn_off", { routine: id() }))) return;
    if (await act.act("routine.turn_on", { routine: id() })) setSaid("Turned off and on");
  };
  const more = (v: string) => {
    if (v === "test") void act.act("routine.test", { routine: id() }).then((ok) => ok && setSaid("Testing: runs record what they would do and change nothing"));
    if (v === "remove") {
      rm.setWhy("");
      setRemoving(true);
    }
  };
  const remove = async () => {
    if (rm.busy()) return;
    if (await rm.act("routine.remove", { routine: id() })) {
      setRemoving(false);
      toList();
    }
  };
  const ids = { trigger: uid("rt-s"), check: uid("rt-s"), script: uid("rt-s"), wakes: uid("rt-s"), limits: uid("rt-s"), runs: uid("rt-s") } as const;
  const acts = () => (
    <div class="rt-acts">
      <Btn icon="i-play" onClick={runNow} aria-disabled={props.r.running || run.busy() ? "true" : undefined} aria-busy={run.busy() ? "true" : undefined} aria-describedby={props.r.running ? busyId : undefined}>
        Run now
      </Btn>
      <Show when={changeable(props.r)}>
        <Btn icon="i-edit" onClick={props.change}>
          Change
        </Btn>
      </Show>
      <Menu
        label="More"
        trigger={<Ic i="i-more" class="u-ic" />}
        align="end"
        items={[{ value: "test", label: "Test without running", icon: "i-check" }, "-", { value: "remove", label: "Remove routine", icon: "i-x", danger: true }]}
        onSelect={more}
      />
    </div>
  );
  const busy = () => (
    <Show when={going()}>
      <p class="rt-q rt-busy" id={busyId}>
        {going()}
      </p>
    </Show>
  );
  return (
    <Page title={str(props.r.name) || "Routine"} layout="reading" class="rt-pane rt-pg" back={props.back} backLabel={listWhere()} deskBack={wideDetailBack()}>
      <Show when={str(props.r.note).trim()}>
        <p class="rt-note">{str(props.r.note)}</p>
      </Show>
      <div class="rt-top">
        <Toggle label="On" hint={props.r.state === "test" ? "Testing" : undefined} checked={on()} onChange={turn} />
        <Show when={phone()} fallback={<>{busy()}{acts()}</>}>
          {acts()}
          {busy()}
        </Show>
      </div>
      <Live text={said()} />
      <Show when={run.why() || act.why()}>
        <p class="u-note fault" role="alert">
          <Ic i="i-fault" class="u-ic" />
          <span>{run.why() || act.why()}</span>
        </p>
      </Show>
      {/* Keyed by section: a routine that changes under the page (a run, the watcher) keeps what is open in it. */}
      <For each={sections()} keyed={(s) => s.key}>
        {(s) => <Section section={s()} id={ids[s().key]} restart={() => void restart()} open={(t) => openThread(t, str(((props.r.scope ?? {}) as Row).project) || null)} />}
      </For>
      <section class="u-sec rt-sec" data-sec="runs" aria-labelledby={ids.runs}>
        <h2 id={ids.runs}>Runs</h2>
        <Ledger r={props.r} names={props.names} push={props.push} shown={props.shown} setShown={props.setShown} />
        <RunThreads routine={id()} owns={ownsThreads(props.r)} class="rt-threads" heading />
      </section>
      <Confirm
        open={removing()}
        title="Remove routine?"
        lead={`${str(props.r.name) || "This routine"} stops for good. Its runs stay in the log.`}
        ok="Remove routine"
        danger
        busy={rm.busy()}
        why={rm.why()}
        onOk={() => void remove()}
        onCancel={() => {
          setRemoving(false);
          rm.setWhy("");
        }}
      />
    </Page>
  );
}

// -------------------------------------------------------------------------------------------- Routines 5: the runs

/**
 * A routine's runs, newest first, `n` of them and one more to know there are more. While a larger list is read, the
 * runs already read stay (`loading`), so the ledger never empties under the focus.
 */
function useRunsOf(routine: () => string, n: () => number): { rows: () => Row[]; count: () => number; loading: () => boolean } {
  const keys = useListLoaded(() => ({ kind: "run", where: { routine: routine() }, order: [{ field: "started", desc: true }], limit: n() }));
  let held: string[] = [];
  const shown = () => {
    const k = keys();
    if (k !== undefined) held = k;
    return held;
  };
  return { rows: useRowsOf("run", shown), count: () => shown().length, loading: () => keys() === undefined };
}

function Ledger(props: { r: Row; names: Names; push: (run: string) => void; shown: () => number; setShown: (n: number) => void }): JSX.Element {
  // How many it shows is the page's: back from a run's own screen (the phone), the rows shown before are there again.
  const shown = props.shown;
  const setShown = props.setShown;
  // The count is said once, after "Show 10 more" brought more in; never again on every new run.
  const [counted, setCounted] = createSignal("");
  const read = useRunsOf(() => str(props.r.id), () => shown() + 1);
  const listed = () => read.rows().slice(0, shown());
  const more = () => read.loading() || read.count() > shown();
  const total = () => ledgerTotal(props.r, read.count());
  const [open, setOpen] = createSignal<string | null>(null);
  let list: HTMLUListElement | undefined;
  let moreBtn: HTMLButtonElement | undefined;
  // "Show 10 more" pressed: where the first new run lands. The focus stays on the button while there are more; once
  // the last runs are in and the button goes, it moves to the first of them.
  let from: number | null = null;
  createEffect(
    () => (read.loading() ? -2 : more() ? -1 : listed().length),
    (n) => {
      if (from === null || n === -2) return;
      if (n === -1) {
        from = null;
        setCounted(ledgerCount(listed().length, total()));
        requestAnimationFrame(() => moreBtn?.focus());
        return;
      }
      if (n <= from) return;
      const i = from;
      from = null;
      setCounted(ledgerCount(listed().length, total()));
      requestAnimationFrame(() => list?.querySelectorAll<HTMLElement>(".rt-run, .u-row")[i]?.focus());
    },
  );
  const toggle = (id: string, el: HTMLElement) => {
    setOpen(open() === id ? null : id);
    // The opened row keeps the focus (it is the same button, drawn again in place).
    requestAnimationFrame(() => (el.isConnected ? el : list?.querySelector<HTMLElement>(`[data-k="${CSS.escape(id)}"]`))?.focus());
  };
  return (
    <>
      <Show when={listed().length} fallback={<Show when={!read.loading()} fallback={<Skeleton lines={3} />}><p class="rt-none">Not run yet</p></Show>}>
        <Show
          when={!phone()}
          fallback={
            <ul class="u-list rt-led" ref={(el) => (list = el)}>
              <For each={listed()} keyed={(x) => str(x.id)}>
                {(x) => {
                  const o = () => outcome(x(), props.r, props.names);
                  return (
                    <li>
                      <KitRow
                        id={`rt-run-${str(x().id)}`}
                        onClick={() => props.push(str(x().id))}
                        name={<span data-fault={o().fault ? "word" : undefined}>{o().short}</span>}
                        second={o().line !== o().short ? o().line : o().detail}
                        trail={<span class="num">{at(x().started)}</span>}
                        chevron
                      />
                    </li>
                  );
                }}
              </For>
            </ul>
          }
        >
          <ul class="rt-led" ref={(el) => (list = el)}>
            <For each={listed()} keyed={(x) => str(x.id)}>
              {(x) => {
                const o = () => outcome(x(), props.r, props.names);
                const isOpen = () => open() === str(x().id);
                const did = `rt-rd-${str(x().id)}`;
                return (
                  <li class={isOpen() ? "open" : undefined}>
                    <button type="button" class="rt-run" data-k={str(x().id)} aria-expanded={isOpen() ? "true" : "false"} aria-controls={isOpen() ? did : undefined} onClick={(e) => toggle(str(x().id), e.currentTarget)}>
                      <span class="rt-rw num">{at(x().started)}</span>
                      <span class="rt-ro" data-fault={o().fault ? "icon" : undefined}>
                        <Ic i={OUTCOME_ICON[o().icon]} class="u-ic" />
                        <span>{o().line}</span>
                        {/* Opened, its error is said once: in the Error block under it. */}
                        <Show when={o().detail && !(isOpen() && runError(x()))}>
                          <span class="rt-q">{o().detail}</span>
                        </Show>
                      </span>
                      <span class="rt-rs">{setOffBy(x(), props.r)}</span>
                      <Ic i="i-chev" class="u-ic rt-chev" />
                    </button>
                    <Show when={isOpen()}>
                      <div id={did}>
                        <RunDetailView run={x()} r={props.r} names={props.names} />
                      </div>
                    </Show>
                  </li>
                );
              }}
            </For>
          </ul>
        </Show>
        <div class="rt-more">
          <Show when={more()}>
            <Btn
              ref={(el) => (moreBtn = el)}
              aria-busy={read.loading() ? "true" : undefined}
              onClick={() => {
                if (read.loading()) return;
                from = listed().length;
                setShown(shown() + LEDGER_PAGE);
              }}
            >
              {SHOW_MORE}
            </Btn>
          </Show>
          <span class="rt-q">{ledgerCount(listed().length, total())}</span>
          <Live text={counted()} />
        </div>
      </Show>
    </>
  );
}

/**
 * One run, opened: what to do next, its facts, then its blocks (what the check printed, the error, what set it off).
 * Keyed by name, so the run updating under it (it ends, it is given its output) keeps an opened block as it is.
 */
type DetailRow = { label: string; value?: string; text?: string; caption?: string; copy?: string };
function RunDetailView(props: { run: Row; r: Row; names: Names }): JSX.Element {
  const d = createMemo(() => runDetail(props.run, props.r, props.names));
  const rows = createMemo((): DetailRow[] => [...d().facts.map((f) => ({ label: f.label, value: f.value })), ...d().blocks]);
  return (
    <div class="rt-det">
      <Show when={d().next}>
        <p class="rt-next">{d().next}</p>
      </Show>
      <KeyedFacts
        items={rows()}
        key={(x) => x.label}
        long={(x) => x.text !== undefined}
        label="This run"
        value={(x) => (
          <Show when={x().text !== undefined} fallback={<>{x().value}</>}>
            <Block text={x().text ?? ""} caption={x().caption ?? ""} copy={x().copy ?? "Copy"} name={x().label} wrap={x().label === "Error"} />
          </Show>
        )}
      />
    </div>
  );
}

/** One run as a screen of its own (the phone's step in from the ledger): how it went leads, then the next step, the facts. */
function RunScreen(props: { r: Row; run: string; names: Names; back: () => void }): JSX.Element {
  const run = useRow("run", () => props.run);
  const o = () => (run() ? outcome(run()!, props.r, props.names) : null);
  // A run that has not answered in this long did not load: the same shape as a routine's (ruling 30).
  const [attempt, setAttempt] = createSignal(0);
  const [late, setLate] = createSignal(false);
  createEffect(
    () => [attempt(), run() !== undefined] as const,
    ([, done]) => {
      setLate(false);
      if (done) return;
      const t = setTimeout(() => setLate(true), LOAD_MS);
      return () => clearTimeout(t);
    },
  );
  // Back puts the focus on the run it came from.
  onCleanup(() => requestAnimationFrame(() => document.getElementById(`rt-run-${props.run}`)?.focus()));
  return (
    <Page title={str(props.r.name) || "Run"} layout="reading" class="rt-pane rt-runpg" back={props.back} backLabel={str(props.r.name) || "Routine"} deskBack>
      <Show when={run() !== undefined} fallback={<Show when={!late()} fallback={<Fail text="This run did not load. Check the connection and try again." onRetry={() => setAttempt(attempt() + 1)} />}><Skeleton lines={4} /></Show>}>
        <Show when={o()} fallback={<Empty icon="i-rout" title="Run not found" text="Old runs are not kept for ever." />}>
          {(x) => (
            <>
              <div class="rt-lead">
                <div class="rt-lead-h" data-fault={x().fault ? "icon" : undefined}>
                  <Ic i={OUTCOME_ICON[x().icon]} class="u-ic" />
                  <h2>{x().line}</h2>
                </div>
                {/* The run's facts are right under it: its error is said once, in the Error block. */}
                <Show when={x().detail && !runError(run()!)}>
                  <p class="rt-q">{x().detail}</p>
                </Show>
              </div>
              <RunDetailView run={run()!} r={props.r} names={props.names} />
            </>
          )}
        </Show>
      </Show>
    </Page>
  );
}

// ------------------------------------------------------------------------------------- Routines 7: the form, and N6

/** Where a project's routine can send each run, in the form's order. */
const PROJECT_TARGETS: ReadonlyArray<[TargetKind, string]> = [
  ["same_task", "The same task"],
  ["task", "A task"],
  ["thread", "A discussion"],
  ["same_thread", "The same discussion"],
  ["new_thread", "A new discussion"],
  ["new_task", "A new task"],
];

const SLOT_NAME: Record<Slot, string> = { watcher: "Watcher", check: "Check", script: "Script" };

// ---- The form's fields: components, so a value is a lazy prop and a keystroke never draws a field again ----

/** What every field of one form shares: its ids and its refusals. */
interface FormCtx {
  idOf: (fid: string) => string;
  err: (fid: string) => string | undefined;
}

/**
 * Sets `aria-invalid` and adds the refusal's line to `aria-describedby` on the control inside `box` (a switch or a
 * picker the kit draws, which takes neither as a prop), and takes them off again when the refusal goes. Where the
 * refusal is said in the hint's own place (`keep`: a picker with a hint, such as "Runs on"), the line is the hint's,
 * and it stays described by it with no refusal (Review 2, Minor 1).
 */
function markInvalid(box: () => HTMLElement | undefined, error: () => string | undefined, line: () => string, control: string, keep?: () => boolean): void {
  createEffect(
    () => [box(), error()] as const,
    ([el, e]) => {
      const c = el?.querySelector<HTMLElement>(control);
      if (!c) return;
      const by = (c.getAttribute("aria-describedby") ?? "").split(/\s+/).filter((x) => x && x !== line());
      if (e) {
        c.setAttribute("aria-invalid", "true");
        c.setAttribute("aria-describedby", [...by, line()].join(" "));
      } else {
        c.removeAttribute("aria-invalid");
        const rest = keep?.() ? [...by, line()] : by;
        if (rest.length) c.setAttribute("aria-describedby", rest.join(" "));
        else c.removeAttribute("aria-describedby");
      }
    },
  );
}

/** A typed field: one line or several, its hint, or its refusal in the hint's place. */
function TextField(props: {
  ctx: FormCtx;
  fid: string;
  label: string;
  value: string;
  onInput: (v: string) => void;
  hint?: string;
  placeholder?: string;
  mono?: boolean;
  multiline?: number;
  type?: "text" | "number";
  narrow?: boolean;
}): JSX.Element {
  const id = () => props.ctx.idOf(props.fid);
  const error = () => props.ctx.err(props.fid);
  const described = () => (props.hint || error() ? hintId(id()) : undefined);
  return (
    <PickRow id={id()} label={props.label} hint={props.hint} error={error()} class={props.narrow ? "rt-narrow" : undefined}>
      <div data-field={props.fid} class="rt-ctl">
        <Show
          when={props.multiline}
          fallback={
            <input
              id={id()}
              class={props.mono ? "u-input mono" : "u-input"}
              type={props.type ?? "text"}
              inputmode={props.type === "number" ? "numeric" : undefined}
              value={props.value}
              placeholder={props.placeholder}
              autocorrect="off"
              spellcheck="false"
              autocomplete="off"
              aria-describedby={described()}
              aria-invalid={invalid(error())}
              onInput={(e) => props.onInput(e.currentTarget.value)}
            />
          }
        >
          <textarea
            id={id()}
            class={props.mono ? "u-input mono" : "u-input"}
            rows={props.multiline}
            value={props.value}
            placeholder={props.placeholder}
            autocorrect={props.mono ? "off" : undefined}
            spellcheck="false"
            aria-describedby={described()}
            aria-invalid={invalid(error())}
            {...refuseOurs()}
            onInput={(e) => props.onInput(e.currentTarget.value)}
          />
        </Show>
      </div>
    </PickRow>
  );
}

/** One value from a list: the native select (ruling 41). A saved value the list no longer offers is named by `missing`. */
function PickField(props: {
  ctx: FormCtx;
  fid: string;
  label: string;
  value: string;
  options: ReadonlyArray<{ value: string; name: string }>;
  onChange: (v: string) => void;
  hint?: string;
  none?: string;
  placeholder?: string;
  missing?: (value: string) => string;
}): JSX.Element {
  const id = () => props.ctx.idOf(props.fid);
  const error = () => props.ctx.err(props.fid);
  const gone = () => {
    const v = props.value;
    if (!v || props.none || props.options.some((o) => o.value === v)) return undefined;
    return { value: v, name: props.missing?.(v) || "Not offered any more" };
  };
  let box: HTMLDivElement | undefined;
  const [el, setEl] = createSignal<HTMLDivElement | undefined>(undefined);
  markInvalid(el, error, () => hintId(id()), "select", () => !!props.hint);
  return (
    <PickRow id={id()} label={props.label} hint={props.hint} error={error()}>
      <div
        data-field={props.fid}
        class="rt-ctl"
        ref={(x: HTMLDivElement) => {
          box = x;
          setEl(box);
        }}
      >
        <Select
          id={id()}
          value={props.value}
          options={props.options}
          none={props.none}
          placeholder={props.placeholder}
          missing={gone()}
          aria-describedby={props.hint && !error() ? hintId(id()) : undefined}
          fault={!!error()}
          onChange={(v) => props.onChange(v)}
        />
      </div>
    </PickRow>
  );
}

/** A choice of two or three parts that fit on a line: the kit's segmented control. */
function SegField<T extends string>(props: { ctx: FormCtx; fid: string; label: string; value: T; options: ReadonlyArray<{ value: T; name: string }>; onChange: (v: T) => void }): JSX.Element {
  return (
    <PickRow id={props.ctx.idOf(props.fid)} label={props.label} group>
      <div data-field={props.fid} class="rt-ctl rt-segs">
        <Seg label={props.label} value={props.value} options={props.options} onChange={props.onChange} />
      </div>
    </PickRow>
  );
}

/** A section of the form: its head, then its fields. */
function FormSec(props: { title: string; children: JSX.Element }): JSX.Element {
  return (
    <section class="u-sec rt-fsec" aria-label={props.title}>
      <h2>{props.title}</h2>
      <div class="rt-form">{props.children}</div>
    </section>
  );
}

/** One program's editor: the same for the watcher, the check and the script. */
function ProgEditor(props: { ctx: FormCtx; slot: Slot; prog: ProgDraft; set: (patch: Partial<ProgDraft>) => void; machines: ReadonlyArray<{ value: string; name: string }>; machine: (value: string) => string }): JSX.Element {
  const interpreters = () => {
    const now = props.prog.interpreter;
    const known: string[] = [...INTERPRETERS];
    return [...(now && !known.includes(now) ? [now] : []), ...known].map((x) => ({ value: x, name: x }));
  };
  const f = (key: string) => `${props.slot}.${key}`;
  return (
    <div class="rt-prog" data-slot={props.slot}>
      <SegField ctx={props.ctx} fid={f("kind")} label="Kind" value={props.prog.kind} options={[{ value: "inline", name: "Script" }, { value: "argv", name: "Program" }]} onChange={(v) => props.set({ kind: v })} />
      <Show
        when={props.prog.kind === "inline"}
        fallback={
          <>
            <TextField ctx={props.ctx} fid={f("program")} label="Program" value={props.prog.program} onInput={(v) => props.set({ program: v })} hint="Its full path. It runs with no shell." placeholder="/usr/local/bin/backup" mono />
            <TextField ctx={props.ctx} fid={f("args")} label="Arguments" value={props.prog.args} onInput={(v) => props.set({ args: v })} hint="One on each line." mono multiline={4} />
            <TextField ctx={props.ctx} fid={f("cwd")} label="Folder" value={props.prog.cwd} onInput={(v) => props.set({ cwd: v })} placeholder="The routine’s own folder" mono />
          </>
        }
      >
        <PickField ctx={props.ctx} fid={f("interpreter")} label="Written in" value={props.prog.interpreter} options={interpreters()} onChange={(v) => props.set({ interpreter: v })} />
        <TextField ctx={props.ctx} fid={f("content")} label={SLOT_NAME[props.slot]} value={props.prog.content} onInput={(v) => props.set({ content: v })} hint="Shown word for word when it is approved." placeholder="#!/usr/bin/env bash" mono multiline={10} />
      </Show>
      <PickField ctx={props.ctx} fid={f("runsOn")} label="Runs on" value={props.prog.runsOn} options={props.machines} missing={props.machine} onChange={(v) => props.set({ runsOn: v })} hint="The agent’s place is set under Wakes." />
      <TextField ctx={props.ctx} fid={f("canRead")} label="Can read" value={props.prog.canRead} onInput={(v) => props.set({ canRead: v })} hint="Names of secrets, never their values." placeholder="REPORT_TOKEN" mono />
      <Show when={props.slot !== "watcher"}>
        <TextField ctx={props.ctx} fid={f("stopAfter")} label="Stop after" value={props.prog.stopAfter} onInput={(v) => props.set({ stopAfter: v })} hint="Seconds." placeholder={props.slot === "check" ? "30" : "60"} type="number" narrow />
      </Show>
    </div>
  );
}

/** How an event or a watcher waits for more, and what comes meanwhile. */
function WaitRows(props: { ctx: FormCtx; what: "event" | "line"; wait: string; join: boolean; set: (patch: Partial<Draft>) => void }): JSX.Element {
  return (
    <>
      <TextField ctx={props.ctx} fid="wait" label="Wait" value={props.wait} onInput={(v) => props.set({ wait: v })} hint={`Seconds after the first ${props.what} before the run starts.`} placeholder="5" type="number" narrow />
      <SegField
        ctx={props.ctx}
        fid="join"
        label="Meanwhile"
        value={props.join ? "join" : "drop"}
        options={[{ value: "join", name: "Join into one run" }, { value: "drop", name: "Drop the rest" }]}
        onChange={(v) => props.set({ join: v === "join" })}
      />
    </>
  );
}

/**
 * A routine made (`routine.create`) or changed (`routine.update`). The name, then the page's own sections in the page's
 * order (Trigger, Check first, Script, Wakes, Limits), with one program editor. A refused save puts each refusal under
 * its field, counts them in the foot and moves the focus to the first. A new routine that runs programs goes on to the
 * review step, whose "Approve and turn on" is what sends `routine.create`.
 */
function RoutineForm(props: { r?: Row; project?: string | null; done: () => void }): JSX.Element {
  // The routine as it was when the form opened: what the form starts from.
  const r = untrack(() => props.r);
  const does = (r?.does ?? {}) as Row;
  const settings = (r?.settings ?? {}) as Row;
  // A new one is made in the project its screen is shown in (`Runs`'s), never the place a move is on its way to.
  const project = () => (r ? str(((r.scope ?? {}) as Row).project) : props.project === undefined ? place().project : props.project) || null;
  const [d, setD] = createSignal<Draft>(draftOf(r));
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const setProg = (slot: Slot, patch: Partial<ProgDraft>) => setD((x) => (slot === "watcher" ? { ...x, watcher: { ...x.watcher, ...patch } } : slot === "check" ? { ...x, gate: { ...x.gate, ...patch } } : { ...x, prog: { ...x.prog, ...patch } }));
  const first = targetOf(does) ?? { kind: "new_thread" as TargetKind };
  const [target, setTarget] = createSignal<Target>(first);
  // Outside a project, a thread it was set to turn in is kept unless another choice is made here.
  const named = first.kind === "thread" ? first.thread : undefined;
  const namedRow = useRow("thread", () => (named && !project() ? named : null));
  const [choice, setChoice] = createSignal<Choice>({
    model: str(does.model) || null,
    harness: str(does.harness) || null,
    effort: str(does.effort) || null,
    speed: str(does.speed) || null,
    place: str(settings.place) || null,
    target: str(settings.target) || null,
  });
  // A refusal the hub gives that the form did not foresee: word for word ("the check" for its "gate").
  const { why, busy, act, setWhy } = useAct(r ? "Not changed" : "Not made", (reason) => hubText(reason));
  const [tried, setTried] = createSignal(false);
  const [reviewing, setReviewing] = createSignal(false);
  const id = uid("rtf");
  const names = useNames();
  let form: HTMLDivElement | undefined;

  // A project's tasks, outcomes and discussions with Hive, for the pickers.
  const hive = useRows("role", () => (project() ? { kind: "role", where: { "scope.project": project()!, project_role: "hive" } } : null));
  const discussions = useRows("thread", () => {
    const p = project();
    const role = str(hive()[0]?.id);
    return p && role ? { kind: "thread", where: { project: p, role }, order: [{ field: "last_at", desc: true }] } : null;
  });
  const items = useRows("item", () => (project() ? { kind: "item", where: { project: project()! }, order: [{ field: "created_rev", desc: true }] } : null));
  // On a working set (Wave S3b) the chosen project's open tasks are read a page at a time, for a routine's task target.
  usePage("items", () => (project() ? { project: project()! } : null));
  const outcomes = useRows("outcome", () => (project() ? { kind: "outcome", where: { project: project()! }, order: [{ field: "rank" }, { field: "created_rev" }] } : null));
  const nodes = useRows("node", () => ({ kind: "node", order: [{ field: "name" }] }));
  const live = (t: Row) => {
    const origin = (t.origin ?? {}) as Row;
    if (str(origin.kind) === "routine" || hubCheckIn(origin.hidden)) return false;
    return str(t.state) !== "archived" && str(((t.parent ?? {}) as Row).as) !== "helper";
  };
  const threadOptions = createMemo(() => discussions().filter(live).map((t) => ({ value: str(t.id), name: str(t.title) || "Untitled discussion" })));
  const itemOptions = createMemo(() => items().filter((i) => str(i.state) !== "dropped").map((i) => ({ value: str(i.id), name: str(i.title) })));
  // The open outcomes, then those put off for later (each said so); never a settled one.
  const outcomeOptions = createMemo(() => pickableOutcomes(outcomes()).map((o) => ({ value: str(o.id), name: outcomeLabel(str(o.title), o.state) })));
  const machines = createMemo(() => [
    { value: "default", name: runsOnWordsOf("default", project() ? { kind: "project", project: project()! } : { kind: "workspace" }, names()) },
    ...nodes()
      .filter(isMachine)
      .map((n) => ({ value: `node:${str(n.id)}`, name: str(n.name) || "A machine" })),
    { value: "kind:mac", name: "Any Mac" },
    { value: "kind:linux", name: "Any Linux machine" },
  ]);

  const pickKind = (kind: TargetKind) =>
    setTarget((t) => (kind === "thread" && !project() ? { kind, thread: named } : { kind, outcome: kind === "new_task" || kind === "same_task" ? t.outcome : undefined }));

  const found = createMemo(() => refusals(d(), { target: target(), inProject: !!project(), creating: !r }));
  const shownRefusals = () => (tried() ? found() : []);
  const err = (field: string) => shownRefusals().find((x) => x.field === field)?.text;
  const foot = () => shownRefusals().find((x) => x.field === "foot")?.text;

  /** The wire's arguments for the form as it stands. */
  const args = () => {
    const c = choice();
    const turn = turnOf(target(), c, r ?? null, !!project());
    // Settings as they were, with where its threads run as chosen here.
    const kept: Row = { ...settings };
    if (!project()) {
      delete kept.place;
      delete kept.target;
      if (c.place) kept.place = c.place;
      if (c.target) kept.target = c.target;
    }
    return draftArgs(d(), turn, kept, r ?? null);
  };

  /** Focus on the first refused field (or the foot's alert, for a refusal of the whole). */
  const focusFirst = (list: Refusal[]) =>
    requestAnimationFrame(() => {
      const f = list[0];
      if (!f || !form) return;
      const at = f.field === "foot" ? (form.closest(".u-page") ?? form).querySelector<HTMLElement>(".rt-foot [role=alert]") : form.querySelector<HTMLElement>(`[data-field="${CSS.escape(f.field)}"]`);
      const control = f.field === "foot" ? at : at?.querySelector<HTMLElement>("input, textarea, select, button:not([disabled]), [role=switch], [role=radio]");
      control?.focus();
      control?.scrollIntoView?.({ block: "center" });
    });

  const save = async () => {
    // A press while the last one is out sends nothing: two quick presses never make two routines.
    if (busy()) return;
    setWhy("");
    const list = found();
    if (list.length) {
      setTried(true);
      focusFirst(list);
      return;
    }
    // A new routine that runs programs: the member reviews them first (N6).
    if (!r && draftSlots(d()).length) return void setReviewing(true);
    const a = args();
    const ok = r
      ? await act("routine.update", { routine: str(r.id), name: a.name, when: a.when, does: a.does, settings: a.settings, gate: a.gate })
      : await act("routine.create", { scope: project() ? { kind: "project", project: project() } : { kind: "workspace" }, name: a.name, when: a.when, does: a.does, settings: a.settings, ...(a.gate ? { gate: a.gate } : {}) });
    if (ok) props.done();
  };

  const ctx: FormCtx = { idOf: (fid) => `${id}-${fid.replace(/\./g, "-")}`, err };
  const scope = (): Row => (project() ? { kind: "project", project: project()! } : { kind: "workspace" });
  /** A machine the form does not offer (a place, a kind it has no row for), named, never its wire value. */
  const machine = (v: string) => runsOnWordsOf(v, scope(), names());
  let doesBox: HTMLDivElement | undefined;
  const [doesEl, setDoesEl] = createSignal<HTMLDivElement | undefined>(undefined);
  markInvalid(doesEl, () => err("does"), () => hintId(ctx.idOf("does")), "[role=switch]");

  const label = () => saveLabel(d(), !!r);
  // The foot: what stops a save, then Save. The desktop's ends the column; the phone's stays at the screen's foot under
  // the form (the page's own foot, outside what scrolls, so no field is ever drawn under it). On the phone it is the
  // kit's flow foot (K20), so the dock goes away while the form is up (ruling 9).
  const footBar = () => (
    <div class="rt-foot">
      <Show when={shownRefusals().length}>
        <p class="rt-err" role="alert" tabindex={-1}>
          <Ic i="i-fault" class="u-ic" />
          <span>{foot() ? `${toFix(shownRefusals().length)}. ${foot()}` : toFix(shownRefusals().length)}</span>
        </p>
      </Show>
      <Show when={why()}>
        <p class="rt-err" role="alert">
          <Ic i="i-fault" class="u-ic" />
          <span>{why()}</span>
        </p>
      </Show>
      <div class="rt-foot-b">
        <Btn kind="pri" wide={phone()} onClick={() => void save()} aria-disabled={busy() ? "true" : undefined} aria-busy={busy() ? "true" : undefined}>
          {label()}
        </Btn>
        <Show when={!phone()}>
          <Btn onClick={props.done}>Cancel</Btn>
        </Show>
      </div>
    </div>
  );
  return (
    <Show when={!reviewing()} fallback={<Review draft={d()} args={args()} project={project()} back={() => setReviewing(false)} done={props.done} />}>
      <Page title={r ? `Change ${str(r.name) || "routine"}` : "New routine"} layout="reading" class="rt-pane rt-formpg" back={props.done} backLabel={r ? str(r.name) || "Routine" : "Routines"} deskBack foot={phone() ? <PhoneFoot label="Actions">{footBar()}</PhoneFoot> : undefined}>
        <div class="rt-form" ref={(el) => (form = el)}>
          <TextField ctx={ctx} fid="name" label="Name" value={d().name} onInput={(v) => set({ name: v })} placeholder="Morning summary" />
          <FormSec title="Trigger">
            <SegField ctx={ctx} fid="starts" label="Starts" value={d().starts} options={[{ value: "schedule", name: "Schedule" }, { value: "event", name: "On an event" }, { value: "watch", name: "Watch" }]} onChange={(v) => set({ starts: v })} />
            <Show when={d().starts === "schedule"}>
              <SegField ctx={ctx} fid="runs" label="Runs" value={d().runs} options={[{ value: "at", name: "At set times" }, { value: "every", name: "Every so often" }, { value: "manual", name: "Only when I run it" }]} onChange={(v) => set({ runs: v })} />
              <Show when={d().runs === "at"}>
                <TextField ctx={ctx} fid="times" label="Times" value={d().times} onInput={(v) => set({ times: v })} hint="One or more, like 9:00, 13:30." placeholder="09:00" />
                <PickRow id={ctx.idOf("days")} label="Days" hint="No day picked means every day." group>
                  <div class="rt-days" data-field="days">
                    <For each={[...WEEKDAYS]}>
                      {(day) => (
                        <button
                          type="button"
                          aria-pressed={d().days.includes(day) ? "true" : "false"}
                          aria-label={DAYS[day]}
                          onClick={() => set({ days: d().days.includes(day) ? d().days.filter((x) => x !== day) : [...d().days, day] })}
                        >
                          {DAYS[day]!.slice(0, 3)}
                        </button>
                      )}
                    </For>
                  </div>
                </PickRow>
              </Show>
              <Show when={d().runs === "every"}>
                <TextField ctx={ctx} fid="every" label="Every" value={d().every} onInput={(v) => set({ every: v })} hint="Like 15 minutes or 6 hours." placeholder="15 minutes" />
              </Show>
            </Show>
            <Show when={d().starts === "event"}>
              <PickField
                ctx={ctx}
                fid="event"
                label="When"
                value={d().event}
                options={Object.entries(EVENTS).map(([value, [now]]) => ({ value, name: now.charAt(0).toUpperCase() + now.slice(1) }))}
                missing={(v) => { const w = eventWords(v); return w.charAt(0).toUpperCase() + w.slice(1); }}
                onChange={(v) => set({ event: v })}
              />
              <TextField ctx={ctx} fid="labels" label="With every label" value={d().labels} onInput={(v) => set({ labels: v })} hint="Leave empty for any." />
              <TextField ctx={ctx} fid="state" label="In the state" value={d().state} onInput={(v) => set({ state: v })} />
              <PickField ctx={ctx} fid="actor" label="Done by" value={d().actor} options={Object.entries(ACTORS).map(([value, name]) => ({ value, name }))} none="Anyone" onChange={(v) => set({ actor: v })} />
              <TextField ctx={ctx} fid="channel" label="From the channel" value={d().channel} onInput={(v) => set({ channel: v })} hint="Only for events that come from a channel." />
              <WaitRows ctx={ctx} what="event" wait={d().wait} join={d().join} set={set} />
            </Show>
            <Show when={d().starts === "watch"}>
              <p class="rt-told">A watcher is a program that keeps running. Each line it prints starts a run.</p>
              <ProgEditor ctx={ctx} slot="watcher" prog={d().watcher} set={(p) => setProg("watcher", p)} machines={machines()} machine={machine} />
              <WaitRows ctx={ctx} what="line" wait={d().wait} join={d().join} set={set} />
            </Show>
          </FormSec>
          <FormSec title="Check first">
            <Toggle label="Check before each run" hint="A small program decides whether the run goes ahead. A skipped run uses no tokens." checked={d().check} onChange={(v) => set({ check: v })} />
            {/* Gate first: a scheduled wake with no check spends a turn on every run, even one that finds nothing. */}
            <Show when={pollsWithoutCheck(d())}>
              <Note>{CHECK_TIP}</Note>
            </Show>
            <Show when={d().check}>
              <SegField ctx={ctx} fid="mode" label="Goes ahead when" value={d().mode} options={[{ value: "output", name: "It prints something" }, { value: "exit_code", name: "It exits with 0" }]} onChange={(v) => set({ mode: v })} />
              <ProgEditor ctx={ctx} slot="check" prog={d().gate} set={(p) => setProg("check", p)} machines={machines()} machine={machine} />
            </Show>
          </FormSec>
          <FormSec title="Script">
            <Toggle label="Run a script" checked={d().script} onChange={(v) => set({ script: v })} />
            <Show when={d().script}>
              <ProgEditor ctx={ctx} slot="script" prog={d().prog} set={(p) => setProg("script", p)} machines={machines()} machine={machine} />
            </Show>
          </FormSec>
          <FormSec title="Wakes">
            <div
              data-field="does"
              class="rt-ctl"
              ref={(el: HTMLDivElement) => {
                doesBox = el;
                setDoesEl(doesBox);
              }}
            >
              <Toggle label="Wake an agent" hint={doesLine(d())} checked={d().wake} onChange={(v) => set({ wake: v })} />
              <Show when={err("does")}>
                {/* Said by the foot's alert; here it is the switch's description. */}
                <p class="u-field-h rt-err" id={hintId(ctx.idOf("does"))}>
                  <Ic i="i-fault" class="u-ic" />
                  {err("does")}
                </p>
              </Show>
            </div>
            <Show when={d().wake}>
              <TextField ctx={ctx} fid="says" label="Says" value={d().says} onInput={(v) => set({ says: v })} placeholder="Sum up what changed overnight and what needs me." multiline={3} />
              <Show
                when={project()}
                fallback={
                  <Show when={!d().script}>
                    <Show
                      when={named}
                      fallback={
                        <SegField ctx={ctx} fid="target" label="Goes to" value={target().kind === "same_thread" ? "same_thread" : "new_thread"} options={[{ value: "new_thread", name: "New each run" }, { value: "same_thread", name: "Same thread" }]} onChange={(v) => pickKind(v as TargetKind)} />
                      }
                    >
                      <PickField
                        ctx={ctx}
                        fid="target"
                        label="Goes to"
                        value={target().kind}
                        options={[
                          { value: "thread", name: str(namedRow()?.title) || "Its thread" },
                          { value: "new_thread", name: "New each run" },
                          { value: "same_thread", name: "Same thread" },
                        ]}
                        onChange={(v) => pickKind(v as TargetKind)}
                      />
                    </Show>
                    <Show when={rotates(d(), target())}>
                      <TextField ctx={ctx} fid="maxContext" label={rotateLabel(false)} value={d().maxContext} onInput={(v) => set({ maxContext: v })} hint={rotateHint(false)} placeholder="Automatic" narrow />
                    </Show>
                    <PickRow id={ctx.idOf("model")} label="Model and place" group>
                      <div data-field="model" class="rt-ctl">
                        <Picker value={choice()} onChange={setChoice} where={{ project: null, thread: null }} side="bottom" clear="Default model" none="Default model" />
                      </div>
                    </PickRow>
                  </Show>
                }
              >
                <PickRow id={ctx.idOf("who")} label="Who" hint="A project’s routine always wakes its Hive." group>
                  <p class="rt-fixed">Hive</p>
                </PickRow>
                <Show when={!d().script}>
                  <PickField ctx={ctx} fid="goes" label="Goes to" value={target().kind} options={PROJECT_TARGETS.map(([value, words]) => ({ value, name: words }))} onChange={(v) => pickKind(v as TargetKind)} />
                  <Show when={target().kind === "task"}>
                    <PickField ctx={ctx} fid="target" label="Task" value={target().item ?? ""} options={itemOptions()} placeholder="Choose a task" onChange={(v) => setTarget({ kind: "task", item: v || undefined })} />
                  </Show>
                  <Show when={target().kind === "thread"}>
                    <PickField ctx={ctx} fid="target" label="Discussion" value={target().thread ?? ""} options={threadOptions()} placeholder="Choose a discussion" onChange={(v) => setTarget({ kind: "thread", thread: v || undefined })} />
                  </Show>
                  <Show when={rotates(d(), target())}>
                    <TextField ctx={ctx} fid="maxContext" label={rotateLabel(true)} value={d().maxContext} onInput={(v) => set({ maxContext: v })} hint={rotateHint(true)} placeholder="Automatic" narrow />
                  </Show>
                  <Show when={target().kind === "new_task" || target().kind === "same_task"}>
                    <PickField ctx={ctx} fid="outcome" label="Outcome" value={target().outcome ?? ""} options={outcomeOptions()} none="No outcome" onChange={(v) => setTarget((t) => ({ kind: t.kind, outcome: v || undefined }))} />
                  </Show>
                </Show>
              </Show>
            </Show>
          </FormSec>
          <FormSec title="Limits">
            <TextField ctx={ctx} fid="perDay" label="Runs a day at most" value={d().perDay} onInput={(v) => set({ perDay: v })} hint="At the limit it waits for tomorrow." type="number" narrow />
          </FormSec>
          <Show when={!r && draftSlots(d()).length}>
            <p class="rt-told">{REVIEW_NEXT}</p>
          </Show>
          <Show when={!phone()}>{footBar()}</Show>
        </div>
      </Page>
    </Show>
  );
}

/**
 * N6, the review step: every program a new routine runs, shown word for word in the script approval card of the Inbox
 * (N4), for whoever wants to read them. "Approve and turn on" is on from the start (only off while it sends), and it is
 * what sends `routine.create`: a routine with programs cannot be made without passing here.
 */
function Review(props: { draft: Draft; args: ReturnType<typeof draftArgs>; project: string | null; back: () => void; done: () => void }): JSX.Element {
  const routine = createMemo<Row>(() => ({
    name: props.args.name,
    scope: (props.project ? { kind: "project", project: props.project } : { kind: "workspace" }) as Row,
    when: props.args.when,
    does: props.args.does,
    settings: props.args.settings,
    ...(props.args.gate ? { gate: props.args.gate } : {}),
  }));
  const programs = createMemo(() => programsOf(routine() as Record<string, unknown>));
  const places = usePlaces(() => props.project);
  const { why, busy, act } = useAct("Not made", (r) => hubText(r));
  const approve = async () => {
    if (busy()) return;
    const a = props.args;
    const ok = await act("routine.create", { scope: routine().scope, name: a.name, when: a.when, does: a.does, settings: a.settings, ...(a.gate ? { gate: a.gate } : {}) });
    if (ok) props.done();
  };
  return (
    <Page title={`Review ${programs().length === 1 ? "the program" : "the programs"}`} sub={props.args.name} layout="reading" class="rt-pane rt-review" back={props.back} backLabel="New routine" deskBack>
      <p class="rt-note">Runs on your machines as soon as the routine is on.</p>
      <ScriptCard routine={routine()} programs={programs()} places={places()} id="rt-review" />
      <div class="rt-foot rt-foot-flow">
        <Show when={why()}>
          <p class="rt-err" role="alert">
            <Ic i="i-fault" class="u-ic" />
            <span>{why()}</span>
          </p>
        </Show>
        <div class="rt-foot-b">
          <Btn kind="pri" wide={phone()} onClick={() => void approve()} aria-disabled={busy() ? "true" : undefined} aria-busy={busy() ? "true" : undefined}>
            Approve and turn on
          </Btn>
          <Show when={!phone()}>
            <Btn onClick={props.back}>Change</Btn>
          </Show>
        </div>
      </div>
    </Page>
  );
}
