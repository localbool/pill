// The stand-in hub (`pill/crates/sync/examples/stand_in.rs`) as a process
// the tests start: the feed over the real record, driven a line at a time.

import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
/** `pill/`, from `pill/client/sync/dist/test`. */
export const PILL = resolve(here, "../../../..");
export const STAND_IN = resolve(PILL, "target/release/examples/stand_in");

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

export class StandIn {
  readonly url: string;
  readonly token = "owner";
  private child: ChildProcessWithoutNullStreams;
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private n = 0;

  private constructor(child: ChildProcessWithoutNullStreams, addr: string) {
    this.child = child;
    this.url = `ws://${addr}/`;
  }

  static start(args: string[] = ["--quick"]): Promise<StandIn> {
    const child = spawn(STAND_IN, args, { stdio: ["pipe", "pipe", "pipe"] });
    child.stderr.on("data", (d) => process.stderr.write(`[stand-in] ${d}`));
    const lines = createInterface({ input: child.stdout });
    return new Promise((resolveStart, rejectStart) => {
      let hub: StandIn | null = null;
      child.on("exit", (code) => {
        if (!hub) rejectStart(new Error(`the stand-in hub stopped: ${code}`));
        for (const w of hub?.waiting.values() ?? []) w.reject(new Error("the stand-in hub stopped"));
      });
      lines.on("line", (line) => {
        const message = JSON.parse(line) as any;
        if (message.ready) {
          hub = new StandIn(child, message.ready.addr);
          resolveStart(hub);
          return;
        }
        const w = hub?.waiting.get(message.id);
        if (!w) return;
        hub!.waiting.delete(message.id);
        if (message.error !== undefined) w.reject(new Error(message.error));
        else w.resolve(message.ok);
      });
    });
  }

  /** Asks the stand-in to do something; its answer. */
  ask(op: string, args: Record<string, Json> = {}): Promise<any> {
    const id = ++this.n;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.child.stdin.write(JSON.stringify({ id, op, ...args }) + "\n");
    });
  }

  /** A command of the record, applied as the owner. Throws if refused. */
  async cmd(name: string, args: Json): Promise<{ rev: number; output: any }> {
    const answer = await this.ask("cmd", { name, args });
    if (answer.rejected) throw new Error(`${name} was refused: ${answer.reason}`);
    return answer;
  }

  /** A command sent as a thread: agents post on the board, the owner never does. Throws if refused. */
  async cmdAs(thread: string, name: string, args: Json): Promise<{ rev: number; output: any }> {
    const answer = await this.ask("cmd", { name, args, as: thread });
    if (answer.rejected) throw new Error(`${name} was refused: ${answer.reason}`);
    return answer;
  }

  /** The id of the row a command made. */
  async made(name: string, args: Json): Promise<string> {
    const { output } = await this.cmd(name, args);
    if (output.kind === "created") return output.row.id;
    if (output.kind === "raised") return output.ask.id;
    if (output.kind === "filed") return output.item;
    throw new Error(`${name} made no row: ${JSON.stringify(output)}`);
  }

  async stop(): Promise<void> {
    this.child.stdin.end();
    await new Promise((r) => {
      if (this.child.exitCode !== null) r(null);
      else this.child.on("exit", r);
      setTimeout(() => {
        this.child.kill("SIGKILL");
        r(null);
      }, 3_000);
    });
  }
}

/** Waits until `test` holds, checking every few milliseconds. */
export async function until(test: () => boolean | Promise<boolean>, ms = 10_000, what = "a condition"): Promise<void> {
  const end = Date.now() + ms;
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`${what} did not hold within ${ms} ms`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
