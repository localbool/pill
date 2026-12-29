// Routines, from the wire to words (spec 7.11; the chapter's tables 1 to 7, notes/spec/routines.md). Pure, so the
// units test every row with no page (test/routines-words.test.mjs). The screens (Runs.tsx) draw what this returns.
//
// Two rules hold for everything here:
// - A value that is not set is a word, or its row is left out. Nothing returns "undefined", "null", "NaN",
//   "[object …]" or a bare dash: every value goes through `put`, and a row through `fact`, which drops it when empty.
// - No wire name reaches the screen. Where the hub's own message says "the gate", the screen says "the check"
//   (`hubText`, A10 and gap G23).
//
// The wire is `crates/proto/src/rows.rs` (`Routine`, `Run`) and `crates/proto/src/routine_script.rs` (programs, the
// check, the watcher, outcomes). A watcher's health (`RoutineWatchStatus`) is one of `stopped`, `starting`, `running`,
// `backoff`, `crashed` and `waiting { node, reason }`. A node's report that it gave up on a watcher (`failed` with
// `parked`) is never a state the client sees: the record turns it into `crashed` at once. "Watcher failed" reads the
// watcher's own state (`backoff` or `crashed`) and never a run's error stage: no hub sets `error.stage` to `watch`
// (G23), so a run that carries it reads as a plain failure.

import type { Row } from "@pill/sync";
import "../i18n/catalogs/en/jobs";
import { t } from "../i18n/t";
import { dayClock, took as measured } from "../times";
import { commas, dayOf, spoken } from "./scheduleWords";
import { CONTEXT_DEFAULT, clockText, rotateLabel } from "./target";
import { failingRuns, put } from "./model";

// ------------------------------------------------------------------------------------------------- safe values

export { failingRuns, put };

/** Whether a value says something (`put` would draw it). */
export const has = (v: unknown): boolean => put(v) !== "";

/** One row of a section: its label, its value and an optional line of help under the value. */
export interface Fact {
  label: string;
  value: string;
  help?: string;
}

/** A row, or null when its value is not set (the row is left out). */
export function fact(label: string, value: unknown, help?: unknown): Fact | null {
  const v = put(value);
  if (!v) return null;
  const h = put(help);
  return h ? { label, value: v, help: h } : { label, value: v };
}

/** The rows that are set, in order. */
export function facts(...rows: Array<Fact | null | undefined | false>): Fact[] {
  return rows.filter((r): r is Fact => !!r && typeof r === "object" && typeof r.label === "string" && put(r.value) !== "");
}

const row = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strs = (v: unknown): string[] => list(v).map((x) => put(x)).filter(Boolean);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const cap = (s: string): string => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
/**
 * The first letter small, for a sentence that goes on after a colon or a comma. The first word is left as it is when it
 * is a name or a code: a possessive ("Sam's Mac"), one of ours ("Hive", "Pill", "Mac"), or a word with a capital, a dot
 * or a digit after its first letter ("GitHub", "API", "Gate.io", "B12").
 */
const low = (s: string): string => {
  const first = /^\S+/.exec(s)?.[0] ?? "";
  if (!/^[A-Z][a-z]/.test(first)) return s;
  if (/^[A-Z][a-z]*['’]s$/.test(first) || /^(?:Hive|Pill|Mac)\b/.test(first) || /[A-Z0-9.]/.test(first.slice(1).replace(/[.,:;!?]+$/, ""))) return s;
  return s.charAt(0).toLowerCase() + s.slice(1);
};

/** "a", "a and b", "a, b and c". */
export function and(xs: readonly string[]): string {
  const ys = strs(xs);
  if (ys.length < 2) return ys.join("");
  return t("jobs.runs.list.and", { a: commas(ys.slice(0, -1)), b: ys[ys.length - 1]! });
}

/** Clauses of one line, one after another: "10 events in this run, 2 not kept". Those that say nothing are left out. */
const clauses = (...xs: readonly string[]): string => {
  const said = xs.filter(Boolean);
  return said.length ? said.reduce((a, b) => t("jobs.runs.clauses", { a, b })) : "";
};

/** "1 run", "126 runs", "5,000 runs". */
export function count(n: number, one: string, many?: string): string {
  const word = put(one) || "thing";
  return `${put(n, "0")} ${n === 1 ? word : put(many) || `${word}s`}`;
}

const ONE = { run: "jobs.runs.count.run.one", line: "jobs.runs.count.line.one", event: "jobs.runs.count.event.one", argument: "jobs.runs.count.argument.one" } as const;
const MANY = { run: "jobs.runs.count.run.many", line: "jobs.runs.count.line.many", event: "jobs.runs.count.event.many", argument: "jobs.runs.count.argument.many" } as const;
/** `count`, of the things this module counts, in the app's language. */
const counted = (n: number, what: keyof typeof ONE): string => (n === 1 ? t(ONE[what]) : t(MANY[what], { n }));

// ---------------------------------------------------------------------------------------------------- times

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY_MS = 24 * HOUR;

const UNITS = [
  [86_400, "jobs.runs.length.day.one", "jobs.runs.length.day.many"],
  [3_600, "jobs.runs.length.hour.one", "jobs.runs.length.hour.many"],
  [60, "jobs.runs.length.minute.one", "jobs.runs.length.minute.many"],
  [1, "jobs.runs.length.second.one", "jobs.runs.length.second.many"],
] as const;

/**
 * A length a person set, in words (ruling 27: a limit or a schedule is written out, never abbreviated): "5 seconds",
 * "1 minute", "6 hours", "2 days", and a mixed one in its parts, "1 minute and 30 seconds", "1 hour, 30 minutes and
 * 30 seconds". Rounded to the second (anything under one is 1 second). "" when it is not a length.
 */
export function span(ms: unknown): string {
  const n = num(ms);
  if (n === null || n <= 0) return "";
  let s = Math.max(1, Math.round(n / SEC));
  const parts: string[] = [];
  for (const [size, one, many] of UNITS) {
    const k = Math.floor(s / size);
    if (k > 0) parts.push(k === 1 ? t(one) : t(many, { n: k }));
    s -= k * size;
  }
  const last = parts.pop();
  if (last === undefined || !parts.length) return last ?? "";
  return t("jobs.runs.length.and", { a: parts.reduce((a, b) => t("jobs.runs.length.comma", { a, b })), b: last });
}

/**
 * How long something ran, measured (ruling 27): the app's `dur()` ("40 s", "2 min", "1 h"), and "under 1 s" for a time
 * under a second (A3). "" when the wire gives no time (a missing value, or the 0 the wire defaults to).
 */
export function took(ms: unknown): string {
  const n = num(ms);
  return n === null || n <= 0 ? "" : measured(n);
}

/** A clock time with two digits for the hour (ruling 40): "09:00". "" for a minute that is not one of a day. */
export function clock(minutes: unknown): string {
  const n = num(minutes);
  if (n === null || n < 0 || n >= 24 * 60 || !Number.isInteger(n)) return "";
  return clockText(n);
}

/** The local time of a moment, "09:12" today and "7 Dec, 09:12" another day. "" when unknown. */
export function at(ms: unknown, now = Date.now()): string {
  const n = num(ms);
  if (n === null || n <= 0) return "";
  return dayClock(n, now);
}

// ------------------------------------------------------------------------------------------------ names

/** How the screen names what the wire gives by id. Each returns nothing for a row that is gone. */
export interface Names {
  /** A project's name, by its id. */
  project?: (id: string) => string | undefined;
  /** A machine's name, by its node id. */
  machine?: (id: string) => string | undefined;
  /** A place's name, by its id. */
  place?: (id: string) => string | undefined;
  /** A role's name, by its id. */
  role?: (id: string) => string | undefined;
  /** Now, for "since" and "in 40 seconds". */
  now?: number;
}

const named = (f: ((id: string) => string | undefined) | undefined, id: unknown): string => {
  const key = put(id);
  return key && f ? put(f(key)) : "";
};

/** The project a routine belongs to, by name; "" for the workspace's own. "this project" when its name is not known. */
export function projectOf(r: Row, n: Names = {}): string {
  n = n ?? {};
  r = row(r);
  const scope = row(r.scope);
  const id = put(scope.project);
  if (!id && scope.kind !== "project") return "";
  return named(n.project, id) || t("jobs.runs.where.thisProject");
}

// ------------------------------------------------------------------------------------- 1. the trigger

const DAY_KEYS = { mon: "jobs.runs.day.mon", tue: "jobs.runs.day.tue", wed: "jobs.runs.day.wed", thu: "jobs.runs.day.thu", fri: "jobs.runs.day.fri", sat: "jobs.runs.day.sat", sun: "jobs.runs.day.sun" } as const;
export const DAYS: Readonly<Record<string, string>> = spoken(DAY_KEYS, (k) => t(k));
const WEEK = Object.keys(DAYS);

/** The days of a schedule: "Every day", "Every weekday", "Every weekend", "Every Monday and Thursday". */
export function days(ds: unknown): string {
  const picked = WEEK.filter((d) => strs(ds).includes(d));
  if (!picked.length || picked.length === 7) return t("jobs.runs.when.everyDay");
  if (picked.join() === "mon,tue,wed,thu,fri") return t("jobs.runs.when.everyWeekday");
  if (picked.join() === "sat,sun") return t("jobs.runs.when.everyWeekend");
  return t("jobs.runs.when.everyDays", { days: and(picked.map((d) => DAYS[d]!)) });
}

/** "Every 15 minutes", "Every hour", "Every 1 minute and 30 seconds" (only a lone single unit drops its 1); "" when it is not a length. */
export function every(ms: unknown): string {
  const length = span(ms);
  if (!length) return "";
  switch (Math.max(1, Math.round(num(ms)! / SEC))) {
    case 1:
      return t("jobs.runs.when.everySecond");
    case 60:
      return t("jobs.runs.when.everyMinute");
    case 3_600:
      return t("jobs.runs.when.everyHour");
    case 86_400:
      return t("jobs.runs.when.everyDay");
    default:
      return t("jobs.runs.when.everyLength", { length });
  }
}

/** The length of an interval on the wire, in ms; 0 for a schedule that has none. */
export const everyLength = (when: unknown): number => Math.max(0, num(row(when).interval) ?? 0);

/** Events a routine listens to: what happens, and what happened (the ledger). */
export const EVENTS: Readonly<Record<string, readonly [string, string]>> = spoken(
  {
    "item.filed": ["jobs.runs.event.taskFiled", "jobs.runs.past.taskFiled"],
    "item.closed": ["jobs.runs.event.taskClosed", "jobs.runs.past.taskClosed"],
    "thread.created": ["jobs.runs.event.threadStarted", "jobs.runs.past.threadStarted"],
    "page.written": ["jobs.runs.event.docWritten", "jobs.runs.past.docWritten"],
  } as const,
  ([now, past]) => [t(now), t(past)] as const,
);

/** An event as it happens ("a task is filed"); one this list does not know is "something happens". */
export const eventWords = (name: unknown): string => EVENTS[put(name)]?.[0] ?? t("jobs.runs.event.other");
/** An event as it happened ("A task was filed"); one this list does not know is "Something happened". */
export const eventPast = (name: unknown): string => EVENTS[put(name)]?.[1] ?? t("jobs.runs.past.other");

/** The trigger as one sentence: the list, the page's "Runs" and the approval card's "Starts". */
export function trigger(r: Row, n: Names = {}): string {
  n = n ?? {};
  r = row(r);
  const w = row(r.when);
  const proj = projectOf(r, n);
  switch (w.kind) {
    case "at": {
      const a = row(w.at);
      const minutes = [...new Set(list(a.times).filter((t): t is number => clock(t) !== ""))].sort((x, y) => x - y);
      const times = and(minutes.map(clock));
      return times ? t("jobs.runs.when.daysAt", { days: days(a.days), times }) : days(a.days);
    }
    case "every":
      return every(w.interval) || t("jobs.runs.when.everySoOften");
    case "manual":
      return t("jobs.runs.when.onlyYou");
    case "on":
      return proj ? t("jobs.runs.when.eventIn", { event: eventWords(w.event), project: proj }) : t("jobs.runs.when.event", { event: eventWords(w.event) });
    case "watch":
      return t("jobs.runs.when.watching", { machine: where(w.runs_on, r, n) });
    default:
      // A kind this client does not know: no sentence, rather than a guess.
      return "";
  }
}

/** The trigger's kind, as the page's "Kind" row says it. */
export function triggerKind(r: Row): string {
  r = row(r);
  const k = row(r.when).kind;
  if (k === "on") return t("jobs.runs.kind.onEvent");
  if (k === "watch") return t("jobs.runs.kind.watch");
  return t("jobs.runs.kind.schedule");
}

// ------------------------------------------------------------------------- 2. an event and its filter

export const ACTORS: Readonly<Record<string, string>> = spoken({ member: "jobs.runs.actor.member", thread: "jobs.runs.actor.agent", hub: "jobs.runs.actor.pill", outside: "jobs.runs.actor.outside" } as const, (k) => t(k));

/** "Done by": who did what set it off. No filter is "Anyone". */
export const doneBy = (kind: unknown): string => ACTORS[put(kind)] ?? t("jobs.runs.actor.anyone");

/**
 * How it waits for more after the first event (or, for a watcher, the first line): the fact, and the sentence for what
 * comes meanwhile. The wire's default is 5 seconds.
 */
export function waits(when: unknown): { value: string; help: string } {
  const w = row(when);
  const ms = num(w.debounce_ms) ?? 5000;
  const length = span(ms) || span(5000);
  return {
    value: w.kind === "watch" ? t("jobs.runs.waits.afterLine", { length }) : t("jobs.runs.waits.afterEvent", { length }),
    help: w.coalesce === false ? t("jobs.runs.waits.dropped") : t("jobs.runs.waits.joins"),
  };
}

/** The event's filter as the page's rows: "With every label" (the chips), "In the state", "Done by", "From the channel". */
export function filterFacts(when: unknown): { labels: string[]; facts: Fact[] } {
  const f = row(row(when).filter);
  return {
    labels: strs(f.labels),
    facts: facts(fact(t("jobs.runs.filter.state"), f.state), { label: t("jobs.runs.filter.doneBy"), value: doneBy(f.actor_kind) }, fact(t("jobs.runs.filter.channel"), f.channel)),
  };
}

// ---------------------------------------------------- 3. a program: the watcher, the check, the script

// As the hub reads a kind (`of_kind`, hub/src/connections.rs): `any` or nothing is every machine; `mac`, `macos`,
// `darwin` and `osx` are a Mac; anything else is a word of the system, the CPU or a machine's name.
const MAC = "jobs.runs.where.anyMac";
const KINDS: Readonly<Record<string, string>> = spoken({ "": "jobs.runs.where.any", any: "jobs.runs.where.any", mac: MAC, macos: MAC, darwin: MAC, osx: MAC, linux: "jobs.runs.where.anyLinux", windows: "jobs.runs.where.anyWindows" } as const, (k) => t(k));

/** Where a program runs, to follow "on": a machine by name, or which machines may take it. */
export function where(runsOn: unknown, r: Row, n: Names = {}): string {
  n = n ?? {};
  r = row(r);
  const on = row(runsOn);
  switch (on.kind) {
    case "node":
      return named(n.machine, on.node) || t("jobs.runs.where.machineGone");
    case "kind": {
      const k = put(on.node_kind);
      return KINDS[k.toLowerCase()] ?? t("jobs.runs.where.anyKind", { kind: k });
    }
    case "place":
      return t("jobs.runs.where.anyAt", { place: named(n.place, on.place) || t("jobs.runs.where.placeGone") });
    default: {
      const proj = projectOf(r, n);
      return proj ? t("jobs.runs.where.anyFor", { project: proj }) : t("jobs.runs.where.anyForWorkspace");
    }
  }
}

/** The page's "Runs on" value. */
export const runsOn = (on: unknown, r: Row, n: Names = {}): string => cap(where(on, row(r), n ?? {}));

/** "Can read": the names of the secrets (never their values), or "No secrets". */
export function canRead(envKeys: unknown): { names: string[]; value: string } {
  const names = strs(envKeys);
  return names.length ? { names, value: t("jobs.runs.program.namesOnly") } : { names, value: t("jobs.runs.program.noSecrets") };
}

/** "Stops after": a check stops after 30 seconds and a script after 60 when the wire says nothing. */
export function stopsAfter(timeoutMs: unknown, of: "check" | "script"): string {
  const usual = of === "check" ? 30_000 : 60_000;
  return span(num(timeoutMs) ?? usual) || span(usual);
}

/** How the check's ending is read (`gate.mode`): the page's sentence and the form's choice. */
export function goesAhead(mode: unknown): { sentence: string; form: string } {
  return mode === "exit_code"
    ? { sentence: t("jobs.runs.check.exitsLong"), form: t("jobs.runs.check.exits") }
    : { sentence: t("jobs.runs.check.printsLong"), form: t("jobs.runs.check.prints") };
}

/** "Skipped today": "9 runs, no tokens used", or "None". */
export function skippedToday(n: unknown): string {
  const k = num(n);
  if (!k || k <= 0) return t("jobs.runs.program.none");
  return k === 1 ? t("jobs.runs.check.skipped.one") : t("jobs.runs.check.skipped.many", { n: k });
}

const lines = (text: string): number => (text ? text.replace(/\n$/, "").split("\n").length : 0);

/** A program as the page shows it: its kind, its rows and its block's caption ("bash, 84 lines"). */
export interface Program {
  kind: "Script" | "Program";
  /** The rows above the block: "Written in", or "Program", "Arguments" and "Folder". */
  facts: Fact[];
  /** The text the block shows: the script, or the arguments one per line. */
  text: string;
  /** The caption over the block. `card` is the approval card's longer form. */
  caption: string;
  card: string;
}

/** A program (`RoutineScript`): an inline script, or a program with its arguments and no shell. */
export function program(script: unknown): Program {
  const s = row(script);
  if (s.kind === "argv") {
    const args = list(s.args).map((a) => (typeof a === "string" ? a : ""));
    const n = args.length;
    return {
      kind: "Program",
      facts: facts(fact(t("jobs.runs.program.program"), s.program), { label: t("jobs.runs.program.arguments"), value: n ? counted(n, "argument") : t("jobs.runs.program.none") }, { label: t("jobs.runs.program.folder"), value: put(s.cwd, t("jobs.runs.program.ownFolder")) }),
      text: args.join("\n"),
      caption: n === 0 ? t("jobs.runs.program.noShell") : n === 1 ? t("jobs.runs.program.noShellOne") : t("jobs.runs.program.noShellMany", { n }),
      card: n === 0 ? t("jobs.runs.program.cardNoShell") : n === 1 ? t("jobs.runs.program.cardNoShellOne") : t("jobs.runs.program.cardNoShellMany", { n }),
    };
  }
  const text = typeof s.content === "string" ? s.content : "";
  const lang = put(s.interpreter).split(/[\\/]/).pop() || "";
  const ln = lines(text);
  const size = ln ? counted(ln, "line") : t("jobs.runs.program.empty");
  return {
    kind: "Script",
    facts: facts(fact(t("jobs.runs.program.writtenIn"), lang)),
    text,
    caption: lang ? clauses(lang, size) : cap(size),
    card: lang ? t("jobs.runs.program.cardIn", { language: lang, size }) : t("jobs.runs.program.card", { size }),
  };
}

// ------------------------------------------------------------------- 4. what it does, and where

export const GOES_TO: Readonly<Record<string, string>> = spoken(
  {
    new_thread: "jobs.runs.goes.newThreadEach",
    same_thread: "jobs.runs.goes.sameThreadEach",
    thread: "jobs.runs.goes.oneThread",
    new_task: "jobs.runs.goes.newTaskEach",
    same_task: "jobs.runs.goes.sameTaskEach",
    task: "jobs.runs.goes.oneTask",
  } as const,
  (k) => t(k),
);

/** "Goes to": where each run of a wake goes (`to`, or the thread it names the older way). */
export function goesTo(does: unknown): string {
  const d = row(does);
  if (d.kind !== "turn") return "";
  const to = put(row(d.to).kind) || "new_thread";
  if (to === "new_thread" && put(d.thread)) return GOES_TO.thread!;
  return GOES_TO[to] ?? GOES_TO.new_thread!;
}

/**
 * Who a wake wakes, to follow "Wakes": the role it names, else a project's Hive, else the assistant. A role it names that
 * is gone is said so ("a role that is no longer here"), never taken for someone else. The page's "Who" row is `cap()` of it.
 */
export function who(r: Row, n: Names = {}): string {
  n = n ?? {};
  r = row(r);
  const d = row(r.does);
  if (put(d.role)) return named(n.role, d.role) || t("jobs.runs.who.roleGone");
  return projectOf(r, n) ? "Hive" : t("jobs.runs.who.assistant");
}

const sameMachine = (a: unknown, b: unknown): boolean => {
  const x = row(a);
  const y = row(b);
  const kind = (v: Row) => put(v.kind) || "project_default";
  return kind(x) === kind(y) && put(x.node) === put(y.node) && put(x.node_kind) === put(y.node_kind) && put(x.place) === put(y.place);
};

/** What a routine does, one part each, a program always before an agent. */
export function doesParts(r: Row, n: Names = {}): string[] {
  n = n ?? {};
  r = row(r);
  const out: string[] = [];
  const g = r.gate ? row(r.gate) : null;
  const d = row(r.does);
  const proj = projectOf(r, n);
  if (g && d.kind === "script" && sameMachine(g.runs_on, d.runs_on)) out.push(t("jobs.runs.does.checkThenScript", { machine: where(d.runs_on, r, n) }));
  else {
    if (g) out.push(t("jobs.runs.does.check", { machine: where(g.runs_on, r, n) }));
    if (d.kind === "script") out.push(t("jobs.runs.does.script", { machine: where(d.runs_on, r, n) }));
  }
  if (d.kind === "turn") out.push(proj ? t("jobs.runs.does.wakesIn", { who: who(r, n), project: proj }) : t("jobs.runs.does.wakes", { who: who(r, n) }));
  if (d.kind === "file") out.push(t("jobs.runs.does.files"));
  if (d.kind === "check") out.push(put(d.name) ? t("jobs.runs.does.reportsNamed", { name: put(d.name) }) : t("jobs.runs.does.reports"));
  return out;
}

/** What a routine does, as the list's one sentence: "Runs a check on Build box, then wakes Hive in Atlas". */
export function does(r: Row, n: Names = {}): string {
  n = n ?? {};
  r = row(r);
  const parts = doesParts(r, n);
  return parts.length ? parts.reduce((first, next) => t("jobs.runs.does.then", { first, next: low(next) })) : "";
}

/** "If it fails": whom a failed script wakes and with what words, or "Wakes nobody". */
export function ifItFails(does: unknown): { value: string; says: string } {
  const e = row(row(does).on_error);
  const says = put(e.prompt);
  if (!row(does).on_error || !says) return { value: t("jobs.runs.fails.nobody"), says: "" };
  return { value: put(e.thread) ? t("jobs.runs.fails.itsThread") : t("jobs.runs.fails.newThread"), says };
}

/**
 * "Place": where the woken agent works, never a program's machine. `settings.target` when it is set; else the place the
 * routine is pinned to (`settings.place`, as the "Model and place" picker writes it); else the usual place.
 */
export function placeWords(r: Row, n: Names = {}): string {
  n = n ?? {};
  r = row(r);
  const s = row(r.settings);
  const target = put(s.target);
  const proj = projectOf(r, n);
  const usual = proj ? t("jobs.runs.where.usualFor", { project: proj }) : t("jobs.runs.where.usual");
  if (target.startsWith("node:")) return named(n.machine, target.slice(5)) || cap(t("jobs.runs.where.machineGone"));
  if (target.startsWith("sandbox:")) return t("jobs.runs.where.sandbox");
  if (target.startsWith("vm:")) return t("jobs.runs.where.vmOn", { machine: named(n.machine, target.slice(3)) || t("jobs.runs.where.machineGone") });
  if (put(s.place)) return named(n.place, s.place) || cap(t("jobs.runs.where.placeGone"));
  return usual;
}

/** The Script section's empty line, or null when it has a script. */
export function noScript(r: Row): string | null {
  r = row(r);
  const k = row(r.does).kind;
  if (k === "script") return null;
  return k === "turn" ? t("jobs.runs.script.noneWakes") : t("jobs.runs.script.none");
}

/** The Wakes section's empty lines, or null when it wakes an agent on every run. */
export function noWake(r: Row): string[] | null {
  r = row(r);
  const d = row(r.does);
  if (d.kind === "turn") return null;
  if (d.kind === "script" && ifItFails(d).says) return [t("jobs.runs.wake.unless"), t("jobs.runs.wake.then")];
  return d.kind === "script" ? [t("jobs.runs.wake.onlyScript")] : [t("jobs.runs.wake.nobody")];
}

/** The Check first section's empty line, or null when it has a check. */
export const noCheck = (r: Row): string | null => (row(r).gate ? null : t("jobs.runs.check.none"));

/** The Limits section's rows: "Runs a day", "Runs in all" (left out with no cap), "Runs so far", "Ends". */
export function limits(r: Row, now = Date.now()): Fact[] {
  r = row(r);
  const s = row(r.settings);
  const l = row(s.limits);
  const perDay = num(l.per_day);
  const cap_ = num(l.cap);
  const runs = num(r.runs) ?? 0;
  return facts(
    { label: t("jobs.runs.limit.aDay"), value: perDay !== null ? t("jobs.runs.limit.upTo", { n: perDay }) : t("jobs.runs.limit.none") },
    cap_ !== null ? { label: t("jobs.runs.limit.inAll"), value: t("jobs.runs.limit.upTo", { n: cap_ }) } : null,
    { label: t("jobs.runs.limit.soFar"), value: runs > 0 ? put(runs) : t("jobs.runs.limit.noneYet") },
    fact(t("jobs.runs.limit.ends"), ends(s.ends, now)),
  );
}

/** "Ends": "Never" (as the shipped page says it), after N runs, or on a date. "" only when the wire gives nothing to read. */
export function ends(e: unknown, now = Date.now()): string {
  const x = row(e);
  if (x.kind === "never") return t("jobs.runs.ends.never");
  if (x.kind === "after") {
    const k = num(x.runs);
    if (!k || k <= 0) return "";
    return k === 1 ? t("jobs.runs.ends.after.one") : t("jobs.runs.ends.after.many", { n: k });
  }
  if (x.kind === "on") {
    const d = num(x.date);
    if (!d || d <= 0) return "";
    const day = new Date(d);
    return t("jobs.runs.ends.on", { date: dayOf(day, day.getFullYear() !== new Date(now).getFullYear()) });
  }
  return "";
}

/** "Quiet hours": "22:00 to 07:00." and what happens to a run inside them. "" with none. */
export function quietHours(q: unknown): { value: string; help: string } | null {
  const x = row(q);
  const from = clock(x.from);
  const to = clock(x.to);
  if (!from || !to) return null;
  return { value: t("jobs.runs.quiet.span", { from, to }), help: t("jobs.runs.quiet.help") };
}

/** "Looks back": how far back it reads again. "" with none. */
export const looksBack = (ms: unknown): string => span(ms);

/** The routine's own state beside its name: "Off", "Testing", or nothing when it is on. */
export function stateWord(r: Row): string {
  r = row(r);
  if (r.state === "off") return t("jobs.runs.state.off");
  if (r.state === "test") return t("jobs.runs.state.testing");
  return "";
}

// ------------------------------------------------------------------------------- 5. the watcher

export type HealthIcon = "stop" | "power" | "pulse" | "pause" | "loop" | "fault";

/** A watcher's health: a 16px icon, one word, a detail; retrying and crashed add a sentence and the last error. */
export interface Health {
  state: "stopped" | "starting" | "running" | "waiting" | "backoff" | "crashed";
  icon: HealthIcon;
  word: string;
  detail: string;
  /** The sentence on the page, for retrying and crashed. */
  long?: string;
  /** The watcher's own last error, shown word for word in a block. */
  error?: string;
  /** Crashed: the icon takes the fault colour, and the page offers "Turn off and on". */
  fault?: boolean;
  /** Retrying or crashed: the watcher failed. This, and never a run's stage, is what "Watcher failed" reads. */
  failed?: string;
}

/** The watcher's health (`Routine.watch.status`), or null for a routine with no watcher or a state the wire does not have. */
export function health(r: Row, n: Names = {}): Health | null {
  n = n ?? {};
  r = row(r);
  const w = r.watch ? row(r.watch) : null;
  if (!w && row(r.when).kind !== "watch") return null;
  const s = row(w?.status);
  const state = put(s.state) || "stopped";
  const now = n.now ?? Date.now();
  const machine = named(n.machine, s.node);
  switch (state) {
    case "stopped":
      return { state, icon: "stop", word: t("jobs.runs.state.stopped"), detail: r.state === "off" ? t("jobs.runs.health.routineOff") : "" };
    case "starting":
      return { state, icon: "power", word: t("jobs.runs.health.starting"), detail: machine ? t("jobs.runs.health.on", { machine }) : "" };
    case "running": {
      const since = at(s.started_at, now);
      return { state, icon: "pulse", word: t("jobs.runs.health.running"), detail: since ? t("jobs.runs.health.since", { time: since }) : machine ? t("jobs.runs.health.on", { machine }) : "" };
    }
    case "waiting":
      return { state, icon: "pause", word: t("jobs.runs.state.waiting"), detail: hubText(s.reason) };
    case "backoff": {
      const k = num(s.attempt);
      const due = num(s.next_retry_at);
      const left = due !== null ? due - now : null;
      const when = left === null ? "" : left <= SEC ? t("jobs.runs.moment.now") : t("jobs.runs.moment.in", { length: span(Math.round(left / SEC) * SEC) });
      const tryN = k && k > 0 ? t("jobs.runs.health.try", { n: k }) : "";
      return {
        state,
        icon: "loop",
        word: t("jobs.runs.health.retrying"),
        detail: clauses(when, tryN),
        long: t("jobs.runs.health.retryingLong"),
        ...(put(s.last_error) ? { error: put(s.last_error) } : {}),
        failed: t("jobs.runs.health.failed"),
      };
    }
    case "crashed": {
      const k = num(s.consecutive_failures) ?? num(w?.consecutive_failures) ?? 0;
      return {
        state,
        icon: "fault",
        word: t("jobs.runs.state.crashed"),
        detail: t("jobs.runs.health.fix"),
        long: k >= 2 ? t("jobs.runs.health.crashedMany", { n: k }) : t("jobs.runs.health.crashedOnce"),
        ...(put(s.last_error) ? { error: put(s.last_error) } : {}),
        fault: true,
        failed: t("jobs.runs.health.failed"),
      };
    }
    default:
      return null;
  }
}

// -------------------------------------------------------------------------------- 6. a run's outcome

/** `now`, with the first letter large when `was` had it so. */
const like = (was: string, now: string): string => (/^[A-Z]/.test(was) ? cap(now) : now);

/**
 * The hub's own words with "gate" read as "check" (A10, G23), and only those. Each is one of the record's templates on
 * main (`record/src/reduce/routine.rs`, `proto/src/routine_script.rs`, `hub/src/routines.rs`), matched at the head of
 * the message. What follows a template is not the hub's (the program's own stderr or stdout after "the gate exited
 * with code 2: "; why a machine may not run it) and is kept word for word, "gate" and all.
 */
function hubSwap(t: string): string {
  let m: RegExpExecArray | null;
  // Prefixes the hub and the record put before more of their own words: what follows is itself one of these templates.
  // "its gate failed: " (`routine.rs`, the record's prefix to a check's error; `hub/src/routines.rs`, a run that ran
  // late); "cancelled: " (the hub's reason a run was cut short).
  if ((m = /^its gate failed: /i.exec(t))) return like(m[0], "its check failed: ") + hubSwap(t.slice(m[0].length));
  if ((m = /^cancelled: /i.exec(t))) return m[0] + hubSwap(t.slice(m[0].length));
  // A message that starts "its gate" or "the gate" is the hub's: how the check ended (`evaluate_gate_result`: timed
  // out, ended by a signal, exited with code N) and every line `fail()` builds from `what(stage)` (never ran, waited too
  // long to start, cannot run on that node, may not run there, may no longer run there, was not run, had nowhere to
  // run). Only the head words are the hub's to change: what follows (after ": ", the program's own text) stays.
  if ((m = /^(its|the) gate\b/i.exec(t))) return like(m[0], `${m[1]!.toLowerCase()} check`) + t.slice(m[0].length);
  if ((m = /^the hub restarted while its gate was running\b/i.exec(t))) return like(m[0], "the hub restarted while its check was running") + t.slice(m[0].length);
  if ((m = /^cut after (\d+) minutes waiting on its gate$/i.exec(t))) return like(m[0], `cut after ${m[1]} minutes waiting on its check`);
  if (/^the run was cut: it waited too long on its gate$/i.test(t)) return like(t, "the run was cut: it waited too long on its check");
  // `abandon`: why (the hub's own: turned off, its project paused or archived), then where it was.
  if ((m = /^(.+) while its gate ran: nothing more was done$/.exec(t))) return `${m[1]} while its check ran: nothing more was done`;
  if (/^skipped: its gate found nothing to do$/i.test(t)) return like(t, "skipped: its check found nothing to do");
  if ((m = /^a test run: it would have run its gate first(?=,|$)/i.exec(t))) return like(m[0], "a test run: it would have run its check first") + t.slice(m[0].length);
  if (/^it has no gate to run$/i.test(t)) return like(t, "it has no check to run");
  if (/^a routine set off by events runs at most once in its debounce$/i.test(t)) return like(t, "a routine set off by events runs at most once in the time it waits");
  return t;
}

/**
 * A message the hub wrote, for a person: its own templates say "check" where they say "gate" (`hubSwap`), and the first
 * letter is large. Never given what a program or a check printed by itself (a skip's reason, a payload, the check's output).
 */
export function hubText(msg: unknown): string {
  const t = put(msg);
  return t ? cap(hubSwap(t)) : "";
}

/** The first line of a message the hub wrote, for a person. */
export const firstLine = (msg: unknown): string => hubText(put(msg).split("\n").find((l) => l.trim()) ?? "");

/** The stage a run failed at, as the ledger says it, and what to do next. */
export const STAGES: Readonly<Record<string, { line: string; next: string }>> = spoken(
  {
    gate: ["jobs.runs.stage.check", "jobs.runs.stage.checkNext"],
    script: ["jobs.runs.stage.script", "jobs.runs.stage.scriptNext"],
    dispatch: ["jobs.runs.stage.start", "jobs.runs.stage.startNext"],
  } as const,
  ([line, next]) => ({ line: t(line), next: t(next) }),
);

const TASK_TARGETS = new Set(["new_task", "same_task", "task"]);

export type OutcomeIcon = "running" | "done" | "skipped" | "missed" | "failed" | "tested";

/** One run in words. */
export interface Outcome {
  /** One word for the list and a row's end: "Went ahead", "Skipped", "Failed" and the like. */
  short: string;
  /** The ledger's line. */
  line: string;
  /** What it came to, small and quiet under the line; "" when there is nothing to add. */
  detail: string;
  /** What to do next (failed and missed runs only). */
  next?: string;
  fault?: boolean;
  icon: OutcomeIcon;
}

/** A run's outcome (`Run.outcome`, `Run.result`, `Run.ended`); `r` is its routine (for its running stage and whom it wakes). */
export function outcome(run: Row, r: Row, n: Names = {}): Outcome {
  n = n ?? {};
  run = row(run);
  r = row(r);
  if (!num(run.ended)) {
    const going = row(r.running);
    const stage = !put(going.run) || put(going.run) === put(run.id) ? going.stage : null;
    const line = stage === "gate" ? t("jobs.runs.outcome.runningCheck") : stage === "script" ? t("jobs.runs.outcome.runningScript") : t("jobs.runs.outcome.running");
    return { short: t("jobs.runs.outcome.running"), line, detail: "", icon: "running" };
  }
  const o = run.outcome ? row(run.outcome) : null;
  const summary = put(run.summary);
  // A test run's summary is the hub's note of what it would have run, with the program's hash: table 6 gives it no detail.
  if (run.result === "test") return { short: t("jobs.runs.outcome.tested"), line: t("jobs.runs.outcome.testedLine"), detail: "", icon: "tested" };
  if (run.result === "missed") {
    // The reason is in `error` (a missed slot), in `summary` (a limit reached: `log_run`; turned off while it ran:
    // `abandon`) or in the outcome's message.
    const why = firstLine(run.error) || firstLine(run.summary) || firstLine(o?.message);
    // A routine that is off now (it reached a limit, or was turned off) has no next time to promise.
    const next = r.state === "off" ? {} : { next: t("jobs.runs.outcome.missedNext") };
    return { short: t("jobs.runs.outcome.missed"), line: why ? t("jobs.runs.outcome.missedWhy", { why: low(why) }) : t("jobs.runs.outcome.missed"), detail: "", ...next, icon: "missed" };
  }
  if (o?.kind === "skipped" || (!o && run.result === "skipped")) {
    // The reason is the check's own words (its JSON `reason` or the first line it printed): shown as it wrote them.
    const why = put(o?.reason);
    return { short: t("jobs.runs.outcome.skipped"), line: why ? t("jobs.runs.outcome.skippedWhy", { why }) : t("jobs.runs.outcome.skippedNo"), detail: t("jobs.runs.outcome.noTokens"), icon: "skipped" };
  }
  if (o?.kind === "triggered") {
    const d = row(r.does);
    // A wake whose runs go to a task: the hub's summary says what it did with the task ("Filed …", "Reopened …", "…
    // is still open, so it was left as it is", "… has run as often as it may: …", "Added to …, which was already open").
    if (d.kind === "turn" && TASK_TARGETS.has(put(row(d.to).kind))) return { short: t("jobs.runs.outcome.ahead"), line: summary || t("jobs.runs.outcome.ahead"), detail: "", icon: "done" };
    const line = d.kind === "turn" ? t("jobs.runs.outcome.woke", { who: who(r, n) }) : t("jobs.runs.outcome.ahead");
    return { short: t("jobs.runs.outcome.ahead"), line, detail: summary, icon: "done" };
  }
  if (o?.kind === "script_ok") return { short: t("jobs.runs.outcome.finished"), line: t("jobs.runs.outcome.scriptFinished"), detail: put(o.summary) || summary, icon: "done" };
  // Failed for its machine's sake (updating, away, restarted, not answering), never its own: no fault, and nothing to fix.
  // Its error is said under it; there is no next step to add.
  if (run.infra === true && (o?.kind === "error" || run.result === "failed")) {
    return { short: t("jobs.runs.outcome.interrupted"), line: t("jobs.runs.outcome.interrupted"), detail: firstLine(o?.message) || firstLine(run.error), fault: false, icon: "missed" };
  }
  if (o?.kind === "error") {
    const stage = STAGES[put(o.stage)];
    const detail = firstLine(o.message) || firstLine(run.error);
    // `watch` is defined on the wire and never sent (G23): such a run reads as a plain failure, never "Watcher failed".
    return { short: t("jobs.runs.outcome.failed"), line: stage?.line ?? t("jobs.runs.outcome.failed"), detail, ...(stage ? { next: stage.next } : {}), fault: true, icon: "failed" };
  }
  if (run.result === "failed") return { short: t("jobs.runs.outcome.failed"), line: t("jobs.runs.outcome.failed"), detail: firstLine(run.error), fault: true, icon: "failed" };
  return { short: t("jobs.runs.outcome.finished"), line: summary || t("jobs.runs.outcome.finished"), detail: "", icon: "done" };
}

/** The list's last run: the word, how long ago it started, and whether it failed. `runs` are the routine's, newest first. */
export function lastRun(r: Row, runs: readonly Row[], n: Names = {}): { word: string; started: number | null; fault: boolean } {
  n = n ?? {};
  r = row(r);
  if (r.running) return { word: t("jobs.runs.outcome.running"), started: num(row(r.running).started), fault: false };
  const run = list(runs).map(row).find((x) => num(x.ended));
  if (!run) return { word: t("jobs.runs.outcome.notYet"), started: null, fault: false };
  const o = outcome(run, r, n);
  return { word: o.short, started: num(run.started), fault: !!o.fault };
}

// --------------------------------------------------------------------- 7. what set a run off

/** "Set off by": who or what started the run, and how many events or lines were folded into it. */
export function setOffBy(run: Row, r: Row): string {
  run = row(run);
  r = row(r);
  if (run.asked) return t("jobs.runs.setOff.you");
  const by = run.trigger ? row(run.trigger) : null;
  const event = put(by?.event);
  const k = row(r.when).kind;
  if (!event) return k === "at" || k === "every" ? t("jobs.runs.setOff.schedule") : "";
  const watch = event === "watch";
  const folded = 1 + (num(by?.coalesced) ?? 0);
  const who = watch ? t("jobs.runs.setOff.watcher") : eventPast(event);
  if (folded <= 1) return who;
  return watch ? t("jobs.runs.setOff.lines", { who, n: folded }) : t("jobs.runs.setOff.events", { who, n: folded });
}

/**
 * What set a run off, for its line in the ledger, only where it is not what the routine's own trigger says of every run:
 * "Run now", or how many events or lines were folded into it. "" for a run its schedule or one event set off.
 */
export function setOffShort(run: Row, r: Row): string {
  run = row(run);
  if (run.asked) return t("jobs.runs.setOff.runNow");
  const by = run.trigger ? row(run.trigger) : null;
  const folded = 1 + (num(by?.coalesced) ?? 0);
  if (!by || folded < 2) return "";
  return counted(folded, put(by.event) === "watch" || row(row(r).when).kind === "watch" ? "line" : "event");
}

/**
 * What the run was given: "Watcher printed" or "Event carried", its block and its caption. The block is the payloads
 * word for word, as they came (nothing trimmed, no line dropped, whatever it says). Null when it carried nothing.
 */
export function carried(run: Row): { label: string; text: string; caption: string } | null {
  run = row(run);
  const by = run.trigger ? row(run.trigger) : null;
  const payloads = list(by?.payloads).filter((x): x is string => typeof x === "string");
  if (!by || !payloads.join("\n").trim()) return null;
  const watch = put(by.event) === "watch";
  const all = 1 + (num(by.coalesced) ?? 0);
  const dropped = num(by.dropped) ?? 0;
  const held = watch ? (all === 1 ? t("jobs.runs.given.line") : t("jobs.runs.given.lines", { n: all })) : all === 1 ? t("jobs.runs.given.event") : t("jobs.runs.given.events", { n: all });
  const caption = clauses(held, dropped > 0 ? t("jobs.runs.given.notKept", { n: dropped }) : "", by.truncated ? t("jobs.runs.given.cut") : "");
  return { label: watch ? t("jobs.runs.given.watcher") : t("jobs.runs.given.event.label"), text: payloads.join("\n"), caption };
}

/**
 * "Check output": what the check printed; "Nothing" with a check that printed nothing in a run that went ahead; else
 * null. A skipped run keeps no output on the wire (`skipped` drops it), so its row is left out: "Nothing" would claim
 * what the wire does not know.
 */
export function checkOutput(run: Row, r: Row): { text: string } | { value: string } | null {
  run = row(run);
  r = row(r);
  const text = typeof run.gate_output === "string" ? run.gate_output.replace(/\n$/, "") : "";
  if (text.trim()) return { text };
  const o = row(run.outcome);
  if (o.kind === "skipped" || run.result === "skipped") return null;
  if (r.gate && num(run.ended) && o.kind && o.kind !== "error" && run.result !== "failed") return { value: t("jobs.runs.detail.nothing") };
  return null;
}

/** How long it took: "Check took", "Script took" or "Took", by what the wire measured. Null when nothing was measured. */
export function tookFact(run: Row): Fact | null {
  run = row(run);
  const o = row(run.outcome);
  if (o.kind === "skipped") return fact(t("jobs.runs.detail.checkTook"), took(o.gate_ms));
  if (o.kind === "script_ok") return fact(t("jobs.runs.detail.scriptTook"), took(o.duration_ms));
  const a = num(run.started);
  const b = num(run.ended);
  return a !== null && b !== null && b > a ? fact(t("jobs.runs.detail.took"), took(b - a)) : null;
}

/** The rows of a run's detail, in order: Started, its time taken, Tokens (skipped runs only), Set off by. */
export function runFacts(run: Row, r: Row, now = Date.now()): Fact[] {
  run = row(run);
  r = row(r);
  const skipped = row(run.outcome).kind === "skipped" || run.result === "skipped";
  return facts(fact(t("jobs.runs.detail.started"), at(run.started, now)), tookFact(run), skipped ? { label: t("jobs.runs.detail.tokens"), value: t("jobs.runs.detail.noneUsed") } : null, fact(t("jobs.runs.detail.setOffBy"), setOffBy(run, r)));
}

/** The error a failed run carries, for its "Error" block: the whole message, the hub's words for a person. */
export function runError(run: Row): string {
  run = row(run);
  const o = row(run.outcome);
  return hubText(o.kind === "error" ? put(o.message) || put(run.error) : run.result === "failed" || run.result === "missed" ? run.error : "");
}

/** The ledger's foot: "10 of 126 runs", or "Not run yet". */
export function ledgerCount(shown: number, total: number): string {
  const all = num(total) ?? 0;
  if (all <= 0) return t("jobs.runs.outcome.notYet");
  const some = Math.min(Math.max(0, num(shown) ?? 0), all);
  return all === 1 ? t("jobs.runs.ledger.of.one", { shown: some }) : t("jobs.runs.ledger.of.many", { shown: some, n: all });
}

// ------------------------------------------------------------------------- 8. the screens, as data
// Routines 3 to 5: the list's row, the page's sections and a run's detail, as plain data the screen draws (Runs.tsx).
// Every value goes through `put` or `fact`, so no section can hold "undefined", "null", "NaN", "[object …]" or a bare
// dash; `pageText` flattens what a page would say, for the test that fails on any of them (the owner's point F).

/** More names the page reads: a connection's (what a routine reads), the thread, task or outcome its runs go to. */
export interface PageNames extends Names {
  connection?: (id: string) => string | undefined;
  /** "Goes to" as the screen names it, with the titles of what it names (`targetWords`). */
  goesTo?: (r: Row) => string | undefined;
  /** The model a wake runs on, by its id. */
  model?: (id: string) => string | undefined;
  /** Whether the thread "Goes to" names is still there: a thread that is gone is said, never linked. */
  hasThread?: (id: string) => boolean;
  /** "Later" when the outcome "Goes to" names is put off for later (work filed there waits); "" otherwise. */
  goesToTag?: (r: Row) => string;
}

/** The one word at the end of a phone's row (and of a narrow pane's): the one that most needs saying. */
export function endWord(r: Row, runs: readonly Row[], n: Names = {}): { word: string; fault: boolean } {
  r = row(r);
  const state = stateWord(r);
  if (state) return { word: state, fault: false };
  const h = health(r, n ?? {});
  if (h?.fault) return { word: h.word, fault: true };
  const last = lastRun(r, runs, n ?? {});
  if (last.fault) return { word: last.word, fault: true };
  return h ? { word: h.word, fault: false } : { word: last.word, fault: false };
}

/** A row of the list: name, trigger, what it does, health and last run, in that order. */
export interface ListRow {
  name: string;
  /** "Off" or "Testing" beside the name; "" when it is on. */
  state: string;
  trigger: string;
  does: string;
  health: Health | null;
  last: { word: string; started: number | null; fault: boolean };
  end: { word: string; fault: boolean };
}

export function listRow(r: Row, runs: readonly Row[], n: Names = {}): ListRow {
  n = n ?? {};
  r = row(r);
  const h = health(r, n);
  const last = lastRun(r, runs, n);
  // One fault mark a row: the crashed watcher's icon, else the failed last run's word.
  return { name: put(r.name, t("jobs.runs.page.untitled")), state: stateWord(r), trigger: trigger(r, n), does: does(r, n), health: h, last: { ...last, fault: last.fault && !h?.fault }, end: endWord(r, runs, n) };
}

/** A value of a page's row. */
export type PageValue =
  | { kind: "text"; text: string; icon?: "laptop" | "cloud"; fault?: boolean; open?: { thread: string }; tag?: string }
  | { kind: "keys"; names: string[]; text: string }
  | { kind: "chips"; items: string[] }
  | { kind: "code"; text: string; caption: string; copy: string; name: string }
  | { kind: "quote"; lead: string; text: string }
  | { kind: "health"; health: Health; crashed: boolean };

/** One row of a section: its name, its value and a line of help under it. `long`: a block (a program, a quote). */
export interface PageRow {
  label: string;
  value: PageValue;
  help?: string;
  long?: boolean;
  /** Which row it is, for a screen that says it elsewhere (the band says the next run): its label is in the app's language. */
  is?: "next";
}

export type SectionKey = "trigger" | "check" | "script" | "wakes" | "limits";

/** A section of the page, with its rows, or with the sentences it says when it has none. */
export interface PageSection {
  key: SectionKey;
  title: string;
  rows: PageRow[];
  none: string[];
}

const PROGRAM = {
  watcher: ["jobs.runs.program.nameWatcher", "jobs.runs.program.copyWatcher"],
  check: ["jobs.runs.program.nameCheck", "jobs.runs.program.copyCheck"],
  script: ["jobs.runs.program.nameScript", "jobs.runs.program.copyScript"],
} as const;

const text = (label: string, v: unknown, help?: unknown, extra: Partial<Extract<PageValue, { kind: "text" }>> = {}): PageRow | null => {
  const t = put(v);
  if (!t) return null;
  const h = put(help);
  return h ? { label, value: { kind: "text", text: t, ...extra }, help: h } : { label, value: { kind: "text", text: t, ...extra } };
};
const rows = (...xs: Array<PageRow | null | undefined | false>): PageRow[] => xs.filter((x): x is PageRow => !!x);

/** A program's own row: "Written in" over "bash, 84 lines", or "Program" over its path and arguments. Never "Script". */
export function programRow(slot: "watcher" | "check" | "script", script: unknown): PageRow | null {
  const sc = row(script);
  if (sc.kind !== "inline" && sc.kind !== "argv") return null;
  const p = program(sc);
  const body = sc.kind === "argv" ? [put(sc.program), ...list(sc.args).map((a) => (typeof a === "string" ? a : ""))].join("\n") : p.text;
  const [name, copy] = PROGRAM[slot] ?? PROGRAM.script;
  return { label: sc.kind === "argv" ? t("jobs.runs.program.program") : t("jobs.runs.program.writtenIn"), value: { kind: "code", text: body, caption: p.caption, copy: t(copy), name: t(name) }, long: true };
}

/** "Folder", for a program with no shell. */
const folderRow = (script: unknown): PageRow | null => (row(script).kind === "argv" ? text(t("jobs.runs.program.folder"), put(row(script).cwd, t("jobs.runs.program.itsFolder"))) : null);

/** "Can read": the names as code and the words, or "No secrets". */
const readsRow = (keys: unknown): PageRow => {
  const c = canRead(keys);
  return { label: t("jobs.runs.program.canRead"), value: c.names.length ? { kind: "keys", names: c.names, text: c.value } : { kind: "text", text: c.value } };
};

/** When it runs next, by the hub's `next_at`, else (every so often) its last start and its interval. "" when it is off. */
export function nextAt(r: Row, now = Date.now()): string {
  r = row(r);
  if (r.state !== "on") return "";
  const w = row(r.when);
  const due = num(r.next_at) ?? (w.kind === "every" && num(r.last_started) && num(w.interval) ? num(r.last_started)! + num(w.interval)! : null);
  if (due === null || due <= 0) return "";
  return due <= now ? t("jobs.runs.next.now") : at(due, now);
}

/** The page's five sections, in order (Trigger, Check first, Script, Wakes, Limits). Every shipped fact kept. */
export function pageSections(r: Row, n: PageNames = {}): PageSection[] {
  n = n ?? {};
  r = row(r);
  const now = n.now ?? Date.now();
  const w = row(r.when);
  const settings = row(r.settings);
  const d = row(r.does);
  const proj = projectOf(r, n);
  const reads = r.reads ? row(r.reads) : null;
  const readsName = reads ? named(n.connection, reads.connection) || put(reads.what) : "";
  // Shipped facts placed by this document (spec 7.11): "Reads" and "Looks back" after "Kind".
  const head = rows(text(t("jobs.runs.page.kind"), triggerKind(r)), text(t("jobs.runs.page.reads"), readsName), text(t("jobs.runs.page.looksBack"), looksBack(settings.look_back) ? cap(looksBack(settings.look_back)) : ""));
  const q = quietHours(settings.quiet);
  const quiet = q ? text(t("jobs.runs.page.quiet"), q.value, q.help) : null;
  let trig: PageRow[];
  if (w.kind === "on") {
    const f = filterFacts(w);
    const wt = waits(w);
    trig = rows(
      ...head,
      text(t("jobs.runs.page.when"), proj ? t("jobs.runs.when.eventRowIn", { event: cap(eventWords(w.event)), project: proj }) : cap(eventWords(w.event))),
      f.labels.length ? { label: t("jobs.runs.filter.labels"), value: { kind: "chips", items: f.labels } } : null,
      ...f.facts.map((x) => text(x.label, x.label === t("jobs.runs.filter.state") ? cap(x.value) : x.value)),
      text(t("jobs.runs.page.waits"), wt.value, wt.help),
      quiet,
    );
  } else if (w.kind === "watch") {
    const h = health(r, n);
    const wt = waits(w);
    const crashed = h?.state === "crashed";
    trig = rows(
      ...head,
      h ? { label: t("jobs.runs.page.watcher"), value: { kind: "health", health: h, crashed }, ...(h.long ? { help: h.long } : {}) } : null,
      h?.error ? { label: t("jobs.runs.page.lastError"), value: { kind: "code", text: h.error, caption: counted(h.error.split("\n").length, "line"), copy: t("jobs.runs.detail.copyError"), name: t("jobs.runs.page.lastError") }, long: true } : null,
      // G28: no field says what a watcher watches; until one does, the trigger's sentence.
      text(t("jobs.runs.page.watches"), trigger(r, n)),
      text(t("jobs.runs.program.runsOn"), runsOn(w.runs_on, r, n), undefined, { icon: "laptop" }),
      readsRow(w.env_keys),
      text(t("jobs.runs.page.waits"), wt.value, wt.help),
      quiet,
      folderRow(w.script),
      programRow("watcher", w.script),
    );
  } else {
    const next = text(t("jobs.runs.page.next"), nextAt(r, now));
    trig = rows(...head, text(t("jobs.runs.page.runs"), trigger(r, n)), next && { ...next, is: "next" }, quiet);
  }

  const g = r.gate ? row(r.gate) : null;
  const check = g
    ? rows(
        text(t("jobs.runs.check.when"), goesAhead(g.mode).form, g.mode === "exit_code" ? t("jobs.runs.check.exitsSkip") : t("jobs.runs.check.printsSkip")),
        text(t("jobs.runs.program.runsOn"), runsOn(g.runs_on, r, n), undefined, { icon: "laptop" }),
        readsRow(g.env_keys),
        text(t("jobs.runs.program.stopsAfter"), cap(stopsAfter(g.timeout_ms, "check"))),
        text(t("jobs.runs.check.skippedToday"), skippedToday(r.skips_today)),
        folderRow(g.script),
        programRow("check", g.script),
      )
    : [];

  const fail = d.kind === "script" ? ifItFails(d) : null;
  const script =
    d.kind === "script"
      ? rows(
          text(t("jobs.runs.program.runsOn"), runsOn(d.runs_on, r, n), undefined, { icon: "laptop" }),
          readsRow(d.env_keys),
          text(t("jobs.runs.program.stopsAfter"), cap(stopsAfter(d.timeout_ms, "script"))),
          fail?.says ? { label: t("jobs.runs.fails.label"), value: { kind: "quote", lead: fail.value, text: fail.says }, long: true } : text(t("jobs.runs.fails.label"), t("jobs.runs.fails.nobody")),
          folderRow(d.script),
          programRow("script", d.script),
        )
      : [];

  const goes = d.kind === "turn" ? put(n.goesTo?.(r)) || goesTo(d) : "";
  const named0 = targetOfDoes(d);
  const goesTag = d.kind === "turn" ? put(n.goesToTag?.(r)) : "";
  const model = put(d.model) ? named(n.model, d.model) || put(d.model) : "";
  const wakes =
    d.kind === "turn"
      ? rows(
          text(t("jobs.runs.page.who"), cap(who(r, n))),
          text(t("jobs.runs.page.in"), proj),
          text(t("jobs.runs.page.goesTo"), goes, undefined, named0 && (n.hasThread?.(named0) ?? true) ? { open: { thread: named0 } } : goesTag ? { tag: goesTag } : {}),
          rotateRow(d, settings, row(r.scope).kind === "project" || !!put(row(r.scope).project)),
          text(t("jobs.runs.page.place"), placeWords(r, n), undefined, { icon: "cloud" }),
          // Shipped facts placed by this document: "Model" and "Effort" after "Place".
          text(t("jobs.runs.page.model"), model),
          text(t("jobs.runs.page.effort"), put(d.effort) ? cap(put(d.effort)) : ""),
          has(d.text) ? { label: t("jobs.runs.page.says"), value: { kind: "quote", lead: "", text: put(d.text) }, long: true } : null,
        )
      : [];

  return [
    { key: "trigger", title: t("jobs.runs.page.trigger"), rows: trig, none: [] },
    { key: "check", title: t("jobs.runs.page.checkFirst"), rows: check, none: check.length ? [] : [noCheck(r) ?? ""].filter(Boolean) },
    { key: "script", title: t("jobs.runs.page.script"), rows: script, none: script.length ? [] : [noScript(r) ?? ""].filter(Boolean) },
    { key: "wakes", title: t("jobs.runs.page.wakes"), rows: wakes, none: wakes.length ? [] : noWake(r) ?? [] },
    { key: "limits", title: t("jobs.runs.page.limits"), rows: limits(r, now).map((f) => ({ label: f.label, value: { kind: "text", text: f.value } as PageValue, ...(f.help ? { help: f.help } : {}) })), none: [] },
  ];
}

/**
 * "Clear context at" ("Clear discussion context at" in a project): a wake that keeps one thread, or one on a thread it
 * names with a ceiling set, the context its thread may reach before its next run clears it in place, on the same
 * thread (`max_context_tokens`), or, unset on a kept thread, "Automatic":
 * the hub's default (never a bare "Default", the copy floor), and never a number here: a model with a lower
 * long-context limit lowers it, and only the hub knows each model's.
 */
export function rotateRow(does: unknown, settings: unknown, inProject = false): PageRow | null {
  const d = row(does);
  const to = row(d.to).kind;
  if (d.kind !== "turn" || (to !== "same_thread" && to !== "thread")) return null;
  const n = num(row(settings).max_context_tokens);
  // The label says what passing it does: the value is the number alone; Automatic adds its ceiling as one short line.
  // A thread it names has no ceiling unless one is set: said only then.
  if (to === "thread") return n !== null && n > 0 ? text(rotateLabel(inProject), t("jobs.runs.context.tokens", { n })) : null;
  return n !== null && n > 0
    ? text(rotateLabel(inProject), t("jobs.runs.context.tokens", { n }))
    : text(rotateLabel(inProject), t("jobs.runs.context.automatic"), t("jobs.runs.context.upTo", { n: CONTEXT_DEFAULT }));
}

/** The one thread a wake always goes to, by id (`to: thread`, or the older `thread`): its "Goes to" opens it. */
function targetOfDoes(d: Row): string {
  if (d.kind !== "turn") return "";
  const to = row(d.to);
  if (to.kind === "thread") return put(to.thread);
  if ((!to.kind || to.kind === "new_thread") && put(d.thread)) return put(d.thread);
  return "";
}

/**
 * A value's words, cut before the last of them, which its tag ("Later") stays beside wherever the line wraps. The cut is
 * where a line may really break (after a space, or between two words written without one), so the last word keeps its
 * marks: "(tour)!" whole, never "!" alone, which WebKit will not wrap before and lets the tag run off the value. A
 * no-break space is no such place. Where `Intl.Segmenter` is missing, what follows the last space. One too long for a
 * narrow phone's line is not held to the tag: the two then wrap as they will.
 */
export function beforeLastWord(value: unknown): [before: string, last: string] {
  const text = put(value);
  let from = text.lastIndexOf(" ") + 1;
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    const segs = [...new Intl.Segmenter(undefined, { granularity: "word" }).segment(text)];
    const breaks = (i: number) => /^[^\S\u00a0\u2007\u202f\ufeff]+$/.test(segs[i - 1]?.segment ?? "") || (segs[i]?.isWordLike && segs[i - 1]?.isWordLike);
    let i = segs.length - 1;
    while (i > 0 && !breaks(i)) i--;
    from = segs[i]?.index ?? 0;
  }
  return text.length - from > 20 ? [text, ""] : [text.slice(0, from), text.slice(from)];
}

/** Everything a page's sections say, as one text: what the test reads for a value drawn as nothing. */
export function pageText(sections: readonly PageSection[]): string {
  const out: string[] = [];
  for (const s of list(sections).map(row) as unknown as PageSection[]) {
    out.push(put(s.title), ...strs(s.none));
    for (const r of list(s.rows).map(row) as unknown as PageRow[]) {
      out.push(put(r.label), put(r.help));
      const v = row(r.value) as unknown as PageValue;
      if (v.kind === "text") out.push(put(v.text), put(v.tag));
      else if (v.kind === "keys") out.push(...strs(v.names), put(v.text));
      else if (v.kind === "chips") out.push(...strs(v.items));
      else if (v.kind === "code") out.push(put(v.caption), put(v.copy), typeof v.text === "string" ? v.text : "");
      else if (v.kind === "quote") out.push(put(v.lead), put(v.text));
      else if (v.kind === "health") out.push(put(row(v.health).word), put(row(v.health).detail));
    }
  }
  return out.filter((x) => x !== "").join("\n");
}

/** How many runs the ledger shows at first, and how many more each "Show 10 more" adds. */
export const LEDGER_PAGE = 10;
export const SHOW_MORE = (): string => t("jobs.runs.ledger.more", { n: LEDGER_PAGE });

/** The ledger's total: the routine's own count, or the runs held when there are more of those (missed and test runs). */
export const ledgerTotal = (r: Row, held: number): number => Math.max(num(row(r).runs) ?? 0, num(held) ?? 0, 0);

/** A run's detail, in order: what to do next, the facts, then the blocks ("Check output", "Error", what set it off). */
export interface RunDetail {
  next: string;
  facts: Fact[];
  blocks: Array<{ label: string; text: string; caption: string; copy: string } | { label: string; value: string }>;
}

export function runDetail(run: Row, r: Row, n: Names = {}): RunDetail {
  n = n ?? {};
  run = row(run);
  r = row(r);
  const o = outcome(run, r, n);
  const blocks: RunDetail["blocks"] = [];
  const out = checkOutput(run, r);
  if (out && "text" in out) blocks.push({ label: t("jobs.runs.detail.checkOutput"), text: out.text, caption: counted(out.text.split("\n").length, "line"), copy: t("jobs.runs.detail.copyOutput") });
  else if (out) blocks.push({ label: t("jobs.runs.detail.checkOutput"), value: out.value });
  const err = runError(run);
  if (err) blocks.push({ label: t("jobs.runs.detail.error"), text: err, caption: counted(err.split("\n").length, "line"), copy: t("jobs.runs.detail.copyError") });
  const c = carried(run);
  if (c) blocks.push({ label: c.label, text: c.text, caption: c.caption, copy: t("jobs.runs.detail.copySetOff") });
  return { next: put(o.next), facts: runFacts(run, r, n.now ?? Date.now()), blocks };
}
