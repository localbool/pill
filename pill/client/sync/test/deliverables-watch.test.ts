// A list of deliverables on screen: the hub says what changes in it, to the
// line that watches, in the scope watched; said again on each new line; and
// never said at all to a hub that did not say `deliverables_watch`, not even
// on a line dialled again to one that went back to an older version. On each
// line after the first the list hears that anything may have changed, once
// the watch is said: what changed in between was told to nobody.

import "fake-indexeddb/auto";
import { test } from "node:test";
import assert from "node:assert/strict";

import type { DeliverablesEvent } from "../src/client.js";
import { IdbDisk } from "../src/disk.js";
import { DELIVERABLES_WATCH, FEATURES } from "../src/frames.js";
import type { ClientFrame, DeliverablesWatch } from "../src/frames.js";
import { startLocal } from "../src/local.js";
import { StandIn, until } from "./hub.js";
import { sleep } from "./util.js";

const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000 };
const PRJ = "prj_01JD0000000000000000000001";
const OTHER = "prj_01JD0000000000000000000002";
const DEL = "del_01JD0000000000000000000025";

// ------------------------------------------------------- the real feed

let made = 0;
/** A deliverable registered on the stand-in's record: its id. */
async function register(hub: StandIn, project: string | null, name: string): Promise<string> {
  const { output } = await hub.cmd("deliverable.register", {
    ...(project ? { project } : {}),
    name,
    media_type: "image/png",
    source: { kind: "provider", provider: "drive", external_id: `doc-${++made}` },
  });
  return output.deliverable.deliverable as string;
}

const tells = (events: DeliverablesEvent[], project: string | null, id: string) => events.some((e) => e.project === project && e.deliverables.includes(id));

test("what changes in the scope watched is heard, on every line, until it is let go", async () => {
  const hub = await StandIn.start();
  try {
    const launch = (await hub.ask("project", { name: "Spring launch" })).id as string;
    const taxes = (await hub.ask("project", { name: "Taxes" })).id as string;
    const { pill, engine, close } = await startLocal({ url: hub.url, token: hub.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp);
      assert.equal(pill.hasFeature(DELIVERABLES_WATCH), true);
      const one: DeliverablesEvent[] = [];
      const stop = pill.watchDeliverables(launch, (e) => one.push(e));
      await sleep(150);
      const poster = await register(hub, launch, "Poster.png");
      await until(() => tells(one, launch, poster), 5_000, "the project's is heard");
      await register(hub, taxes, "Receipt.png");
      await sleep(300);
      assert.ok(one.every((e) => e.project === launch), JSON.stringify(one));

      // A second list, of the whole workspace: each is told of its own alone.
      const all: DeliverablesEvent[] = [];
      const stopAll = pill.watchDeliverables(null, (e) => all.push(e));
      await sleep(150);
      const invoice = await register(hub, taxes, "Invoice.png");
      const home = await register(hub, null, "Home.png");
      const banner = await register(hub, launch, "Banner.png");
      await until(() => tells(all, taxes, invoice) && tells(all, null, home) && tells(all, launch, banner) && tells(one, launch, banner), 5_000, "each hears its own");
      assert.ok(one.every((e) => e.project === launch), JSON.stringify(one));

      // The line drops: watched again on the next, unasked.
      const welcomes = engine.welcomes;
      await hub.ask("restart");
      await until(() => engine.welcomes > welcomes && pill.status.caughtUp, 10_000, "the line is back");
      const after = await register(hub, taxes, "After.png");
      await until(() => tells(all, taxes, after), 5_000, "heard on the new line");

      // One let go leaves the other; the last leaves nothing.
      stopAll();
      stopAll();
      await sleep(150);
      const heardAll = all.length;
      const flyer = await register(hub, launch, "Flyer.png");
      await until(() => tells(one, launch, flyer), 5_000, "the list still open hears");
      assert.equal(all.length, heardAll);
      stop();
      await sleep(150);
      const heard = one.length;
      await register(hub, launch, "Unseen.png");
      await sleep(400);
      assert.equal(one.length, heard);
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
  }
});

// ------------------------------------------------------- a played hub

/** A hub played in this process: line `n` is welcomed with `features(n)`; every frame it hears, by line, and a way to say one or to cut the line. */
function playedHub(features: (n: number) => string[]) {
  const heard: ClientFrame[][] = [];
  let live: { say(frame: object): void; close(): void } | null = null;
  const socket = class {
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
    private n = heard.push([]) - 1;
    constructor(readonly url: string) {
      setImmediate(() => {
        this.readyState = 1;
        this.onopen?.({ type: "open" });
      });
    }
    say(frame: object) {
      const body = new TextEncoder().encode(JSON.stringify(frame));
      const out = new Uint8Array(body.length + 2);
      out[0] = 1;
      out.set(body, 2);
      this.onmessage?.({ data: out.buffer });
    }
    send(data: Uint8Array) {
      if (data[1] !== 0) return;
      const frame = JSON.parse(new TextDecoder().decode(data.subarray(2))) as ClientFrame;
      heard[this.n]!.push(frame);
      if (frame.t !== "hello") return;
      live = this;
      const rows = [
        { t: "welcome", member: "mem_01JD0000000000000000000003", rev: 50, batch_ms: 100, screenful: 400, warm_most: 64, version: 1, features: features(this.n), hub_key: "hpk_0123456789abcdef0123" },
        { t: "rows", reset: ["core", "open", "threads"], changes: [{ change: "put", row: { kind: "workspace", row: { name: "Played", rev: 1 } } }] },
        { t: "caught_up", rev: 50 },
      ];
      // A task apart: what is watched while the hello waits for its welcome is heard before it.
      setTimeout(() => rows.forEach((frame) => this.say(frame)), 30);
    }
    close() {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      setImmediate(() => this.onclose?.({ type: "close", code: 1000, reason: "" }));
    }
  };
  return {
    socket: socket as unknown as typeof WebSocket,
    heard,
    watches: (n: number) => heard[n]!.filter((f): f is DeliverablesWatch => f.t === "deliverables"),
    say: (frame: object) => live!.say(frame),
    cut: () => live!.close(),
  };
}

let disks = 0;
const on = (hub: ReturnType<typeof playedHub>) => startLocal({ url: "wss://hub.example.com/", token: "t", disk: new IdbDisk(`deliverables-watch-${++disks}`), socket: hub.socket, saveEvery: 20, locks: null, ...quick });

test("a hub that did not say deliverables_watch is never sent the frame, whatever is watched or let go", async () => {
  const hub = playedHub(() => ["catch_up_parts", "deliverables_paged"]);
  const { pill, close } = await on(hub);
  try {
    // Watched before the welcome, after it, and let go.
    const early = pill.watchDeliverables(PRJ, () => {});
    await pill.until((s) => s.caughtUp);
    assert.ok((hub.heard[0]![0] as { features?: string[] }).features?.includes(DELIVERABLES_WATCH), "the hello says this side takes it");
    const late = pill.watchDeliverables(null, () => {});
    await sleep(50);
    early();
    late();
    await sleep(50);
    hub.cut();
    await until(() => hub.heard.length > 1 && pill.status.caughtUp, 5_000, "a line again");
    pill.watchDeliverables(OTHER, () => {});
    await sleep(100);
    assert.deepEqual(hub.heard.flat().filter((f) => f.t === "deliverables"), []);
  } finally {
    await close();
  }
});

test("a hub that went back to an older version is sent none, before its welcome or after; one that came back says it again", async () => {
  const hub = playedHub((n) => (n === 1 ? ["catch_up_parts"] : ["catch_up_parts", DELIVERABLES_WATCH]));
  const { pill, close } = await on(hub);
  try {
    await pill.until((s) => s.caughtUp);
    pill.watchDeliverables(PRJ, () => {});
    await until(() => hub.watches(0).length === 1, 5_000, "said");
    hub.cut();
    // The line is open, its hello out and no welcome yet: the last line's features are not this one's.
    await until(() => hub.heard.length === 2 && hub.heard[1]!.length > 0, 5_000, "dialled again");
    const stop = pill.watchDeliverables(OTHER, () => {});
    await until(() => pill.status.caughtUp && !pill.hasFeature(DELIVERABLES_WATCH), 5_000, "the older hub's welcome");
    stop();
    await sleep(50);
    assert.deepEqual(hub.watches(1), []);
    hub.cut();
    await until(() => hub.heard.length === 3 && pill.hasFeature(DELIVERABLES_WATCH), 5_000, "updated again");
    await until(() => hub.watches(2).length > 0, 5_000, "said again unasked");
    assert.deepEqual(hub.watches(2), [{ t: "deliverables", watch: true, project: PRJ }]);
  } finally {
    await close();
  }
});

test("lists of one scope share one watch, of different scopes the whole workspace's; nothing is said twice", async () => {
  const hub = playedHub(() => [...FEATURES]);
  const { pill, close } = await on(hub);
  try {
    await pill.until((s) => s.caughtUp);
    const heard: Record<string, DeliverablesEvent[]> = { a: [], b: [], other: [] };
    const a = pill.watchDeliverables(PRJ, (e) => heard.a!.push(e));
    const b = pill.watchDeliverables(PRJ, (e) => heard.b!.push(e));
    await until(() => hub.watches(0).length > 0, 5_000, "said");
    const other = pill.watchDeliverables(OTHER, (e) => heard.other!.push(e));
    await until(() => hub.watches(0).length === 2, 5_000, "widened");

    hub.say({ t: "deliverables", rev: 60, project: PRJ, deliverables: [DEL] });
    hub.say({ t: "deliverables", rev: 61, project: OTHER, pages: true });
    // Of no project: outside projects, so neither's; and with nothing named, anything's.
    hub.say({ t: "deliverables", rev: 62, deliverables: [DEL] });
    hub.say({ t: "deliverables", rev: 63 });
    const any = { rev: 63, project: null, deliverables: [] };
    await until(() => heard.other!.length === 2, 5_000, "heard");
    assert.deepEqual(heard.a, [{ rev: 60, project: PRJ, deliverables: [DEL] }, any]);
    assert.deepEqual(heard.b, heard.a);
    assert.deepEqual(heard.other, [{ rev: 61, project: OTHER, deliverables: [], pages: true }, any]);

    a();
    other();
    await until(() => hub.watches(0).length === 3, 5_000, "narrowed again");
    b();
    await until(() => hub.watches(0).length === 4, 5_000, "let go");
    assert.deepEqual(hub.watches(0), [
      { t: "deliverables", watch: true, project: PRJ },
      { t: "deliverables", watch: true },
      { t: "deliverables", watch: true, project: PRJ },
      { t: "deliverables", watch: false },
    ]);
    // One late from a watch let go goes nowhere.
    hub.say({ t: "deliverables", rev: 64, project: PRJ, deliverables: [DEL] });
    await sleep(50);
    assert.equal(heard.a!.length, 2);
  } finally {
    await close();
  }
});

// ------------------------------------------------------- the gap between two lines

/**
 * A list of a project's deliverables on a line caught up: what it hears, and how many watches the line in use had been
 * sent as each word that anything may have changed left the engine.
 */
async function watching(hub: ReturnType<typeof playedHub>) {
  const local = await on(hub);
  const events: DeliverablesEvent[] = [];
  const saidBefore: number[] = [];
  const engine = local.engine as unknown as { post(message: { op: string; deliverables?: string[]; pages?: boolean }): void };
  const post = engine.post;
  engine.post = (message) => {
    if (message.op === "deliverables" && !message.deliverables?.length && !message.pages) saidBefore.push(hub.watches(hub.heard.length - 1).length);
    post(message);
  };
  // Watched before the first welcome: said with it, and nothing was missed.
  const letGo = local.pill.watchDeliverables(PRJ, (e) => events.push(e));
  await local.pill.until((s) => s.caughtUp);
  await until(() => hub.watches(0).length === 1, 5_000, "said");
  await sleep(50);
  assert.deepEqual([events, saidBefore], [[], []], "the first line missed nothing");
  return { ...local, events, saidBefore, letGo };
}
const ANY = { rev: 50, project: null, deliverables: [] };
const WATCH = { t: "deliverables", watch: true, project: PRJ };

test("moved to a better way without closing, the list hears that anything may have changed, after the watch is said there", async () => {
  const hub = playedHub(() => [...FEATURES]);
  const { pill, engine, events, saidBefore, close } = await watching(hub);
  try {
    let opened = 0;
    pill.onLineOpen(() => opened++);
    const ws = new hub.socket("ws://192.168.1.20:7420/");
    await until(() => ws.readyState === 1, 5_000, "the other way open");
    assert.equal(engine.line.swap(ws), true);
    await until(() => events.length > 0, 5_000, "told");
    await sleep(50);
    assert.deepEqual(events, [ANY], "once");
    assert.deepEqual([hub.watches(1), saidBefore], [[WATCH], [1]]);
    assert.equal(opened, 0, "no line opened: nothing else would have said so");
  } finally {
    await close();
  }
});

test("dialled again after a drop, the list hears that anything may have changed, after the watch is said; not from a hub that tells of none", async () => {
  const hub = playedHub((n) => (n === 2 ? ["catch_up_parts"] : [...FEATURES]));
  const { pill, events, saidBefore, close } = await watching(hub);
  try {
    const again = async (n: number) => {
      hub.cut();
      await until(() => hub.heard.length === n + 1 && pill.hasFeature(DELIVERABLES_WATCH) === (n !== 2) && pill.status.caughtUp, 5_000, `line ${n}`);
      await sleep(50);
    };
    await again(1);
    assert.deepEqual(events, [ANY]);
    assert.deepEqual([hub.watches(1), saidBefore], [[WATCH], [1]]);
    // An older hub: no watch, so no word of one.
    await again(2);
    assert.deepEqual([hub.watches(2), events.length], [[], 1]);
    // Updated: the watch is said again, and the list told.
    await again(3);
    assert.deepEqual([hub.watches(3), events, saidBefore], [[WATCH], [ANY, ANY], [1, 1]]);
  } finally {
    await close();
  }
});

test("a line dialled again once the list is let go says nothing of deliverables", async () => {
  const hub = playedHub(() => [...FEATURES]);
  const { pill, events, saidBefore, letGo, close } = await watching(hub);
  try {
    letGo();
    await until(() => hub.watches(0).length === 2, 5_000, "let go");
    hub.cut();
    await until(() => hub.heard.length === 2 && pill.status.caughtUp, 5_000, "a line again");
    await sleep(50);
    assert.deepEqual([hub.watches(1), events, saidBefore], [[], [], []]);
  } finally {
    await close();
  }
});
