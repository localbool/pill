// A device of the sync system test (`../sync-system.system.ts`): the real `@pill/sync` `Engine`, keeping its copy in
// the real `IdbDisk` over `fake-indexeddb` (a fresh database each start, so `env.restart` of a device is a device
// starting cold), dialling the hub through the global `WebSocket` tear intercepts. Nothing stands between the engine
// and the line: what it sends and hears goes through tear's switch, which holds, cuts and orders it.
//
// One module serves both devices (`clientA`, `clientB`): `clientHost()` makes a host for each key. Its action is a
// rename made on the device (`engine.command`, as a page's would be); its snapshot is what the device shows of each
// thread (`engine.read`: the copy with the renames not yet answered drawn ahead), the copy's revision and digest, and
// every command made with the answer it got.
//
// Command ids are `<node>-<n>`, `n` kept in `ctx.dataDir` so a device restarted never reuses one.
//
// Every host process imports the whole test file, so nothing here runs at load: the engine, the disk and
// `fake-indexeddb` are imported in `start`, after tear's hooks are in place.

import { js } from "@anomaly/tear/host/js";
import type { JsContext, JsHost } from "@anomaly/tear/host/js";

import type { Engine } from "../../src/engine.js";
import type { ToPage } from "../../src/protocol.js";
import { HUB_KEY, THREADS } from "./hub-host.js";

export type ClientAction = { kind: "rename"; thread: string; title: string };

export interface Made {
  id: string;
  thread: string;
  title: string;
}

export interface ClientSnap {
  /** The line is open (welcomed or not). */
  open: boolean;
  /** The copy's revision, whether a catch-up is under way, and its digest (`engine.digest()`). */
  rev: number;
  catching: boolean;
  digest: string;
  /** What the device shows of each thread's title: `null` for a thread it shows none of. */
  titles: Record<string, string | null>;
  /** Commands made on this device since it started, and the answer each got (`true`: done, `false`: refused). */
  made: Made[];
  answers: Record<string, boolean>;
  /** Commands the engine still holds (unanswered, or answered and waiting for their batch). */
  waiting: number;
}

export interface Device {
  engine: Engine;
  made: Made[];
  answers: Record<string, boolean>;
  next: number;
  keep(n: number): void;
}

async function startDevice(ctx: JsContext): Promise<Device> {
  const fake = await import("fake-indexeddb");
  // `IdbDisk` reads key ranges from the global, as in a browser: the same module's as the factory it is given.
  (globalThis as unknown as Record<string, unknown>).IDBKeyRange = fake.IDBKeyRange;
  const { Engine } = await import("../../src/engine.js");
  const { IdbDisk } = await import("../../src/disk.js");
  const fs = await import("node:fs");

  const counter = `${ctx.dataDir}/next-command`;
  const next = ctx.restart && fs.existsSync(counter) ? Number(fs.readFileSync(counter, "utf8")) || 0 : 0;
  const hub = ctx.urls["hub"];
  if (!hub) throw new Error("the device has no way to the hub (links)");

  const device: Device = {
    engine: undefined as unknown as Engine,
    made: [],
    answers: {},
    next,
    keep(n: number) {
      fs.mkdirSync(ctx.dataDir, { recursive: true });
      fs.writeFileSync(counter, String(n));
    },
  };
  device.engine = new Engine({
    url: `${hub.replace(/^http/, "ws").replace(/\/$/, "")}/`,
    token: "pd_token",
    disk: new IdbDisk(ctx.node, new fake.IDBFactory()),
    post: (m: ToPage) => {
      if (m.op === "answer") device.answers[m.answer.id] = m.answer.ok;
    },
    locks: null,
    healthz: null,
    saveEvery: 50,
    waitFirst: 100,
    waitMost: 1_000,
    dialMost: 3_000,
    workingSet: true,
    whole: true,
    hubKey: HUB_KEY,
  });
  void device.engine.start();
  return device;
}

function rename(device: Device, ctx: JsContext, a: ClientAction): { sent: true; id: string } {
  const id = `${ctx.node}-${++device.next}`;
  device.keep(device.next);
  device.made.push({ id, thread: a.thread, title: a.title });
  device.engine.command(id, "thread.rename", { thread: a.thread, title: a.title });
  return { sent: true, id };
}

function observe(device: Device): ClientSnap {
  const d = device.engine.digest();
  const titles: Record<string, string | null> = {};
  for (const t of THREADS) {
    const row = device.engine.read("thread", t);
    titles[t] = row ? String(row.title) : null;
  }
  const line = (device.engine as unknown as { line: { state: string } }).line;
  return {
    open: line.state === "open",
    rev: d.rev,
    catching: d.catching,
    digest: d.digest,
    titles,
    made: device.made.map((m) => ({ ...m })),
    answers: { ...device.answers },
    waiting: device.engine.stats().waiting,
  };
}

/** A host for one device; the test makes one for each of its keys. */
export function clientHost(): JsHost<Device, ClientAction, ClientSnap> {
  return js<Device, ClientAction, ClientSnap>({
    start: (ctx) => startDevice(ctx),
    act: (device, a, ctx) => rename(device, ctx, a),
    observe: (device) => observe(device),
    stop: (device) => device.engine.stop(),
  });
}
