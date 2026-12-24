// CheckInBench's deterministic time-warp: rather than sleeping hours for a
// periodic beat, a stalled claim or a daily Horizon check, a scenario seeds
// genuine rows through hub commands, stops the throwaway world (its golden
// snapshot, `world.saveSnapshot`), backdates exact fields of its record
// here, offline, and boots the eval world on the warped copy with
// `PILL_HUB_TICK_MS=200`: the hub's own triggers fire within a tick or two.
//
// The record keeps each row as JSON in its table's `body` column
// (`r_<kind>`, `pill/crates/record/src/schema.rs`), beside indexed columns
// derived from it (`r_item.lease_until` is `claim.lease_until`,
// `r_item.stuck_at` the earliest open wait's `stuck_after`; `ctx.rs`
// `stored!`). A warp edits the body and re-derives every indexed column the
// table has from it, so the two never disagree. A field this build does not
// know (`last_horizon_check_at` before Proactive Hive Check-In landed) is
// written all the same: serde ignores unknown fields (never
// `deny_unknown_fields` on these rows), so one plan runs on both.
//
// SQLite is Node's own (`node:sqlite` `DatabaseSync`, Node >= 22.5), else
// the `sqlite3` command line. No dependencies.
//
// A plan is plain data, times relative to `now`:
//
//   [{ kind: "item", id, set: { "claim.active_at": { ago: 26 * HOUR }, "claim.idle_check_ins": 2 } },
//    { kind: "project", id, set: { hive_beat_at: { ago: HOUR }, "settings.hive_heartbeat_mins": null } },
//    { kind: "insert", row_kind: "run", id, body: { routine, started: { ago: HOUR }, result: "failed", error } },
//    { kind: "transcript", thread, member, text, at: { ago: HOUR } },   // an owner's message in transcripts.db
//    { kind: "events", row_kind: "item", row_id, shift: -26 * HOUR }]
//
// A value `{ ago: ms }` is `now - ms`, `{ in: ms }` is `now + ms`, `null`
// removes the field (its serde default), anything else is written as is.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** The row kinds a warp may edit, and their tables (`schema.rs` `table`: `r_<kind>`). */
export const WARP_KINDS = ["project", "item", "thread", "routine", "run", "hold", "outcome", "ask", "wiki_page"];
export const tableOf = (kind) => {
  if (!WARP_KINDS.includes(kind)) throw new Error(`timewarp: no warp for row kind '${kind}' (one of ${WARP_KINDS.join(", ")})`);
  return `r_${kind}`;
};

/**
 * The fields Proactive Hive Check-In (#30522, `ebff85f514`) added, by row
 * kind: `Project.last_horizon_check_at` and `Thread.last_member_at`
 * (`horizon_due` is `PendingPeriodic`'s alone, never written here). Written
 * on any build; a build that does not know them drops them as it reads.
 */
export const HORIZON_FIELDS = Object.freeze({ project: ["last_horizon_check_at"], thread: ["last_member_at"] });

// ------------------------------------------------------------------ pure parts

/** Whether a value is a relative time (`{ ago }` or `{ in }`, nothing else). */
const isRelative = (v) => v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 1 && (Number.isFinite(v.ago) || Number.isFinite(v.in));

/** A plan value at `now`: every `{ ago }` / `{ in }` in it (at any depth, so a ledger's own times too) resolved, the rest as is. */
export function resolveValue(v, now) {
  if (isRelative(v)) return Math.round(Number.isFinite(v.ago) ? now - v.ago : now + v.in);
  if (Array.isArray(v)) return v.map((x) => resolveValue(x, now));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveValue(x, now)]));
  return v;
}

/** Sets (or, for `undefined`/`null`, removes) a dotted path in a JSON object, making objects on the way. */
export function setPath(obj, path, value, { create = true } = {}) {
  const keys = String(path).split(".");
  let o = obj;
  for (const k of keys.slice(0, -1)) {
    if (o[k] == null || typeof o[k] !== "object") {
      if (value == null) return obj;
      if (!create) throw new Error(`no ${keys.slice(0, keys.indexOf(k) + 1).join(".")} to set ${path} in`);
      o[k] = {};
    }
    o = o[k];
  }
  const last = keys.at(-1);
  if (value == null) delete o[last];
  else o[last] = value;
  return obj;
}

/** The value at a dotted path, or undefined. */
export function getPath(obj, path) {
  return String(path).split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

const open = (w) => w?.resolved == null; // `Wait::open`: not yet resolved

/**
 * The indexed columns a row's body derives, as the record writes them
 * (`ctx.rs` `stored!`). Only those that a warp can move are derived; a
 * column the table lacks is skipped by the writer.
 */
export function derivedColumns(kind, body) {
  if (kind === "item") {
    const waits = (body.waits_on ?? []).filter(open);
    const stuckAfter = waits.map((w) => w.stuck_after).filter(Number.isFinite);
    return {
      state: body.state ?? null,
      claim_thread: body.claim?.thread ?? null,
      lease_until: Number.isFinite(body.claim?.lease_until) ? body.claim.lease_until : null,
      stuck_at: stuckAfter.length ? Math.min(...stuckAfter) : null,
      wake_due: Number.isFinite(body.wake_due) ? body.wake_due : null,
      said_stuck: body.stuck ? (body.stuck.by === "hub" || body.stuck.by?.kind === "hub" ? 2 : 1) : 0,
    };
  }
  if (kind === "hold") {
    const at = body.releases?.at ?? body.release_at;
    return { release_at: Number.isFinite(at) ? at : null };
  }
  if (kind === "ask") return { state: body.state ?? null };
  if (kind === "outcome") return { state: body.state ?? null };
  return {};
}

/** A plan with every relative time resolved at `now` (plain data: printable, testable). */
export function resolvePlan(plan, now = Date.now()) {
  return (plan ?? []).map((op) => {
    if (op.kind === "events") return { ...op, shift: Math.round(op.shift ?? 0) };
    if (op.kind === "insert") return { ...op, body: resolveValue(op.body, now) };
    if (op.kind === "transcript") return { ...op, at: resolveValue(op.at, now) };
    const set = {};
    for (const [path, v] of Object.entries(op.set ?? {})) set[path] = resolveValue(v, now);
    return { ...op, set };
  });
}

/** One row's body warped by `set` (a resolved op's), as a new object. */
/** The objects a warp may make where a row has none (a project's settings): any other missing parent is refused. */
export const CREATABLE = new Set(["settings"]);

/**
 * One row's body warped by `set` (a resolved op's), as a new object. A path
 * whose parent the row lacks (a `claim.*` on an item nobody claims) is
 * refused, naming it: a claim made of times alone, with no thread, is a row
 * the hub cannot read and would refuse to boot on.
 */
export function warpBody(body, set) {
  const out = structuredClone(body);
  for (const [path, v] of Object.entries(set ?? {})) setPath(out, path, v, { create: CREATABLE.has(String(path).split(".")[0]) });
  return out;
}

// ------------------------------------------------------------------ SQLite

const require = createRequire(import.meta.url);

/** `node:sqlite`'s DatabaseSync, or null on a Node without it. */
export function nodeSqlite() {
  try {
    const m = require("node:sqlite");
    return typeof m?.DatabaseSync === "function" ? m : null;
  } catch {
    return null;
  }
}

/** Whether the `sqlite3` command line is on PATH. */
export function hasSqliteCli() {
  const r = spawnSync("sqlite3", ["-version"], { encoding: "utf8" });
  return r.status === 0;
}

/** Which backend a warp uses here: `node`, `cli`, or null (neither). */
export function backend({ prefer = null } = {}) {
  if (prefer === "cli") return hasSqliteCli() ? "cli" : null;
  if (prefer === "node") return nodeSqlite() ? "node" : null;
  return nodeSqlite() ? "node" : hasSqliteCli() ? "cli" : null;
}

const lit = (v) => (v == null ? "NULL" : typeof v === "number" ? String(Math.trunc(v)) : typeof v === "boolean" ? (v ? "1" : "0") : `'${String(v).replace(/'/g, "''")}'`);
/** `?` placeholders filled with SQL literals (the CLI backend binds nothing). */
export function bindLiterals(sql, params = []) {
  let i = 0;
  return sql.replace(/\?/g, () => lit(params[i++]));
}

/**
 * A record database opened for a warp: `all(sql, ...params)` answers rows
 * as objects, `run(sql, ...params)` executes, `close()` checkpoints and
 * closes. `prefer` picks a backend (tests run both).
 */
export function openRecord(path, { prefer = null } = {}) {
  if (!existsSync(path)) throw new Error(`timewarp: no record at ${path}`);
  const which = backend({ prefer });
  if (which === "node") {
    const { DatabaseSync } = nodeSqlite();
    const db = new DatabaseSync(path);
    return {
      backend: "node",
      all: (sql, ...p) => db.prepare(sql).all(...p),
      run: (sql, ...p) => db.prepare(sql).run(...p),
      close: () => {
        try {
          db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        } finally {
          db.close();
        }
      },
    };
  }
  if (which === "cli") {
    const exec = (sql, json) => {
      const r = spawnSync("sqlite3", [...(json ? ["-json"] : []), path], { input: sql, encoding: "utf8", maxBuffer: 256 << 20 });
      if (r.status !== 0) throw new Error(`sqlite3: ${String(r.stderr || r.stdout).trim().slice(0, 400)}`);
      return r.stdout;
    };
    return {
      backend: "cli",
      all: (sql, ...p) => {
        const out = exec(`${bindLiterals(sql, p)};`, true).trim();
        return out ? JSON.parse(out) : [];
      },
      run: (sql, ...p) => {
        exec(`${bindLiterals(sql, p)};`, false);
      },
      close: () => {
        exec("PRAGMA wal_checkpoint(TRUNCATE);", false);
      },
    };
  }
  throw new Error("timewarp: neither node:sqlite (Node >= 22.5) nor the sqlite3 command line is available");
}

/** A table's columns, by name. */
export function columnsOf(db, table) {
  return new Set(db.all(`PRAGMA table_info(${table})`).map((c) => c.name));
}

/**
 * Applies a plan to the record at `path` (a stopped hub's `record.db`).
 * Answers what changed: `[{ kind, id, fields, columns }]` and, for events
 * ops, `{ kind: "events", row_kind, row_id, events }`. A row the plan
 * names that is not there throws: a warp never silently does nothing.
 */
export function applyWarp(path, plan, { now = Date.now(), prefer = null } = {}) {
  const ops = resolvePlan(plan, now);
  const db = openRecord(path, { prefer });
  const done = [];
  try {
    // The hub's transcripts sit beside its record: attached, so a plan that writes both commits (or rolls back) as one.
    const said = ops.some((op) => op.kind === "transcript") ? attachTranscripts(db, join(dirname(path), "transcripts.db")) : null;
    // Every op is checked before any is written: a plan that cannot apply whole leaves the record as it was.
    const inserting = new Set();
    for (const op of ops) {
      if (op.kind === "events") continue;
      if (op.kind === "transcript") {
        if (!op.thread || !op.member || !String(op.text ?? "").trim() || !Number.isFinite(op.at)) throw new Error("timewarp: a transcript message needs its thread, member, text and time");
        if (said.all("SELECT turn_open FROM tx.thread WHERE thread = ?", op.thread).some((r) => Number(r.turn_open))) throw new Error(`timewarp: thread ${op.thread} has a turn open in its transcript`);
        continue;
      }
      if (op.kind === "insert") {
        const key = `${op.row_kind}:${op.id}`;
        if (inserting.has(key) || db.all(`SELECT id FROM ${tableOf(op.row_kind)} WHERE id = ?`, op.id).length) throw new Error(`timewarp: ${op.row_kind} ${op.id} is already in ${path}`);
        inserting.add(key);
        continue;
      }
      const row = db.all(`SELECT body FROM ${tableOf(op.kind)} WHERE id = ? AND gone = 0`, op.id)[0];
      if (!row) throw new Error(`timewarp: no ${op.kind} ${op.id} in ${path}`);
      try {
        warpBody(JSON.parse(row.body), op.set);
      } catch (err) {
        throw new Error(`timewarp: ${op.kind} ${op.id} has ${err.message}`);
      }
    }
    // One transaction where the backend holds one connection (node:sqlite); the CLI's statements are each their own.
    const tx = db.backend === "node";
    if (tx) db.run("BEGIN IMMEDIATE");
    try {
      applyOps(db, ops, done, path, said);
      if (tx) db.run("COMMIT");
    } catch (err) {
      if (tx) db.run("ROLLBACK");
      throw err;
    }
  } finally {
    db.close();
  }
  return done;
}

/** The ops of a checked plan, written. */
function applyOps(db, ops, done, path, said) {
  {
    const cols = new Map();
    for (const op of ops) {
      if (op.kind === "transcript") {
        done.push({ kind: "transcript", thread: op.thread, seq: appendMessage(said, op) });
        continue;
      }
      if (op.kind === "insert") {
        const table = tableOf(op.row_kind);
        if (db.all(`SELECT id FROM ${table} WHERE id = ?`, op.id).length) throw new Error(`timewarp: ${op.row_kind} ${op.id} is already in ${path}`);
        // A revision the record already reached (never one past its head): what the feed has seen stays whole.
        const rev = Number(db.all("SELECT COALESCE(MAX(rev), 0) AS rev FROM events")[0]?.rev ?? 0);
        const body = { ...op.body, id: op.id, rev, created_rev: rev };
        db.run(`INSERT INTO ${table} (id, rev, created_rev, gone, body) VALUES (?, ?, ?, 0, ?)`, op.id, rev, rev, JSON.stringify(body));
        done.push({ kind: "insert", row_kind: op.row_kind, id: op.id });
        continue;
      }
      if (op.kind === "events") {
        const before = db.all("SELECT COUNT(*) AS n FROM events WHERE row_kind = ? AND row_id = ?", op.row_kind, op.row_id)[0]?.n ?? 0;
        db.run("UPDATE events SET at = at + ? WHERE row_kind = ? AND row_id = ?", op.shift, op.row_kind, op.row_id);
        done.push({ kind: "events", row_kind: op.row_kind, row_id: op.row_id, events: Number(before) });
        continue;
      }
      const table = tableOf(op.kind);
      if (!cols.has(table)) cols.set(table, columnsOf(db, table));
      const row = db.all(`SELECT body FROM ${table} WHERE id = ? AND gone = 0`, op.id)[0];
      if (!row) throw new Error(`timewarp: no ${op.kind} ${op.id} in ${path}`);
      const body = warpBody(JSON.parse(row.body), op.set);
      const derived = Object.entries(derivedColumns(op.kind, body)).filter(([c]) => cols.get(table).has(c));
      const sets = ["body = ?", ...derived.map(([c]) => `"${c}" = ?`)].join(", ");
      db.run(`UPDATE ${table} SET ${sets} WHERE id = ?`, JSON.stringify(body), ...derived.map(([, v]) => v), op.id);
      done.push({ kind: op.kind, id: op.id, fields: Object.keys(op.set ?? {}), columns: derived.map(([c]) => c) });
    }
  }
}

/**
 * The transcripts store (`transcripts.db`, `hub/src/transcripts.rs` SCHEMA)
 * attached as `tx` to a record's connection: on node:sqlite the same
 * connection (one transaction for both files); on the CLI each statement
 * attaches it for itself.
 */
function attachTranscripts(db, file) {
  if (!existsSync(file)) throw new Error(`timewarp: no transcripts store at ${file}`);
  if (db.backend === "node") {
    db.run("ATTACH DATABASE ? AS tx", file);
    return db;
  }
  const pre = `ATTACH DATABASE ${bindLiterals("?", [file])} AS tx; `;
  return { backend: "cli", all: (sql, ...p) => db.all(pre + sql, ...p), run: (sql, ...p) => db.run(pre + sql, ...p) };
}

/** An owner's message as a transcript piece body, as the hub writes one (`BodyRef`: the entry alone, no turn mark). */
export const messageBody = (member, text) => JSON.stringify({ entry: { kind: "message", from: { kind: "member", member }, text } });

/**
 * Appends an owner's message to a thread's transcript, as the hub's own
 * store writes one (`transcripts.rs` `seed`): the thread's row made if it
 * has none (`created`, its last piece, line and time, no turn open, nothing
 * told), else its counters moved on; the piece a closed block of its own.
 * Answers the piece's number.
 */
function appendMessage(db, op) {
  const line = String(op.text).split("\n").find((l) => l.trim())?.trim().slice(0, 200) ?? "";
  let row = db.all("SELECT id, last_seq FROM tx.thread WHERE thread = ?", op.thread)[0];
  let seq = 1;
  let block = 1;
  if (!row) {
    db.run("INSERT INTO tx.thread (thread, created, last_seq, last_line, last_at, turn_open, told_seq) VALUES (?, 1, 1, ?, ?, 0, 0)", op.thread, line, op.at);
    row = db.all("SELECT id, last_seq FROM tx.thread WHERE thread = ?", op.thread)[0];
  } else {
    seq = Number(row.last_seq) + 1;
    block = Number(db.all("SELECT COALESCE(MAX(block), 0) AS b FROM tx.piece WHERE t = ?", row.id)[0]?.b ?? 0) + 1;
    db.run("UPDATE tx.thread SET last_seq = ?, last_line = ?, last_at = MAX(COALESCE(last_at, 0), ?) WHERE id = ?", seq, line, op.at, row.id);
  }
  db.run("INSERT INTO tx.piece (t, seq, at, block, open, body) VALUES (?, ?, ?, ?, 0, ?)", row.id, seq, op.at, block, messageBody(op.member, op.text));
  return seq;
}

/** A member's message in a thread's transcript, `ago` ms ago (an owner's words a discussion holds). */
export const ownerMessage = (thread, { member, text, at }) => ({ kind: "transcript", thread, member, text, at });

/** One row's body and indexed columns as the record holds them now (tests, and a run's evidence). */
export function readRow(path, kind, id, { prefer = null } = {}) {
  const db = openRecord(path, { prefer });
  try {
    const row = db.all(`SELECT * FROM ${tableOf(kind)} WHERE id = ?`, id)[0];
    if (!row) return null;
    return { ...row, body: JSON.parse(row.body) };
  } finally {
    db.close();
  }
}

// ------------------------------------------------------------------ plan builders

/** A claim idle since `idleMs` ago, claimed `claimedMs` ago, counted through `checkIns` stalled check-ins. */
export function staleClaim(id, { idleMs, claimedMs = idleMs, checkIns = 0, nudgedMs = null, leaseInMs = 2 * HOUR } = {}) {
  return {
    kind: "item",
    id,
    set: {
      "claim.active_at": { ago: idleMs },
      "claim.claimed_at": { ago: claimedMs },
      "claim.idle_check_ins": checkIns || null,
      "claim.nudged_at": nudgedMs == null ? null : { ago: nudgedMs },
      "claim.lease_until": { in: leaseInMs },
    },
  };
}

/**
 * A project due for a periodic check-in on the eval hub's first tick: its
 * beat and last check-in `sinceMs` ago (its last Horizon check `horizonMs`
 * ago), its heartbeat back to `heartbeatMins` (seeding turned it off), the
 * inactive skip as asked, and optionally its check-in ledger.
 */
export function dueProject(id, { sinceMs = 2 * HOUR, horizonMs = sinceMs, heartbeatMins = null, skipWhenInactive = null, ledger = undefined } = {}) {
  const set = {
    hive_beat_at: { ago: sinceMs },
    last_check_in_at: { ago: sinceMs },
    last_horizon_check_at: { ago: horizonMs },
    "settings.hive_heartbeat_mins": heartbeatMins,
    // Memory indexes the project's transcripts from its start: a backdated owner message is never filtered out as before it.
    "settings.memory.since": null,
    check_in: null,
    periodic_pending: null,
    dispatch_pending: null,
  };
  if (skipWhenInactive != null) set["settings.hive_check_in_skip_when_inactive"] = skipWhenInactive;
  if (ledger !== undefined) set.check_in_ledger = ledger;
  return { kind: "project", id, set };
}

/**
 * The next periodic check-in due, and nothing else (a later tick): only the
 * beat moves back past the heartbeat, so what the last check-in left (its
 * ledger, its nudges, `last_check_in_at`) carries forward as it is. The
 * finished check-in's pointer is cleared so the next one opens fresh.
 */
export function nextBeat(id, { ago = 11 * MINUTE } = {}) {
  return { kind: "project", id, set: { hive_beat_at: { ago }, check_in: null } };
}

/** A thread a member last wrote in `ago` ms ago (`last_member_at`, #30522; `joined_at` on every build). */
export function memberThread(id, { ago }) {
  return { kind: "thread", id, set: { last_member_at: { ago }, joined_at: { ago } } };
}

/**
 * A member's discussion as a quiet one: the member wrote in it `ago` ms ago
 * and no turn ran since (no queued message, no last turn), so it wakes no
 * check-in by its own activity.
 */
export function quietDiscussion(id, { ago }) {
  return { kind: "thread", id, set: { last_member_at: { ago }, joined_at: { ago }, queued: [], last_turn: null, turn: null } };
}

/** A run id derived from its routine and place in a fixture (`run_` and 26 Crockford digits, deterministic). */
export function fixtureRunId(routine, n) {
  const digits = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const bytes = createHash("sha256").update(`${routine}#${n}`).digest();
  let out = "0";
  for (let i = 0; out.length < 26; i++) out += digits[bytes[i] % 32];
  return `run_${out}`;
}

/**
 * A routine as the hub leaves one that failed `failures` runs in a row
 * (`reduce/routine.rs`: at `ROUTINE_FAILURES_ASK` = 3 an on routine turns
 * off): its state, count and last start, and its failed run rows, newest
 * `ago` ms ago, `every` ms apart, each with its error, so a check-in has
 * something real to diagnose. Answers a list of plan ops.
 */
export function failingRoutine(id, { failures = 3, ago = 2 * HOUR, every = HOUR, state = "off", error = "the run failed" } = {}) {
  const runs = Array.from({ length: failures }, (_, n) => {
    const startedAgo = ago + (failures - 1 - n) * every;
    return { kind: "insert", row_kind: "run", id: fixtureRunId(id, n), body: { routine: id, started: { ago: startedAgo }, ended: { ago: startedAgo - MINUTE }, result: "failed", error, summary: "" } };
  });
  return [{ kind: "routine", id, set: { failures, last_started: { ago }, state, next_at: null, pending: null } }, ...runs];
}

/** Every event of a row moved `ms` into the past (the record's own clock of when it happened). */
export const shiftEvents = (rowKind, rowId, ms) => ({ kind: "events", row_kind: rowKind, row_id: rowId, shift: -Math.abs(ms) });

/**
 * What a booted hub's rows should show of a resolved plan, and what they
 * don't: for each field a row op set, its value read back from `rows` (by
 * kind, as `getRows` lists them). A field a build does not know
 * (`HORIZON_FIELDS`) and reads as absent is `unknown`, never a mismatch;
 * an inserted row must be there. Answers `{ checked, mismatches, unknown }`.
 */
/** Fields serde leaves out when they hold their default (`skip_serializing_if`): read back as absent, they hold it. */
export const SERDE_DEFAULTS = Object.freeze({ project: { "settings.hive_check_in_skip_when_inactive": true } });

/** The first path at which two JSON values differ (object keys in any order), or null when they are equal. */
export function firstDiff(want, got, at = "") {
  if (want === got) return null;
  if (want == null || got == null || typeof want !== "object" || typeof got !== "object" || Array.isArray(want) !== Array.isArray(got)) return at || "(value)";
  if (Array.isArray(want)) {
    if (want.length !== got.length) return `${at}.length`;
    for (let i = 0; i < want.length; i++) {
      const d = firstDiff(want[i], got[i], `${at}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  for (const k of new Set([...Object.keys(want), ...Object.keys(got)])) {
    const d = firstDiff(want[k], got[k], at ? `${at}.${k}` : k);
    if (d) return d;
  }
  return null;
}

export function verifyReadback(plan, rows) {
  const out = { checked: 0, mismatches: [], unknown: [] };
  const find = (kind, id) => (rows?.[kind] ?? []).find((r) => r?.id === id) ?? null;
  for (const op of plan ?? []) {
    if (op.kind === "events" || op.kind === "transcript") continue;
    if (op.kind === "insert") {
      out.checked += 1;
      if (!find(op.row_kind, op.id)) out.mismatches.push(`${op.row_kind} ${op.id}: the inserted row is not there`);
      continue;
    }
    const row = find(op.kind, op.id);
    if (!row) {
      out.mismatches.push(`${op.kind} ${op.id}: not listed`);
      continue;
    }
    for (const [path, want] of Object.entries(op.set ?? {})) {
      // Transient state the hub rewrites as it boots (its check-in pointer, its pending marks) is not read back.
      if (["check_in", "periodic_pending", "dispatch_pending", "turn", "pending", "next_at"].includes(path)) continue;
      const read = getPath(row, path);
      const got = read === undefined && path in (SERDE_DEFAULTS[op.kind] ?? {}) ? SERDE_DEFAULTS[op.kind][path] : read;
      out.checked += 1;
      const empty = (v) => v == null || (Array.isArray(v) && v.length === 0) || (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0);
      const diff = empty(want) ? (empty(got) ? null : "(value)") : firstDiff(want, got);
      if (!diff) continue;
      if (got === undefined && (HORIZON_FIELDS[op.kind] ?? []).includes(path)) out.unknown.push(`${op.kind}.${path}`);
      else out.mismatches.push(`${op.kind} ${op.id} ${path}${diff === "(value)" ? "" : ` at ${diff}`}: want ${JSON.stringify(diff === "(value)" ? want : getPath(want, diff.replace(/\[(\d+)\]/g, ".$1")))?.slice(0, 120)}, got ${JSON.stringify(diff === "(value)" ? got : getPath(got, diff.replace(/\[(\d+)\]/g, ".$1")))?.slice(0, 120)}`);
    }
  }
  return out;
}
