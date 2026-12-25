// Approving many of the Inbox's rows at once, as threads are settled in the sidebar: a drag from one row's tick sweeps
// over the ones between it and where it is let go; Shift+click on a tick takes every one from the last ticked. The pure
// part of the Inbox's one sweep (`inboxSweep.ts`), over access requests and asks alike.

/** The asks from `start` to `current` (either way round), in list order. Either one not listed: just `current`. */
export function sweepRange(ids: string[], start: string, current: string): string[] {
  const a = ids.indexOf(start);
  const b = ids.indexOf(current);
  if (a < 0 || b < 0) return ids.includes(current) ? [current] : [];
  return ids.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/**
 * Where a drag across ticks ends as it is let go: where it was last lit (`current`, over the rows as they stood when it
 * began), or nowhere when it is let go off the list's rows, as a sweep of the sidebar's ticks is. `over` is the row
 * under the pointer then (null: none); a row new since the drag began is still on the list, so letting go where one came
 * under a still pointer ends where it was lit, never on that row and never as a cancel.
 */
export function sweepEnd(sweep: { current: string; ids: readonly string[] }, over: string | null | undefined, live: readonly string[]): string | null {
  if (!over || (!sweep.ids.includes(over) && !live.includes(over))) return null;
  return sweep.current;
}

/**
 * Where Shift+click ranges from: the ask last ticked, with the asks that stood before and after it in its whole group
 * when it was ticked (not only the rows drawn). Answered, it leaves the list; its neighbours still bound where it stood,
 * whatever else leaves or comes meanwhile.
 */
export interface Anchor {
  id: string;
  before: readonly string[];
  after: readonly string[];
}

/** The anchor for an ask ticked now, from its group's whole list as it is now. */
export function makeAnchor(allIds: readonly string[], id: string): Anchor {
  const i = allIds.indexOf(id);
  if (i < 0) return { id, before: [], after: [] };
  return { id, before: allIds.slice(0, i), after: allIds.slice(i + 1) };
}

/**
 * Shift+click: the asks from the last ticked (`anchor`) to `target`. With the anchor gone from the list (answered),
 * from where it stood: up to the last ask still listed that stood before it, or from the first that stood after it,
 * never past either into rows the member did not range over. A target in the gap between them (an ask new since), or
 * neighbours no longer in their order, is the target alone. No anchor: the target alone.
 */
export function shiftRange(ids: readonly string[], anchor: Anchor | null, target: string): string[] {
  const t = ids.indexOf(target);
  if (t < 0) return [];
  if (!anchor) return [target];
  const a = ids.indexOf(anchor.id);
  if (a >= 0) return ids.slice(Math.min(a, t), Math.max(a, t) + 1);
  const before = new Set(anchor.before);
  const after = new Set(anchor.after);
  let lastBefore = -1;
  let firstAfter = ids.length;
  ids.forEach((id, k) => {
    if (before.has(id)) lastBefore = k;
    if (after.has(id) && k < firstAfter) firstAfter = k;
  });
  if (lastBefore >= firstAfter) return [target];
  if (t <= lastBefore) return ids.slice(t, lastBefore + 1);
  if (t >= firstAfter) return ids.slice(firstAfter, t + 1);
  return [target];
}

/** Of a range, the asks that can be approved as they stand (`ok`), in order, each once. */
export function approvable(range: string[], ok: (id: string) => boolean): string[] {
  return [...new Set(range)].filter(ok);
}

/**
 * Of a range of more than one ask (a sweep, a Shift+click range), the ones safe to answer together: never one the
 * member answers on his own (`risky`: an outside or irreversible gate, a draft that goes outside, an approval that
 * deletes), as the record never batches them. A single ask is his one tap, and stays.
 */
export function bulkSafe(range: string[], risky: (id: string) => boolean): string[] {
  return range.length > 1 ? range.filter((id) => !risky(id)) : range;
}

/**
 * What one Undo takes back after another approve while its banner still shows: the answers taken before and the new
 * ones, each once (by ask and part), in the order they were taken.
 */
export function mergeAnswers<T extends { ask: string; part: string }>(before: T[] | null | undefined, now: T[]): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const a of [...(before ?? []), ...now]) {
    const key = `${a.ask}\u0001${a.part}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

// ---- One sweep over the Inbox's rows of either kind ----

/** An ask's key in the Inbox's sweep, and an access request's: the two never share one. */
export const askKey = (id: string): string => `ask:${id}`;
export const reqKey = (id: string): string => `req:${id}`;
/** The ask's or the request's own id, from its key. */
export const keyId = (key: string): string => key.slice(4);

/** Where a drawn row stands, down the page. */
export interface RowBox {
  key: string;
  top: number;
  bottom: number;
}

/**
 * The row a sweep from `start` has reached at `y`, over the rows in the order drawn: the one `y` is on; between two (a
 * group's head, the room around it, past the last row), the last one crossed on the way there from `start`. So a group's
 * head never ends a sweep, and a quick drag past several rows loses none.
 */
export function rowReached(rows: readonly RowBox[], start: string, y: number): string | null {
  const on = rows.find((r) => y >= r.top && y < r.bottom);
  if (on) return on.key;
  const from = rows.find((r) => r.key === start);
  if (!from) return null;
  const crossed = y >= from.bottom ? rows.filter((r) => r.top <= y).at(-1) : rows.find((r) => r.bottom > y);
  return crossed?.key ?? null;
}

// ---- A script approval (Wave 3, N4): an ask whose part proposes a routine that runs programs ----
// The hub raises it from a thread's `routine.create` (`propose`): a `change` part whose `of` is the routine itself. Its
// programs can be read word for word on its open ask, yet reading them is never required: a focused row's tick or the
// key A approves it on its own. A sweep or a Shift+click range never takes it: one at a time. Pure, like the rest of
// this file, so the node tests read it with no page.

type Rec = Record<string, unknown>;
const text = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const rec = (v: unknown): Rec | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);

/** The routine a part proposes (`change` of a routine), or null. */
export function routineOf(part: Rec | null | undefined): Rec | null {
  const spec = rec(part?.spec);
  if (!spec || text(spec.kind) !== "change") return null;
  const of = rec(spec.of);
  if (!of || text(of.kind) !== "routine") return null;
  return rec(of.routine);
}

/** Where a program runs, apart from where the routine's turn runs: `project_default` when left out. */
export type RunsOn = { kind: string; node?: string; node_kind?: string; place?: string };

/** One program a routine runs, in the order they run: its watcher, its check (`gate`), its script. */
export interface Program {
  slot: "watcher" | "check" | "script";
  /** Its text, word for word: an inline script's content, or a program's path and then each argument on its own line. */
  text: string;
  lines: number;
  /** What runs an inline script (`/bin/bash`), or "" for a program with no shell. */
  interpreter: string;
  /** A program with no shell: its path, its arguments and its folder (null: the routine's own). */
  argv: { program: string; args: string[]; cwd: string | null } | null;
  runsOn: RunsOn;
  envKeys: string[];
  /** A check's and a script's own limit, in ms; null where it is left out (the hub's default). */
  timeoutMs: number | null;
  /** A watcher's wait after its first line, in ms; null where it is left out (5 seconds). */
  debounceMs: number | null;
  /** A watcher: what arrives in the wait joins the same run. */
  coalesce: boolean;
  /** A check: how its ending is read. */
  mode: "output" | "exit_code";
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const keys = (v: unknown): string[] => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);

function program(slot: Program["slot"], holder: Rec, script: unknown): Program | null {
  const s = rec(script);
  if (!s) return null;
  const k = text(s.kind);
  let body = "";
  let argv: Program["argv"] = null;
  if (k === "inline") body = text(s.content);
  else if (k === "argv") {
    const args = Array.isArray(s.args) ? s.args.map(text) : [];
    argv = { program: text(s.program), args, cwd: text(s.cwd) || null };
    body = [argv.program, ...args].join("\n");
  } else return null;
  const shown = body.replace(/\n$/, "");
  const where = rec(holder.runs_on);
  return {
    slot,
    text: body,
    lines: shown ? shown.split("\n").length : 1,
    interpreter: k === "inline" ? text(s.interpreter) : "",
    argv,
    runsOn: where ? (where as RunsOn) : { kind: "project_default" },
    envKeys: keys(holder.env_keys),
    timeoutMs: num(holder.timeout_ms),
    debounceMs: num(holder.debounce_ms),
    coalesce: holder.coalesce !== false,
    mode: text(holder.mode) === "exit_code" ? "exit_code" : "output",
  };
}

/** The programs a routine would run, in the order they run: its watcher, its check, its script. */
export function programsOf(routine: Rec | null | undefined): Program[] {
  if (!routine) return [];
  const out: Program[] = [];
  const when = rec(routine.when);
  if (when && text(when.kind) === "watch") {
    const p = program("watcher", when, when.script);
    if (p) out.push(p);
  }
  const gate = rec(routine.gate);
  if (gate) {
    const p = program("check", gate, gate.script);
    if (p) out.push(p);
  }
  const does = rec(routine.does);
  if (does && text(does.kind) === "script") {
    const p = program("script", does, does.script);
    if (p) out.push(p);
  }
  return out;
}

/** An ask's script approval: the first part still to answer that proposes a routine that runs programs. */
export function scriptApproval(ask: Rec | null | undefined): { part: Rec; routine: Rec; programs: Program[] } | null {
  const parts = Array.isArray(ask?.parts) ? (ask!.parts as unknown[]) : [];
  for (const raw of parts) {
    const part = rec(raw);
    if (!part || part.answer) continue;
    const routine = routineOf(part);
    if (!routine) continue;
    const programs = programsOf(routine);
    if (programs.length) return { part, routine, programs };
  }
  return null;
}

/** Never taken by a sweep or a Shift+click range ("One at a time"): a script approval is answered alone, by its own tick or page. */
export function neverSwept(ask: Rec | null | undefined): boolean {
  return scriptApproval(ask) !== null;
}

/** What the programs are, as one key: a proposal that changes while it is open shows its new programs afresh. */
export function programsKey(programs: readonly Program[]): string {
  // Everything the card says of a program: its words, where it runs, what it can read, its folder, how a check decides,
  // and its times. Any of them changed is a new proposal.
  return programs
    .map((p) => JSON.stringify([p.slot, p.interpreter, p.runsOn, p.envKeys, p.argv?.cwd ?? null, p.mode, p.timeoutMs, p.debounceMs, p.coalesce, p.text]))
    .join("\u0002");
}

/** A program's name, as its section says it. */
export const programName = (p: Program): string => p.slot;

/** The hub's title of a program's block ("Watcher (bash, sha256 …)", "Gate (no shell)", "Script, unchanged"): its name. */
export function programTitle(title: string): string | null {
  // Only the hub's own titles (`routine.rs`, `programs_blocks`): "<Slot> (<interpreter>, sha256 <hex>)" or "<Slot> (no
  // shell[, in <folder>])", with ", unchanged" after a change. An agent's own block named "Script" is not one.
  const m = /^(Watcher|Gate|Script) \((?:[^()]*, sha256 [0-9a-f]{64}|no shell(?:, in [^()]*)?)\)(?:, unchanged)?$/.exec(title.trim());
  if (!m) return null;
  return m[1] === "Gate" ? "check" : m[1]!.toLowerCase();
}
