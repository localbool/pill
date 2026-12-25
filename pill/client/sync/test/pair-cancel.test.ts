// A pairing given up (`PairAbout.signal`): its line closes at once and nothing the hub says after counts, an approval
// already on its way least of all. Against a socket the test drives by hand, for each moment a cancel can fall in, and
// against the real hub and the real relay, for what the hub makes of it: the request ended, its link dead.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { getEventListeners } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { PairError, pair, pairRelay } from "../src/client.js";
import { parsePairLink } from "../src/relay.js";
import type { RelayPairLink } from "../src/relay.js";
import { PILL, until } from "./hub.js";
import { RealHub } from "./real.js";

const HUB_KEY = "hpk_0123456789abcdef0123";
const PAIRED = { t: "paired", device: "dev_1", member: "mem_1", token: "a-device-token", hub_key: HUB_KEY };
const waitingFor = (ms: number) => ({ t: "pair_waiting", request: "prq_1", expires_at: Date.now() + ms });

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A hub's frame as its message: `1, 0` and the JSON. */
function message(frame: object): { data: ArrayBuffer } {
  const json = new TextEncoder().encode(JSON.stringify(frame));
  const out = new Uint8Array(json.length + 2);
  out[0] = 1;
  out.set(json, 2);
  return { data: out.buffer };
}

/** A WebSocket that does only what the test says, and keeps what was done to it. */
function fakeSockets() {
  const made: Fake[] = [];
  class Fake {
    binaryType = "";
    onopen: ((e: object) => void) | null = null;
    onmessage: ((e: object) => void) | null = null;
    onerror: ((e: object) => void) | null = null;
    onclose: ((e: object) => void) | null = null;
    sent = 0;
    closed = 0;
    constructor(readonly url: string) {
      made.push(this);
    }
    send() {
      this.sent++;
    }
    close() {
      this.closed++;
    }
  }
  return { made, Socket: Fake as unknown as typeof WebSocket };
}

/** What `pairing` came to: its device, or its error. */
const outcome = (pairing: Promise<unknown>) =>
  pairing.then(
    (device) => ({ device, error: null }),
    (error: unknown) => ({ device: null, error }),
  );

function assertAborted(got: { device: unknown; error: unknown }) {
  assert.equal(got.device, null, "no device comes of a pairing given up");
  assert.ok(got.error instanceof PairError, String(got.error));
  assert.deepEqual({ aborted: got.error.aborted, refused: got.error.refused }, { aborted: true, refused: false });
}

/** Everything said on the console's warnings while `fn` runs. */
async function warnings(fn: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const was = console.warn;
  console.warn = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  try {
    await fn();
  } finally {
    console.warn = was;
  }
  return lines;
}

test("a PairError made as before is not an aborted one", () => {
  assert.deepEqual({ ...new PairError("denied", true) }, { refused: true, aborted: false, name: "PairError" });
});

test("given up before it began: no line is opened", async () => {
  const { made, Socket } = fakeSockets();
  const ac = new AbortController();
  ac.abort();
  assertAborted(await outcome(pair("ws://hub/", "pd_x", "A screen", HUB_KEY, 15_000, { signal: ac.signal }, Socket)));
  assert.equal(made.length, 0);
  assert.equal(getEventListeners(ac.signal, "abort").length, 0);
});

test("given up while connecting: the line closes, and an open already queued sends no pairing", async () => {
  const { made, Socket } = fakeSockets();
  const ac = new AbortController();
  const got = outcome(pair("ws://hub/", "pd_x", "A screen", HUB_KEY, 15_000, { signal: ac.signal }, Socket));
  const socket = made[0]!;
  const opened = socket.onopen!;
  ac.abort();
  opened({});
  assertAborted(await got);
  assert.deepEqual({ sent: socket.sent, closed: socket.closed }, { sent: 0, closed: 1 });
  assert.deepEqual([socket.onopen, socket.onmessage, socket.onerror, socket.onclose], [null, null, null, null]);
  assert.equal(getEventListeners(ac.signal, "abort").length, 0);
});

test("given up while waiting for an approval: the line closes, and an approval in any order after it counts for nothing", async () => {
  // `before`: the approval's message is heard first and still being read as the cancel falls; else it comes after.
  for (const before of [true, false]) {
    const { made, Socket } = fakeSockets();
    const ac = new AbortController();
    let waited = 0;
    const got = outcome(pair("ws://hub/", "pd_x", "A screen", HUB_KEY, 15_000, { signal: ac.signal, onWaiting: () => waited++ }, Socket));
    const socket = made[0]!;
    socket.onopen!({});
    assert.equal(socket.sent, 1);
    socket.onmessage!(message(waitingFor(60_000)));
    await until(() => waited === 1);
    const heard = socket.onmessage!;
    if (before) heard(message(PAIRED));
    ac.abort();
    if (!before) heard(message(PAIRED));
    heard(message(waitingFor(60_000)));
    assertAborted(await got);
    await pause(20);
    assert.equal(waited, 1, "nor is it said to wait again");
    assert.equal(socket.closed, 1);
  }
});

test("given up as the hub closed the line: aborted, not a hub that was not reached", async () => {
  const { made, Socket } = fakeSockets();
  const ac = new AbortController();
  const got = outcome(pair("ws://hub/", "pd_x", "A screen", HUB_KEY, 15_000, { signal: ac.signal }, Socket));
  made[0]!.onopen!({});
  made[0]!.onclose!({});
  ac.abort();
  assertAborted(await got);
});

test("a pairing that ended by itself leaves nothing on its signal, and a cancel after it changes nothing", async () => {
  const { made, Socket } = fakeSockets();
  const ac = new AbortController();
  const paired = pair("ws://hub/", "pd_x", "A screen", HUB_KEY, 15_000, { signal: ac.signal }, Socket);
  assert.equal(getEventListeners(ac.signal, "abort").length, 1);
  made[0]!.onopen!({});
  made[0]!.onmessage!(message(PAIRED));
  assert.equal((await paired).token, "a-device-token");
  assert.equal(getEventListeners(ac.signal, "abort").length, 0);
  ac.abort();
  assert.equal(made[0]!.closed, 1);

  const denied = outcome(pair("ws://hub/", "pd_x", "A screen", HUB_KEY, 15_000, { signal: new AbortController().signal }, Socket));
  made[1]!.onmessage!(message({ t: "bye", why: "unpaired", reason: "this screen was denied" }));
  const { error } = await denied;
  assert.ok(error instanceof PairError && error.refused && !error.aborted, "a refusal is still one");
});

/** The link's request and the link itself, as the hub's record holds them. */
function pairingIn(hub: RealHub, request: string) {
  const ws = hub.rows("workspace")[0] as unknown as {
    pairing_requests: { id: string; enrollment: string; state: string }[];
    enrollments: { id: string; revoked?: boolean }[];
  };
  const asked = ws.pairing_requests.find((r) => r.id === request);
  return { state: asked?.state, revoked: ws.enrollments.find((e) => e.id === asked?.enrollment)?.revoked === true };
}
const devices = (hub: RealHub) => hub.rows("device").length;

test("the real hub: given up while it waits, the request ends, its link is dead and no approval lets the screen in", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pill-pair-cancel-"));
  const hub = await RealHub.start(dir, { PILL_HUB_TAILSCALE_URL: "off" });
  try {
    const link = () => hub.cmd("device.pair_link", { via: "local" }).result.output as { token: string; hub_key: string };
    const before = devices(hub);
    const first = link();
    const ac = new AbortController();
    let request = "";
    const got = outcome(pair(hub.url, first.token, "A phone", first.hub_key, 15_000, { signal: ac.signal, onWaiting: (w) => (request = w.request) }));
    await until(() => request !== "", 15_000, "the hub waiting for an approval");
    assert.deepEqual(pairingIn(hub, request), { state: "waiting", revoked: false });
    ac.abort();
    assertAborted(await got);
    await until(() => pairingIn(hub, request).state === "ended", 15_000, "the hub ending the request");
    assert.equal(pairingIn(hub, request).revoked, true, "its link is dead");
    assert.throws(() => hub.cmd("device.approve_pairing", { request }));
    await assert.rejects(pair(hub.url, first.token, "A phone", first.hub_key), /expired or was used/);
    assert.equal(devices(hub), before, "no device was made");

    // Approved first, with the hub's answer in this side's socket as the cancel falls: the hub's program is run and
    // waited for in one go, so nothing is heard here between the two.
    const second = link();
    const crossed = new AbortController();
    let id = "";
    assertAborted(
      await outcome(
        pair(hub.url, second.token, "A phone", second.hub_key, 15_000, {
          signal: crossed.signal,
          onWaiting: (w) => {
            id = w.request;
            hub.cmd("device.approve_pairing", { request: id });
            crossed.abort();
          },
        }),
      ),
    );
    assert.equal(pairingIn(hub, id).state, "approved", "the approval did cross the cancel");
  } finally {
    await hub.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

/** A relay's own sockets, driven by hand: each keeps what was done to it, and is told of a close as a real one is. */
function relaySockets() {
  const outer: Outer[] = [];
  class Outer {
    binaryType = "";
    readyState = 0;
    onopen: ((e: object) => void) | null = null;
    onmessage: ((e: object) => void) | null = null;
    onerror: ((e: object) => void) | null = null;
    onclose: ((e: object) => void) | null = null;
    sent = 0;
    closed = 0;
    constructor() {
      outer.push(this);
    }
    open() {
      this.readyState = 1;
      this.onopen?.({});
    }
    ends(code: number, reason: string) {
      this.readyState = 3;
      this.onclose?.({ code, reason });
    }
    send() {
      this.sent++;
    }
    close() {
      this.closed++;
      if (this.readyState >= 2) return;
      this.readyState = 2;
      setTimeout(() => this.ends(1000, ""), 0);
    }
  }
  const { hub_key: hubKey, hub_id: hubId } = JSON.parse(readFileSync(resolve(PILL, "vendor/pill-link/web/test/vectors.json"), "utf8")) as { hub_key: string; hub_id: string };
  /** A pairing through the relay `name`: one of its own, as a hub known for version 1 is remembered by its relay. */
  const start = (name: string) => {
    const ac = new AbortController();
    const link = { mode: "relay", relayUrl: `https://${name}.example.com`, hubId, hubKey, token: "pd_x" } as RelayPairLink;
    return { ac, got: outcome(pairRelay(link, "A phone", 15_000, { signal: ac.signal }, { WebSocket: Outer as unknown as typeof WebSocket })) };
  };
  return { outer, start };
}

test("through a relay, given up at each step of the handshake: its socket closes at once, no other is made, and no failure is said", async () => {
  const { outer, start } = relaySockets();
  const said = await warnings(async () => {
    // Before the relay is dialled at all.
    const none = start("before");
    none.ac.abort();
    assertAborted(await none.got);
    await pause(50);
    assert.equal(outer.length, 0, "the relay is never dialled");

    // The relay dialled, not open yet.
    const dialling = start("dialling");
    await until(() => outer.length === 1);
    dialling.ac.abort();
    assert.equal(outer[0]!.closed, 1, "closed with the cancel, not once a timeout ends it");
    assertAborted(await dialling.got);

    // Open, the hello sent, the hub's answer awaited.
    const greeted = start("greeted");
    await until(() => outer.length === 2);
    outer[1]!.open();
    await until(() => outer[1]!.sent === 1);
    greeted.ac.abort();
    assert.equal(outer[1]!.closed, 1);
    assertAborted(await greeted.got);

    await pause(50);
    assert.equal(outer.length, 2, "no socket is made after a cancel");
    assert.deepEqual(outer.map((o) => o.sent), [0, 1], "nothing after the hello");
  });
  assert.deepEqual(said, []);
});

test("through a relay, given up as a hub refuses the version 2 hello: it is not dialled again with version 1", async () => {
  const { outer, start } = relaySockets();
  const refused = async (name: string) => {
    const n = outer.length;
    const pairing = start(name);
    await until(() => outer.length === n + 1);
    outer[n]!.open();
    await until(() => outer[n]!.sent === 1);
    outer[n]!.ends(4000, "handshake failed");
    return pairing;
  };
  assert.deepEqual(
    await warnings(async () => {
      const { ac, got } = await refused("crossed");
      ac.abort();
      assertAborted(await got);
      await pause(50);
      assert.equal(outer.length, 1, "the refusal opens no second socket");
    }),
    [],
  );
  // Nobody gave this one up: dialled again, as ever, and that second socket closes with a cancel too.
  const { ac, got } = await refused("again");
  await until(() => outer.length === 3);
  ac.abort();
  assertAborted(await got);
  assert.equal(outer[2]!.closed, 1);
});

test("through a relay, a failure nobody gave up is still said", async () => {
  const { outer, start } = relaySockets();
  const said = await warnings(async () => {
    const { got } = start("failed");
    await until(() => outer.length === 1);
    outer[0]!.ends(1006, "");
    const { error } = await got;
    assert.ok(error instanceof PairError && !error.aborted);
  });
  assert.equal(said.length, 1, said.join("\n"));
  assert.match(said[0]!, /^pill\.dev: relay tunnel failed: 1006 /);
});

test("given up by the socket class itself as it makes the line: closed, with no token sent", async () => {
  const { made, Socket } = fakeSockets();
  const ac = new AbortController();
  class Aborts extends (Socket as unknown as new (url: string) => object) {
    constructor(url: string) {
      super(url);
      ac.abort();
    }
  }
  assertAborted(await outcome(pair("ws://hub/", "pd_x", "A screen", HUB_KEY, 15_000, { signal: ac.signal }, Aborts as unknown as typeof WebSocket)));
  assert.deepEqual({ sent: made[0]!.sent, closed: made[0]!.closed }, { sent: 0, closed: 1 });
  assert.equal(getEventListeners(ac.signal, "abort").length, 0);
});

async function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });
}

test("through the real relay and the real hub: given up while it waits, the stream closes and the request ends", async () => {
  const port = await freePort();
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) if (!name.startsWith("PILL_")) env[name] = value;
  const relay = spawn(resolve(PILL, "target/release/pill-link"), [], { env: { ...env, PILL_LINK_LISTEN: `127.0.0.1:${port}`, RUST_LOG: "warn" }, stdio: "ignore" });
  const health = async () => (await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.json(), () => null)) as { hubs: number; tunnels: number } | null;
  const dir = await mkdtemp(join(tmpdir(), "pill-pair-cancel-relay-"));
  let hub: RealHub | null = null;
  try {
    await until(async () => (await health()) !== null, 15_000, "the relay listening");
    hub = await RealHub.start(dir, { PILL_HUB_TAILSCALE_URL: "off" });
    const at = hub;
    at.cmd("workspace.set_connection", { relay_url: `http://127.0.0.1:${port}`, relay: true });
    await until(async () => (await health())?.hubs === 1, 15_000, "the hub connecting to the relay");
    const made = at.cmd("device.pair_link", { via: "relay" }).result.output as { url: string };
    const link = (await parsePairLink(made.url)) as RelayPairLink;
    const before = devices(at);
    const ac = new AbortController();
    let request = "";
    const said = await warnings(async () => {
      const got = outcome(pairRelay(link, "A phone", 15_000, { signal: ac.signal, onWaiting: (w) => (request = w.request) }));
      await until(() => request !== "", 15_000, "the hub waiting for an approval");
      assert.equal((await health())?.tunnels, 1);
      ac.abort();
      assertAborted(await got);
      await until(async () => (await health())?.tunnels === 0, 15_000, "the stream through the relay closing");
      await until(() => pairingIn(at, request).state === "ended", 15_000, "the hub ending the request");
    });
    assert.deepEqual(said, []);
    assert.equal(pairingIn(at, request).revoked, true);
    assert.throws(() => at.cmd("device.approve_pairing", { request }));
    assert.equal(devices(at), before);
  } finally {
    await hub?.stop();
    relay.kill("SIGTERM");
    await rm(dir, { recursive: true, force: true });
  }
});
