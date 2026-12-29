// A model test (anomalyco/tear, `tear test`) of the line to the hub: the real `Line` (`line.ts`) dialling through the
// real `MultiLine` race (`multiline.ts`) over two ways, the hub's own address and a pill.link relay, with the real relay
// `Pacer` (`pace.ts`) counting what goes up through the relay, all on tear's virtual clock (`clock: "virtual"`: every
// timer, `Date.now`, `performance.now` and `Math.random` the line reads is tear's, so a run replays exactly).
//
// The network is the test's own: made-up WebSockets that open, refuse or hang as each way is set (`up`, `down`,
// `hold`), and a made-up hub on each that answers keepalive pings at once and the rest only when the test says
// (a welcome, with or without `binary_bytes`; a command's `done`; a read receipt's `pong`; a binary message; a `bye`
// with `updating`, `stopping` or `token`; a drop). The glue between line, race and pacer is the engine's
// (`engine.ts` `greet`, `frame`, `lineState`): every command not yet answered is offered again on each new line, the
// pacer is on only through the relay, and a frame that waits its turn sends a read receipt.
//
// What it holds the line to:
//   - one-open-socket: at quiet, at most one socket is open, and while the line is open it is the line's own (no way
//     left open by a race lost, a move made, a restart or a stop).
//   - stopped-halts: once stopped (`stop`, or the hub's `bye` `token` / close 4001), no socket is made again and none is
//     left open, whatever nudges, ways or time come after.
//   - bytes-gate: a binary message is read exactly when this line's welcome said `binary_bytes`; before, it closes the
//     line (`takesBytes` is said afresh for each new connection).
//   - relay-bound / no-stall / pacer-on-relay: through the relay, what is in flight never passes what one message may
//     cost, a frame never waits with nothing in flight, and the pacer is on exactly while the line is on the relay.
//   - cmd-conservation: on an open line, every command not yet answered went on this connection or waits its turn.
//   - comes-back: with a way to the hub up (the relay only once a welcome taught its key) and nothing stopped, a
//     minute and a half of quiet brings the line back open.
//
// Planted bug (`--plant-bug`): `nudge-revives-stopped`, a `nudge` that resumes a stopped line (its stopped guard lost),
// so waking the page after the device was signed out dials the hub again. It breaks stopped-halts.
//
//   bash pill/scripts/tear-run.sh test pill/client/sync/test/line-relay.tear.ts --runs 200
//   bash pill/scripts/tear-run.sh test pill/client/sync/test/line-relay.tear.ts --plant-bug

import { assert, choice, expect, host, test, type Choice, type HostCtx } from "@anomaly/tear/mbt";

import { FLAG_BINARY, VERSION } from "../src/frames.js";
import type { ClientFrame } from "../src/frames.js";
import { Line } from "../src/line.js";
import type { LineState, Nudge } from "../src/line.js";
import { MultiLine } from "../src/multiline.js";
import { Pacer, RECEIPT_FROM, relayCost } from "../src/pace.js";
import type { Turn } from "../src/pace.js";
import { relayRoute } from "../src/routes.js";
import { encode } from "../src/wire.js";
import { saidOf } from "./said.js";

const BUG = "nudge-revives-stopped";
const PRIMARY = "wss://hub.example.com/";
const RELAY = "https://pill.link";
const HUB_ID = "abcdefghijklmnopqrstuvwxyz234567";
const KEY = "hpk_0123456789abcdef0123";
const E2E = "A".repeat(43);
/** How long a made-up socket takes to open or be refused. */
const OPEN_MS = 20;
/** Small pacer bounds (bytes as the relay counts them), so commands wait within a few steps. */
const MOST = 700;
const MESSAGE_MOST = 1_000;
const SMALL = 300;
/** Command padding: small, in the reserve, alone, and one that can never cross the relay. */
const PADS = [40, 200, 450, 1_200] as const;
type WayName = "primary" | "relay";
/** Each way's id in the race (`kindOfFeed` reads the hub's address as the owner's own, `custom`). */
const ROUTE_ID: Record<WayName, string> = { primary: `custom:${PRIMARY}`, relay: `relay:${RELAY}/pair/${HUB_ID}` };
type WayState = "up" | "down" | "hold";

/** The planted bug: a nudge that brings a stopped line back. */
class NudgeRevivesStopped extends Line {
  override nudge(why: Nudge = "wake"): void {
    if (this.state === "stopped") this.resume();
    super.nudge(why);
  }
}

const encoder = new TextEncoder();

/** `n` characters that deflate to little less, so a padded command costs the relay about its padding. */
function noise(n: number): string {
  let out = "";
  for (let i = 0, x = n; i < n; i++) {
    x = (Math.imul(x, 1_103_515_245) + 12_345) >>> 0;
    out += String.fromCharCode(0x23 + ((x >>> 16) % 57));
  }
  return out;
}

function message(frame: object): ArrayBuffer {
  const body = encoder.encode(JSON.stringify(frame));
  const out = new Uint8Array(body.length + 2);
  out[0] = VERSION;
  out.set(body, 2);
  return out.buffer;
}

/** A binary message (`FLAG_BINARY`): a read's answer, then bytes. */
function binaryMessage(): ArrayBuffer {
  const json = encoder.encode(JSON.stringify({ t: "read_got", req: 1, answer: { name: "a.bin" } }));
  const out = new Uint8Array(6 + json.length + 3);
  out[0] = VERSION;
  out[1] = FLAG_BINARY;
  new DataView(out.buffer).setUint32(2, json.length);
  out.set(json, 6);
  out.set([1, 2, 3], 6 + json.length);
  return out.buffer;
}

/** The made-up network: every socket made, and how each way answers. */
interface Net {
  ways: Record<WayName, WayState>;
  made: FakeSocket[];
}

/** A made-up WebSocket to one way, with the made-up hub at its far end. */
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
  /** What the hub heard on this connection. */
  hello = false;
  welcomed = false;
  readonly cmds: string[] = [];
  readonly answered = new Set<string>();
  readonly receipts: number[] = [];

  constructor(
    readonly url: string,
    readonly way: WayName,
    private readonly net: Net,
  ) {
    net.made.push(this);
    setTimeout(() => {
      if (this.readyState !== 0) return;
      const state = net.ways[way];
      if (state === "up") {
        this.readyState = 1;
        this.onopen?.({ type: "open" });
      } else if (state === "down") {
        this.readyState = 3;
        this.onerror?.({ type: "error" });
        this.onclose?.({ type: "close", code: 1006, reason: "refused" });
      }
      // "hold": no answer at all, until the dial is given up.
    }, OPEN_MS);
  }

  send(data: Uint8Array): void {
    if (this.readyState !== 1) throw new Error("not open");
    const frame = saidOf(data);
    if (!frame) return;
    if (frame.t === "hello") this.hello = true;
    else if (frame.t === "cmd") this.cmds.push(frame.id);
    else if (frame.t === "ping") {
      // The hub answers a keepalive at once; a read receipt only when the test says it has read that far.
      if (frame.n >= RECEIPT_FROM) this.receipts.push(frame.n);
      else setTimeout(() => this.deliver(message({ t: "pong", n: frame.n })), 0);
    }
  }

  /** The hub sends `data` on this connection. */
  deliver(data: ArrayBuffer): void {
    if (this.readyState === 1) this.onmessage?.({ data });
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    setTimeout(() => this.onclose?.({ type: "close", code, reason }), 0);
  }

  /** The far end closes it. */
  drop(code = 1006, reason = "gone"): void {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    setTimeout(() => this.onclose?.({ type: "close", code, reason }), 0);
  }
}

/** A socket class for one way. */
function socketTo(way: WayName, net: Net, fragment: number): typeof WebSocket {
  return class extends FakeSocket {
    readonly fragment = fragment;
    constructor(url: string) {
      super(url, way, net);
    }
  } as unknown as typeof WebSocket;
}

interface Cmd {
  id: string;
  bytes: Uint8Array<ArrayBuffer>;
}

interface App {
  net: Net;
  line: Line;
  multi: MultiLine;
  pacer: Pacer<Cmd>;
  clock: NonNullable<HostCtx["clock"]>;
  /** Commands not yet answered, in the order made. */
  commands: Cmd[];
  next: number;
  stopped: boolean;
  madeAtStop: number;
  e2eLearned: boolean;
  online: boolean;
  visible: boolean;
  refused: number;
  /** The way chosen (`select`), if any. */
  pinned: WayName | null;
}

type Act =
  | { op: "advance"; ms: number }
  | { op: "way"; way: WayName; state: WayState }
  | { op: "welcome"; binary: boolean }
  | { op: "cmd"; pad: number }
  | { op: "answer" }
  | { op: "pong" }
  | { op: "binary" }
  | { op: "drop" }
  | { op: "bye"; why: "updating" | "stopping" | "token" }
  | { op: "nudge"; why: Nudge }
  | { op: "online"; online: boolean }
  | { op: "visible"; visible: boolean }
  | { op: "select"; way: WayName | null }
  | { op: "stop" }
  | { op: "quiet" };

type Reply =
  | { op: "binary"; takesBytes: boolean; closed: boolean }
  | { op: "quiet"; open: boolean; expected: boolean; state: LineState }
  | null;

interface Snap {
  state: LineState;
  open: boolean;
  stopped: boolean;
  made: number;
  madeAtStop: number;
  openSockets: number;
  /** The line's own socket (under the race) is the one open. */
  lineSocketOpen: boolean;
  lineWay: WayName | null;
  helloed: boolean;
  welcomed: boolean;
  takesBytes: boolean;
  pacer: { on: boolean; inFlight: number; waiting: number; messageMost: number };
  commands: number;
  /** Commands not yet answered that did not go on this connection. */
  offSocket: number;
  /** Commands on this connection the hub has not answered yet, and read receipts it has not ponged. */
  unanswered: number;
  receipts: number;
  e2eLearned: boolean;
  ways: Record<WayName, WayState>;
  online: boolean;
  visible: boolean;
}

/** The made-up socket under the line now, if any. */
function lineSocket(app: App): FakeSocket | null {
  const race = app.line.socket as unknown as { ws?: FakeSocket | null } | null;
  return race?.ws ?? null;
}

/** Offers a command on the open line, as the engine's `greetUp` and `send` do. Returns whether it goes now. */
function offer(app: App, cmd: Cmd, out?: Array<ClientFrame | Uint8Array<ArrayBuffer>>): void {
  const r = app.pacer.offer(`c:${cmd.id}`, relayCost(cmd.bytes.length), cmd);
  if (r === "too_large") {
    // Refused before it goes: it could never cross the relay, and would close every line it went on.
    app.commands = app.commands.filter((c) => c !== cmd);
    app.refused += 1;
    return;
  }
  if (r !== "go") return;
  if (out) out.push(cmd.bytes);
  else if (!app.line.sendEncoded(cmd.bytes)) app.pacer.unsent(`c:${cmd.id}`);
}

function sendReceipt(app: App): void {
  const n = app.pacer.receipt();
  if (n !== null) app.line.send({ t: "ping", n });
}

const lineHost = host<App, Act, Reply, Snap>({
  clock: "virtual",
  open(ctx) {
    const net: Net = { ways: { primary: "up", relay: "up" }, made: [] };
    const app = { net, commands: [], next: 0, stopped: false, madeAtStop: 0, e2eLearned: ctx.seed % 2n === 0n, online: true, visible: true, refused: 0, pinned: null, clock: ctx.clock! } as unknown as App;
    app.pacer = new Pacer<Cmd>((turn: Turn<Cmd>) => app.line.sendEncoded(turn.item.bytes), MOST, MESSAGE_MOST, SMALL);
    const Make = ctx.bug === BUG ? NudgeRevivesStopped : Line;
    app.multi = new MultiLine({
      primary: { url: PRIMARY },
      routes: [relayRoute(RELAY, E2E, HUB_ID)],
      // Half the trials start knowing the hub's key from a welcome before (the relay may be raced at once); the rest
      // learn it from their first welcome.
      ...(ctx.seed % 2n === 0n ? { hubKey: KEY, e2eKey: E2E } : {}),
      pageSecure: true,
      socket: socketTo("primary", net, 0),
      relaySocket: () => socketTo("relay", net, 16 * 1024),
      fetchJson: async () => ({ hub_key: KEY, relay_hub_key: E2E }),
      stagger: 250,
      dialMost: 3_000,
      verifyMost: 1_000,
      upgradeEvery: 20_000,
      upgradeSoon: 1_000,
      upgradeAfter: 5_000,
      dropCooldown: 10_000,
      // A move waits for nothing; one that waited would hold the way it proved open meanwhile.
      idle: () => true,
      learned: (keys) => {
        app.e2eLearned = keys.e2eKey === E2E;
      },
    });
    app.line = new Make({
      url: PRIMARY,
      socket: app.multi.socketClass(),
      waitFirst: 250,
      waitMost: 4_000,
      dialMost: app.multi.dialMost(),
      onLine: () => app.online,
      greet: () => {
        // A new connection: nothing of it said `binary_bytes` yet, nothing is in flight; the pacer is on through the
        // relay alone; every command not yet answered goes again, as many as fit, then a read receipt if one waits.
        app.line.takesBytes = false;
        app.pacer.reset(lineSocket(app)?.way === "relay");
        const out: Array<ClientFrame | Uint8Array<ArrayBuffer>> = [{ t: "hello", token: "pd_token", have: { core: 0, open: 0, threads: 0 } } as unknown as ClientFrame];
        for (const cmd of [...app.commands]) offer(app, cmd, out);
        const n = app.pacer.receipt();
        if (n !== null) out.push({ t: "ping", n });
        return out;
      },
      frame: (frame) => {
        switch (frame.t) {
          case "welcome":
            app.line.welcomed();
            app.multi.welcome(frame.hub_key, frame.hub_e2e_key);
            app.line.takesBytes = (frame.features ?? []).includes("binary_bytes");
            return;
          case "bye":
            app.line.bye(frame.why, frame.reason);
            return;
          case "done":
            if (app.pacer.on) app.pacer.answered(`c:${frame.id}`);
            app.commands = app.commands.filter((c) => c.id !== frame.id);
            return;
          case "pong":
            if (app.pacer.on) app.pacer.receipted(frame.n);
            return;
          default:
            return;
        }
      },
      state: (state) => {
        app.multi.lineState(state);
        if (state !== "open") app.pacer.reset(false);
      },
      signedOut: () => {
        app.stopped = true;
        app.multi.stop();
        app.madeAtStop = app.net.made.length;
      },
    });
    app.multi.attach(app.line);
    app.line.dial();
    return app;
  },
  async act(app, a) {
    const sock = lineSocket(app);
    switch (a.op) {
      case "advance":
        await app.clock.advanceMs(a.ms);
        return null;
      case "way":
        app.net.ways[a.way] = a.state;
        // A way going down takes its open connection with it.
        if (a.state === "down") for (const s of app.net.made) if (s.way === a.way) s.drop();
        return null;
      case "welcome":
        if (sock && sock.readyState === 1 && sock.hello && !sock.welcomed) {
          sock.welcomed = true;
          sock.deliver(message({ t: "welcome", member: "mem_1", rev: 1, batch_ms: 100, screenful: 400, warm_most: 64, version: 1, features: a.binary ? ["catch_up_parts", "binary_bytes"] : ["catch_up_parts"], hub_key: KEY, hub_e2e_key: E2E }));
        }
        return null;
      case "cmd": {
        const id = `k${app.next++}`;
        const cmd: Cmd = { id, bytes: encode({ t: "cmd", id, name: "message.send", args: { text: noise(a.pad) } }) };
        app.commands.push(cmd);
        if (app.line.open) {
          offer(app, cmd);
          sendReceipt(app);
        }
        return null;
      }
      case "answer": {
        const id = sock?.cmds.find((c) => !sock.answered.has(c));
        if (sock && id) {
          sock.answered.add(id);
          sock.deliver(message({ t: "done", id, rev: 2, output: {} }));
        }
        return null;
      }
      case "pong": {
        const n = sock?.receipts.shift();
        if (sock && n !== undefined) sock.deliver(message({ t: "pong", n }));
        return null;
      }
      case "binary": {
        if (!sock || sock.readyState !== 1) return null;
        const takesBytes = app.line.takesBytes;
        sock.deliver(binaryMessage());
        return { op: "binary", takesBytes, closed: sock.readyState !== 1 };
      }
      case "drop":
        sock?.drop();
        return null;
      case "bye":
        if (sock && sock.readyState === 1) {
          sock.deliver(message({ t: "bye", why: a.why, reason: a.why === "token" ? "the device is not paired" : a.why }));
          sock.drop(a.why === "token" ? 4001 : 1000, a.why);
        }
        return null;
      case "nudge":
        app.line.nudge(a.why);
        return null;
      case "online":
        app.online = a.online;
        if (a.online) app.line.nudge("online");
        return null;
      case "visible":
        app.visible = a.visible;
        app.multi.setVisible(a.visible);
        if (a.visible) app.line.nudge("wake");
        return null;
      case "select":
        app.pinned = a.way;
        app.multi.select(a.way === null ? null : ROUTE_ID[a.way]);
        return null;
      case "stop":
        app.stopped = true;
        app.multi.stop();
        app.line.stop("the client is done");
        app.madeAtStop = app.net.made.length;
        return null;
      case "quiet": {
        // Time alone, with the hub answering keepalives: the line must find its way back if any way can carry it.
        const can: Record<WayName, boolean> = { primary: app.net.ways.primary === "up", relay: app.net.ways.relay === "up" && app.e2eLearned };
        const reachable = app.pinned ? can[app.pinned] : can.primary || can.relay;
        const expected = !app.stopped && reachable;
        await app.clock.advanceMs(90_000);
        return { op: "quiet", open: app.line.open, expected, state: app.line.state };
      }
    }
  },
  observe(app) {
    const sock = lineSocket(app);
    const open = app.net.made.filter((s) => s.readyState === 1);
    return {
      state: app.line.state,
      open: app.line.open,
      stopped: app.stopped,
      made: app.net.made.length,
      madeAtStop: app.madeAtStop,
      openSockets: open.length,
      lineSocketOpen: sock !== null && sock.readyState === 1,
      lineWay: sock?.way ?? null,
      helloed: sock?.hello ?? false,
      welcomed: sock?.welcomed ?? false,
      takesBytes: app.line.takesBytes,
      pacer: { on: app.pacer.on, inFlight: app.pacer.inFlight, waiting: app.pacer.waiting, messageMost: app.pacer.messageMost },
      commands: app.commands.length,
      offSocket: sock ? app.commands.filter((c) => !sock.cmds.includes(c.id)).length : app.commands.length,
      unanswered: sock ? sock.cmds.filter((c) => !sock.answered.has(c)).length : 0,
      receipts: sock?.receipts.length ?? 0,
      e2eLearned: app.e2eLearned,
      ways: { ...app.net.ways },
      online: app.online,
      visible: app.visible,
    };
  },
});

const ADVANCES = [OPEN_MS, 300, 3_000, 30_000] as const;
const WAY_STATES: readonly WayState[] = ["up", "down", "hold"];

export default test<Act, undefined, { line: typeof lineHost }>({
  id: "line-multiline-relay",
  description: "The line keeps one socket, halts for good once stopped, gates binary messages on its welcome, and paces the relay across reconnects",
  maxSteps: 20,
  bug: BUG,
  hosts: { line: lineHost },
  // Floors well under what --runs 200 sees (labels collected in `check`): the relay, its pacer and a stop must stay
  // reachable, or the run fails.
  // Measured at --runs 200 (job_01MA5XT2H5NQ2Y9E670P8H7RXM): open via primary 55.5%, open via relay 26.5%, a command
  // waited 11.5%, welcomed with bytes 13.5%, stopped 50%.
  // tear 0.4.0 matches a `cover` key against labels collected without a category, so a covered label is collected
  // bare (`w.collect(label)`) in `check`.
  cover: {
    "open via primary": 40,
    "open via relay": 15,
    "a command waited": 5,
    "welcomed with bytes": 6,
    stopped: 35,
  },

  choices(w): Choice<Act>[] {
    const s = w.snapshots.line;
    const out: Choice<Act>[] = ADVANCES.map((ms) => choice<Act>({ op: "advance", ms }, ms === OPEN_MS ? 4 : 2));
    // The hub's own address goes down more often than the relay, so lines through the relay (and the pacer) come often.
    for (const way of ["primary", "relay"] as const) for (const state of WAY_STATES) if (s.ways[way] !== state) out.push(choice<Act>({ op: "way", way, state }, way === "primary" && state !== "up" ? 3 : 1));
    if (s.open && s.helloed && !s.welcomed) out.push(choice<Act>({ op: "welcome", binary: true }, 3), choice<Act>({ op: "welcome", binary: false }, 2));
    for (const pad of PADS) out.push(choice<Act>({ op: "cmd", pad }, pad > 1_000 ? 1 : 2));
    if (s.unanswered > 0) out.push(choice<Act>({ op: "answer" }, 3));
    if (s.receipts > 0) out.push(choice<Act>({ op: "pong" }, 3));
    if (s.open) {
      out.push(choice<Act>({ op: "binary" }, 2), choice<Act>({ op: "drop" }, 1));
      for (const why of ["updating", "stopping", "token"] as const) out.push(choice<Act>({ op: "bye", why }, why === "token" ? 1 : 2));
    }
    for (const why of ["wake", "online", "chosen"] as const) out.push(choice<Act>({ op: "nudge", why }, 1));
    out.push(choice<Act>({ op: "online", online: !s.online }, 1), choice<Act>({ op: "visible", visible: !s.visible }, 1));
    for (const way of [null, "primary", "relay"] as const) out.push(choice<Act>({ op: "select", way }, 1));
    if (!s.stopped) out.push(choice<Act>({ op: "stop" }, 1));
    out.push(choice<Act>({ op: "quiet" }, 1));
    return out;
  },
  act(w, a) {
    w.hosts.line.send(a);
  },
  reply(_w, _sent, reply) {
    const r = reply as Reply;
    if (!r) return;
    if (r.op === "binary") {
      expect(r.closed, "bytes-gate").toEqual(!r.takesBytes);
    } else if (r.op === "quiet") {
      assert(!r.expected || r.open, "comes-back", `a way is up and nothing stopped, yet after 90 s the line is ${r.state}`);
    }
  },
  check(w) {
    const s = w.snapshots.line;
    assert(s.openSockets <= 1, "one-open-socket", `${s.openSockets} sockets open`);
    assert(!s.open || (s.lineSocketOpen && s.openSockets === 1), "one-open-socket", `the line is open, its socket ${s.lineSocketOpen ? "open" : "not open"}, ${s.openSockets} open in all`);
    if (s.stopped) {
      expect(s.made, "stopped-halts").toEqual(s.madeAtStop);
      expect(s.openSockets, "stopped-halts").toEqual(0);
      assert(s.state === "stopped", "stopped-halts", `the line is ${s.state} after it stopped`);
    }
    expect(s.pacer.on, "pacer-on-relay").toEqual(s.open && s.lineWay === "relay");
    assert(s.pacer.inFlight <= s.pacer.messageMost, "relay-bound", `${s.pacer.inFlight} in flight, past ${s.pacer.messageMost}`);
    assert(!(s.pacer.waiting > 0 && s.pacer.inFlight === 0), "no-stall", `${s.pacer.waiting} command(s) wait with nothing in flight`);
    if (s.open) expect(s.offSocket, "cmd-conservation").toEqual(s.pacer.on ? s.pacer.waiting : 0);
    w.collect(s.open ? `open via ${s.lineWay}` : s.state);
    w.collect(s.pacer.waiting > 0 ? "a command waited" : "none waiting");
    if (s.welcomed && s.takesBytes) w.collect("welcomed with bytes");
  },
});
