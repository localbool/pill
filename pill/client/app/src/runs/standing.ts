// How a routine stands, for the list's groups and the page's band: whether it needs a look, is on or is paused; when it
// runs, in a few words; what it does, as steps; what it did last and does next. Pure, so the units test each with no
// page (test/routines-standing.test.mjs). `words.ts` says the longer forms, a sentence for a card or a screen reader.
//
// Every value here is a token to scan, never a sentence: "Weekdays 09:00", "Check", "Hive", "in 25 min". As in
// `words.ts`, a value that is not set is a word or an empty string, never a dash.

import type { Row } from "@pill/sync";
import "../i18n/catalogs/en/jobs";
import { localeNow } from "../i18n/current";
import { t } from "../i18n/t";
import { timeWords } from "../i18n/timeWords";
import { commas, dayOf, spoken } from "./scheduleWords";
import { DAYS, clock, failingRuns, has, health, hubText, lastRun, outcome, put, where } from "./words";
import type { Health, Names } from "./words";

const row = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** What a routine on test does, beside the word. */
export const ONLY_LOGGED = (): string => t("jobs.runs.state.onlyLogged");

/** How many failed runs in a row turn a routine off by itself (`ROUTINE_FAILURES_ASK`). */
export const STOPS_AT = 3;

// ------------------------------------------------------------------------------------------------- how it stands

export type Group = "attention" | "on" | "paused";

/** Why a routine needs a look. */
export type Trouble = "crashed" | "stopped" | "failing" | "testing" | "held";

export interface Standing {
  group: Group;
  trouble: Trouble | null;
  /** The word that says it: "Failed", "Stopped", "On test". */
  word: string;
  /** What goes with it, small and quiet: "3 in a row". */
  detail: string;
  /** Its fault is its own: the word takes the fault colour. */
  fault: boolean;
  /** When it began, for "since". */
  since: number | null;
  /** The error it last gave, the hub's words for a person. */
  error: string;
}

const inARow = (n: number): string => (n > 1 ? t("jobs.runs.state.inARow", { n: String(n) }) : "");

/** How a routine stands now; `runs` are its own, newest first. */
export function standing(r: Row, runs: readonly Row[] = [], n: Names = {}): Standing {
  r = row(r);
  const quiet = (group: Group, word: string): Standing => ({ group, trouble: null, word, detail: "", fault: false, since: null, error: "" });
  const h = health(r, n);
  if (h?.state === "crashed" && r.state !== "test") {
    const k = num(row(row(r.watch).status).consecutive_failures) ?? num(row(r.watch).consecutive_failures) ?? 0;
    return { group: "attention", trouble: "crashed", word: t("jobs.runs.state.crashed"), detail: inARow(k) || t("jobs.runs.kind.watcher"), fault: true, since: num(row(r.watch).first_failure_at), error: h.error ?? "" };
  }
  const bad = failingRuns([...runs]);
  const own = num(r.failures) ?? 0;
  if (r.state === "test") return { group: "attention", trouble: "testing", word: t("jobs.runs.state.onTest"), detail: ONLY_LOGGED(), fault: false, since: null, error: "" };
  // The hub turned it off: the failures it still counts, and they alone, tell this from a pause by hand. Turning it on
  // clears them and leaves its runs as they were, so three failed runs may be from before it was resumed.
  if (r.state === "off" && own >= STOPS_AT) return { group: "attention", trouble: "stopped", word: t("jobs.runs.state.stopped"), detail: inARow(own), fault: true, since: bad?.since || null, error: hubText(bad?.error) };
  if (r.state === "off") return quiet("paused", t("jobs.runs.state.paused"));
  // On, how many in a row is the hub's own count too: a stretch from before it was resumed says it failed, and no number.
  if (bad) return { group: "attention", trouble: "failing", word: t("jobs.runs.state.failed"), detail: inARow(own), fault: true, since: (own > 0 ? failingRuns([...runs], own) : bad)?.since || null, error: hubText(bad.error) };
  const held = r.held ? row(r.held) : null;
  if (held && !num(held.released)) return { group: "attention", trouble: "held", word: t("jobs.runs.state.waiting"), detail: waitingOn(r), fault: false, since: num(held.since), error: "" };
  return quiet("on", t("jobs.runs.state.on"));
}

/** What stands beside the word on its page: how many in a row, since when, and at how many it stops, once the hub counts any. */
export function troubleFacts(r: Row, s: Standing, now = Date.now()): string[] {
  const counting = s.trouble === "failing" && (num(row(r).failures) ?? 0) > 0;
  return [s.detail, s.since ? since(s.since, now) : "", counting ? t("jobs.runs.state.stopsAt", { n: STOPS_AT }) : ""].filter(Boolean);
}

const NEEDS: Readonly<Record<string, string>> = spoken({ place: "jobs.runs.needs.place", connection: "jobs.runs.needs.connection", account: "jobs.runs.needs.account", git_account: "jobs.runs.needs.gitAccount", channel: "jobs.runs.needs.channel", provider: "jobs.runs.needs.provider" } as const, (k) => t(k));

/** What a held run waits on, as a token: "Connection". */
function waitingOn(r: Row): string {
  const on = row(row(list(row(r).waits_on).map(row).find((x) => !x.resolved)).on);
  if (on.item) return t("jobs.runs.needs.task");
  const of = row(on.of);
  return NEEDS[put(of.kind)] ?? Object.entries(NEEDS).find(([k]) => k in of)?.[1] ?? "";
}

// ------------------------------------------------------------------------------------------------- when it runs

export type Kind = "schedule" | "event" | "watch" | "hand";

/** What sets it off, for the list's filter and its mark. */
export function kindOf(r: Row): Kind {
  const k = row(row(r).when).kind;
  return k === "on" || k === "integration_trigger" ? "event" : k === "watch" ? "watch" : k === "manual" ? "hand" : "schedule";
}

export const KIND_ICON: Readonly<Record<Kind, string>> = { schedule: "i-clock", event: "i-bolt", watch: "i-eye", hand: "i-user" };
export const KIND_NAME: Readonly<Record<Kind, string>> = spoken({ schedule: "jobs.runs.kind.schedule", event: "jobs.runs.kind.event", watch: "jobs.runs.kind.watcher", hand: "jobs.runs.when.byHand" } as const, (k) => t(k));

/** A length in the short units a row has room for: "15 min", "6 h", "1 h 30 min", "2 d". "" when it is not one. */
export function short(ms: unknown): string {
  const n = num(ms);
  if (n === null || n <= 0) return "";
  let left = Math.max(1, Math.round(n / 1000));
  const parts: string[] = [];
  for (const [size, unit] of [[86_400, "jobs.runs.short.day"], [3_600, "jobs.runs.short.hour"], [60, "jobs.runs.short.minute"], [1, "jobs.runs.short.second"]] as const) {
    // A day alone reads as the hours it is: "Every 24 h" is never taken for a time of day.
    if (size === 86_400 && left < 2 * size) continue;
    const k = Math.floor(left / size);
    if (k > 0) parts.push(t(unit, { n: String(k) }));
    left -= k * size;
  }
  return parts.slice(0, 2).join(" ");
}

const WEEK = Object.keys(DAYS);

/** The days as a token: "Every day", "Weekdays", "Weekends", "Mon, Thu". */
export function daysShort(ds: unknown): string {
  const picked = WEEK.filter((d) => list(ds).includes(d));
  if (!picked.length || picked.length === 7) return t("jobs.runs.when.everyDay");
  if (picked.join() === "mon,tue,wed,thu,fri") return t("jobs.runs.when.weekdays");
  if (picked.join() === "sat,sun") return t("jobs.runs.when.weekends");
  return commas(picked.map((d) => DAYS[d]!.slice(0, 3)));
}

/** The times as a token, the first three and how many more: "09:00", "09:00, 13:30", "08:00, 10:00, 12:00 +3". */
export function timesShort(ts: unknown): string {
  const all = [...new Set(list(ts).filter((t): t is number => clock(t) !== ""))].sort((a, b) => a - b).map(clock);
  return all.length > 3 ? t("jobs.runs.when.timesMore", { times: commas(all.slice(0, 3)), n: String(all.length - 3) }) : commas(all);
}

/** Whose a routine is, where Home lists every project's: the project's name, "Project" until it is known; "Home" for Home's own alone. */
export const whose = (r: Row, n: Names = {}): string => {
  const project = put(row(row(r).scope).project);
  return project ? put(n.project?.(project)) || t("jobs.runs.whose.project") : t("jobs.runs.whose.home");
};

const EVENT_SHORT: Readonly<Record<string, string>> = spoken({ "item.filed": "jobs.runs.eventShort.taskFiled", "item.closed": "jobs.runs.eventShort.taskClosed", "thread.created": "jobs.runs.eventShort.threadStarted", "page.written": "jobs.runs.eventShort.docWritten" } as const, (k) => t(k));

/** An event's name as a token: "Task filed"; an integration's by its own ids, "Github issues opened". */
export function eventShort(when: unknown): string {
  const w = row(when);
  const name = put(w.event);
  if (EVENT_SHORT[name]) return EVENT_SHORT[name]!;
  const own = /^integration\.([a-z0-9_-]+)\.(.+)$/.exec(name);
  const [from, what] = own ? [own[1]!, own[2]!] : [put(w.integration_id), put(w.trigger_id)];
  const said = [from, what].join(" ").replace(/[._-]+/g, " ").trim();
  return said ? said.charAt(0).toUpperCase() + said.slice(1) : t("jobs.runs.eventShort.other");
}

/** When it runs, in the fewest words: "Weekdays 09:00", "Every 15 min", "Task filed", "Watcher", "By hand". */
export function cadence(r: Row): string {
  const w = row(row(r).when);
  switch (w.kind) {
    case "at":
      return [daysShort(row(w.at).days), timesShort(row(w.at).times)].filter(Boolean).join(" ");
    case "every":
      return short(w.interval) ? t("jobs.runs.when.everyLength", { length: short(w.interval) }) : t("jobs.runs.kind.schedule");
    case "on":
    case "integration_trigger":
      return eventShort(w);
    case "watch":
      return t("jobs.runs.kind.watcher");
    case "manual":
      return t("jobs.runs.when.byHand");
    default:
      return "";
  }
}

// ------------------------------------------------------------------------------------------------- what it does

export interface Step {
  icon: string;
  word: string;
}

const TARGET: Readonly<Record<string, readonly [home: string, project: string]>> = spoken(
  {
    new_thread: ["jobs.runs.goes.newThread", "jobs.runs.goes.newDiscussion"],
    same_thread: ["jobs.runs.goes.sameThread", "jobs.runs.goes.sameDiscussion"],
    thread: ["jobs.runs.goes.oneThread", "jobs.runs.goes.oneDiscussion"],
    new_task: ["jobs.runs.goes.newTask", "jobs.runs.goes.newTask"],
    same_task: ["jobs.runs.goes.sameTask", "jobs.runs.goes.sameTask"],
    task: ["jobs.runs.goes.oneTask", "jobs.runs.goes.oneTask"],
  } as const,
  ([home, project]) => [t(home), t(project)] as const,
);

/** What a run goes through, in order: its check, its script, who it wakes. */
export function steps(r: Row, n: Names = {}): Step[] {
  r = row(r);
  const d = row(r.does);
  const out: Step[] = [];
  if (r.gate) out.push({ icon: "i-pass", word: t("jobs.runs.step.check") });
  if (d.kind === "script") out.push({ icon: "i-term", word: t("jobs.runs.step.script") });
  if (d.kind === "turn") out.push({ icon: "i-bubble", word: agent(r, n) });
  if (d.kind === "file") out.push({ icon: "i-list", word: t("jobs.runs.step.files") });
  if (d.kind === "check") out.push({ icon: "i-pulse", word: t("jobs.runs.step.reports") });
  return out;
}

const inProject = (r: Row): boolean => !!put(row(row(r).scope).project) || row(row(r).scope).kind === "project";

/** Who a wake wakes, as a name: a role's, "Hive", "Assistant". */
export function agent(r: Row, n: Names = {}): string {
  const role = put(row(row(r).does).role);
  if (role) return put(n.role?.(role)) || t("jobs.runs.who.roleRemoved");
  return inProject(r) ? "Hive" : t("jobs.runs.who.assistantName");
}

/** Where a run lands: the discussion or the task a wake goes to, the machine a script runs on. */
export function lands(r: Row, n: Names = {}): string {
  r = row(r);
  const d = row(r.does);
  if (d.kind === "turn") {
    const to = put(row(d.to).kind) || "new_thread";
    const kind = to === "new_thread" && has(d.thread) ? "thread" : to;
    return (TARGET[kind] ?? TARGET.new_thread!)[inProject(r) ? 1 : 0];
  }
  if (d.kind === "script") {
    const on = row(d.runs_on);
    if (on.kind === "node" || on.kind === "kind" || on.kind === "place") {
      const w = where(on, r, n);
      return w.charAt(0).toUpperCase() + w.slice(1);
    }
    const any = t("jobs.runs.where.any");
    return any.charAt(0).toUpperCase() + any.slice(1);
  }
  return "";
}

// ------------------------------------------------------------------------------------------------- last and next

/** A moment to come, or one gone by, on a row: "14:00" today, "Tomorrow 09:00", "Fri 09:00" this week, "5 Jan 09:00". */
export function moment(ms: number, now = Date.now(), zone?: string): string {
  const at = parts(ms, zone);
  const today = parts(now, zone);
  const hm = clock(at.minutes);
  const days = Math.round((Date.UTC(at.y, at.m, at.d) - Date.UTC(today.y, today.m, today.d)) / DAY);
  if (days === 0) return hm;
  if (days === 1) return t("jobs.runs.moment.tomorrow", { time: hm });
  if (days === -1) return t("jobs.runs.moment.yesterday", { time: hm });
  return t("jobs.runs.moment.on", { day: days > 1 && days < 7 ? weekday(at) : dayOf(new Date(at.y, at.m, at.d), at.y !== today.y), time: hm });
}

/** A day's own name, short: "Mon". */
function weekday(p: { y: number; m: number; d: number }): string {
  const say = timeWords(localeNow());
  return (say ? say("weekdays").split(" ") : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"])[new Date(Date.UTC(p.y, p.m, p.d)).getUTCDay()]!;
}

/** "Since 08:00", "Since yesterday 08:00". */
export const since = (ms: number, now = Date.now()): string => t("jobs.runs.moment.since", { time: moment(ms, now).replace(/^(Tomorrow|Yesterday)/, (d) => d.toLowerCase()) });

/** When an id was made: a ULID's first ten letters are its time. 0 for one that is not. */
export function madeAt(id: string): number {
  const t = /_([0-9A-HJKMNP-TV-Z]{10})[0-9A-HJKMNP-TV-Z]{16}$/.exec(id)?.[1];
  return t ? [...t].reduce((n, c) => n * 32 + "0123456789ABCDEFGHJKMNPQRSTVWXYZ".indexOf(c), 0) : 0;
}

/** Of the threads a routine opened, the one a run woke: made as the run ended, and a routine runs once at a time. */
export function wokeOf(run: Row, threads: readonly string[]): string | null {
  const from = num(run.started);
  const to = num(run.ended);
  if (from === null || to === null || run.result !== "ok" || row(run.outcome).kind !== "triggered") return null;
  // An id made in the same moment as another takes the next one: a second's grace, and a run is a minute from the next.
  return threads.find((id) => madeAt(id) >= from && madeAt(id) <= to + 1000) ?? null;
}

/** How far off a moment is: "in 25 min", "in 3 h", "in 2 d", "now". */
export function until(ms: number, now = Date.now()): string {
  const left = ms - now;
  if (left < MIN) return t("jobs.runs.moment.now");
  if (left < HOUR) return t("jobs.runs.moment.inMinutes", { n: Math.round(left / MIN) });
  if (left < DAY) return t("jobs.runs.moment.inHours", { n: Math.round(left / HOUR) });
  return t("jobs.runs.moment.inDays", { n: String(Math.round(left / DAY)) });
}

/** A moment's day and clock in a zone (the device's when none is given, or one it does not know). */
export function parts(ms: number, zone?: string): { y: number; m: number; d: number; minutes: number } {
  if (zone) {
    try {
      const f = new Intl.DateTimeFormat("en-GB", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" });
      const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
      return { y: p.year!, m: p.month! - 1, d: p.day!, minutes: p.hour! * 60 + p.minute! };
    } catch {
      // A zone this device does not know: its own.
    }
  }
  const d = new Date(ms);
  return { y: d.getFullYear(), m: d.getMonth(), d: d.getDate(), minutes: d.getHours() * 60 + d.getMinutes() };
}

/** A cell of the list: its word, and what stands small under it. */
export interface Cell {
  word: string;
  sub: string;
  fault?: boolean;
  quiet?: boolean;
  /** The moment it speaks of, for a tip with the whole date. */
  at?: number | null;
}

/** What its next run waits for: a time, an event, its watcher, a person; or why there is none. */
export function nextCell(r: Row, n: Names = {}): Cell {
  r = row(r);
  const now = n.now ?? Date.now();
  if (r.state === "off") return { word: t("jobs.runs.next.none"), sub: "", quiet: true };
  if (r.state === "test") return { word: t("jobs.runs.state.onTest"), sub: ONLY_LOGGED() };
  const w = row(r.when);
  if (w.kind === "manual") return { word: t("jobs.runs.next.none"), sub: "", quiet: true };
  if (w.kind === "on" || w.kind === "integration_trigger") return { word: t("jobs.runs.next.onEvent"), sub: "", quiet: true };
  if (w.kind === "watch") {
    const h = health(r, n);
    // The watcher's fault is said once, at the row's own word.
    return h ? { word: h.state === "running" ? t("jobs.runs.next.watching") : h.word, sub: h.state === "crashed" ? "" : h.detail, quiet: h.state !== "backoff" } : { word: t("jobs.runs.next.watching"), sub: "", quiet: true };
  }
  const at = num(r.next_at) ?? (w.kind === "every" && num(r.last_started) && num(w.interval) ? num(r.last_started)! + num(w.interval)! : null);
  if (at === null || at <= 0) return { word: t("jobs.runs.next.none"), sub: "", quiet: true };
  const limited = num(r.limited);
  // Its wakes for the day are used and it has not run since: the slot comes, and may pass.
  if (limited !== null && limited + DAY > now && limited >= (num(r.last_started) ?? 0)) return { word: at <= now ? t("jobs.runs.next.now") : moment(at, now), sub: t("jobs.runs.next.dailyLimit"), at };
  return { word: at <= now ? t("jobs.runs.next.now") : moment(at, now), sub: at <= now ? "" : until(at, now), at };
}

/**
 * The next run as the band on its page says it. On test, the panel over the band has said so: here is when that run is,
 * and that it is a test. Its watcher does not run then, so nothing sets it off.
 */
export function bandNext(r: Row, n: Names = {}): Cell {
  r = row(r);
  if (r.state !== "test") return nextCell(r, n);
  if (kindOf(r) === "watch") return { word: t("jobs.runs.next.none"), sub: t("jobs.runs.next.watcherStopped"), quiet: true };
  const c = nextCell({ ...r, state: "on" }, n);
  return c.at ? { ...c, sub: t("jobs.runs.next.asTest") } : c;
}

/** How its last run went: the trouble it is in, else the run's own word, and when. */
export function lastCell(r: Row, runs: readonly Row[], ago: (ms: number) => string, n: Names = {}): Cell {
  const s = standing(r, runs, n);
  const last = lastRun(r, runs, n);
  if (s.fault) return { word: s.word, sub: [s.detail, last.started ? ago(last.started) : ""].filter(Boolean).join(" \u00b7 "), fault: true, at: last.started };
  if (!last.started) return { word: last.word, sub: "", quiet: true };
  return { word: last.word, sub: row(r).running ? "" : ago(last.started), at: last.started };
}

// ------------------------------------------------------------------------------------------------- the list's groups

export interface Listed<T> {
  key: Group;
  title: string;
  rows: T[];
}

/** Each group and the key of its title. */
export const GROUPS = [["attention", "jobs.runs.group.attention"], ["on", "jobs.runs.state.on"], ["paused", "jobs.runs.state.paused"]] as const;

/** Where a routine comes in its group: a fault before what only waits; a clock by its next run, then what has none. */
export function place(r: Row, s: Standing): number {
  if (s.group === "attention") return s.fault ? 0 : 1;
  if (s.group === "paused") return 0;
  return num(row(r).next_at) ?? Number.MAX_SAFE_INTEGER;
}

/** The groups that hold something, in their fixed order, each one's rows soonest first and then by name. */
export function grouped<T extends { r: Row; s: Standing; name: string }>(rows: readonly T[], placeOf: (x: T) => number = (x) => place(x.r, x.s)): Listed<T>[] {
  const by = (a: T, b: T) => placeOf(a) - placeOf(b) || a.name.localeCompare(b.name);
  return GROUPS.map(([key, title]) => ({ key, title: t(title), rows: rows.filter((x) => x.s.group === key).sort(by) })).filter((g) => g.rows.length > 0);
}

// ------------------------------------------------------------------------------------------------- the runs, by day

export interface Skips {
  kind: "skips";
  key: string;
  runs: Row[];
}
export interface One {
  kind: "run";
  key: string;
  run: Row;
}
export interface RunDay {
  key: string;
  title: string;
  entries: Array<One | Skips>;
}

/** Skipped runs next to each other that are worth folding into one line. */
export const FOLD_SKIPS = 3;

const isSkip = (x: Row): boolean => row(x.outcome).kind === "skipped" || x.result === "skipped";

/** A routine's runs, newest first, under the day each began; runs its check skipped one after another are one entry. */
export function runDays(runs: readonly Row[], now = Date.now()): RunDay[] {
  const out: RunDay[] = [];
  const today = parts(now);
  for (const run of runs) {
    const p = parts(num(run.started) ?? 0);
    const key = `${p.y}-${p.m + 1}-${p.d}`;
    let day = out[out.length - 1];
    if (!day || day.key !== key) {
      const off = Math.round((Date.UTC(today.y, today.m, today.d) - Date.UTC(p.y, p.m, p.d)) / DAY);
      day = { key, title: off === 0 ? t("jobs.runs.moment.today") : off === 1 ? t("jobs.runs.moment.dayBefore") : dayTitle(p, today.y), entries: [] };
      out.push(day);
    }
    const last = day.entries[day.entries.length - 1];
    if (isSkip(run) && last?.kind === "skips") last.runs.push(run);
    else if (isSkip(run)) day.entries.push({ kind: "skips", key: `s-${put(run.id)}`, runs: [run] });
    else day.entries.push({ kind: "run", key: put(run.id), run });
  }
  // Two skips are two lines: only a stretch of them folds.
  for (const day of out) day.entries = day.entries.flatMap((e) => (e.kind === "skips" && e.runs.length < FOLD_SKIPS ? e.runs.map((run): One => ({ kind: "run", key: put(run.id), run })) : [e]));
  return out;
}

function dayTitle(p: { y: number; m: number; d: number }, year: number): string {
  return t("jobs.runs.moment.weekDate", { week: weekday(p), date: dayOf(new Date(p.y, p.m, p.d), p.y !== year) });
}

/** The clock of a run, under its day. */
export const runClock = (ms: unknown): string => (num(ms) ? clock(parts(num(ms)!).minutes) : "");

const CAME = { failed: "jobs.runs.tally.failed", finished: "jobs.runs.tally.finished", skipped: "jobs.runs.tally.skipped", interrupted: "jobs.runs.tally.interrupted", missed: "jobs.runs.tally.missed", tested: "jobs.runs.tally.tested" } as const;
type Came = keyof typeof CAME;

/** What its newest runs came to, most telling first: "2 failed", "7 finished", "1 skipped". Runs still going are left out. */
export function tally(runs: readonly Row[], r: Row, n: Names = {}): Array<{ word: string; n: number; fault: boolean }> {
  const by = new Map<Came, { n: number; fault: boolean }>();
  for (const run of runs) {
    if (!num(run.ended)) continue;
    const o = outcome(run, r, n);
    // One its machine cut short is drawn as a missed one is.
    const came: Came = o.icon === "done" || o.icon === "running" ? "finished" : o.icon === "missed" && run.result !== "missed" ? "interrupted" : o.icon;
    const at = by.get(came) ?? { n: 0, fault: !!o.fault };
    at.n++;
    by.set(came, at);
  }
  return (Object.keys(CAME) as Came[]).flatMap((came) => (by.has(came) ? [{ word: t(CAME[came]), ...by.get(came)! }] : []));
}

/** "Last 10 runs": said of two at least, as one is the "Last run" beside it. */
export const tallyLabel = (n: number): string => (n === 1 ? t("jobs.runs.tally.last.one") : t("jobs.runs.tally.last.many", { n }));

export type { Health };
