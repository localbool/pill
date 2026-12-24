// The hub of the sync system test (`../sync-system.system.ts`): a minimal stand-in for Pill's hub, as a real
// `Bun.serve` WebSocket server that tear captures (nothing binds a port; the devices reach it at `ctx.urls.hub`,
// `ws://hub.tear.test`). It speaks the client wire protocol as `@pill/sync` reads it (`src/wire.ts`, `src/frames.ts`):
// every message is `VERSION, 0` and one JSON frame.
//
//   - `hello`: a `welcome`, then the whole catch-up (`rows` resetting every collection, every thread row), then
//     `caught_up` at the hub's revision. The connection then follows the feed from that revision.
//   - `cmd` `thread.rename`: applied once per command id (one applied before is answered `done` with `again`, never
//     applied twice), written down, answered `done` with its revision, and then sent to every connection that follows
//     the feed as a batch (`rows` from where that connection was to the hub's revision). A rename to `bad`, or of a
//     thread the hub does not hold, is `refused`.
//   - `ping`: `pong`.
//
// What it holds (its revision, thread rows, the log of changes, and the command ids it applied, with how many times)
// is written to `ctx.dataDir` on every commit, before any answer goes, so `env.restart("hub")` keeps everything
// committed. Its actions: `server_rename` and `server_remove`, changes made on the hub behind the devices' backs.
//
// Planted bug `hub-skips-peer-broadcast`: a device's command is applied and answered `done` to that device, with its
// batch, but the batch is never sent to the other device connected.
//
// Every host process imports the whole test file, so nothing here runs at load: the app's modules (`src/frames.js`,
// `src/digest.js`, `node:fs`) are imported in `start`, after tear's hooks are in place.

import { js } from "@anomaly/tear/host/js";
import type { JsContext, JsHost } from "@anomaly/tear/host/js";

import type { Change, ClientFrame, Row } from "../../src/frames.js";

export const BUG = "hub-skips-peer-broadcast";
export const THREADS = ["t1", "t2"] as const;
export const HUB_KEY = "hpk_0123456789abcdef0123";
export const MEMBER = "mem_01JD0000000000000000000003";
/** The title the hub refuses. */
export const BAD = "bad";

export type HubAction = { kind: "server_rename"; thread: string; title: string } | { kind: "server_remove"; thread: string };

export interface HubSnap {
  rev: number;
  digest: string;
  /** Each thread's title, `null` when the hub holds no such thread. */
  titles: Record<string, string | null>;
  /** Command ids applied, in the order applied. */
  applied: string[];
  /** Command ids applied more than once (never, on a hub that applies once). */
  twice: string[];
  /** Connections following the feed (their catch-up sent). */
  following: number;
}

/** What the hub writes down on every commit. */
interface Held {
  rev: number;
  rows: Record<string, Row>;
  log: Array<{ rev: number; change: Change }>;
  /** Command id: the revision it made. */
  applied: Record<string, number>;
  /** Command id: how many times it was applied. */
  effects: Record<string, number>;
}

/** The parts of Bun's `ServerWebSocket` the hub uses (Bun's types are not in this package). */
interface Socket {
  data: { id: number };
  send(data: Uint8Array): number;
  close(code?: number, reason?: string): void;
}

interface Server {
  upgrade(req: Request, opts: { data: { id: number } }): boolean;
  stop(closeActive?: boolean): unknown;
}

interface BunServe {
  serve(options: {
    fetch(req: Request, server: Server): Response | undefined;
    websocket: {
      open?(ws: Socket): void;
      message(ws: Socket, message: string | Uint8Array): void;
      close?(ws: Socket, code: number, reason: string): void;
    };
  }): Server;
}

/** One connection: where the feed it was sent is up to (`null` until its catch-up went). */
interface Conn {
  ws: Socket;
  sent: number | null;
}

export interface Hub {
  snapshot(): HubSnap;
  act(a: HubAction): { ok: boolean; rev: number };
  stop(): void;
}

function threadRow(id: string, title: string): Row {
  return { id, project: null, title, state: "asleep", origin: { kind: "member", member: MEMBER }, pinned: false, last_at: 1_767_225_600_000, body: `whole ${id}` };
}

async function startHub(ctx: JsContext): Promise<Hub> {
  const frames = await import("../../src/frames.js");
  const { digest } = await import("../../src/digest.js");
  const fs = await import("node:fs");
  const bun = (globalThis as unknown as { Bun?: BunServe }).Bun;
  if (!bun) throw new Error("the hub host runs on Bun");

  const file = `${ctx.dataDir}/hub.json`;
  const skips = ctx.bug === BUG;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  let held: Held;
  if (ctx.restart && fs.existsSync(file)) {
    held = JSON.parse(fs.readFileSync(file, "utf8")) as Held;
  } else {
    held = { rev: 1, rows: {}, log: [], applied: {}, effects: {} };
    write(threadRow("t1", "one"));
    write(threadRow("t2", "two"));
    save();
  }

  function save(): void {
    fs.mkdirSync(ctx.dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(held));
  }

  /** A thread row put at the next revision. */
  function write(row: Row): void {
    const rev = ++held.rev;
    const id = row.id as string;
    const before = held.rows[id];
    const next: Row = { ...row, rev, created_rev: (before?.created_rev as number | undefined) ?? rev };
    held.rows[id] = next;
    held.log.push({ rev, change: { change: "put", row: { kind: "thread", row: next } } });
  }

  function remove(id: string): void {
    const rev = ++held.rev;
    delete held.rows[id];
    held.log.push({ rev, change: { change: "gone", row: { kind: "thread", id }, rev } });
  }

  const conns = new Map<number, Conn>();
  let made = 0;

  function message(frame: object): Uint8Array {
    const body = encoder.encode(JSON.stringify(frame));
    const out = new Uint8Array(body.length + 2);
    out[0] = frames.VERSION;
    out[1] = 0;
    out.set(body, 2);
    return out;
  }

  function send(conn: Conn, frame: object): void {
    conn.ws.send(message(frame));
  }

  /** What changed since `conn` was last sent to, as a batch. */
  function batch(conn: Conn): void {
    if (conn.sent === null || conn.sent >= held.rev) return;
    const from = conn.sent;
    send(conn, { t: "rows", from, to: held.rev, changes: held.log.filter((l) => l.rev > from).map((l) => l.change) });
    conn.sent = held.rev;
  }

  /** A commit goes to every connection following the feed; with the planted bug, a device's goes to that device alone. */
  function broadcast(origin: Conn | null): void {
    for (const conn of conns.values()) {
      if (skips && origin !== null && conn !== origin) continue;
      batch(conn);
    }
  }

  function catchUp(conn: Conn): void {
    send(conn, {
      t: "welcome",
      member: MEMBER,
      rev: held.rev,
      batch_ms: 100,
      screenful: 400,
      warm_most: 64,
      version: frames.VERSION,
      features: ["catch_up_parts", frames.WORKING_SET_FEATURE],
      hub_key: HUB_KEY,
    });
    send(conn, { t: "rows", reset: ["core", "open", "threads"], changes: Object.values(held.rows).map((row) => ({ change: "put", row: { kind: "thread", row } })) });
    send(conn, { t: "caught_up", rev: held.rev });
    conn.sent = held.rev;
  }

  function command(conn: Conn, frame: Extract<ClientFrame, { t: "cmd" }>): void {
    const again = held.applied[frame.id];
    if (again !== undefined) {
      send(conn, { t: "done", id: frame.id, rev: again, output: {}, again: true });
      return;
    }
    const a = (frame.args ?? {}) as { thread?: unknown; title?: unknown };
    const thread = typeof a.thread === "string" ? a.thread : "";
    const row = held.rows[thread];
    if (frame.name !== "thread.rename" || !row || typeof a.title !== "string" || a.title === BAD) {
      send(conn, { t: "refused", id: frame.id, reason: "not taken", rejected: { why: "invalid" } });
      ctx.emit("refused", { id: frame.id });
      return;
    }
    write({ ...row, title: a.title });
    held.applied[frame.id] = held.rev;
    held.effects[frame.id] = (held.effects[frame.id] ?? 0) + 1;
    // Written down before anything is answered: a `done` the device hears is never lost to a restart.
    save();
    ctx.emit("applied", { id: frame.id, rev: held.rev });
    send(conn, { t: "done", id: frame.id, rev: held.rev, output: {} });
    broadcast(conn);
  }

  function heard(conn: Conn, raw: string | Uint8Array): void {
    if (typeof raw === "string") {
      conn.ws.close(1000, "frames are binary");
      return;
    }
    if (raw.length < 2 || raw[0] !== frames.VERSION || raw[1] !== 0) {
      conn.ws.close(1000, "a frame this hub does not read");
      return;
    }
    const frame = frames.readClient(JSON.parse(decoder.decode(raw.subarray(2))));
    switch (frame.t) {
      case "hello":
        catchUp(conn);
        return;
      case "ping":
        send(conn, { t: "pong", n: frame.n });
        return;
      case "cmd":
        command(conn, frame);
        return;
      default:
        // Views, opens, focus and the rest: nothing this hub keeps.
        return;
    }
  }

  const server = bun.serve({
    fetch(req, srv) {
      if (srv.upgrade(req, { data: { id: ++made } })) return undefined;
      return new Response("a WebSocket upgrade is expected", { status: 400 });
    },
    websocket: {
      open(ws) {
        conns.set(ws.data.id, { ws, sent: null });
      },
      message(ws, raw) {
        const conn = conns.get(ws.data.id);
        if (conn) heard(conn, raw);
      },
      close(ws) {
        conns.delete(ws.data.id);
      },
    },
  });

  return {
    snapshot(): HubSnap {
      const titles: Record<string, string | null> = {};
      for (const t of THREADS) {
        const row = held.rows[t];
        titles[t] = row ? String(row.title) : null;
      }
      return {
        rev: held.rev,
        digest: digest(Object.entries(held.rows).map(([id, row]) => ["thread", id, row] as [string, string, Row])).digest,
        titles,
        applied: Object.keys(held.applied),
        twice: Object.entries(held.effects)
          .filter(([, n]) => n > 1)
          .map(([id]) => id),
        following: [...conns.values()].filter((c) => c.sent !== null).length,
      };
    },
    act(a: HubAction): { ok: boolean; rev: number } {
      const row = held.rows[a.thread];
      if (!row) return { ok: false, rev: held.rev };
      if (a.kind === "server_rename") write({ ...row, title: a.title });
      else remove(a.thread);
      save();
      broadcast(null);
      return { ok: true, rev: held.rev };
    },
    stop(): void {
      server.stop(true);
    },
  };
}

export const hubHost: JsHost<Hub, HubAction, HubSnap> = js<Hub, HubAction, HubSnap>({
  start: (ctx) => startHub(ctx),
  act: (hub, a) => hub.act(a),
  observe: (hub) => hub.snapshot(),
  stop: (hub) => hub.stop(),
});
