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
import { loadMany } from "./ts.mjs";

// Node resolves solid-js to its server build, which runs no effects: these tests need the browser's.
const require = createRequire(import.meta.url);
const solidUrl = pathToFileURL(join(dirname(require.resolve("solid-js/package.json")), "dist/solid.js")).href;
const { createEffect, createRoot, flush } = await import(solidUrl);

const source = readFileSync(new URL("../src/sync.ts", import.meta.url), "utf8");
const solidImport = source.match(/import\s*\{([^}]*)\}\s*from\s*"solid-js";/);
assert.ok(solidImport, "sync.ts imports from solid-js");
/** What `settings/state.ts` takes from solid-js, beside what `sync.ts` does. */
const STATE_USES = ["createEffect", "createMemo", "createRoot", "createSignal", "runWithOwner", "untrack"];
// The sync package as built (`npm run build` in client/sync): the app's own name for it is its bundler's alias.
const built = (path) => new URL(`../../sync/dist/src/${path}`, import.meta.url).href;
// Settings' own word on the core rows (`coreIn`), over the same copy of `sync.ts`.
const [sync, settings] = await loadMany(["sync", "settings/state"], {
  "@pill/sync": `import { Pill, ROOT_DEPTH, directRoute, isE2eKey, isHubKey, kindOfFeed, rankOf, reachingOf, relayRoute, wayOf } from "${built("index.js")}";`,
  "solid-js": `import {${[...new Set([...solidImport[1].split(","), ...STATE_USES].map((n) => n.trim()).filter(Boolean))].join(", ")}} from "${solidUrl}";`,
  "../route": "const SETTINGS_AREAS = [], go = () => {}, settingsAt = () => '', settingsOfTab = () => '';",
  "../ui": "const str = (v) => (typeof v === 'string' ? v : '');",
  "./tabs": "const legacyItem = () => null, tabOf = () => null;",
  "../dictation/VoiceButton": "const onDictationSetup = () => {};",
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

/** The app's sync started on `disk` (`release` lets go of a read it holds up), its engine's line to a hub the test speaks for; and two screens' use of the lists. `offline`: no line is dialled. */
async function open(t, disk, release = () => {}, offline = false) {
  let socket = null;
  let away = false;
  class HubSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    bufferedAmount = 0;
    hello = false;
    constructor() {
      if (away) {
        setTimeout(() => this.drop(), 0);
        return;
      }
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
    drop() {
      this.readyState = 3;
      this.onclose?.({ type: "close", code: 1006, reason: "" });
    }
    /** The line goes, and the hub with it: every dial from here on fails. */
    gone() {
      away = true;
      this.drop();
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
      engine = new Engine({ url: data.url, token: data.token, workingSet: data.workingSet, disk, post: (m) => port1.postMessage(m), socket: HubSocket, locks: null, healthz: null, saveEvery: 600_000, checkpointAfter: 600_000, owedGrace: 50, offline });
      started = engine.start();
    };
    return port2;
  };
  const pill = await sync.start("wss://hub.example.com/", "t", null);
  const seen = { provider: [], joined: [], channels: [] };
  const catalogue = [];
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
    // As the model picker's catalogue does (`thread/pickerData.ts`).
    const kept = sync.useRowsIn("account", () => ({ kind: "account", order: [{ field: "name" }] }));
    createEffect(() => (kept.loaded() ? kept.rows().map((a) => a.name).join() : null), (v) => note(catalogue, v));
  });
  flush();
  if (!offline) await until(() => socket?.hello, "the hello");
  return { seen, catalogue, socket, pill, started, engine };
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

// ---- `copyWhole` and `useRowsIn`: what the model pickers' catalogue waits on ---------------------------------------------

test("copyWhole: as the engine says of the core rows, whatever else is on its way", () => {
  const s = { line: "open", whole: true, caughtUp: false, first: false, core: false, rev: 5, sync: { initial: false } };
  for (const [what, status, want] of [
    ["a first catch-up, its core rows in", { ...s, core: true, rev: 0, sync: { initial: true } }, true],
    ["a first catch-up, not yet", { ...s, rev: 0, sync: { initial: true } }, false],
    ["the tasks alone sent again", { ...s, core: true, resent: true }, true],
    ["the core rows sent again", { ...s, resent: true }, false],
    ["the rest of the device's copy left unread, the hub's core rows in", { ...s, core: true, whole: false }, true],
    ["a kept copy with its tasks cut short, offline", { ...s, core: true, line: "offline", rev: 0 }, true],
    ["a kept copy cut short among its core rows, offline", { ...s, line: "offline", rev: 0 }, false],
    ["a revision held, the core rows not", s, false],
  ])
    assert.equal(sync.copyWhole(status), want, what);
});

test("copyWhole, of a status that says nothing of the core rows: caught up, the first screen in, or a whole copy kept from before; never one still short", () => {
  const cold = { whole: true, caughtUp: false, first: false, rev: 0, sync: { initial: true } };
  const warm = { ...cold, rev: 5, sync: { initial: false } };
  for (const [what, s, want] of [
    ["no status yet", null, false],
    ["a first catch-up going", cold, false],
    ["a first catch-up, its first screen in", { ...cold, first: true }, true],
    ["caught up", { ...cold, caughtUp: true, first: true, rev: 6, sync: { initial: false } }, true],
    ["a kept copy, offline", warm, true],
    ["a kept copy still being read", { ...warm, whole: false }, false],
    ["emptied and sent again", { ...warm, resent: true }, false],
    ["emptied and sent again, its first screen in", { ...warm, first: true, resent: true }, true],
    ["a first screen said over a copy not read whole", { ...warm, whole: false, first: true }, false],
    ["a collection sent whole again", { ...warm, rev: 0 }, false],
    ["a collection sent whole again, the first screen in", { ...warm, rev: 0, first: true }, true],
    ["an engine that says no progress", { whole: true, caughtUp: false, first: false, rev: 5 }, true],
  ])
    assert.equal(sync.copyWhole(s), want, what);
});

const ALL = NAMES.join();
/** A device that kept `have` and every account from before; `more`: what else it says of its copy. */
const keptDisk = (have = { core: 5, open: 5, threads: 5 }, more = {}) =>
  Object.assign(new NoDisk(), {
    loadFirst: async () => ({ member: "mem_1", have, tails: {}, rows: ACCOUNTS.map((r) => ["account", r.name, r]), outbox: [], deltas: new Map(), slim: [], workingSet: true, partial: true, ...more }),
    loadRest: async () => ({ rows: [] }),
  });

test("with no word from the hub, a list of the copy this device kept is all in", async (t) => {
  const { seen, catalogue, pill } = await open(t, keptDisk());
  await until(() => (flush(), catalogue.at(-1) === ALL), "the accounts in");
  assert.equal(pill.status.caughtUp, false);
  assert.deepEqual(catalogue, [null, ALL], "never some of them");
  assert.deepEqual(seen.provider, ["wait"], "`useRowsLoaded` waits for the hub");
});

test("a first catch-up: its accounts are in as its core part ends, while `useRowsLoaded` waits for all of it", async (t) => {
  const { seen, catalogue, socket, pill } = await open(t, new NoDisk());
  // Some of them, and the rest in a frame of its own: none is read as all in until the part ends.
  socket.say(welcome(6), { t: "rows", reset: ["core"], changes: ACCOUNTS.slice(0, 1).map((r) => put("account", r)) });
  await wait(20);
  flush();
  assert.deepEqual(catalogue, [null]);
  socket.say({ t: "rows", changes: ACCOUNTS.slice(1).map((r) => put("account", r)) }, { t: "caught_up", rev: 6, part: "core" });
  await until(() => (flush(), catalogue.at(-1) === ALL), "all in");
  assert.deepEqual([pill.status.core, pill.status.first, pill.status.caughtUp], [true, false, false], "the tasks and threads still on their way");
  await wait(20);
  flush();
  assert.deepEqual(seen.provider, ["wait"], "`useRowsLoaded` waits for the end");
  socket.say({ t: "rows", reset: ["threads"], changes: [] }, { t: "rows", reset: ["open"], changes: [] }, { t: "caught_up", rev: 6 });
  await until(() => (flush(), seen.provider.at(-1) === "here"), "caught up");
  assert.deepEqual(catalogue, [null, ALL], "never some of them");
});

test("a kept copy whose first catch-up was cut short, with no network: its accounts are in unless it was cut among them", async (t) => {
  for (const [have, want] of [[{ core: 5, open: 0, threads: 0 }, [null, ALL]], [{ core: 5, open: 0, threads: 5 }, [null, ALL]], [{ core: 0, open: 0, threads: 0 }, [null]]]) {
    await t.test(JSON.stringify(have), async (t) => {
      const { catalogue, pill } = await open(t, keptDisk(have), undefined, true);
      await until(() => pill.status.whole, "the copy read");
      await wait(20);
      flush();
      assert.equal(pill.status.rev, 0);
      assert.deepEqual(catalogue, want);
    });
  }
});

test("a kept copy grown past its bound, with no network: its accounts are in once its rest is read", async (t) => {
  let release;
  const gate = new Promise((r) => (release = r));
  const disk = keptDisk(undefined, { rows: [], wsJobsBounded: true, wsSeedJobs: 1, jobsKept: 1_000_000 });
  disk.loadRest = async () => {
    await gate;
    return { rows: ACCOUNTS.map((r) => ["account", r.name, r]) };
  };
  const { catalogue, pill } = await open(t, disk, release, true);
  await wait(20);
  flush();
  assert.deepEqual([pill.status.ready, pill.status.core, catalogue], [true, false, [null]], "left on the device");
  release();
  await until(() => (flush(), catalogue.at(-1) === ALL), "in once read");
  assert.deepEqual([pill.status.rev, catalogue], [0, [null, ALL]]);
});

test("a kept copy whose tasks are sent whole again: its accounts are in all along", async (t) => {
  const { catalogue, socket, pill } = await open(t, keptDisk({ core: 5, open: 0, threads: 5 }));
  await until(() => (flush(), catalogue.at(-1) === ALL), "in before the hub answers");
  socket.say(welcome(6), { t: "rows", reset: ["open"], changes: [] }, { t: "caught_up", rev: 6, part: "core" }, { t: "caught_up", rev: 6, part: "first" });
  await until(() => pill.status.first, "the first screen");
  flush();
  assert.equal(pill.status.caughtUp, false, "the catch-up still going");
  assert.deepEqual(catalogue, [null, ALL]);
});

test("a kept copy whose accounts are sent whole again: not read as all in while they come", async (t) => {
  const { catalogue, socket } = await open(t, keptDisk());
  await until(() => (flush(), catalogue.at(-1) === ALL), "the accounts in");
  socket.say(welcome(6), { t: "rows", reset: ["core"], changes: [] });
  await until(() => (flush(), catalogue.at(-1) === null), "on their way again");
  socket.say({ t: "rows", changes: ACCOUNTS.slice(0, 2).map((r) => put("account", r)) }, { t: "caught_up", rev: 6, part: "core" });
  await until(() => (flush(), catalogue.at(-1) === "Anthropic,OpenAI"), "in again, as the hub has them now");
  assert.deepEqual(catalogue, [null, ALL, null, "Anthropic,OpenAI"]);
});

test("an account deleted as the list comes holds nothing up", async (t) => {
  const { catalogue, socket } = await open(t, keptDisk());
  await until(() => (flush(), catalogue.at(-1) === ALL), "the accounts in");
  socket.say(welcome(6), { t: "caught_up", rev: 6 }, { t: "rows", from: 6, to: 7, changes: [{ change: "gone", row: { kind: "account", id: "OpenAI" } }] });
  await until(() => (flush(), catalogue.at(-1) === "Anthropic,OpenRouter"), "one gone, the rest all in");
});

// ---- `coreIn`: what Settings > General waits on for Resources ------------------------------------------------------------

/** What `coreIn` says from here on, each value once it changes; and every `whole` the page was told. */
function watchCore(t, pill) {
  const said = { core: [], whole: [] };
  pill.settings = async () => ({ settings: [] });
  settings.useSettings();
  createRoot((d) => {
    t.after(d);
    createEffect(() => [settings.coreIn(), sync.status()?.whole], ([core, whole]) => {
      if (said.core.at(-1) !== core) said.core.push(core);
      if (said.whole.at(-1) !== whole) said.whole.push(whole);
    });
  });
  flush();
  return said;
}
/** A catch-up of everything to where its tasks have begun to come: the core rows and the first screen are in. */
const toOpen = [
  { t: "rows", reset: ["core"], changes: ACCOUNTS.map((r) => put("account", r)) },
  { t: "caught_up", rev: 6, part: "core" },
  { t: "rows", reset: ["threads"], changes: [] },
  { t: "rows", reset: ["open"], changes: [] },
  { t: "caught_up", rev: 6, part: "first" },
];

test("coreIn: a grown copy cut while its tasks come, with no hub to come back to, holds the core rows still, while its rest is read and after", async (t) => {
  let release;
  const gate = new Promise((r) => (release = r));
  let reads = 0;
  const disk = keptDisk(undefined, { rows: [], wsJobsBounded: true, wsSeedJobs: 1, jobsKept: 1_000_000 });
  disk.loadRest = async () => {
    reads++;
    await gate;
    return { rows: [] };
  };
  const { socket, pill } = await open(t, disk, release);
  const said = watchCore(t, pill);
  socket.say(welcome(6), ...toOpen);
  await until(() => (flush(), said.core.at(-1) && said.whole.at(-1)), "past its core rows");
  socket.gone();
  await until(() => (flush(), reads === 1 && pill.status.whole === false), "its rest being read");
  // Long enough for a dial or two more to fail, each of them said.
  await wait(600);
  flush();
  assert.deepEqual([pill.status.whole, settings.coreIn()], [false, true], "while it is read");
  release();
  await until(() => (flush(), said.whole.at(-1) === true), "its rest read");
  assert.notEqual(pill.status.line, "open");
  assert.deepEqual(said, { core: [false, true], whole: [false, true, false, true] });
});

test("coreIn: the tasks sent whole again to a copy that had caught up, and cut, take nothing from it; the core rows sent again do, until they are in", async (t) => {
  const { socket, pill } = await open(t, keptDisk());
  const said = watchCore(t, pill);
  socket.say(welcome(6), { t: "caught_up", rev: 6 });
  await until(() => (flush(), said.core.at(-1)), "caught up");
  socket.say({ t: "behind" }, { t: "rows", reset: ["open"], changes: [] });
  await until(() => (flush(), pill.status.resent), "the tasks sent again");
  assert.equal(settings.coreIn(), true);
  socket.say({ t: "rows", reset: ["core"], changes: [] });
  await until(() => (flush(), !settings.coreIn()), "the core rows sent again");
  socket.say({ t: "rows", changes: ACCOUNTS.map((r) => put("account", r)) }, { t: "caught_up", rev: 7, part: "core" });
  await until(() => (flush(), settings.coreIn()), "in again");
  socket.gone();
  await wait(50);
  flush();
  assert.deepEqual([pill.status.caughtUp, said.core], [false, [false, true, false, true]]);
});
