// Starting up at a live hub's scale, in one process, with the device's database (`fake-indexeddb`) and a hub played
// here: 16,710 threads, 1,421 notices, 932 open items, their `seen` rows and a core collection, sent as the feed
// sends a first catch-up in parts (frames of about 256 KiB of JSON, each raw DEFLATE alone, as the hub's `flate2`
// writes them). The code measured is this package's own engine: the one a browser runs in its worker.
//
//   npm run build && node dist/bench/startup.js
//   BENCH_RUNS=5 BENCH_OUT=startup.json node dist/bench/startup.js
//
// It measures, the median of `BENCH_RUNS` (3) of each:
//
// - cold (a device just paired, its database empty): ms to the first screen (`caught_up` `first`), ms to caught up,
//   the CPU the process spent from the start until the copy was saved, the engine's own busy time, the `values`
//   messages the page was sent, the time spent reading messages (inflating and parsing), the time spent saving;
// - warm (the database the cold start left, and a small catch-up): ms to `ready` (the first read in, a screen can
//   draw), ms to the whole copy read, ms to caught up, the bytes read from the database, and the CPU spent.
//
// The hub's messages are handed to the engine one task apart, as a socket would, all at once: the line is not the
// bottleneck here, the client is.

import "fake-indexeddb/auto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { deflateRawSync } from "node:zlib";

import { IdbDisk } from "../src/disk.js";
import { Engine } from "../src/engine.js";
import type { Row } from "../src/frames.js";
import type { ToPage } from "../src/protocol.js";

const num = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

const THREADS = num("BENCH_THREADS", 16_710);
const NOTICES = num("BENCH_NOTICES", 1_421);
const ITEMS = num("BENCH_ITEMS", 932);
const PROJECTS = num("BENCH_PROJECTS", 40);
const SEEN = num("BENCH_SEEN", 8_000);
const ASKS = num("BENCH_ASKS", 60);
const RUNS = num("BENCH_RUNS", 3);
const FRAME_JSON = 256 * 1024;
const REV = 500_000;
const KEY = "hpk_0123456789abcdef0123";
const MEMBER = "mem_01JD0000000000000000000003";

const pad = (n: number, w = 6) => String(n).padStart(w, "0");
const project = (n: number) => `prj_01JD00000000000000000${pad(n, 5)}`;
const threadId = (n: number) => `thr_01JD000000000000000${pad(n, 7)}`;
const words = (n: number, len: number) => `Item ${n}: ${"lorem ipsum dolor sit amet ".repeat(Math.ceil(len / 27)).slice(0, len)}`;

function threadRow(n: number): Row {
  return {
    id: threadId(n),
    project: n % 25 === 0 ? null : project(n % PROJECTS),
    title: `Thread ${n} about the ${["launch", "sync engine", "mobile app", "wiki", "billing"][n % 5]}`,
    role: n % 3 === 0 ? "rol_01M97EWDP5QCEZDEZM20FGYDE2" : null,
    state: n % 50 === 0 ? "running" : n % 7 === 0 ? "archived" : "idle",
    origin: n % 4 === 0 ? { kind: "hub", hidden: n % 8 === 0 } : { kind: "member", member: MEMBER },
    parent: n % 9 === 0 ? threadId(n - 1) : null,
    pinned: n % 97 === 0,
    snoozed_until: null,
    last_seq: 100 + (n % 900),
    last_line: `The last thing said in thread ${n}, cut to what a list draws.`,
    last_at: 1_794_873_600_000 + n * 1000,
    model: "claude-opus-5-5",
    harness: "claude-code",
    place: "plc_01M90GF409V5KE71TTKBFF69GW",
    rev: REV - (THREADS - n),
    created_rev: 1_000 + n,
    ...(n % 50 === 0 ? { running_since: 1_794_873_600_000, turn_by: { kind: "member", member: MEMBER } } : {}),
  };
}

function core(): Array<{ kind: string; row: Row }> {
  const out: Array<{ kind: string; row: Row }> = [{ kind: "workspace", row: { name: "Bench", rev: 1 } }, { kind: "member", row: { id: MEMBER, name: "Owner", rev: 1 } }];
  for (let p = 0; p < PROJECTS; p++) {
    out.push({ kind: "project", row: { id: project(p), name: `Project ${p}`, hive: threadId(p), rev: 10 + p, created_rev: 10 + p } });
    for (let o = 0; o < 5; o++) out.push({ kind: "outcome", row: { id: `out_${pad(p)}${pad(o, 3)}`, project: project(p), title: `Outcome ${o} of ${p}`, rev: 100 + p, state: "open" } });
    for (let w = 0; w < 10; w++) out.push({ kind: "wiki_page", row: { id: `wik_${pad(p)}${pad(w, 3)}`, project: project(p), slug: `page-${w}`, title: `Page ${w}`, rev: 200 + p } });
  }
  for (let r = 0; r < 8; r++) out.push({ kind: "role", row: { id: `rol_${pad(r)}`, name: `Role ${r}`, rev: 5 } });
  return out;
}

const seenRow = (n: number): Row => ({ member: MEMBER, row: { kind: "thread", id: threadId(n) }, seen: 100 + (n % 900), rev: REV - n });
const askRow = (n: number): Row => ({ id: `ask_${pad(n)}`, project: project(n % PROJECTS), thread: threadId(n), question: words(n, 120), raised: { at: 1_794_873_600_000 + n }, created_rev: 3_000 + n, rev: 3_000 + n });
const itemRow = (n: number): Row => ({ id: `itm_${pad(n)}`, project: project(n % PROJECTS), outcome: `out_${pad(n % PROJECTS)}000`, title: words(n, 60), body: words(n, 240), state: "open", rank: `a${pad(n)}`, created_rev: 4_000 + n, rev: 4_000 + n });
const noticeRow = (n: number): Row => ({ id: `ntc_${pad(n)}`, project: project(n % PROJECTS), kind: "deliverable", title: words(n, 80), body: words(n, 320), at: 1_794_873_600_000 + n, created_rev: 5_000 + n, rev: 5_000 + n });

/** A message as the hub sends it: `1, 1` and the frame's JSON, raw DEFLATE. */
function message(frame: Record<string, unknown>): ArrayBuffer {
  const body = deflateRawSync(Buffer.from(JSON.stringify(frame)));
  const out = new Uint8Array(body.length + 2);
  out[0] = 1;
  out[1] = 1;
  out.set(body, 2);
  return out.buffer;
}

/** Rows as catch-up frames of about `FRAME_JSON` of JSON; the first names `reset`. */
function rowsFrames(rows: Array<{ kind: string; row: Row }>, opts: { reset?: string[]; slim?: boolean; total: number }): ArrayBuffer[] {
  const out: ArrayBuffer[] = [];
  let chunk: unknown[] = [];
  let size = 0;
  let reset = opts.reset;
  const flush = () => {
    if (!chunk.length && !reset) return;
    out.push(message({ t: "rows", ...(reset ? { reset } : {}), changes: chunk, ...(opts.slim ? { slim: true } : {}), catch_up_total: opts.total }));
    reset = undefined;
    chunk = [];
    size = 0;
  };
  for (const r of rows) {
    const change = { change: "put", row: r };
    const one = JSON.stringify(change).length;
    if (size + one > FRAME_JSON) flush();
    chunk.push(change);
    size += one;
  }
  flush();
  return out;
}

/** The cold catch-up in parts (`sync.md`): core; the first screen (project 1's threads, their `seen`, the asks); the thread index; the rest. */
function coldCatchUp(): ArrayBuffer[] {
  const threads = Array.from({ length: THREADS }, (_, n) => ({ kind: "thread", row: threadRow(n) }));
  const onScreen = threads.filter((t) => t.row.project === project(1) && t.row.state !== "archived");
  const others = threads.filter((t) => !onScreen.includes(t));
  const seen = Array.from({ length: Math.min(SEEN, THREADS) }, (_, n) => ({ kind: "seen", row: seenRow(n) }));
  const onScreenIds = new Set(onScreen.map((t) => t.row.id));
  const seenFirst = seen.filter((s) => onScreenIds.has((s.row.row as Row).id as string));
  const seenRest = seen.filter((s) => !onScreenIds.has((s.row.row as Row).id as string));
  const asks = Array.from({ length: ASKS }, (_, n) => ({ kind: "ask", row: askRow(n) }));
  const items = Array.from({ length: ITEMS }, (_, n) => ({ kind: "item", row: itemRow(n) }));
  const notices = Array.from({ length: NOTICES }, (_, n) => ({ kind: "notice", row: noticeRow(n) }));
  const coreRows = core();
  const total = coreRows.length + threads.length + seen.length + asks.length + items.length + notices.length;
  return [
    message({ t: "welcome", member: MEMBER, rev: REV, version: 1, features: ["catch_up_parts", "app_version"], app_version: "0.1.0", hub_key: KEY, device: "dev_01JD0000000000000000000015" }),
    ...rowsFrames(coreRows, { reset: ["core"], total }),
    message({ t: "caught_up", rev: REV, part: "core" }),
    ...rowsFrames([...onScreen, ...seenFirst], { reset: ["threads"], slim: true, total }),
    ...rowsFrames(asks, { reset: ["open"], total }),
    message({ t: "caught_up", rev: REV, part: "first" }),
    ...rowsFrames([...others, ...seenRest], { slim: true, total }),
    message({ t: "caught_up", rev: REV, part: "threads" }),
    ...rowsFrames([...items, ...notices], { total }),
    message({ t: "caught_up", rev: REV }),
  ];
}

/** A warm catch-up: what changed while the device was away (50 threads, 10 items, 5 notices). */
function warmCatchUp(): ArrayBuffer[] {
  const changes = [
    ...Array.from({ length: 50 }, (_, n) => ({ kind: "thread", row: { ...threadRow(n * 7), title: `Renamed ${n}`, rev: REV + 1 + n } })),
    ...Array.from({ length: 10 }, (_, n) => ({ kind: "item", row: { ...itemRow(n), title: `Moved ${n}`, rev: REV + 60 + n } })),
    ...Array.from({ length: 5 }, (_, n) => ({ kind: "notice", row: noticeRow(NOTICES + n) })),
  ];
  const to = REV + 100;
  return [
    message({ t: "welcome", member: MEMBER, rev: to, version: 1, features: ["catch_up_parts", "app_version"], app_version: "0.1.0", hub_key: KEY, device: "dev_01JD0000000000000000000015" }),
    message({ t: "caught_up", rev: to, part: "core" }),
    ...rowsFrames(changes, { slim: true, total: changes.length }),
    message({ t: "caught_up", rev: to, part: "first" }),
    message({ t: "caught_up", rev: to, part: "threads" }),
    message({ t: "caught_up", rev: to }),
  ];
}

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

/** The hub's side of one connection: the messages are handed over one task apart once the hello came. */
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
      if (this.said) return;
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

interface Measured {
  [k: string]: number;
}

async function startOnce(name: string, messages: ArrayBuffer[], mode: { whole?: boolean; workingSet?: boolean; project?: string } = {}): Promise<Measured> {
  const posted: ToPage[] = [];
  let firstAt = 0;
  let readyAt = 0;
  const t0 = performance.now();
  const cpu0 = process.cpuUsage();
  bytesRead = 0;
  const opts = {
    url: "wss://hub.example.com/",
    token: "t",
    disk: new IdbDisk(name),
    locks: null,
    project: mode.project ?? project(1),
    socket: hubSocket(messages),
    ...(mode.whole ? { whole: true } : {}),
    ...(mode.workingSet ? { workingSet: true } : {}),
    post: (m: ToPage) => {
      posted.push(m);
      if (m.op === "status") {
        if (!readyAt && m.status.ready) readyAt = performance.now();
        if (!firstAt && m.status.first) firstAt = performance.now();
      }
    },
  };
  const engine = new Engine(opts as ConstructorParameters<typeof Engine>[0]);
  // What a first screen asks for: the project's discussions, the asks, the project's items, the notices.
  engine.handle({ op: "sub", sub: 1, what: { list: { kind: "thread", where: { project: mode.project ?? project(1) }, order: [{ field: "pinned", desc: true }, { field: "rank" }, { field: "bumped_rev", desc: true }, { field: "created_rev", desc: true }] } } });
  engine.handle({ op: "sub", sub: 2, what: { list: { kind: "ask", order: [{ field: "surfaced_at", desc: true }, { field: "raised.at", desc: true }, { field: "created_rev", desc: true }] } } });
  engine.handle({ op: "sub", sub: 3, what: { list: { kind: "item", where: { project: project(1) }, order: [{ field: "rank" }, { field: "created_rev" }] } } });
  engine.handle({ op: "sub", sub: 4, what: { list: { kind: "notice", order: [{ field: "at", desc: true }] } } });
  const started = engine.start();
  const wholeRead = started.then(() => performance.now());
  const deadline = Date.now() + 300_000;
  while (!engine.caughtUp) {
    if (Date.now() > deadline) throw new Error("not caught up in 5 minutes");
    await new Promise((r) => setTimeout(r, 1));
  }
  const caughtUpAt = performance.now();
  const wholeAt = await wholeRead;
  const readBytes = bytesRead;
  await engine.saveNow();
  const savedAt = performance.now();
  const cpu = process.cpuUsage(cpu0);
  const counts = engine.counts;
  const out: Measured = {
    readyMs: readyAt - t0,
    wholeReadMs: wholeAt - t0,
    firstMs: (firstAt || caughtUpAt) - t0,
    caughtUpMs: caughtUpAt - t0,
    savedMs: savedAt - t0,
    cpuMs: (cpu.user + cpu.system) / 1000,
    busyMs: counts.busy,
    valuesPosts: posted.filter((m) => m.op === "values").length,
    statusPosts: posted.filter((m) => m.op === "status").length,
    readMs: counts.readMs,
    saves: counts.saves,
    saveMs: counts.saveMs,
    loadMs: counts.loadMs,
    idbBytesRead: readBytes,
    rows: engine.copy.size(),
    frames: counts.frames,
    wireBytes: counts.wire,
  };
  engine.stop();
  await engine.saveNow().catch(() => {});
  return out;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

// ---------------------------------------------------------------------------------------------------------------------
// BEFORE vs AFTER, from each tree's own hub and engine
// ---------------------------------------------------------------------------------------------------------------------
//
// With `BENCH_DUMP_DIR`, the trees are put side by side from what the scale measure (`working_set_scale.rs`, each
// tree's hub) and the replay bench (`bench/replay.ts`, each tree's engine) wrote there, by tag:
//
// - BEFORE (`old`): `e4387a7`, before S1 and S2, its client as it took a catch-up (in parts);
// - S2 (`s2`): `a04ed44`, S1 + S2, the same;
// - AFTER (`new`): S1 + S2 + S3a, a working set.
//
// Sync work: the hub's time (loopback, its first take and the median of three after), the bytes on a modelled phone
// line (10 Mbit/s) and the engine's own time to caught up. The phone's wall clock adds the three round trips (60 ms)
// that open a line (TCP, TLS, the WebSocket), the same for every version: said apart, so no ratio hides behind it.

const MOBILE_BPS = num("BENCH_MOBILE_BPS", 10_000_000);
const MOBILE_RTT = num("BENCH_MOBILE_RTT", 60);

interface Side {
  label: string;
  tag: string;
  mode: string;
}

async function tableMain(dir: string) {
  const sides: Side[] = [
    { label: "BEFORE e4387a7 (pre-S1/S2)", tag: "old", mode: "full" },
    { label: "S2 a04ed44 (S1+S2)", tag: "s2", mode: "full" },
    { label: "AFTER S3a (working set)", tag: "new", mode: "ws" },
  ];
  type Meta = { hub_ms: Record<string, number>; hub_first_ms: Record<string, number>; warm_wholes: number; [k: string]: unknown };
  type Replay = { out: Record<string, { cold: Measured; warm: Measured }> };
  const read = <T>(name: string): T => JSON.parse(readFileSync(join(dir, name), "utf8")) as T;
  const lines: string[] = [];
  const metas = sides.map((side) => read<Meta>(`${side.tag}-meta.json`));
  const replays = sides.map((side) => read<Replay>(`${side.tag}-replay.json`));
  for (const phase of ["cold", "warm"] as const) {
    const rows: Array<[string, number[]]> = [];
    const at = (k: string) => sides.map((side, n) => replays[n]!.out[side.mode]![phase][k] ?? NaN);
    const hubFirst = sides.map((side, n) => metas[n]!.hub_first_ms[`${phase}-${side.mode}`] ?? NaN);
    const hub = sides.map((side, n) => metas[n]!.hub_ms[`${phase}-${side.mode}`] ?? NaN);
    const wire = at("wireBytes");
    const engine = at("caughtUpMs");
    const transfer = wire.map((b) => (b * 8 * 1000) / MOBILE_BPS);
    const work = (h: number[]) => h.map((v, n) => v + transfer[n]! + engine[n]!);
    rows.push(["rows held", at("rows")], ["frames", at("frames")], ["wire bytes", wire], ["hub ms (first take)", hubFirst], ["hub ms (median after)", hub]);
    rows.push(["engine ms → caught up", engine], ["engine CPU ms", at("cpuMs")], ["inflate+parse ms", at("readMs")], ["IDB write ms", at("saveMs")], ["IDB bytes read", at("idbBytesRead")], ["UI values posts", at("valuesPosts")]);
    rows.push([`wire transfer ms (${MOBILE_BPS / 1e6} Mbit/s)`, transfer]);
    rows.push(["**Sync work ms (hub first take)**", work(hubFirst)], ["**Sync work ms (hub median)**", work(hub)]);
    rows.push([`**Phone wall clock ms** (+ 3 × ${MOBILE_RTT} ms to open the line)`, work(hubFirst).map((v) => v + 3 * MOBILE_RTT)]);
    const fmt = (v: number) => (!Number.isFinite(v) ? "—" : v >= 100 ? Math.round(v).toLocaleString("en-US") : (Math.round(v * 10) / 10).toString());
    const ratio = (a: number, b: number) => (Number.isFinite(a) && Number.isFinite(b) && b > 0 ? `${(Math.round((a / b) * 10) / 10).toLocaleString("en-US")}×` : "—");
    lines.push(`\n### ${phase} start${phase === "warm" ? ` (collections sent whole: ${metas.map((m, n) => `${sides[n]!.tag} ${m.warm_wholes}`).join(", ")})` : ""}`);
    lines.push(`| metric | ${sides.map((s) => s.label).join(" | ")} | BEFORE ÷ AFTER | S2 ÷ AFTER |`, `|---|${sides.map(() => "---:").join("|")}|---:|---:|`);
    for (const [name, [b, s2, a]] of rows as Array<[string, [number, number, number]]>) lines.push(`| ${name} | ${fmt(b)} | ${fmt(s2)} | ${fmt(a)} | ${ratio(b, a)} | ${ratio(s2, a)} |`);
  }
  const scale = { ...metas[2]! } as Record<string, unknown>;
  for (const k of ["hub_ms", "hub_first_ms", "project", "member", "tag"]) delete scale[k];
  console.log(`scale: ${JSON.stringify(scale)}; engine: median of ${RUNS} runs each; node ${process.version}`);
  console.log(lines.join("\n"));
  process.exit(0);
}

async function main() {
  if (process.env.BENCH_DUMP_DIR) return tableMain(process.env.BENCH_DUMP_DIR);
  countReads();
  const cold = coldCatchUp();
  const warm = warmCatchUp();
  const runs: { cold: Measured[]; warm: Measured[] } = { cold: [], warm: [] };
  for (let r = 0; r < RUNS; r++) {
    const name = `bench-startup-${r}-${Date.now()}`;
    runs.cold.push(await startOnce(name, cold));
    runs.warm.push(await startOnce(name, warm));
  }
  const summary = (all: Measured[]) => Object.fromEntries(Object.keys(all[0]!).map((k) => [k, Math.round(median(all.map((m) => m[k]!)) * 10) / 10]));
  const result = {
    scale: { threads: THREADS, notices: NOTICES, items: ITEMS, seen: Math.min(SEEN, THREADS), projects: PROJECTS, asks: ASKS, runs: RUNS },
    node: process.version,
    cold: summary(runs.cold),
    warm: summary(runs.warm),
  };
  console.log(JSON.stringify(result, null, 2));
  const rows = ["readyMs", "wholeReadMs", "firstMs", "caughtUpMs", "savedMs", "cpuMs", "busyMs", "valuesPosts", "statusPosts", "readMs", "saves", "saveMs", "loadMs", "idbBytesRead", "rows", "frames", "wireBytes"];
  console.log(`\n| metric | cold | warm |\n|---|---:|---:|`);
  for (const k of rows) console.log(`| ${k} | ${result.cold[k]} | ${result.warm[k]} |`);
  if (process.env.BENCH_OUT) writeFileSync(process.env.BENCH_OUT, JSON.stringify(result, null, 2));
  process.exit(0);
}

void main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
