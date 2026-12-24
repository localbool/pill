// A deterministic simulation (anomalyco/tear, `tear test`) of the whole sync client: the real `Engine` (`engine.ts`)
// keeping its copy in the real `IdbDisk` (`disk.ts`) over `fake-indexeddb` (a fresh database factory each trial),
// talking to a made-up hub over a made-up WebSocket, all on tear's virtual clock (`clock: "virtual"`), so every timer,
// `Date.now` and `Math.random` the engine reads is tear's and a run replays exactly.
//
// The hub is the test's world: an authoritative store of thread rows (`thr_03100000000000000000000000`..`thr_03300000000000000000000000`), and of notices and items
// (`ntc_1`, `ntc_2`, `itm_03100000000000000000000000`, `itm_03200000000000000000000000`), that applies `thread.rename` (refusing a title of `bad`, or a thread it does
// not hold), keeps the ids it applied (a command sent again is answered `again`, never applied twice), answers `done`
// at once and sends what changed in batches when the test ticks it, a whole catch-up on each hello, pages of threads,
// notices and items (`threads_page`, `notices_page`, `items_page`, read at its revision now and answered later), and
// thread rows by id (`got`). What it sends waits in a queue the test delivers from, a frame or all at a time; the
// test also renames and removes threads and changes notices behind the device's back, sends a batch that skips a
// revision (`gap`), drops the line, takes the hub down, says it is updating (`bye` with why `updating`, then down
// until it is brought up, its `/healthz` answering a schema migration that moves on meanwhile: a fake `healthz` of
// the test's, on tear's clock), and restarts the device cold from what it saved. The last step of every trial is a
// drain, so what is held after one is checked in every trial that runs to its end.
//
// What it holds the engine to:
//   - no-phantom: what the page reads of a thread is the copy's, or a rename made on this device and not refused: a
//     refused rename never shows, nor one of a thread that is gone.
//   - no-double-send: one connection never carries the same command twice.
//   - converged (after a drain: the hub up, everything ticked and delivered): the copy's digest is the hub's (thread
//     rows held cut compared cut), at the hub's revision, and every thread reads as the hub holds it.
//   - durable: every command made and not refused was applied by the hub, once, across drops, gaps and cold restarts.
//   - applied-once (every step): every command id the hub applied is one the page made (a command sent again under
//     a new id would be a second effect the hub's id check cannot see), and none was applied more than once.
//   - every-answered: after a drain, every command made has been answered to the page.
//   - converged also holds the engine to no longer saying the hub updates once a drain welcomed it again.
//
// Planted bug (`--plant-bug`): `outbox-not-kept`, a disk that never writes a command down (`putCommand` does nothing),
// so a command made offline is lost when the device restarts. It breaks durable.
//
//   bash pill/scripts/tear-run.sh test pill/client/sync/test/engine-dst.tear.ts --runs 200
//   bash pill/scripts/tear-run.sh test pill/client/sync/test/engine-dst.tear.ts --plant-bug

import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";

import { assert, choice, expect, host, test, type Choice, type HostCtx } from "@anomaly/tear/mbt";

import type { Copy } from "../src/copy.js";
import { IdbDisk } from "../src/disk.js";
import type { Waiting } from "../src/disk.js";
import { digest } from "../src/digest.js";
import { Engine } from "../src/engine.js";
import { VERSION, WORKING_SET_FEATURE, cut } from "../src/frames.js";
import type { Change, ClientFrame, Row } from "../src/frames.js";
import type { ToPage, ToWorker } from "../src/protocol.js";

const BUG = "outbox-not-kept";
const URL_ = "wss://hub.example.com/";
const KEY = "hpk_0123456789abcdef0123";
const MEMBER = "mem_01JD0000000000000000000003";
const THREADS = ["thr_03100000000000000000000000", "thr_03200000000000000000000000", "thr_03300000000000000000000000"] as const;
const TITLES = ["A", "B", "bad"] as const;
const OPEN_MS = 20;

/** The planted bug: a disk that keeps no command, so the outbox is lost with the page. */
class OutboxNotKept extends IdbDisk {
  override async putCommand(_command: Waiting): Promise<void> {}
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function message(frame: object): ArrayBuffer {
  const body = encoder.encode(JSON.stringify(frame));
  const out = new Uint8Array(body.length + 2);
  out[0] = VERSION;
  out.set(body, 2);
  return out.buffer;
}

/** The authoritative hub: its rows at each revision, the changes made, and the commands it applied. */
class Hub {
  rev = 1;
  rows = new Map<string, Row>();
  readonly log: Array<{ rev: number; change: Change }> = [];
  /** Command ids applied, with the revision they made. */
  readonly applied = new Map<string, number>();
  /** How many times each command was applied (never more than once). */
  readonly effects = new Map<string, number>();
  /** Notices and items, by `kind:id`: in the catch-up and in batches, and read a page at a time. */
  readonly others = new Map<string, { kind: "notice" | "item"; row: Row }>();
  up = true;
  conn: Conn | null = null;
  made = 0;

  write(row: Row): void {
    const rev = ++this.rev;
    const held = this.rows.get(row.id as string);
    const next: Row = { ...row, rev, created_rev: (held?.created_rev as number | undefined) ?? rev };
    this.rows.set(row.id as string, next);
    this.log.push({ rev, change: { change: "put", row: { kind: "thread", row: next } } });
  }

  writeOther(kind: "notice" | "item", row: Row): void {
    const rev = ++this.rev;
    const key = `${kind}:${String(row.id)}`;
    const held = this.others.get(key);
    const next: Row = { ...row, rev, created_rev: (held?.row.created_rev as number | undefined) ?? rev };
    this.others.set(key, { kind, row: next });
    this.log.push({ rev, change: { change: "put", row: { kind, row: next } } });
  }

  /** Every row the hub holds, as a frame carries them. */
  all(): Array<{ kind: string; row: Row }> {
    return [...[...this.rows.values()].map((row) => ({ kind: "thread", row })), ...this.others.values()];
  }

  remove(id: string): void {
    if (!this.rows.has(id)) return;
    const rev = ++this.rev;
    this.rows.delete(id);
    this.log.push({ rev, change: { change: "gone", row: { kind: "thread", id }, rev } });
  }

  thread(id: string, title: string): Row {
    return { id, project: null, title, state: "asleep", origin: { kind: "member", member: MEMBER }, pinned: false, last_at: 1_767_225_600_000, body: `whole ${id}` };
  }
}

/** One connection's far end: what the hub has queued for it, and what it heard. */
interface Conn {
  sock: FakeSocket;
  out: object[];
  /** The revision the device was last sent (its catch-up, or a batch). */
  sent: number;
  cmds: string[];
}

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  binaryType = "blob";
  bufferedAmount = 0;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  conn: Conn | null = null;

  constructor(
    readonly url: string,
    private readonly hub: Hub,
  ) {
    hub.made += 1;
    setTimeout(() => {
      if (this.readyState !== 0) return;
      if (!hub.up) {
        this.readyState = 3;
        this.onclose?.({ type: "close", code: 1006, reason: "refused" });
        return;
      }
      // The hub serves one connection: a new one ends the old.
      hub.conn?.sock.drop();
      this.conn = { sock: this, out: [], sent: 0, cmds: [] };
      hub.conn = this.conn;
      this.readyState = 1;
      this.onopen?.({ type: "open" });
    }, OPEN_MS);
  }

  send(data: Uint8Array): void {
    if (this.readyState !== 1 || !this.conn) throw new Error("not open");
    if (data[1] !== 0) return;
    const frame = JSON.parse(decoder.decode(data.subarray(2))) as ClientFrame;
    serve(this.hub, this.conn, frame);
  }

  /** The hub sends what it queued, `n` frames (all by default). */
  deliver(n = Infinity): void {
    while (n-- > 0 && this.readyState === 1 && this.conn?.out.length) this.onmessage?.({ data: message(this.conn.out.shift()!) });
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    setTimeout(() => this.onclose?.({ type: "close", code, reason }), 0);
  }

  drop(): void {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    if (this.hub.conn === this.conn) this.hub.conn = null;
    setTimeout(() => this.onclose?.({ type: "close", code: 1006, reason: "dropped" }), 0);
  }
}

/** The hub answering one frame from the device. */
function serve(hub: Hub, conn: Conn, frame: ClientFrame): void {
  switch (frame.t) {
    case "hello":
      conn.out.push(
        { t: "welcome", member: MEMBER, rev: hub.rev, batch_ms: 100, screenful: 400, warm_most: 64, version: 1, features: ["catch_up_parts", WORKING_SET_FEATURE], hub_key: KEY },
        { t: "rows", reset: ["core", "open", "threads"], changes: hub.all().map((row) => ({ change: "put", row })) },
        { t: "caught_up", rev: hub.rev },
      );
      conn.sent = hub.rev;
      return;
    case "ping":
      // Keepalives and read receipts are answered at once, beside the queue.
      setTimeout(() => conn.sock.readyState === 1 && conn.sock.onmessage?.({ data: message({ t: "pong", n: frame.n }) }), 0);
      return;
    case "cmd": {
      conn.cmds.push(frame.id);
      const done = hub.applied.get(frame.id);
      if (done !== undefined) {
        conn.out.push({ t: "done", id: frame.id, rev: done, output: {}, again: true });
        return;
      }
      const a = (frame.args ?? {}) as { thread?: string; title?: string };
      const row = a.thread ? hub.rows.get(a.thread) : undefined;
      if (frame.name !== "thread.rename" || !row || a.title === "bad") {
        conn.out.push({ t: "refused", id: frame.id, reason: "not taken", rejected: { why: "invalid" } });
        return;
      }
      hub.write({ ...row, title: a.title ?? "" });
      hub.applied.set(frame.id, hub.rev);
      hub.effects.set(frame.id, (hub.effects.get(frame.id) ?? 0) + 1);
      conn.out.push({ t: "done", id: frame.id, rev: hub.rev, output: {} });
      return;
    }
    case "get": {
      const what = (frame as { what?: string }).what;
      if (what === "threads_page") {
        const rows = [...hub.rows.values()].map((row) => ({ kind: "thread", row: cut(row) }));
        conn.out.push({ t: "threads_page", req: frame.req, rev: hub.rev, rows, total: rows.length, has_more: false });
      } else if (what === "notices_page" || what === "items_page") {
        const kind = what === "notices_page" ? "notice" : "item";
        const rows = [...hub.others.values()].filter((o) => o.kind === kind);
        conn.out.push({ t: what, req: frame.req, rev: hub.rev, rows, total: rows.length, has_more: false });
      } else {
        const ids = ((frame as { threads?: string[] }).threads ?? []).filter((id) => hub.rows.has(id));
        conn.out.push({ t: "got", req: frame.req, rev: hub.rev, rows: ids.map((id) => ({ kind: "thread", row: hub.rows.get(id)! })) });
      }
      return;
    }
    default:
      return;
  }
}

/** A batch of everything changed since the connection was last sent to. */
function tick(hub: Hub, gap = false): void {
  const conn = hub.conn;
  if (!conn || conn.sock.readyState !== 1) return;
  if (gap) {
    // A batch from past where the device is: it must not be built on.
    conn.out.push({ t: "rows", from: conn.sent + 1, to: hub.rev + 1, changes: [] });
    return;
  }
  if (conn.sent >= hub.rev) return;
  conn.out.push({ t: "rows", from: conn.sent, to: hub.rev, changes: hub.log.filter((l) => l.rev > conn.sent).map((l) => l.change) });
  conn.sent = hub.rev;
}

interface Made {
  id: string;
  thread: string;
  title: string;
}

interface App {
  hub: Hub;
  engine: Engine;
  factory: IDBFactory;
  bug: boolean;
  clock: NonNullable<HostCtx["clock"]>;
  /** Every command made, and what the page was answered for each (`true`: taken, `false`: refused). */
  made: Made[];
  answers: Record<string, boolean>;
  next: number;
  pages: number;
  /** Which page each page request asked for, and how many of each the page was answered. */
  asked: Map<number, Paged>;
  paged: Record<Paged, number>;
  restarts: number;
  /** How many times the fake `/healthz` was asked, and whether the last action was a drain. */
  probes: number;
  drained: boolean;
}

type Paged = "threads" | "notices" | "items";
const PAGED: readonly Paged[] = ["threads", "notices", "items"];

type Act =
  | { op: "rename"; thread: string; title: string }
  | { op: "hubRename"; thread: string; title: string }
  | { op: "hubGone"; thread: string }
  | { op: "tick" }
  | { op: "deliver"; all: boolean }
  | { op: "gap" }
  | { op: "page"; what: Paged }
  | { op: "hubNotice"; id: string }
  | { op: "bye" }
  | { op: "drop" }
  | { op: "hubUp"; up: boolean }
  | { op: "advance"; ms: number }
  | { op: "restart" }
  | { op: "drain" };

type Reply =
  | {
      op: "drain";
      engine: { rev: number; digest: string; catching: boolean };
      hub: { rev: number; digest: string };
      reads: Record<string, Row | null>;
      want: Record<string, Row | null>;
      lost: string[];
      unanswered: string[];
      updating: boolean;
    }
  | null;

interface Snap {
  /** What the page reads of each thread, and what the copy holds. */
  reads: Record<string, string | null>;
  held: Record<string, string | null>;
  made: Made[];
  answers: Record<string, boolean>;
  /** Command ids one connection heard twice. */
  doubled: string[];
  open: boolean;
  queued: number;
  hubUp: boolean;
  waiting: number;
  /** Command ids the hub applied that the page never made, and those applied more than once. */
  strangers: string[];
  twice: string[];
  /** The engine says the hub updates (`status.updating`); the fake `/healthz` asks so far. */
  updating: boolean;
  probes: number;
  paged: Record<Paged, number>;
  restarts: number;
  drained: boolean;
}

function makeEngine(app: App): Engine {
  const Disk = app.bug ? OutboxNotKept : IdbDisk;
  const engine = new Engine({
    url: URL_,
    token: "pd_token",
    disk: new Disk("dst", app.factory),
    post: (m: ToPage) => {
      if (m.op === "answer") app.answers[m.answer.id] = m.answer.ok;
      if (m.op === "reply" && app.asked.has(m.req)) {
        // Answered: a page that came. A `failed` reply (offline, the line dropped) is an answer, not a page.
        if (m.failed === undefined) app.paged[app.asked.get(m.req)!] += 1;
        app.asked.delete(m.req);
      }
    },
    socket: class extends FakeSocket {
      constructor(url: string) {
        super(url, app.hub);
      }
    } as unknown as typeof WebSocket,
    locks: null,
    // The hub's `/healthz` while it swaps, on tear's clock: healthy once it is up again; until then a schema migration
    // whose step moves on every other ask (which keeps the engine waiting rather than taking the hub as gone).
    healthz: async () => {
      app.probes += 1;
      return app.hub.up ? { ok: true } : { ok: false, phase: "migrating_schema", step: app.probes >> 1, total: 64 };
    },
    probeEvery: 250,
    waitUpdating: 500,
    updatingMost: 4_000,
    saveEvery: 50,
    waitFirst: 100,
    waitMost: 2_000,
    dialMost: 3_000,
    workingSet: true,
    whole: true,
    hubKey: KEY,
  });
  void engine.start();
  return engine;
}

function title(row: Row | undefined): string | null {
  return row ? String(row.title) : null;
}

/** The hub's rows as the copy should hold them: cut where the copy holds them cut. */
function wanted(hub: Hub, slim: readonly string[]): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const [id, row] of hub.rows) out.set(id, slim.includes(id) ? cut(row) : row);
  return out;
}

/** Every row the copy should hold, as `digest` takes them: threads as `wanted`, notices and items whole. */
function wantedRows(hub: Hub, slim: readonly string[]): Array<[string, string, Row]> {
  return [
    ...[...wanted(hub, slim)].map(([id, row]): [string, string, Row] => ["thread", id, row]),
    ...[...hub.others.values()].map(({ kind, row }): [string, string, Row] => [kind, String(row.id), row]),
  ];
}

const engineHost = host<App, Act, Reply, Snap>({
  clock: "virtual",
  open(ctx) {
    const hub = new Hub();
    hub.write(hub.thread("thr_03100000000000000000000000", "one"));
    hub.write(hub.thread("thr_03200000000000000000000000", "two"));
    hub.writeOther("notice", { id: "ntc_1", project: null, title: "first", at: 1_767_225_600_000 });
    hub.writeOther("notice", { id: "ntc_2", project: null, title: "second", at: 1_767_225_600_001 });
    hub.writeOther("item", { id: "itm_03100000000000000000000000", project: null, title: "do one", state: "ready" });
    hub.writeOther("item", { id: "itm_03200000000000000000000000", project: null, title: "do two", state: "ready" });
    const app = {
      hub,
      factory: new IDBFactory(),
      bug: ctx.bug === BUG,
      clock: ctx.clock!,
      made: [],
      answers: {},
      next: 0,
      pages: 0,
      asked: new Map(),
      paged: { threads: 0, notices: 0, items: 0 },
      restarts: 0,
      probes: 0,
      drained: false,
    } as unknown as App;
    app.engine = makeEngine(app);
    return app;
  },
  async act(app, a) {
    const conn = app.hub.conn;
    app.drained = a.op === "drain";
    switch (a.op) {
      case "rename": {
        const id = `c${app.next++}`;
        app.made.push({ id, thread: a.thread, title: a.title });
        app.engine.command(id, "thread.rename", { thread: a.thread, title: a.title });
        return null;
      }
      case "hubRename": {
        const row = app.hub.rows.get(a.thread);
        app.hub.write(row ? { ...row, title: a.title } : app.hub.thread(a.thread, a.title));
        return null;
      }
      case "hubGone":
        app.hub.remove(a.thread);
        return null;
      case "tick":
        tick(app.hub);
        return null;
      case "deliver":
        conn?.sock.deliver(a.all ? Infinity : 1);
        return null;
      case "gap":
        tick(app.hub, true);
        return null;
      case "page": {
        const req = ++app.pages;
        app.asked.set(req, a.what);
        app.engine.handle({ op: `${a.what}_page`, req, query: { limit: 50 } } as ToWorker);
        return null;
      }
      case "hubNotice": {
        const held = app.hub.others.get(`notice:${a.id}`);
        app.hub.writeOther("notice", { ...(held?.row ?? { id: a.id, project: null, at: 1_767_225_600_002 }), title: `N${app.hub.rev}` });
        return null;
      }
      case "bye":
        // The hub swaps its binary: it says so, closes the line and is down until brought up (or drained).
        if (conn && conn.sock.readyState === 1) {
          conn.sock.onmessage?.({ data: message({ t: "bye", why: "updating", reason: "the hub is updating to 0.3.0", to: "0.3.0" }) });
          app.hub.up = false;
          conn.sock.drop();
        }
        return null;
      case "drop":
        conn?.sock.drop();
        return null;
      case "hubUp":
        app.hub.up = a.up;
        if (!a.up) conn?.sock.drop();
        return null;
      case "advance":
        await app.clock.advanceMs(a.ms);
        return null;
      case "restart":
        // The page goes away and comes back: what the engine saved is all the next one has.
        app.engine.stop();
        await app.clock.advanceMs(100);
        app.restarts += 1;
        app.engine = makeEngine(app);
        return null;
      case "drain": {
        app.hub.up = true;
        for (let i = 0; i < 8; i++) {
          await app.clock.advanceMs(i === 0 ? 50 : 2_500);
          tick(app.hub);
          app.hub.conn?.sock.deliver();
          await app.clock.advanceMs(200);
          app.hub.conn?.sock.deliver();
        }
        const d = app.engine.digest();
        const want = wanted(app.hub, d.slim);
        const reads: Record<string, Row | null> = {};
        const wantRows: Record<string, Row | null> = {};
        for (const t of THREADS) {
          reads[t] = app.engine.read("thread", t) ?? null;
          wantRows[t] = want.get(t) ?? null;
        }
        const taken = app.made.filter((m) => app.answers[m.id] !== false);
        app.drained = true;
        return {
          op: "drain",
          engine: { rev: d.rev, digest: d.digest, catching: d.catching },
          hub: { rev: app.hub.rev, digest: digest(wantedRows(app.hub, d.slim)).digest },
          reads,
          want: wantRows,
          lost: taken.filter((m) => !app.hub.applied.has(m.id)).map((m) => m.id),
          unanswered: app.made.filter((m) => app.answers[m.id] === undefined).map((m) => m.id),
          updating: app.engine.updating !== null,
        };
      }
    }
  },
  observe(app) {
    const reads: Record<string, string | null> = {};
    const held: Record<string, string | null> = {};
    for (const t of THREADS) {
      reads[t] = title(app.engine.read("thread", t));
      held[t] = title((app.engine as unknown as { copy: Copy }).copy.get("thread", t));
    }
    const conn = app.hub.conn;
    const doubled = conn ? conn.cmds.filter((id, i) => conn.cmds.indexOf(id) !== i) : [];
    const stats = app.engine.stats();
    const made = new Set(app.made.map((m) => m.id));
    return {
      reads,
      held,
      made: app.made.map((m) => ({ ...m })),
      answers: { ...app.answers },
      doubled,
      open: conn !== null && conn.sock.readyState === 1,
      queued: conn?.out.length ?? 0,
      hubUp: app.hub.up,
      waiting: stats.waiting,
      strangers: [...app.hub.applied.keys()].filter((id) => !made.has(id)),
      twice: [...app.hub.effects].filter(([, n]) => n > 1).map(([id]) => id),
      updating: app.engine.updating !== null,
      probes: app.probes,
      paged: { ...app.paged },
      restarts: app.restarts,
      drained: app.drained,
    };
  },
  close(app) {
    app.engine.stop();
  },
});

const MAX_STEPS = 22;

export default test<Act, undefined, { engine: typeof engineHost }>({
  id: "engine-dst",
  description: "The engine converges on the hub through commands, drops, gaps, pages, updates and cold restarts, keeping its outbox and showing no phantom",
  maxSteps: MAX_STEPS,
  bug: BUG,
  hosts: { engine: engineHost },
  // Floors well under what --runs 200 sees (the labels are collected in `check`), so a scenario that stops being
  // reached fails the run rather than passing quietly.
  // Measured at --runs 200 (job_01MA5XT2H5NQ2Y9E670P8H7RXM): drained 100%, line open 100%, commands waiting 100%,
  // hub updating 20%, healthz asked 19%, restarted 42.5%. Pages answered with a page (a `failed` reply is no page),
  // measured at --runs 200 (job_01MA61GRREEGZMJ7W251ADW3CF): threads 18%, notices 13%, items 11.5%; each floor about
  // 3 standard deviations under its share (sqrt(p(1-p)/200)), so it trips when a page stops coming, not by chance.
  // tear 0.4.0 matches a `cover` key against labels collected without a category, so a covered label is collected
  // bare (`w.collect(label)`) in `check`.
  cover: {
    drained: 95,
    "line open": 90,
    "commands waiting": 90,
    "hub updating": 8,
    "healthz asked": 8,
    "threads page answered": 9,
    "notices page answered": 5,
    "items page answered": 4,
    restarted: 25,
  },

  choices(w): Choice<Act>[] {
    // The last step is a drain, always: converged, durable and every-answered are checked in every trial.
    if (w.step >= MAX_STEPS - 1) return [choice<Act>({ op: "drain" })];
    const s = w.snapshots.engine;
    const out: Choice<Act>[] = [];
    for (const thread of THREADS) {
      for (const t of TITLES) out.push(choice<Act>({ op: "rename", thread, title: t }, t === "bad" ? 1 : 2));
      out.push(choice<Act>({ op: "hubRename", thread, title: "H" }, 1), choice<Act>({ op: "hubGone", thread }, 1));
    }
    if (s.open) {
      out.push(choice<Act>({ op: "tick" }, 3), choice<Act>({ op: "gap" }, 1), choice<Act>({ op: "drop" }, 1), choice<Act>({ op: "bye" }, 1));
      for (const what of PAGED) out.push(choice<Act>({ op: "page", what }, what === "threads" ? 2 : 1));
      if (s.queued > 0) out.push(choice<Act>({ op: "deliver", all: false }, 4), choice<Act>({ op: "deliver", all: true }, 3));
    }
    out.push(choice<Act>({ op: "hubUp", up: !s.hubUp }, 1), choice<Act>({ op: "hubNotice", id: "ntc_2" }, 1));
    for (const ms of [OPEN_MS, 500, 5_000]) out.push(choice<Act>({ op: "advance", ms }, ms === OPEN_MS ? 3 : 2));
    out.push(choice<Act>({ op: "restart" }, 1), choice<Act>({ op: "drain" }, 1));
    return out;
  },
  act(w, a) {
    w.hosts.engine.send(a);
  },
  reply(_w, _sent, reply) {
    const r = reply as Reply;
    if (!r) return;
    assert(r.lost.length === 0, "durable", `commands made and never applied by the hub: ${r.lost.join(", ")}`);
    assert(r.unanswered.length === 0, "every-answered", `commands never answered: ${r.unanswered.join(", ")}`);
    assert(!r.engine.catching, "converged", "still catching up after a drain");
    assert(!r.updating, "converged", "still saying the hub updates after a drain welcomed it again");
    expect(r.engine.rev, "converged").toEqual(r.hub.rev);
    expect(r.engine.digest, "converged").toEqual(r.hub.digest);
    expect(r.reads, "converged").toEqual(r.want);
  },
  check(w) {
    const s = w.snapshots.engine;
    for (const t of THREADS) {
      const read = s.reads[t] ?? null;
      if (read === null || read === s.held[t]) continue;
      const pending = s.made.filter((m) => m.thread === t && s.answers[m.id] !== false).map((m) => m.title);
      assert(pending.includes(read), "no-phantom", `${t} reads "${read}", which is neither the copy's ("${String(s.held[t])}") nor a rename not refused`);
      assert(s.held[t] !== null, "no-phantom", `${t} reads "${read}" with no row in the copy`);
    }
    assert(s.doubled.length === 0, "no-double-send", `one connection carried ${s.doubled.join(", ")} twice`);
    assert(s.strangers.length === 0, "applied-once", `the hub applied ${s.strangers.join(", ")}, which the page never made (a command sent again under a new id)`);
    assert(s.twice.length === 0, "applied-once", `commands applied twice: ${s.twice.join(", ")}`);
    w.collect(s.open ? "line open" : "line closed");
    w.collect(s.waiting > 0 ? "commands waiting" : "outbox empty");
    if (s.drained) w.collect("drained");
    if (s.updating) w.collect("hub updating");
    if (s.probes > 0) w.collect("healthz asked");
    if (s.restarts > 0) w.collect("restarted");
    for (const what of PAGED) if (s.paged[what] > 0) w.collect(`${what} page answered`);
  },
});
