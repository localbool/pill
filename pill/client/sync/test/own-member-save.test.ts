// The member's own row (their theme, their language) is on the device as soon as the hub says it changed: a page loaded
// again a moment later starts from it, not from the row before. Any other change waits its turn (`saveEvery`), and
// nothing is saved while a catch-up streams.

import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";

import { placeOf } from "../src/copy.js";
import { NoDisk } from "../src/disk.js";
import type { Delta } from "../src/disk.js";
import { Engine } from "../src/engine.js";
import type { Row } from "../src/frames.js";
import { until } from "./hub.js";

const KEY = "hpk_0123456789abcdef0123";

/** A WebSocket the engine dials, the test playing the hub. */
class HubSocket {
  static last: HubSocket;
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  binaryType = "blob";
  bufferedAmount = 0;
  hello = false;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(readonly url: string) {
    HubSocket.last = this;
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.({ type: "open" });
    }, 0);
  }
  send() {
    this.hello = true;
  }
  close() {
    this.readyState = 3;
  }
  say(...frames: object[]) {
    for (const frame of frames) {
      const body = deflateRawSync(Buffer.from(JSON.stringify(frame)));
      const out = new Uint8Array(body.length + 2);
      out[0] = 1;
      out[1] = 1;
      out.set(body, 2);
      this.onmessage?.({ data: out.buffer });
    }
  }
}

const put = (kind: string, row: Row) => ({ change: "put", row: { kind, row } });
const member = (id: string, theme: string, rev: number) => put("member", { id, name: id, ui_prefs: { appearance: { theme } }, rev });
const batch = (from: number, ...changes: object[]) => ({ t: "rows", from, to: from + 1, changes });
const beat = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** An engine caught up at 6 with every save it made since, and the theme in each; `save` may refuse one. */
async function caughtUp(extra: Record<string, unknown> = {}, save: (d: Delta) => Promise<void> = async () => {}) {
  const saves: Delta[] = [];
  const disk = Object.assign(new NoDisk(), {
    save: async (d: Delta) => {
      saves.push(d);
      await save(d);
    },
  });
  const engine = new Engine({ url: "wss://hub.example.com/", token: "t", disk, post: () => {}, socket: HubSocket as unknown as typeof WebSocket, locks: null, waitFirst: 10_000, saveEvery: 600_000, checkpointAfter: 600_000, ...extra });
  const started = engine.start();
  await until(() => engine.ready && HubSocket.last?.hello, 2_000, "the hello");
  const hub = HubSocket.last;
  const welcome = { t: "welcome", member: "mem_1", rev: 6, version: 1, features: ["catch_up_parts"], hub_key: KEY, device: "dev_1" };
  hub.say(welcome, { t: "rows", reset: ["core", "threads", "open"], changes: [member("mem_1", "nord", 6), member("mem_2", "nord", 6)] });
  await beat();
  assert.equal(saves.length, 0, "the member's own row in a catch-up is saved at its end, not as it comes");
  hub.say({ t: "caught_up", rev: 6, part: "core" }, { t: "caught_up", rev: 6, part: "first" }, { t: "caught_up", rev: 6, part: "threads" });
  await beat();
  assert.equal(saves.length, 0, "nor at its parts' ends");
  hub.say({ t: "caught_up", rev: 6 });
  await engine.saveNow();
  saves.length = 0;
  /** The theme of the member's own row in each save, written by itself or with the rest of its kind. */
  const themes = () =>
    saves.map((d) => {
      const row = d.rows.get(placeOf("member", "mem_1")) ?? d.wholes.find(([kind]) => kind === "member")?.[1].find((r) => (r as Row).id === "mem_1");
      return (row as { ui_prefs: { appearance: { theme: string } } } | undefined)?.ui_prefs.appearance.theme;
    });
  return { engine, hub, saves, themes, stop: async () => (engine.stop(), await started.catch(() => {})) };
}

test("the member's own row is saved as it comes; another member's, or any other row, waits its turn", async () => {
  const w = await caughtUp();
  try {
    w.hub.say(batch(6, member("mem_2", "dracula", 7)), batch(7, put("item", { id: "itm_1", rev: 8 })));
    await beat();
    assert.equal(w.saves.length, 0, "left to the next save");
    w.hub.say(batch(8, member("mem_1", "gruvbox", 9)));
    await beat();
    assert.deepEqual([w.saves.length, w.themes()], [1, ["gruvbox"]]);
    assert.deepEqual(w.saves[0]!.have, { core: 9, open: 9, threads: 9 }, "with all that came before it, at the copy's revision");
    w.hub.say(batch(9, put("item", { id: "itm_2", rev: 10 })));
    await beat();
    assert.equal(w.saves.length, 1, "and the rows after it wait again");
  } finally {
    await w.stop();
  }
});

test("a save waiting its turn is done with it: one write, and none again when its time comes", async () => {
  const w = await caughtUp({ saveEvery: 60 });
  try {
    w.hub.say(batch(6, put("item", { id: "itm_1", rev: 7 })), batch(7, member("mem_1", "gruvbox", 8)));
    await beat(200);
    assert.deepEqual([w.saves.length, w.themes()], [1, ["gruvbox"]]);
  } finally {
    await w.stop();
  }
});

test("a behind line's catch-up saves nothing as the member's own row comes", async () => {
  const w = await caughtUp();
  try {
    w.hub.say({ t: "behind" }, { t: "rows", changes: [member("mem_1", "gruvbox", 9)] });
    await beat();
    assert.equal(w.saves.length, 0);
    w.hub.say({ t: "caught_up", rev: 9 });
    await w.engine.saveNow();
    assert.deepEqual(w.themes(), ["gruvbox"]);
  } finally {
    await w.stop();
  }
});

test("two changes close together are written one after the other, the newer last; one that fails is tried again", async () => {
  let going = 0;
  let most = 0;
  let fails = 0;
  const w = await caughtUp({ saveRetryEvery: 20 }, async () => {
    most = Math.max(most, ++going);
    await beat(5);
    going--;
    if (fails-- > 0) throw new Error("the device is full");
  });
  try {
    w.hub.say(batch(6, member("mem_1", "gruvbox", 7)));
    await beat(1);
    w.hub.say(batch(7, member("mem_1", "dracula", 8)));
    await until(() => w.saves.length === 2 && going === 0, 2_000, "both saves");
    assert.deepEqual([w.themes(), most], [["gruvbox", "dracula"], 1]);
    fails = 1;
    w.hub.say(batch(8, member("mem_1", "nord", 9)));
    await until(() => w.saves.length === 4 && going === 0, 2_000, "the save tried again");
    assert.deepEqual(w.themes().slice(2), ["nord", "nord"]);
  } finally {
    await w.stop();
  }
});
