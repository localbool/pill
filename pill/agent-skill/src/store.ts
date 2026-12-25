// What this agent keeps: its hub, how to reach it and the token it was given, in `~/.pill-agent` (or
// `PILL_AGENT_HOME`), readable by its own user alone.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { HubConnection } from "../../client/sync/src/relay.js";
import { NotPaired } from "./errors.js";

export interface Paired {
  version: 1;
  name: string;
  platform: string;
  device: string;
  member: string;
  /** The device's own token: whoever has it is this agent to the hub. Never printed. */
  token: string;
  /** The hub's key the pairing link named, checked on every line. */
  hub_key: string;
  connection: HubConnection;
  paired_at: string;
}

/**
 * How the last link this agent was given stands, until it is approved: kept so that `whoami` can say it while another
 * process waits, and after. Never the link, nor a token.
 */
export interface Pairing {
  state: "waiting" | "denied" | "expired" | "failed";
  name: string;
  platform: string;
  /** The process that waits, or waited. */
  pid: number;
  /** While waiting: until when (ms since 1970). */
  until: number;
  /** Once over: why, and when. */
  reason?: string;
  ended_at?: number;
}

/** How long a link that came to nothing is told of where an earlier pairing still stands. */
const TOLD_FOR = 60 * 60 * 1000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Left in place of `Paired` once the hub said this agent is disconnected: no token in it. */
interface Gone {
  version: 1;
  disconnected_at: string;
  reason: string;
}

export class Store {
  readonly dir: string;
  readonly path: string;

  constructor(dir = process.env.PILL_AGENT_HOME || join(homedir(), ".pill-agent")) {
    this.dir = dir;
    this.path = join(dir, "config.json");
  }

  /** Makes the folder where there is none, private to this user (one that is there is left as it is). Throws where it cannot be written, so a link is never spent for nothing. */
  prepare(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.write("probe", "");
    rmSync(join(this.dir, "probe"), { force: true });
  }

  private write(name: string, text: string): void {
    const path = join(this.dir, name);
    // Beside it and moved into place, made 0600 before a byte is in it: never half written, never readable by others.
    const next = `${path}.${process.pid}.tmp`;
    rmSync(next, { force: true });
    writeFileSync(next, text, { mode: 0o600, flag: "wx" });
    renameSync(next, path);
  }

  /** What `name` holds: null when it is not there, `"broken"` when it is no JSON object. */
  private read(name: string): object | "broken" | null {
    let text: string;
    try {
      text = readFileSync(join(this.dir, name), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    try {
      const kept: unknown = JSON.parse(text);
      return typeof kept === "object" && kept !== null ? kept : "broken";
    } catch {
      return "broken";
    }
  }

  /** The pairing kept here, or null: also when what is kept can't be read, so a new link can take its place. */
  peek(): Paired | null {
    const kept = this.read("config.json");
    return kept && kept !== "broken" && "token" in kept ? (kept as Paired) : null;
  }

  paired(): Paired {
    const paired = this.peek();
    if (paired) return paired;
    if (this.pairing()?.state === "waiting") throw new NotPaired("Still waiting for approval in Pill, under Settings -> External Agents. Run whoami to see when it comes.");
    const kept = this.read("config.json");
    if (kept === "broken") throw new NotPaired(`${this.path} can't be read. Ask for a new link from Pill's Settings -> External Agents and pair again.`);
    if (kept) throw new NotPaired("This agent was disconnected in Pill. To connect again, ask for a new link from Settings -> External Agents.");
    throw new NotPaired("Not paired with a hub yet. Ask for a link from Pill's Settings -> External Agents, then pair with it.");
  }

  /** How the last link stands, or null: none was given, it was approved, or it is long over and an earlier pairing stands. */
  pairing(now = Date.now()): Pairing | null {
    const kept = this.read("pairing.json");
    if (!kept || kept === "broken") return null;
    let last = kept as Pairing;
    if (last.state === "waiting") {
      if (now > last.until) last = { ...last, state: "expired", reason: "nobody approved it in time", ended_at: last.until };
      // The hub lets a link go once whoever showed it is gone.
      else if (!alive(last.pid)) last = { ...last, state: "failed", reason: "the process that waited for approval was stopped", ended_at: now };
      else return last;
    }
    return this.peek() && now - (last.ended_at ?? 0) > TOLD_FOR ? null : last;
  }

  /** This process waits for a link to be approved, or was told it won't be. */
  setPairing(pairing: Pairing): void {
    // Another link was given since: that one is told of.
    if (pairing.state !== "waiting" && this.othersWaits()) return;
    this.write("pairing.json", `${JSON.stringify(pairing, null, 2)}\n`);
  }

  /** Whether another process waits for a link now. */
  private othersWaits(): boolean {
    const last = this.pairing();
    return last?.state === "waiting" && last.pid !== process.pid;
  }

  save(paired: Paired): void {
    this.write("config.json", `${JSON.stringify(paired, null, 2)}\n`);
    rmSync(join(this.dir, "state.json"), { force: true });
    if (!this.othersWaits()) rmSync(join(this.dir, "pairing.json"), { force: true });
  }

  /** Forgets how the last link ended: something newer is told of now. One that still waits is another process's, and stands. */
  private forgetEnded(): void {
    if (this.pairing()?.state !== "waiting") rmSync(join(this.dir, "pairing.json"), { force: true });
  }

  /** The hub let this agent go: its token opens nothing, and is not kept. */
  disconnected(reason: string): void {
    this.forgetEnded();
    const gone: Gone = { version: 1, disconnected_at: new Date().toISOString(), reason };
    this.write("config.json", `${JSON.stringify(gone, null, 2)}\n`);
    rmSync(join(this.dir, "state.json"), { force: true });
  }

  clear(): void {
    rmSync(this.path, { force: true });
    this.forgetEnded();
    rmSync(join(this.dir, "state.json"), { force: true });
  }

  /** The newest revision of the record a line was opened at: the next is sent only what changed since. 0: none yet. */
  rev(): number {
    try {
      const { rev } = JSON.parse(readFileSync(join(this.dir, "state.json"), "utf8")) as { rev?: unknown };
      return typeof rev === "number" && Number.isSafeInteger(rev) && rev > 0 ? rev : 0;
    } catch {
      return 0;
    }
  }

  setRev(rev: number): void {
    try {
      this.write("state.json", JSON.stringify({ rev }));
    } catch {
      // Only a saving: the next line is sent more than it needs.
    }
  }
}
