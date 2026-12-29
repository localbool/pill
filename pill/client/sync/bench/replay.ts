// The hub's own catch-ups played to this package's engine, cold (an empty database) then warm (what the cold one
// saved), at a live hub's scale. The messages are the feed's, written by its scale measure:
//
//   SCALE_DUMP=/tmp/dump SCALE_TAG=new cargo test --release -p pill-sync --test working_set_scale -- --nocapture
//   npm run build && REPLAY_DIR=/tmp/dump REPLAY_TAG=new REPLAY_MODES=full,ws node dist/bench/replay.js
//
// Only what every version of the engine has is used (its options, `start`, `caughtUp`, `counts`, `copy`), so the
// same file builds and runs in a tree from before working sets, and before S1 (`e4387a7`): copied in, it measures
// that tree's engine on that tree's hub's messages. Each mode is `legacy` (a catch-up in one part, thread rows
// whole), `full` (in parts, thread rows cut) or `ws` (a working set). The medians of `BENCH_RUNS` (5) are written
// to `REPLAY_OUT` as JSON; `bench/startup.ts` (`BENCH_DUMP_DIR`) puts the trees side by side.

import "fake-indexeddb/auto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { IdbDisk } from "../src/disk.js";
import { Engine } from "../src/engine.js";
import type { ToPage } from "../src/protocol.js";

const RUNS = Number(process.env.BENCH_RUNS) > 0 ? Number(process.env.BENCH_RUNS) : 5;

export type Measured = Record<string, number>;

/** Bytes read from the database: each `get`, `getAll` and `getAllKeys` answered, as JSON (a base's text as itself). */
let bytesRead = 0;
function countReads() {
  const proto = (globalThis as unknown as { IDBObjectStore: { prototype: Record<string, (...a: unknown[]) => unknown> } }).IDBObjectStore.prototype;
  for (const name of ["get", "getAll", "getAllKeys"]) {
    const was = proto[name]!;
    proto[name] = function (this: unknown, ...args: unknown[]) {
      const req = was.apply(this, args) as IDBRequest;
      req.addEventListener("success", () => {
        const r: unknown = req.result;
        if (r === undefined) return;
        bytesRead += typeof r === "string" ? r.length : JSON.stringify(r).length;
      });
      return req;
    };
  }
}

/** The messages of a catch-up as the scale measure wrote them: each a u32 length, little-endian, then its bytes. */
export function readDump(dir: string, name: string): ArrayBuffer[] {
  const bytes = readFileSync(join(dir, `${name}.bin`));
  const out: ArrayBuffer[] = [];
  for (let at = 0; at < bytes.length; ) {
    const len = bytes.readUInt32LE(at);
    at += 4;
    out.push(bytes.buffer.slice(bytes.byteOffset + at, bytes.byteOffset + at + len) as ArrayBuffer);
    at += len;
  }
  return out;
}

/** The hub's side of one connection: once the hello comes, its messages are handed over one task apart. */
function hubSocket(messages: ArrayBuffer[]) {
  return class Played {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    binaryType = "arraybuffer";
    bufferedAmount = 0;
    onopen: ((e: unknown) => void) | null = null;
    onmessage: ((e: unknown) => void) | null = null;
    onclose: ((e: unknown) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    private said = false;
    constructor(readonly url: string) {
      setImmediate(() => {
        this.readyState = 1;
        this.onopen?.({ type: "open" });
      });
    }
    send(data: Uint8Array) {
      if (this.said || data[1] !== 0) return;
      const frame = JSON.parse(new TextDecoder().decode(data.subarray(2))) as { t: string };
      if (frame.t !== "hello") return;
      this.said = true;
      let n = 0;
      const next = () => {
        if (this.readyState !== 1 || n >= messages.length) return;
        this.onmessage?.({ data: messages[n++]!.slice(0) });
        setImmediate(next);
      };
      setImmediate(next);
    }
    close() {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      setImmediate(() => this.onclose?.({ type: "close", code: 1000, reason: "" }));
    }
  } as unknown as typeof WebSocket;
}

/** One start over the database `name`, its catch-up played from `messages`; what it took. */
async function startOnce(name: string, messages: ArrayBuffer[], mode: { whole: boolean; workingSet: boolean; project: string }): Promise<Measured> {
  let firstAt = 0;
  let readyAt = 0;
  let values = 0;
  const t0 = performance.now();
  const cpu0 = process.cpuUsage();
  bytesRead = 0;
  const opts = {
    url: "wss://hub.example.com/",
    token: "t",
    disk: new IdbDisk(name),
    locks: null,
    project: mode.project,
    socket: hubSocket(messages),
    ...(mode.whole ? { whole: true } : {}),
    ...(mode.workingSet ? { workingSet: true } : {}),
    post: (m: ToPage) => {
      if (m.op === "values") values++;
      if (m.op === "status") {
        const s = m.status as { ready?: boolean; first?: boolean };
        if (!readyAt && s.ready) readyAt = performance.now();
        if (!firstAt && s.first) firstAt = performance.now();
      }
    },
  };
  const engine = new Engine(opts as unknown as ConstructorParameters<typeof Engine>[0]);
  // What a first screen asks for: the project's discussions, the asks, the project's items, the notices.
  engine.handle({ op: "sub", sub: 1, what: { list: { kind: "thread", where: { project: mode.project }, order: [{ field: "pinned", desc: true }, { field: "rank" }, { field: "bumped_rev", desc: true }, { field: "created_rev", desc: true }] } } } as never);
  engine.handle({ op: "sub", sub: 2, what: { list: { kind: "ask", order: [{ field: "created_rev" }] } } } as never);
  engine.handle({ op: "sub", sub: 3, what: { list: { kind: "item", where: { project: mode.project }, order: [{ field: "rank" }, { field: "created_rev" }] } } } as never);
  engine.handle({ op: "sub", sub: 4, what: { list: { kind: "notice", order: [{ field: "at", desc: true }] } } } as never);
  void engine.start();
  const deadline = Date.now() + 300_000;
  while (!engine.caughtUp) {
    if (Date.now() > deadline) throw new Error("not caught up in 5 minutes");
    await new Promise((r) => setTimeout(r, 1));
  }
  const caughtUpAt = performance.now();
  const readBytes = bytesRead;
  await engine.saveNow();
  const savedAt = performance.now();
  const cpu = process.cpuUsage(cpu0);
  const counts = engine.counts as unknown as Record<string, number>;
  const out: Measured = {
    readyMs: readyAt - t0,
    firstMs: (firstAt || caughtUpAt) - t0,
    caughtUpMs: caughtUpAt - t0,
    savedMs: savedAt - t0,
    cpuMs: (cpu.user + cpu.system) / 1000,
    busyMs: counts.busy ?? NaN,
    valuesPosts: values,
    readMs: counts.readMs ?? NaN,
    saves: counts.saves ?? NaN,
    saveMs: counts.saveMs ?? NaN,
    loadMs: counts.loadMs ?? NaN,
    idbBytesRead: readBytes,
    rows: engine.copy.size(),
    frames: counts.frames ?? NaN,
    wireBytes: counts.wire ?? NaN,
  };
  engine.stop();
  await engine.saveNow().catch(() => {});
  return out;
}

export const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

async function main() {
  const dir = process.env.REPLAY_DIR;
  if (!dir) throw new Error("REPLAY_DIR names the folder the scale measure wrote");
  const tag = process.env.REPLAY_TAG ?? "new";
  const modes = (process.env.REPLAY_MODES ?? "legacy,full,ws").split(",").filter(Boolean);
  const meta = JSON.parse(readFileSync(join(dir, `${tag}-meta.json`), "utf8")) as { project: string };
  countReads();
  const out: Record<string, { cold: Measured; warm: Measured }> = {};
  for (const mode of modes) {
    const cold = readDump(dir, `${tag}-cold-${mode}`);
    const warm = readDump(dir, `${tag}-warm-${mode}`);
    const runs: { cold: Measured[]; warm: Measured[] } = { cold: [], warm: [] };
    for (let r = 0; r < RUNS; r++) {
      const name = `replay-${tag}-${mode}-${r}-${Date.now()}`;
      const opts = { whole: mode === "legacy", workingSet: mode === "ws", project: meta.project };
      runs.cold.push(await startOnce(name, cold, opts));
      runs.warm.push(await startOnce(name, warm, opts));
    }
    const summary = (all: Measured[]) => Object.fromEntries(Object.keys(all[0]!).map((k) => [k, median(all.map((m) => m[k]!))])) as Measured;
    out[mode] = { cold: summary(runs.cold), warm: summary(runs.warm) };
    console.log(`${tag} ${mode}: cold caught up ${out[mode]!.cold.caughtUpMs!.toFixed(1)} ms, warm ${out[mode]!.warm.caughtUpMs!.toFixed(1)} ms`);
  }
  const result = { tag, node: process.version, runs: RUNS, out };
  if (process.env.REPLAY_OUT) writeFileSync(process.env.REPLAY_OUT, JSON.stringify(result, null, 2));
  process.exit(0);
}

if (process.env.REPLAY_DIR) {
  void main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
