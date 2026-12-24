// A deterministic simulation (anomalyco/tear, `tear test`) of the sync client open in up to three tabs of one
// browser: real `Engine`s (`engine.ts`), each with its own real `IdbDisk` (`disk.ts`) connection to the one device
// database (one `fake-indexeddb` factory), and one lock manager shared by every tab (`EngineOptions.locks`, as
// `navigator.locks`: `ifAvailable` answered at once, other requests queued in order and granted as the holder lets go,
// and a tab's locks let go when the tab is gone), all talking to one made-up hub on tear's virtual clock.
//
// The tab holding the lock writes the database; the others read it at their start, keep their copy in memory, and
// queue for the lock (`hold`). The model opens tabs, closes them (`stop`: the last save, then the lock goes) and
// crashes them (the tab's code stops at once, nothing more is written, the browser lets its lock go), drops each
// tab's line, revokes the device (every line closed `4001`, the token refused from then on), and makes commands on
// any tab, and makes a takeover's read of the outbox fail once (`outboxFails`: a WebKit IndexedDB connection lost on
// resume). The hub keeps the ids it applied (a command sent again is answered `again`, never applied twice). The last
// step is a drain: a tab open (one is opened if none is, and a fresh page after a failed outbox read), the hub up,
// everything delivered.
//
// What it holds the engines to:
//   - single-writer-exclusivity (every step): only the tab holding the lock writes the database (every save, command
//     kept or dropped, outbox replaced and clear is checked against the lock manager as it is made), and at most one
//     open tab says it writes.
//   - outbox-takeover-no-loss-no-dup (after a drain): every command not refused was applied by the hub, once, if it
//     was kept on the device (written to the outbox by the writer) or its tab is still open: a writer's outbox outlives
//     its crash, taken over by the next writer. Applied once and only ever a command a tab made, at every step.
//   - signout-clears-disk-on-takeover (after a drain of a revoked device): every open tab is signed out, and the
//     database holds no rows and no commands, even when the tab that wrote it crashed before it heard.
//   - convergent-tabs (after a drain, the device not revoked): every open tab's copy is the hub's, at its revision.
//
// Real bugs it found and pins (pill/client/sync/tear.pins.json): `takeover-outbox-read-failed`: a takeover whose
// outbox read failed kept numbering its own commands from its own count, so keeping and dropping them by number
// overwrote and dropped the commands the tab gone had left on the device (and, with TEAR-W13's first outbox fix, a
// whole save then wrote over them). Fixed in `engine.ts` (`outboxPending`: nothing is kept or dropped there by number
// until a save reads it, `adoptOutbox`; `outboxRead`: a whole save writes only an outbox read whole).
//
// Planted bug (`--plant-bug`): `no-lock`, tabs given no lock manager (`locks: null`, as a browser without
// `navigator.locks`): every tab writes the database. It breaks single-writer-exclusivity.
//
//   bash pill/scripts/tear-run.sh test pill/client/sync/test/multitab-locks.tear.ts --runs 200
//   bash pill/scripts/tear-run.sh test pill/client/sync/test/multitab-locks.tear.ts --plant-bug

import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";

import { assert, choice, expect, host, test, type Choice, type HostCtx } from "@anomaly/tear/mbt";

import { IdbDisk } from "../src/disk.js";
import type { Delta, Waiting } from "../src/disk.js";
import { digest } from "../src/digest.js";
import { Engine } from "../src/engine.js";
import type { Locks } from "../src/engine.js";
import { VERSION, WORKING_SET_FEATURE } from "../src/frames.js";
import type { Change, ClientFrame, Row } from "../src/frames.js";
import type { ToPage } from "../src/protocol.js";

const BUG = "no-lock";
const URL_ = "wss://hub.example.com/";
const KEY = "hpk_0123456789abcdef0123";
const MEMBER = "mem_01JD0000000000000000000003";
const DB = "tabs";
const SLOTS = [0, 1, 2] as const;
const THREADS = ["thr_03100000000000000000000000", "thr_03200000000000000000000000"] as const;
const TITLES = ["A", "B"] as const;
const OPEN_MS = 20;

/**
 * One browser's lock manager, as `navigator.locks` grants: a free lock to the first asking, `ifAvailable` answered
 * with null when it is held, every other request queued in order. A grant lasts until the callback's promise
 * settles, or until its tab is gone (`gone`).
 */
class LockManager {
  holder: { tab: number; grant: number } | null = null;
  private queue: Array<{ tab: number; fn: (lock: unknown) => unknown }> = [];
  private grants = 0;

  for(tab: number): Locks {
    return {
      request: (_name, options, fn) => {
        if (this.holder && options.ifAvailable) return Promise.resolve().then(() => fn(null));
        return new Promise((resolve) => {
          this.queue.push({ tab, fn: (lock) => Promise.resolve(fn(lock)).then(resolve, resolve) });
          this.next();
        });
      },
    };
  }

  private next(): void {
    if (this.holder) return;
    const first = this.queue.shift();
    if (!first) return;
    const grant = ++this.grants;
    this.holder = { tab: first.tab, grant };
    void Promise.resolve()
      .then(() => first.fn({ name: "pill-sync" }))
      .then(() => this.let(grant));
  }

  private let(grant: number): void {
    if (this.holder?.grant !== grant) return;
    this.holder = null;
    this.next();
  }

  /** A tab is gone: its lock is let go, and its queued requests with it. */
  gone(tab: number): void {
    this.queue = this.queue.filter((q) => q.tab !== tab);
    if (this.holder?.tab === tab) this.let(this.holder.grant);
  }
}

/** A tab's connection to the device's database: writes made while the tab does not hold the lock are counted. */
class TabDisk extends IdbDisk {
  dead = false;
  constructor(
    factory: IDBFactory,
    private readonly tab: number,
    private readonly app: App,
  ) {
    super(DB, factory);
  }
  /** A takeover's read of the outbox fails once when the trial says so (`outboxFails`): a WebKit connection lost on resume. */
  override async loadOutbox(): Promise<Waiting[]> {
    if (this.app.outboxFails > 0) {
      this.app.outboxFails -= 1;
      this.app.outboxFailed += 1;
      throw new DOMException("The connection was lost.", "UnknownError");
    }
    return super.loadOutbox();
  }
  private writing(what: string): void {
    if (this.dead) throw new Error("the tab is gone");
    // With no lock manager (the planted bug) every tab writes: the lock is the trial's own word on who may.
    const holder = this.app.locks.holder?.tab ?? null;
    if (holder !== this.tab) this.app.unlocked.push(`tab ${this.tab} ${what} while ${holder === null ? "no tab" : `tab ${holder}`} held the lock`);
  }
  override async save(delta: Delta): Promise<void> {
    this.writing("saved");
    return super.save(delta);
  }
  override async putCommand(command: Waiting): Promise<void> {
    this.writing("kept a command");
    await super.putCommand(command);
    if (!this.dead) this.app.kept.add(command.id);
  }
  override async dropCommand(n: number): Promise<void> {
    this.writing("dropped a command");
    return super.dropCommand(n);
  }
  override async replaceOutbox(commands: Waiting[]): Promise<void> {
    this.writing("replaced the outbox");
    await super.replaceOutbox(commands);
    if (!this.dead) for (const c of commands) this.app.kept.add(c.id);
  }
  override async clear(): Promise<void> {
    this.writing("cleared");
    return super.clear();
  }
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

class Hub {
  rev = 1;
  rows = new Map<string, Row>();
  readonly log: Array<{ rev: number; change: Change }> = [];
  readonly applied = new Map<string, number>();
  readonly effects = new Map<string, number>();
  up = true;
  revoked = false;
  readonly conns = new Set<Conn>();

  write(row: Row): void {
    const rev = ++this.rev;
    const held = this.rows.get(row.id as string);
    const next: Row = { ...row, rev, created_rev: (held?.created_rev as number | undefined) ?? rev };
    this.rows.set(row.id as string, next);
    this.log.push({ rev, change: { change: "put", row: { kind: "thread", row: next } } });
  }

  thread(id: string, title: string): Row {
    return { id, project: null, title, state: "asleep", origin: { kind: "member", member: MEMBER }, pinned: false, last_at: 1_767_225_600_000, body: `whole ${id}` };
  }
}

interface Conn {
  sock: FakeSocket;
  out: object[];
  sent: number;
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
    readonly tab: number,
  ) {
    setTimeout(() => {
      if (this.readyState !== 0) return;
      if (!hub.up) {
        this.readyState = 3;
        this.onclose?.({ type: "close", code: 1006, reason: "refused" });
        return;
      }
      this.conn = { sock: this, out: [], sent: 0 };
      hub.conns.add(this.conn);
      this.readyState = 1;
      this.onopen?.({ type: "open" });
    }, OPEN_MS);
  }

  send(data: Uint8Array): void {
    if (this.readyState !== 1 || !this.conn) throw new Error("not open");
    if (data[1] !== 0) return;
    serve(this.hub, this.conn, JSON.parse(decoder.decode(data.subarray(2))) as ClientFrame);
  }

  deliver(): void {
    while (this.readyState === 1 && this.conn?.out.length) this.onmessage?.({ data: message(this.conn.out.shift()!) });
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= 2) return;
    this.end();
    setTimeout(() => this.onclose?.({ type: "close", code, reason }), 0);
  }

  /** The hub ends the connection: `1006` dropped, `4001` the token is no paired device's. */
  kick(code: number): void {
    if (this.readyState >= 2) return;
    this.end();
    setTimeout(() => this.onclose?.({ type: "close", code, reason: code === 4001 ? "the device is not paired" : "dropped" }), 0);
  }

  private end(): void {
    this.readyState = 3;
    if (this.conn) this.hub.conns.delete(this.conn);
  }
}

function serve(hub: Hub, conn: Conn, frame: ClientFrame): void {
  switch (frame.t) {
    case "hello": {
      if (hub.revoked) {
        conn.sock.kick(4001);
        return;
      }
      conn.out.push(
        { t: "welcome", member: MEMBER, rev: hub.rev, batch_ms: 100, screenful: 400, warm_most: 64, version: 1, features: [WORKING_SET_FEATURE], hub_key: KEY },
        { t: "rows", reset: ["core", "open", "threads"], changes: [...hub.rows.values()].map((row) => ({ change: "put", row: { kind: "thread", row } })) },
        { t: "caught_up", rev: hub.rev },
      );
      conn.sent = hub.rev;
      return;
    }
    case "ping":
      setTimeout(() => conn.sock.readyState === 1 && conn.sock.onmessage?.({ data: message({ t: "pong", n: frame.n }) }), 0);
      return;
    case "cmd": {
      const done = hub.applied.get(frame.id);
      if (done !== undefined) {
        conn.out.push({ t: "done", id: frame.id, rev: done, output: {}, again: true });
        return;
      }
      const a = (frame.args ?? {}) as { thread?: string; title?: string };
      const row = a.thread ? hub.rows.get(a.thread) : undefined;
      if (frame.name !== "thread.rename" || !row) {
        conn.out.push({ t: "refused", id: frame.id, reason: "not taken", rejected: { why: "invalid" } });
        return;
      }
      hub.write({ ...row, title: a.title ?? "" });
      hub.applied.set(frame.id, hub.rev);
      hub.effects.set(frame.id, (hub.effects.get(frame.id) ?? 0) + 1);
      conn.out.push({ t: "done", id: frame.id, rev: hub.rev, output: {} });
      return;
    }
    default:
      return;
  }
}

function tick(hub: Hub): void {
  for (const conn of hub.conns) {
    if (conn.sock.readyState !== 1 || conn.sent >= hub.rev) continue;
    conn.out.push({ t: "rows", from: conn.sent, to: hub.rev, changes: hub.log.filter((l) => l.rev > conn.sent).map((l) => l.change) });
    conn.sent = hub.rev;
  }
}

interface Tab {
  /** Which tab this is in the trial (a slot is used again by a later tab). */
  id: number;
  engine: Engine;
  disk: TabDisk;
  socks: FakeSocket[];
}

interface App {
  hub: Hub;
  factory: IDBFactory;
  locks: LockManager;
  bug: boolean;
  clock: NonNullable<HostCtx["clock"]>;
  tabs: Array<Tab | null>;
  /** Commands made, with the tab that made them (its `Tab.id`). */
  made: Array<{ id: string; tab: number }>;
  answers: Record<string, boolean>;
  /** Command ids written to the device's outbox. */
  kept: Set<string>;
  /** Writes made by a tab that did not hold the lock. */
  unlocked: string[];
  /** Reads of the outbox still to fail (`outboxFails`), and how many failed. */
  outboxFails: number;
  outboxFailed: number;
  next: number;
  opened: number;
  crashes: number;
  drained: boolean;
}

type Act =
  | { op: "open"; slot: number }
  | { op: "close"; slot: number }
  | { op: "crash"; slot: number }
  | { op: "rename"; slot: number; thread: string; title: string }
  | { op: "drop"; slot: number }
  | { op: "tick" }
  | { op: "deliver" }
  | { op: "hubUp"; up: boolean }
  | { op: "revoke" }
  | { op: "outboxFails" }
  | { op: "advance"; ms: number }
  | { op: "drain" };

interface TabRead {
  slot: number;
  rev: number;
  digest: string;
  catching: boolean;
  signedOut: boolean;
}

type Reply =
  | {
      op: "drain";
      tabs: TabRead[];
      hub: { rev: number; digest: string; revoked: boolean };
      lost: string[];
      disk: { rows: number; outbox: number };
    }
  | null;

interface Snap {
  open: number[];
  writers: number[];
  unlocked: string[];
  strangers: string[];
  twice: string[];
  hubUp: boolean;
  revoked: boolean;
  outboxFailed: number;
  queued: boolean;
  opened: number;
  crashes: number;
  takeovers: number;
  drained: boolean;
}

const signedOut = (e: Engine) => (e as unknown as { signedOut: string | null }).signedOut !== null;

function openTab(app: App, slot: number): Tab {
  const disk = new TabDisk(app.factory, slot, app);
  const socks: FakeSocket[] = [];
  const engine = new Engine({
    url: URL_,
    token: "pd_token",
    disk,
    post: (m: ToPage) => {
      if (m.op === "answer") app.answers[m.answer.id] = m.answer.ok;
    },
    socket: class extends FakeSocket {
      constructor(url: string) {
        super(url, app.hub, slot);
        socks.push(this);
      }
    } as unknown as typeof WebSocket,
    locks: app.bug ? null : app.locks.for(slot),
    healthz: null,
    saveEvery: 50,
    saveRetryEvery: 200,
    waitFirst: 100,
    waitMost: 2_000,
    dialMost: 3_000,
    workingSet: true,
    whole: true,
    hubKey: KEY,
  });
  void engine.start();
  app.opened += 1;
  return { id: app.opened, engine, disk, socks };
}

const tabsHost = host<App, Act, Reply, Snap>({
  clock: "virtual",
  open(ctx) {
    const hub = new Hub();
    hub.write(hub.thread("thr_03100000000000000000000000", "one"));
    hub.write(hub.thread("thr_03200000000000000000000000", "two"));
    const app = {
      hub,
      factory: new IDBFactory(),
      locks: new LockManager(),
      bug: ctx.bug === BUG,
      clock: ctx.clock!,
      tabs: [null, null, null],
      made: [],
      answers: {},
      kept: new Set(),
      unlocked: [],
      outboxFails: 0,
      outboxFailed: 0,
      next: 0,
      opened: 0,
      crashes: 0,
      drained: false,
    } as unknown as App;
    app.tabs[0] = openTab(app, 0);
    return app;
  },
  async act(app, a) {
    app.drained = a.op === "drain";
    switch (a.op) {
      case "open":
        if (!app.tabs[a.slot]) app.tabs[a.slot] = openTab(app, a.slot);
        return null;
      case "close": {
        // The tab is closed: its last save, then its lock goes to the next tab asking.
        const tab = app.tabs[a.slot];
        if (!tab) return null;
        app.tabs[a.slot] = null;
        tab.engine.stop();
        return null;
      }
      case "crash": {
        // The tab's code stops at once: nothing more it writes lands, its line ends, the browser lets its lock go.
        const tab = app.tabs[a.slot];
        if (!tab) return null;
        app.tabs[a.slot] = null;
        tab.disk.dead = true;
        for (const s of tab.socks) s.kick(1006);
        tab.engine.stop();
        app.locks.gone(a.slot);
        app.crashes += 1;
        return null;
      }
      case "rename": {
        const tab = app.tabs[a.slot];
        if (!tab) return null;
        const id = `c${app.next++}`;
        app.made.push({ id, tab: tab.id });
        tab.engine.command(id, "thread.rename", { thread: a.thread, title: a.title });
        return null;
      }
      case "drop":
        for (const s of app.tabs[a.slot]?.socks ?? []) s.kick(1006);
        return null;
      case "tick":
        tick(app.hub);
        return null;
      case "deliver":
        for (const conn of [...app.hub.conns]) conn.sock.deliver();
        return null;
      case "hubUp":
        app.hub.up = a.up;
        if (!a.up) for (const conn of [...app.hub.conns]) conn.sock.kick(1006);
        return null;
      case "outboxFails":
        app.outboxFails = 1;
        return null;
      case "revoke":
        app.hub.revoked = true;
        for (const conn of [...app.hub.conns]) conn.sock.kick(4001);
        return null;
      case "advance":
        await app.clock.advanceMs(a.ms);
        return null;
      case "drain": {
        app.hub.up = true;
        if (!app.tabs.some(Boolean)) app.tabs[0] = openTab(app, 0);
        // A takeover that could not read the outbox left the commands on the device: the next page loaded reads them
        // (`loadFirst`) and sends them. One is loaded now, in a free slot (or the last, closed first).
        else if (app.outboxFailed > 0) {
          const free = SLOTS.find((s) => !app.tabs[s]);
          const slot = free ?? 2;
          if (free === undefined) {
            app.tabs[slot]!.engine.stop();
            app.tabs[slot] = null;
            await app.clock.advanceMs(100);
          }
          app.tabs[slot] = openTab(app, slot);
        }
        for (let i = 0; i < 10; i++) {
          await app.clock.advanceMs(i === 0 ? 50 : 2_500);
          tick(app.hub);
          for (const conn of [...app.hub.conns]) conn.sock.deliver();
          await app.clock.advanceMs(200);
          for (const conn of [...app.hub.conns]) conn.sock.deliver();
        }
        const tabs: TabRead[] = [];
        for (const slot of SLOTS) {
          const tab = app.tabs[slot];
          if (!tab) continue;
          const d = tab.engine.digest();
          tabs.push({ slot, rev: d.rev, digest: d.digest, catching: d.catching, signedOut: signedOut(tab.engine) });
        }
        const open = new Set(app.tabs.filter((t) => t !== null).map((t) => t.id));
        // A command is owed when it was kept on the device or its tab is open still; refused ones are not.
        const owed = app.made.filter((m) => app.answers[m.id] !== false && (app.kept.has(m.id) || open.has(m.tab)));
        // What the device's database holds now, read on a connection of the trial's own.
        const reader = new IdbDisk(DB, app.factory);
        const first = await reader.loadFirst().catch(() => null);
        const outbox = await reader.loadOutbox().catch(() => []);
        reader.close();
        return {
          op: "drain",
          tabs,
          hub: { rev: app.hub.rev, digest: digest([...app.hub.rows].map(([id, row]): [string, string, Row] => ["thread", id, row])).digest, revoked: app.hub.revoked },
          lost: app.hub.revoked ? [] : owed.filter((m) => !app.hub.applied.has(m.id)).map((m) => m.id),
          disk: { rows: first?.rows.length ?? 0, outbox: outbox.length },
        };
      }
    }
  },
  observe(app) {
    const made = new Set(app.made.map((m) => m.id));
    const open = SLOTS.filter((s) => app.tabs[s]);
    return {
      open,
      writers: open.filter((s) => app.tabs[s]!.engine.writer),
      unlocked: [...app.unlocked],
      strangers: [...app.hub.applied.keys()].filter((id) => !made.has(id)),
      twice: [...app.hub.effects].filter(([, n]) => n > 1).map(([id]) => id),
      hubUp: app.hub.up,
      revoked: app.hub.revoked,
      outboxFailed: app.outboxFailed,
      queued: [...app.hub.conns].some((c) => c.out.length > 0),
      opened: app.opened,
      crashes: app.crashes,
      takeovers: open.filter((s) => app.tabs[s]!.engine.counts.tookOver > 0).length,
      drained: app.drained,
    };
  },
  close(app) {
    for (const tab of app.tabs) tab?.engine.stop();
  },
});

const MAX_STEPS = 20;

export default test<Act, undefined, { tabs: typeof tabsHost }>({
  id: "multitab-locks",
  description: "Tabs of one browser share the device's database under one lock: one writer, an outbox that outlives a crashed writer, a sign-out that clears it, and every tab converging",
  maxSteps: MAX_STEPS,
  bug: BUG,
  hosts: { tabs: tabsHost },
  // Floors under what --runs 200 reaches on every seed (labels collected bare in `check`): each the lowest share across
  // seeds 1..12 less 3 binomial SD at that share, rounded down (job_01MA702BFD7X97BY3A87F5HGJB, after the Step 4
  // `outboxFails` case; held-out seeds 13..24 all above their floors); min..max over 1..12: several tabs 93.5..97,
  // a tab crashed 86.5..95.5, took over 53..61, revoked 13.5..24, outbox read failed 15..21.
  cover: {
    drained: 99,
    "several tabs": 88,
    "a tab crashed": 79,
    "took over": 42,
    revoked: 6,
    "outbox read failed": 7,
  },

  choices(w): Choice<Act>[] {
    if (w.step >= MAX_STEPS - 1) return [choice<Act>({ op: "drain" })];
    const s = w.snapshots.tabs;
    const out: Choice<Act>[] = [];
    for (const slot of SLOTS) {
      if (!s.open.includes(slot)) {
        out.push(choice<Act>({ op: "open", slot }, 3));
        continue;
      }
      for (const thread of THREADS) for (const title of TITLES) out.push(choice<Act>({ op: "rename", slot, thread, title }, 1));
      out.push(choice<Act>({ op: "close", slot }, 1), choice<Act>({ op: "crash", slot }, s.writers.includes(slot) ? 3 : 1), choice<Act>({ op: "drop", slot }, 1));
    }
    out.push(choice<Act>({ op: "tick" }, 3), choice<Act>({ op: "hubUp", up: !s.hubUp }, 1), choice<Act>({ op: "outboxFails" }, 1));
    if (s.queued) out.push(choice<Act>({ op: "deliver" }, 4));
    // Revoked, every tab is signed out for the rest of the trial: offered late, so most trials converge.
    if (!s.revoked && w.step >= 12) out.push(choice<Act>({ op: "revoke" }, 1));
    for (const ms of [OPEN_MS, 300, 3_000]) out.push(choice<Act>({ op: "advance", ms }, 2));
    return out;
  },
  act(w, a) {
    w.hosts.tabs.send(a);
  },
  reply(_w, _sent, reply) {
    const r = reply as Reply;
    if (!r) return;
    assert(r.lost.length === 0, "outbox-takeover-no-loss-no-dup", `commands kept on the device (or of an open tab), not refused, never applied: ${r.lost.join(", ")}`);
    if (r.hub.revoked) {
      for (const t of r.tabs) assert(t.signedOut, "signout-clears-disk-on-takeover", `tab ${t.slot} not signed out after a drain of a revoked device`);
      expect(r.disk, "signout-clears-disk-on-takeover").toEqual({ rows: 0, outbox: 0 });
      return;
    }
    for (const t of r.tabs) {
      assert(!t.catching, "convergent-tabs", `tab ${t.slot} still catching up after a drain`);
      expect({ slot: t.slot, rev: t.rev, digest: t.digest }, "convergent-tabs").toEqual({ slot: t.slot, rev: r.hub.rev, digest: r.hub.digest });
    }
  },
  check(w) {
    const s = w.snapshots.tabs;
    assert(s.unlocked.length === 0, "single-writer-exclusivity", s.unlocked.slice(0, 3).join("; "));
    assert(s.writers.length <= 1, "single-writer-exclusivity", `open tabs ${s.writers.join(", ")} all say they write`);
    assert(s.strangers.length === 0, "outbox-takeover-no-loss-no-dup", `the hub applied ${s.strangers.join(", ")}, which no tab made`);
    assert(s.twice.length === 0, "outbox-takeover-no-loss-no-dup", `commands applied twice: ${s.twice.join(", ")}`);
    w.collect(s.open.length > 1 ? "several tabs" : "one tab or none");
    if (s.crashes > 0) w.collect("a tab crashed");
    if (s.takeovers > 0) w.collect("took over");
    if (s.revoked) w.collect("revoked");
    if (s.outboxFailed > 0) w.collect("outbox read failed");
    if (s.drained) w.collect("drained");
  },
});
