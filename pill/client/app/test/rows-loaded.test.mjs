// `useRowsLoaded` over the sync client itself, not a stand-in: the engine, its page client and `sync.ts`, with the test
// playing the hub and the device. What a screen does with it is what Models and Pair a device do: a thing not among the
// rows once they are loaded is gone (`ModelsArea` leaves a provider's page), and the first rows loaded are the ones known
// (`useJoined` takes any later one for a device just paired). So a list is never loaded while its rows are on their way:
// a reload whose catch-up ends before the device's copy is read whole, or a first catch-up as it ends. One that is
// empty at the hub is loaded, and empty.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { deflateRawSync } from "node:zlib";
import { load } from "./ts.mjs";

// Node resolves solid-js to its server build, which runs no effects: these tests need the browser's.
const require = createRequire(import.meta.url);
const solidUrl = pathToFileURL(join(dirname(require.resolve("solid-js/package.json")), "dist/solid.js")).href;
const { createEffect, createRoot, flush } = await import(solidUrl);

const source = readFileSync(new URL("../src/sync.ts", import.meta.url), "utf8");
const solidImport = source.match(/import\s*\{([^}]*)\}\s*from\s*"solid-js";/);
assert.ok(solidImport, "sync.ts imports from solid-js");
// The sync package as built (`npm run build` in client/sync): the app's own name for it is its bundler's alias.
const built = (path) => new URL(`../../sync/dist/src/${path}`, import.meta.url).href;
const sync = await load("sync", {
  "@pill/sync": `import { Pill, ROOT_DEPTH, directRoute, isE2eKey, isHubKey, kindOfFeed, rankOf, reachingOf, relayRoute, wayOf } from "${built("index.js")}";`,
  "solid-js": `import {${solidImport[1]}} from "${solidUrl}";`,
});
const { Engine, NoDisk } = await import(built("index.js"));

const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, what) => {
  for (let n = 0; n < 1_000; n++) {
    if (ok()) return;
    await wait(2);
  }
  throw new Error(`not in time: ${what}`);
};

const NAMES = ["Anthropic", "OpenAI", "OpenRouter"];
const put = (kind, row) => ({ change: "put", row: { kind, row } });
const ACCOUNTS = NAMES.map((name) => ({ name, rev: 5 }));
const DEVICES = ["dev_1", "dev_2"].map((id) => ({ id, member: "mem_1", rev: 5 }));

/** The app's sync started on `disk` (`release` lets go of a read it holds up), its engine's line to a hub the test speaks for; and two screens' use of the lists. */
async function open(t, disk, release = () => {}) {
  let socket = null;
  class HubSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    bufferedAmount = 0;
    hello = false;
    constructor() {
      socket = this;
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
    say(...frames) {
      for (const frame of frames) this.onmessage?.({ data: new Uint8Array([1, 1, ...deflateRawSync(Buffer.from(JSON.stringify(frame)))]).buffer });
    }
  }
  // The worker's place: the engine at the other end of a channel, each message a task of its own as a worker's are.
  const { port1, port2 } = new MessageChannel();
  let engine;
  let started;
  let dispose = () => {};
  const had = globalThis.Worker;
  t.after(async () => {
    release();
    dispose();
    engine?.stop();
    await started?.catch(() => {});
    port1.close();
    if (had === undefined) delete globalThis.Worker;
    else globalThis.Worker = had;
  });
  globalThis.Worker = function () {
    port1.onmessage = ({ data }) => {
      if (data.op !== "init") return engine.handle(data);
      engine = new Engine({ url: data.url, token: data.token, workingSet: data.workingSet, disk, post: (m) => port1.postMessage(m), socket: HubSocket, locks: null, healthz: null, saveEvery: 600_000, checkpointAfter: 600_000 });
      started = engine.start();
    };
    return port2;
  };
  const pill = await sync.start("wss://hub.example.com/", "t", null);
  const seen = { provider: [], joined: [], channels: [] };
  // Each value once it changes: an effect runs again on every status, whatever its compute gives.
  const note = (list, v) => void (list.length && list.at(-1) === v ? 0 : list.push(v));
  createRoot((d) => {
    dispose = d;
    const accounts = sync.useRowsLoaded("account", () => ({ kind: "account", order: [{ field: "name" }] }));
    // As `ModelsArea` decides on `#/settings/models/provider/OpenRouter`.
    createEffect(() => (!accounts.loaded() ? "wait" : accounts.rows().some((a) => a.name === "OpenRouter") ? "here" : "gone"), (v) => note(seen.provider, v));
    // As `useJoined` does on Pair a device.
    const devices = sync.useRowsLoaded("device", () => ({ kind: "device" }));
    let known = null;
    createEffect(
      () => (devices.loaded() ? devices.rows().map((r) => r.id) : null),
      (ids) => {
        if (!ids) return;
        for (const id of ids) if (known && !known.has(id)) seen.joined.push(id);
        known = new Set(ids);
      },
    );
    const channels = sync.useRowsLoaded("channel", () => ({ kind: "channel" }));
    createEffect(() => (channels.loaded() ? channels.rows().length : null), (n) => note(seen.channels, n));
  });
  flush();
  await until(() => socket?.hello, "the hello");
  return { seen, socket, pill, started, engine };
}

const welcome = (rev) => ({ t: "welcome", member: "mem_1", rev, version: 1, features: ["catch_up_parts", "working_set"], hub_key: "hpk_0123456789abcdef0123", device: "dev_1" });

test("a reload whose catch-up ends before the device's copy is read whole: nothing on it is read as gone, nor as new", async (t) => {
  let release;
  const gate = new Promise((r) => (release = r));
  const disk = Object.assign(new NoDisk(), {
    loadFirst: async () => ({ member: "mem_1", have: { core: 5, open: 5, threads: 5 }, tails: {}, rows: [], outbox: [], deltas: new Map(), slim: [], workingSet: true, partial: true }),
    loadRest: async () => {
      await gate;
      return { rows: [...ACCOUNTS.map((r) => ["account", r.name, r]), ...DEVICES.map((r) => ["device", r.id, r])] };
    },
  });
  const { seen, socket, pill, started, engine } = await open(t, disk, release);
  socket.say(welcome(6), { t: "caught_up", rev: 6 });
  assert.equal(engine.caughtUp, true, "the catch-up is over");
  await wait(50);
  flush();
  assert.deepEqual(seen, { provider: ["wait"], joined: [], channels: [null] }, "while the read is out");
  assert.equal(pill.status.caughtUp, false);
  release();
  await started;
  await until(() => (flush(), seen.provider.at(-1) === "here" && seen.channels.at(-1) === 0), "the rows in");
  await wait(20);
  flush();
  assert.deepEqual(seen, { provider: ["wait", "here"], joined: [], channels: [null, 0] }, "a list the hub holds nothing of is loaded, empty");
});

test("a first catch-up: its rows are in before anything reads the lists as loaded", async (t) => {
  const { seen, socket } = await open(t, new NoDisk());
  socket.say(
    welcome(6),
    // In one, no part of it told on the way: the catch-up's end alone brings the rows.
    { t: "rows", reset: ["core"], changes: [...ACCOUNTS.map((r) => put("account", r)), ...DEVICES.map((r) => put("device", r))] },
    { t: "rows", reset: ["threads"], changes: [] },
    { t: "rows", reset: ["open"], changes: [] },
    { t: "caught_up", rev: 6 },
  );
  await until(() => (flush(), seen.provider.at(-1) === "here"), "the rows in");
  await wait(20);
  flush();
  assert.deepEqual(seen, { provider: ["wait", "here"], joined: [], channels: [null, 0] });
  // A device paired from here on is news.
  socket.say({ t: "rows", from: 6, to: 7, changes: [put("device", { id: "dev_3", member: "mem_1", rev: 7 })] });
  await until(() => (flush(), seen.joined.length === 1), "the device joined");
  assert.deepEqual(seen.joined, ["dev_3"]);
});
