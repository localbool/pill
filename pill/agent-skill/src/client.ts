// This agent's way to its hub: a line opened when first needed, and again when it dropped.

import { ulid } from "../../client/sync/src/ids.js";
import type { Frame, Obj } from "./codec.js";
import { NotPaired, Unreached } from "./errors.js";
import { Line } from "./line.js";
import type { Store } from "./store.js";

const WAITS = [0, 1_000, 3_000];
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

export class Client {
  private line: Promise<Line> | null = null;
  private last: Line | null = null;

  constructor(readonly store: Store) {}

  /** An open line, dialled up to three times. A hub that let this agent go is remembered as that. */
  open(): Promise<Line> {
    if (this.line && !this.last?.closed) return this.line;
    this.last = null;
    const line = this.dial();
    this.line = line;
    line.catch(() => {
      if (this.line === line) this.line = null;
    });
    return line;
  }

  private async dial(): Promise<Line> {
    const paired = this.store.paired();
    for (let tries = 0; ; tries++) {
      await pause(WAITS[tries]!);
      try {
        const line = await Line.open({ connection: paired.connection, hubKey: paired.hub_key, token: paired.token, have: this.store.rev() });
        this.last = line;
        this.store.setRev(Number(line.welcome.rev) || 0);
        line.onEnd((why) => this.gone(why, paired.token));
        return line;
      } catch (e) {
        this.gone(e, paired.token);
        if (!(e instanceof Unreached) || !e.again || tries + 1 >= WAITS.length) throw e;
      }
    }
  }

  /** The hub said this device is not paired any more: its token is dropped (never one paired since), and why is said in the one way. */
  gone(why: unknown, token: string): void {
    if (why instanceof NotPaired) {
      if (this.store.peek()?.token === token) this.store.disconnected(why.message);
      why.message = `This agent was disconnected in Pill (${why.message}). To connect again, ask for a new link from Settings -> External Agents.`;
    }
  }

  /** One of the feed's `get`s, by its `what`. */
  async get(what: string, fields: Obj = {}): Promise<Frame> {
    return (await this.open()).request({ ...fields, t: "get", what });
  }

  /** One of the hub's reads, by its name: its answer. */
  async read(name: string, args: Obj = {}): Promise<any> {
    return (await this.get("read", { name, args })).answer;
  }

  /** The rows of one collection. */
  rows(collection: string, args: Obj = {}): Promise<any> {
    return this.read("record.rows", { ...args, collection });
  }

  /** One of the hub's commands. Told again under the same id when the line drops under it, so it is done once. */
  async command(name: string, args: Obj = {}, raw?: Uint8Array): Promise<any> {
    const id = ulid();
    for (let tries = 0; ; tries++) {
      const line = await this.open();
      try {
        return (await line.command(id, name, args, raw)).output;
      } catch (e) {
        if (!(e instanceof Unreached) || !e.again || tries >= 2) throw e;
      }
    }
  }

  close(): void {
    this.last?.close();
    this.line = null;
  }
}
