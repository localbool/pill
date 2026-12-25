// One line to the hub's feed: straight to it (Tailscale, an https address, this machine), or end to end encrypted
// through a relay (`client/sync`'s PLK2 tunnel), where the hub proves the key its pairing link named before a byte of
// this agent's is sent.

import { BINARY_BYTES, FEATURES, MIN_VERSION, VERSION, WORKING_SET_FEATURE, WORKING_SET_JOBS_FEATURE } from "../../client/sync/src/frames.js";
import { E2E_KEY_MISMATCH, RELAY_DIAL_MOST, relayLineUrl, relaySocket } from "../../client/sync/src/relay.js";
import type { HubConnection } from "../../client/sync/src/relay.js";
import { decode, encode } from "./codec.js";
import type { Frame, Obj } from "./codec.js";
import { NotPaired, Refused, Unreached } from "./errors.js";
import { relayMost, relayPiece } from "./limits.js";
import { NodeSocket } from "./socket.js";

const PING_AFTER = 20_000;
const DEAD_AFTER = 60_000;

/** What both kinds of socket have that is used here. */
interface Wire {
  binaryType: string;
  onopen: ((event: any) => void) | null;
  onmessage: ((event: any) => void) | null;
  onclose: ((event: any) => void) | null;
  onactivity: (() => void) | null;
  /** The relay's tunnel: the most data one sealed frame carries. */
  readonly fragment?: number;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export function dial(connection: HubConnection): Wire {
  if (connection.mode === "direct") return new NodeSocket(connection.url) as Wire;
  const Through = relaySocket(connection, { WebSocket: NodeSocket as unknown as typeof WebSocket });
  return new Through(relayLineUrl(connection)) as unknown as Wire;
}

/** Why a line closed, in words, and whether dialling again may help. */
export function closedWords(code: number, reason: string): Unreached {
  if (code === E2E_KEY_MISMATCH) return new Unreached("Whoever answered could not prove your hub's key, so nothing was sent. Ask for a new link from Settings -> External Agents.", false);
  if (code === 4004) return new Unreached("Your Pill hub is not connected to the relay right now. Try again once it is online.");
  return new Unreached(`Could not reach the hub${reason ? `: ${reason}` : ""} (${code}).`);
}

export interface LineOptions {
  connection: HubConnection;
  hubKey: string;
  token: string;
  /** The revision this agent has the record at: only what changed since is sent. */
  have: number;
  /** Every change to the record and every notification, as the app is sent them. */
  live?: boolean;
  project?: string;
  onFrame?: (frame: Frame) => void;
}

interface Waiting {
  resolve: (frame: Frame) => void;
  reject: (e: Error) => void;
}

export class Line {
  welcome: Obj = {};
  /** Why it closed, once it has. */
  closed: Error | null = null;
  private readonly wire: Wire;
  private readonly waiting = new Map<string, Waiting>();
  private readonly enders: ((why: Error) => void)[] = [];
  private req = 0;
  private pings = 0;
  private heard = Date.now();
  private pinged = 0;
  private readonly clock: NodeJS.Timeout;

  private constructor(
    private readonly opts: LineOptions,
    private readonly ready: Waiting,
  ) {
    this.wire = dial(opts.connection);
    this.wire.binaryType = "arraybuffer";
    this.wire.onopen = () => this.raw(encode(this.hello()));
    this.wire.onmessage = (event) => this.take(event.data);
    this.wire.onactivity = () => (this.heard = Date.now());
    this.wire.onclose = ({ code, reason }) => this.end(code === 4001 ? new NotPaired(reason || "this agent is not paired") : closedWords(code, reason));
    const opening = Date.now() + RELAY_DIAL_MOST;
    this.clock = setInterval(() => {
      const now = Date.now();
      if (!this.welcome.t) {
        if (now > opening) this.fail(new Unreached("The hub did not answer in time."));
      } else if (now - this.heard > DEAD_AFTER) {
        this.fail(new Unreached("The line to the hub went quiet."));
      } else if (now - Math.max(this.heard, this.pinged) > PING_AFTER) {
        this.pinged = now;
        this.send({ t: "ping", n: ++this.pings });
      }
    }, 1_000);
  }

  static open(opts: LineOptions): Promise<Line> {
    return new Promise((resolve, reject) => {
      const line: Line = new Line(opts, { resolve: () => resolve(line), reject });
    });
  }

  private hello(): Obj {
    const { token, have, live, project } = this.opts;
    // Not live: a bounded set of rows, since none is kept here; and no notifications, which are for one that watches.
    const features = live ? FEATURES.filter((f) => f !== "catch_up_parts") : [...FEATURES.filter((f) => f !== "notifications_v1"), WORKING_SET_FEATURE, WORKING_SET_JOBS_FEATURE];
    return { t: "hello", token, have: { core: have, open: have, threads: have }, ...(project ? { project } : {}), parts: !live, version: VERSION, min_version: MIN_VERSION, max_version: VERSION, features };
  }

  private take(message: ArrayBuffer | string): void {
    this.heard = Date.now();
    let frame: Frame;
    try {
      frame = decode(message);
    } catch (e) {
      this.fail(new Unreached(`The hub sent ${e instanceof Error ? e.message : String(e)}.`, false));
      return;
    }
    switch (frame.t) {
      case "welcome":
        // Straight to it, the hub says its key here; through a relay it proved it already.
        if (this.opts.connection.mode === "direct" && frame.hub_key && frame.hub_key !== this.opts.hubKey) {
          this.fail(new Unreached("Another hub answered at this address than the one this agent was paired with.", false));
          return;
        }
        this.welcome = frame;
        this.ready.resolve(frame);
        this.opts.onFrame?.(frame);
        return;
      case "bye":
        this.fail(frame.why === "token" ? new NotPaired(String(frame.reason)) : new Unreached(`The hub closed the line: ${frame.reason}.`, frame.why !== "protocol"));
        return;
      case "done":
        this.answer(`c${frame.id}`, frame);
        return;
      case "refused":
        this.answer(`c${frame.id}`, new Refused(String(frame.reason)));
        return;
      case "pong":
        return;
    }
    if (typeof frame.req === "number" && this.waiting.has(`r${frame.req}`)) this.answer(`r${frame.req}`, frame.t === "failed" ? new Refused(String(frame.reason)) : frame);
    else this.opts.onFrame?.(frame);
  }

  private answer(key: string, got: Frame | Error): void {
    const waiting = this.waiting.get(key);
    this.waiting.delete(key);
    if (got instanceof Error) waiting?.reject(got);
    else waiting?.resolve(got);
  }

  private raw(bytes: Uint8Array): void {
    this.wire.send(bytes);
  }

  /** Sends a frame as it is, its answer (if any) left to `onFrame`. */
  send(frame: Obj): void {
    this.raw(encode(frame));
  }

  get relayed(): boolean {
    return this.opts.connection.mode === "relay";
  }

  /** The most of a file one command or read carries on this line. */
  get piece(): number {
    return this.relayed ? relayPiece(this.wire.fragment ?? 0) : 1024 * 1024;
  }

  get binary(): boolean {
    return Array.isArray(this.welcome.features) && this.welcome.features.includes(BINARY_BYTES);
  }

  private ask(key: string, frame: Obj, raw?: Uint8Array): Promise<Frame> {
    if (this.closed) return Promise.reject(this.closed);
    const bytes = encode(frame, raw, this.binary);
    // Past what a relay holds of a stream, it would cut the line.
    if (this.relayed && bytes.length > relayMost(this.wire.fragment ?? 0)) return Promise.reject(new Refused("Too large to send at once through the relay: upload it as a file instead."));
    return new Promise((resolve, reject) => {
      this.waiting.set(key, { resolve, reject });
      this.raw(bytes);
    });
  }

  /** Asks for something by a frame answered under its `req` (`get`, `page`, `detail`). */
  request(frame: Obj): Promise<Frame> {
    const req = ++this.req;
    return this.ask(`r${req}`, { ...frame, req });
  }

  command(id: string, name: string, args: Obj, raw?: Uint8Array): Promise<Frame> {
    return this.ask(`c${id}`, { t: "cmd", id, name, args }, raw);
  }

  onEnd(ender: (why: Error) => void): void {
    if (this.closed) ender(this.closed);
    else this.enders.push(ender);
  }

  private fail(why: Error): void {
    this.end(why);
    this.wire.close();
  }

  private end(why: Error): void {
    if (this.closed) return;
    this.closed = why;
    clearInterval(this.clock);
    this.ready.reject(why);
    for (const waiting of this.waiting.values()) waiting.reject(why);
    this.waiting.clear();
    for (const ender of this.enders) ender(why);
  }

  close(): void {
    this.fail(new Unreached("closed"));
  }
}
