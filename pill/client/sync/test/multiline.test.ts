// Many ways to one hub (`multiline.ts`, `routes.ts`), with sockets and
// `/pill.json` answers made up here: the ways in their tiers, the race best
// first and staggered, a way to the local network only through the
// end-to-end handshake with the pinned key, a way that says another hub never
// given the token, ways not tried until what proves the hub is known, mixed
// content skipped, the welcome's keys pinned and a changed one stopping the
// line until trusted, failover, a way that comes and goes put last, a line
// open before the ways came taken on, moves that never take the line
// offline, and nothing tried while the page is hidden.

import { test } from "node:test";
import assert from "node:assert/strict";

import { Line } from "../src/line.js";
import type { LineState } from "../src/line.js";
import { MultiLine, QUICK_RETURN_MS } from "../src/multiline.js";
import type { HubKeyChanged, MultiLineOptions } from "../src/multiline.js";
import { E2E_KEY_MISMATCH } from "../src/relay.js";
import { directRoute, e2eUrlOf, feedOf, isE2eKey, isHubKey, isLoopbackHost, kindOfFeed, mixedContentBlocked, needsE2e, pillJsonOf, relayRoute, routesOf, sortRoutes } from "../src/routes.js";
import type { LastRoute, Route } from "../src/routes.js";
import { until } from "./hub.js";
import { sleep } from "./util.js";

const KEY = "hpk_0123456789abcdef0123";
const OTHER = "hpk_ffffffffffffffffffff";
/** The hub's Ed25519 key, and another hub's. */
const E2E = "A".repeat(43);
const E2E_OTHER = "B".repeat(42) + "A";

/** How each made-up address answers: opens after `ms`, or is refused (with `code`). */
interface Way {
  opens: boolean;
  ms: number;
  code?: number;
}

interface Fake {
  url: string;
  readyState: number;
  sent: unknown[];
  /** The key it was made to check, for an end-to-end socket. */
  key?: string;
  onclose: ((e: unknown) => void) | null;
  drop(code?: number): void;
}

/** Made-up WebSockets: each address answers as `ways` says; every one made is kept, with what it was sent. */
function fakes(ways: Map<string, Way>) {
  const made: Fake[] = [];
  const make = (key?: string) =>
    class Made {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = 0;
      binaryType = "blob";
      sent: unknown[] = [];
      key = key;
      onopen: ((e: unknown) => void) | null = null;
      onmessage: ((e: unknown) => void) | null = null;
      onclose: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      constructor(readonly url: string) {
        made.push(this as unknown as Fake);
        const way = ways.get(url) ?? { opens: false, ms: 1 };
        setTimeout(() => {
          if (this.readyState !== 0) return;
          if (way.opens) {
            this.readyState = 1;
            this.onopen?.({ type: "open" });
          } else {
            this.readyState = 3;
            this.onerror?.({ type: "error" });
            this.onclose?.({ type: "close", code: way.code ?? 1006, reason: way.code === E2E_KEY_MISMATCH ? "the hub's signature does not match its key" : "refused" });
          }
        }, way.ms);
      }
      send(data: unknown) {
        if (this.readyState !== 1) throw new Error("not open");
        this.sent.push(data);
      }
      close(code = 1000, reason = "") {
        if (this.readyState >= 2) return;
        this.readyState = 3;
        setTimeout(() => this.onclose?.({ type: "close", code, reason }), 0);
      }
      /** The far end drops it. */
      drop(code = 1006) {
        this.readyState = 3;
        this.onclose?.({ type: "close", code, reason: "gone" });
      }
    };
  return {
    Socket: make() as unknown as typeof WebSocket,
    e2eSocket: (key: string) => make(key) as unknown as typeof WebSocket,
    made,
    of: (url: string) => made.filter((f) => f.url === url),
  };
}

/** `/pill.json` answers, by the feed they are beside: a body, or no answer. */
function pills(said: Map<string, Record<string, unknown> | null>) {
  const asked: string[] = [];
  const fetchJson = async (url: string) => {
    asked.push(url);
    for (const [feed, body] of said) {
      if (pillJsonOf(feed) === url) {
        if (body === null) throw new Error("no answer");
        return body;
      }
    }
    throw new Error("no answer");
  };
  return { fetchJson, asked };
}

const PRIMARY = "wss://hub.example.com/";
const LAN = "ws://192.168.1.20:7420/";
const LAN_E2E = "ws://192.168.1.20:7420/e2e";
const TAIL = "wss://mbp.tail1234.ts.net/";

function route(kind: Route["kind"], url: string): Route {
  return directRoute(kind as Exclude<Route["kind"], "relay">, url);
}

function multi(extra: Partial<MultiLineOptions>): MultiLine {
  return new MultiLine({
    primary: { url: PRIMARY },
    pageSecure: false,
    stagger: 30,
    dialMost: 500,
    verifyMost: 200,
    upgradeEvery: 0,
    upgradeSoon: 10,
    ...extra,
  });
}

/** A line over `m`, open once it is: its states as they came. */
function lineOver(m: MultiLine, signedOut?: (why: string) => void): { line: Line; states: LineState[] } {
  const states: LineState[] = [];
  const line = new Line({
    url: PRIMARY,
    socket: m.socketClass(),
    greet: () => [{ t: "ping", n: 1 }],
    frame: () => {},
    state: (s) => {
      states.push(s);
      m.lineState(s);
    },
    waitFirst: 20,
    waitMost: 100,
    dialMost: 5_000,
    ...(signedOut ? { signedOut } : {}),
  });
  m.attach(line);
  return { line, states };
}

const stateOf = (m: MultiLine, kind: string) => m.snapshot().routes.find((r) => r.kind === kind)?.state;

test("the workspace's connection offers its ways in their tiers, this machine's only to the hub's own, and only those on", () => {
  const connection = {
    local: "http://127.0.0.1:7420",
    lan: { found: "http://192.168.1.20:7420", on: true },
    tailscale: { found: "https://mbp.tail1234.ts.net", on: true },
    custom: "https://hub.example.com",
    relay: { on: true, available: true, hub_id: "abcdefghijklmnopqrstuvwxyz234567", hub_key: E2E },
    prefer_tailnet: true,
  };
  assert.deepEqual(
    routesOf(connection).map((r) => [r.kind, r.url]),
    [
      ["lan", "ws://192.168.1.20:7420/"],
      ["tailscale", "wss://mbp.tail1234.ts.net/"],
      ["custom", "wss://hub.example.com/"],
      ["relay", "https://pill.link/pair/abcdefghijklmnopqrstuvwxyz234567"],
    ],
    "another device is never offered its own loopback",
  );
  assert.equal(routesOf(connection, { local: true })[0]!.kind, "local");
  assert.deepEqual(routesOf(connection).at(-1)!.relay, { relayUrl: "https://pill.link", hubKey: E2E });
  const fewer = routesOf({ local: "http://127.0.0.1:7420", lan: { found: "http://192.168.1.20:7420", on: false }, tailscale: { on: true }, relay: { on: false, hub_id: "x", hub_key: "y" } }, { local: true });
  assert.deepEqual(fewer.map((r) => r.kind), ["local"]);
  assert.deepEqual(routesOf(null), []);
  assert.deepEqual(sortRoutes([route("custom", PRIMARY), route("lan", LAN), relayRoute("https://pill.link", "k")]).map((r) => r.kind), ["lan", "custom", "relay"]);
  assert.equal(feedOf("https://hub.example.com"), "wss://hub.example.com/");
  assert.equal(pillJsonOf("ws://192.168.1.20:7420/"), "http://192.168.1.20:7420/pill.json");
  assert.equal(e2eUrlOf(LAN), LAN_E2E);
  assert.equal(kindOfFeed("ws://10.1.2.3:7420/"), "lan");
  // The local network, and plain ws:// to any other machine, go end to end; this machine, wss and the relay do not.
  assert.equal(needsE2e(route("lan", LAN)), true);
  assert.equal(needsE2e(route("custom", "ws://hub.example.com/")), true);
  assert.equal(needsE2e(route("local", "ws://127.0.0.1:7420/")), false);
  assert.equal(needsE2e(route("tailscale", TAIL)), false);
  assert.equal(mixedContentBlocked(route("lan", LAN), true), true);
  assert.equal(mixedContentBlocked(route("local", "ws://127.0.0.1:7420/"), true), false);
  // Keys are taken only in their shapes.
  assert.ok(isHubKey(KEY) && !isHubKey("hpk_x") && !isHubKey(E2E));
  assert.ok(isE2eKey(E2E) && !isE2eKey(KEY) && !isE2eKey("A".repeat(42) + "B"));
});

test("a dial races the ways best first, staggered, and the first that opens wins; a way still being tried goes back to idle", async () => {
  const ways = new Map<string, Way>([
    [LAN_E2E, { opens: false, ms: 5 }],
    [TAIL, { opens: true, ms: 40 }],
    [PRIMARY, { opens: true, ms: 400 }],
  ]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[TAIL, { hub_key: KEY }], [PRIMARY, { hub_key: KEY }]]));
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN), route("tailscale", TAIL)], stagger: 20 });
  const { line } = lineOver(m);
  line.dial();
  await until(() => line.state === "open", 3_000, "the line open");
  // The LAN failed at once, the tailnet went at once, and the paired way, slower, was still dialling when the tailnet opened.
  assert.equal(m.snapshot().activeRouteKind, "tailscale");
  assert.equal(stateOf(m, "lan"), "failed");
  assert.equal(stateOf(m, "tailscale"), "ok");
  assert.equal(stateOf(m, "custom"), "idle", "a way still being tried when another won is not left trying");
  assert.equal(of(TAIL)[0]!.sent.length, 1, "the hello went on the way that won");
  await sleep(450);
  for (const f of of(PRIMARY)) assert.notEqual(f.readyState, 1, "a later way that opened is closed");
  line.stop("done");
  m.stop();
});

test("a way to the local network goes only end to end with the pinned key, never in the clear; another hub there cannot answer", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: true, ms: 1 }], [PRIMARY, { opens: true, ms: 30 }]]);
  const { Socket, e2eSocket, made, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }]]));
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN)] });
  const { line } = lineOver(m);
  line.dial();
  await until(() => m.snapshot().activeRouteKind === "lan" && line.state === "open", 3_000, "on the local network");
  const lan = of(LAN_E2E)[0]!;
  assert.equal(lan.key, E2E, "dialled through the handshake, checked against the pinned key");
  assert.equal(lan.sent.length, 1, "the hello went only once the hub proved its key");
  assert.equal(made.filter((f) => f.url === LAN || (f.url.startsWith("ws://192.168.1.20") && f.key === undefined)).length, 0, "never a plain socket to the local network");
  line.stop("done");
  m.stop();

  // Another hub on that address cannot prove the key: mismatch, held out, nothing sent.
  const ways2 = new Map<string, Way>([[LAN_E2E, { opens: false, ms: 1, code: E2E_KEY_MISMATCH }], [PRIMARY, { opens: true, ms: 30 }]]);
  const second = fakes(ways2);
  const m2 = multi({ socket: second.Socket, e2eSocket: second.e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN)] });
  const two = lineOver(m2);
  two.line.dial();
  await until(() => two.line.state === "open", 3_000, "on the paired way");
  assert.equal(m2.snapshot().activeRouteKind, "custom");
  assert.equal(stateOf(m2, "lan"), "mismatch");
  assert.equal(second.of(LAN_E2E)[0]!.sent.length, 0);
  two.line.restart("again");
  await until(() => two.line.state === "open", 3_000, "open again");
  assert.equal(second.of(LAN_E2E).length, 1, "left out of the next dial");
  two.line.stop("done");
  m2.stop();
});

test("with no Ed25519 key known, a way to the local network is never dialled; the first welcome's keys open it", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: true, ms: 1 }], [PRIMARY, { opens: true, ms: 1 }]]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const { fetchJson, asked } = pills(new Map());
  const learned: Array<{ hubKey: string | null; e2eKey: string | null }> = [];
  const m = multi({ socket: Socket, e2eSocket, fetchJson, routes: [route("lan", LAN)], learned: (k) => learned.push(k) });
  const { line } = lineOver(m);
  line.dial();
  await until(() => line.state === "open", 3_000, "the line open");
  assert.equal(m.snapshot().activeRouteKind, "custom");
  assert.equal(stateOf(m, "lan"), "unverified");
  assert.deepEqual(asked, [], "the paired way needs no check while nothing says which hub to expect");
  assert.equal(of(LAN_E2E).length, 0);
  // A malformed key is ignored; the welcome's real keys are kept.
  assert.equal(m.welcome("not-a-key", "short"), null);
  assert.equal(m.hubKey, null);
  assert.equal(m.welcome(KEY, E2E), null);
  assert.deepEqual(learned.at(-1), { hubKey: KEY, e2eKey: E2E });
  line.restart("again");
  await until(() => m.snapshot().activeRouteKind === "lan" && line.state === "open", 3_000, "on the local network");
  line.stop("done");
  m.stop();
});

test("a way whose /pill.json says another hub is never dialled, and a welcome naming another key on another way leaves it out", async () => {
  const ways = new Map<string, Way>([[TAIL, { opens: true, ms: 1 }], [PRIMARY, { opens: true, ms: 20 }]]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[TAIL, { url: "/", hub_key: OTHER }], [PRIMARY, { hub_key: KEY }]]));
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, routes: [route("tailscale", TAIL)] });
  const { line } = lineOver(m);
  line.dial();
  await until(() => line.state === "open", 3_000, "the line open");
  assert.equal(m.snapshot().activeRouteKind, "custom");
  assert.equal(stateOf(m, "tailscale"), "mismatch");
  assert.equal(of(TAIL).length, 0, "no socket was ever made to the other hub");
  assert.equal(m.keyChanged, null, "another way's mismatch is not the paired hub's key changing");
  line.stop("done");
  m.stop();
});

test("the paired hub saying another key stops trying (no loop), until the person trusts it", async () => {
  const ways = new Map<string, Way>([[PRIMARY, { opens: true, ms: 1 }]]);
  const { Socket, e2eSocket, made } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: OTHER }]]));
  const changes: HubKeyChanged[] = [];
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, routes: [], keyChanged: (c) => changes.push(c) });
  const whys: string[] = [];
  const line = new Line({ url: PRIMARY, socket: m.socketClass(), greet: () => [], frame: () => {}, state: (s, why) => s === "offline" && why && whys.push(why), waitFirst: 10, waitMost: 20 });
  m.attach(line);
  line.dial();
  await until(() => changes.length > 0, 3_000, "the key change said");
  assert.deepEqual(changes[0], { key: "hub_key", pinned: KEY, said: OTHER, routeId: m.snapshot().routes[0]!.id, primary: true });
  assert.equal(made.length, 0, "nothing was dialled to it");
  await sleep(150);
  assert.equal(made.length, 0, "and nothing is, while the person has not decided");
  assert.match(whys.at(-1) ?? "", /pair again, or trust the new key/);
  // Trusted: the new key is pinned, and the paired way is used again.
  assert.equal(m.trust()?.said, OTHER);
  assert.equal(m.hubKey, OTHER);
  assert.equal(m.keyChanged, null);
  await until(() => line.state === "open", 3_000, "open again on the paired way");
  line.stop("done");
  m.stop();
});

test("a device paired through the relay proves the local network by its relay key; a relay way to another key is not trusted", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: true, ms: 1 }]]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const relaySockets: string[] = [];
  const failing = (target: { relayUrl: string; hubKey: string }) => {
    relaySockets.push(target.hubKey);
    class Never {
      readyState = 0;
      onclose: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      onopen: ((e: unknown) => void) | null = null;
      onmessage: ((e: unknown) => void) | null = null;
      binaryType = "arraybuffer";
      constructor() {
        setTimeout(() => this.onclose?.({ code: 4004, reason: "the hub is not connected" }), 5);
      }
      close() {}
      send() {}
    }
    return Never as unknown as typeof WebSocket;
  };
  const m = new MultiLine({
    primary: { url: "https://pill.link/pair/hub", relay: { relayUrl: "https://pill.link", hubKey: E2E } },
    // The paired relay again by its id (one way, not two), and a relay to another key.
    routes: [route("lan", LAN), relayRoute("https://pill.link/", E2E, "abcdefghijklmnopqrstuvwxyz234567"), relayRoute("https://relay.example.com", E2E_OTHER, "x")],
    socket: Socket,
    e2eSocket,
    relaySocket: failing,
    fetchJson: pills(new Map()).fetchJson,
    pageSecure: false,
    stagger: 20,
    upgradeEvery: 0,
  });
  const relays = m.snapshot().routes.filter((r) => r.kind === "relay");
  assert.equal(relays.length, 2, "the paired relay once, and the other");
  assert.equal(relays.filter((r) => r.primary).length, 1);
  assert.equal(relays.find((r) => !r.primary)!.url.startsWith("https://relay.example.com"), true);
  const { line } = lineOver(m);
  line.dial();
  await until(() => line.state === "open", 3_000, "the line open");
  assert.equal(m.snapshot().activeRouteKind, "lan");
  assert.equal(of(LAN_E2E)[0]!.key, E2E, "checked against the relay key it was paired by");
  assert.equal(relays.length, 2);
  assert.equal(m.snapshot().routes.find((r) => r.url.startsWith("https://relay.example.com"))!.state, "unverified");
  assert.ok(!relaySockets.includes(E2E_OTHER), "never dialled a relay to another key");
  line.stop("done");
  m.stop();
});

test("a route given as primary is not trusted for it: only the way the line was made with is", () => {
  const spoof = { ...route("custom", "wss://elsewhere.example.com/"), primary: true };
  const m = multi({ routes: [spoof] });
  const s = m.snapshot().routes;
  assert.equal(s.find((r) => r.url === "wss://elsewhere.example.com/")!.primary, undefined);
  assert.equal(s.find((r) => r.url === PRIMARY)!.primary, true);
  m.stop();
});

test("an https page skips plain ws:// ways to other machines as blocked, and never dials them", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: true, ms: 1 }], [TAIL, { opens: true, ms: 5 }]]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[TAIL, { hub_key: KEY }]]));
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, pageSecure: true, routes: [route("lan", LAN), route("tailscale", TAIL)] });
  const { line } = lineOver(m);
  line.dial();
  await until(() => line.state === "open", 3_000, "the line open");
  assert.equal(m.snapshot().activeRouteKind, "tailscale");
  assert.equal(stateOf(m, "lan"), "blocked");
  assert.equal(of(LAN_E2E).length, 0);
  line.stop("done");
  m.stop();
});

test("when the line drops, the next dial fails over; a way that just dropped goes last, so a way that comes and goes cannot keep taking the line down", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: true, ms: 1 }], [PRIMARY, { opens: true, ms: 1 }]]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }]]));
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN)], dropCooldown: 300 });
  const { line } = lineOver(m);
  line.dial();
  await until(() => m.snapshot().activeRouteKind === "lan" && line.state === "open", 3_000, "on the local network");
  // The local network blips: the way is still there, but it just dropped.
  of(LAN_E2E).find((f) => f.readyState === 1)!.drop();
  await until(() => line.state === "open", 3_000, "open again");
  assert.equal(m.snapshot().activeRouteKind, "custom", "the way that just dropped went last: the paired way won");
  // Gone for good: the race tries it, last, and fails over.
  ways.set(LAN_E2E, { opens: false, ms: 1 });
  of(PRIMARY).find((f) => f.readyState === 1)!.drop();
  await until(() => line.state === "open", 3_000, "open again");
  assert.equal(m.snapshot().activeRouteKind, "custom");
  // Back, and after its cooldown it goes first again.
  ways.set(LAN_E2E, { opens: true, ms: 1 });
  await sleep(350);
  line.restart("again");
  await until(() => m.snapshot().activeRouteKind === "lan" && line.state === "open", 3_000, "the local network first again");
  line.stop("done");
  m.stop();
});

test("a 4001 on a way that is not the paired one still signs the device out, and nothing more is tried", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: true, ms: 1 }], [PRIMARY, { opens: true, ms: 1 }]]);
  const { Socket, e2eSocket, made, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }]]));
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN)] });
  let out = "";
  const { line } = lineOver(m, (why) => {
    out = why;
    m.stop();
  });
  line.dial();
  await until(() => m.snapshot().activeRouteKind === "lan" && line.state === "open", 3_000, "on the local network");
  of(LAN_E2E)[0]!.drop(4001);
  await until(() => line.state === "stopped", 3_000, "stopped");
  assert.ok(out.length > 0, "signed out");
  const before = made.length;
  await m.probe();
  assert.equal(made.length, before, "a probe dials nothing once signed out");
  assert.equal(await m.upgrade(), false);
});

test("a better way takes the line over make-before-break: only after answering in a row, only while idle, and never offline", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: false, ms: 1 }], [PRIMARY, { opens: true, ms: 1 }]]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }]]));
  let idle = false;
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN)], upgradeWins: 2, upgradeAfter: 0, upgradeSoon: 60_000, idle: () => idle });
  const { line, states } = lineOver(m);
  line.dial();
  await until(() => line.state === "open", 3_000, "the line open");
  assert.equal(m.snapshot().activeRouteKind, "custom");
  const first = of(PRIMARY).find((f) => f.readyState === 1)!;
  const opened = states.length;
  // Back home: the local network answers.
  ways.set(LAN_E2E, { opens: true, ms: 1 });
  assert.equal(await m.upgrade(), false, "one answer is not enough");
  assert.equal(await m.upgrade(), false, "two, but something is in flight");
  idle = true;
  assert.equal(await m.upgrade(), true, "answering in a row, and nothing in flight: moved");
  assert.equal(m.snapshot().activeRouteKind, "lan");
  const taken = of(LAN_E2E).find((f) => f.readyState === 1)!;
  assert.equal(taken.sent.length, 1, "the hello went on the new way");
  await sleep(20);
  assert.equal(first.readyState, 3, "the old way was closed after");
  assert.deepEqual(states.slice(opened), [], "never offline, and nothing said, while it moved");
  assert.equal(line.state, "open");
  assert.equal(await m.upgrade(), false, "nothing better left");
  assert.equal(of(LAN_E2E).filter((f) => f.readyState === 1).length, 1, "only the line's own socket is open");
  line.stop("done");
  m.stop();
});

test("ways given while the line is already open take it on as the paired way's, and a better one is moved to soon", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: true, ms: 1 }], [PRIMARY, { opens: true, ms: 1 }]]);
  const { Socket, e2eSocket } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }]]));
  // A line of its own, open before any way was known.
  const states: LineState[] = [];
  const plainLine = new Line({ url: PRIMARY, socket: Socket, greet: () => [{ t: "ping", n: 1 }], frame: () => {}, state: (s) => states.push(s), waitFirst: 20, waitMost: 100 });
  plainLine.dial();
  await until(() => plainLine.state === "open", 3_000, "open on its own socket");
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [], upgradeAfter: 0, upgradeWins: 2, upgradeSoon: 10 });
  plainLine.opts.socket = m.socketClass();
  m.attach(plainLine);
  m.adopt();
  assert.equal(m.snapshot().activeRouteKind, "custom", "the open line is the paired way's");
  assert.equal(stateOf(m, "custom"), "ok");
  const opened = states.length;
  m.setRoutes([route("lan", LAN)]);
  await until(() => m.snapshot().activeRouteKind === "lan", 3_000, "moved to the better way");
  assert.deepEqual(states.slice(opened), [], "never offline");
  // Taken away again: the line moves off it.
  m.setRoutes([]);
  await until(() => m.snapshot().activeRouteKind === "custom" && plainLine.state === "open", 3_000, "back on the paired way");
  plainLine.stop("done");
  m.stop();
});

test("hidden, nothing is tried in the background; shown again, better ways are tried soon", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: false, ms: 1 }], [PRIMARY, { opens: true, ms: 1 }]]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }]]));
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN)], upgradeEvery: 20, upgradeAfter: 0, upgradeWins: 1 });
  const { line } = lineOver(m);
  line.dial();
  await until(() => line.state === "open", 3_000, "the line open");
  m.setVisible(false);
  const tries = of(LAN_E2E).length;
  ways.set(LAN_E2E, { opens: true, ms: 1 });
  await sleep(150);
  assert.equal(of(LAN_E2E).length, tries, "nothing tried while hidden");
  assert.equal(await m.upgrade(), false);
  m.setVisible(true);
  await until(() => m.snapshot().activeRouteKind === "lan", 3_000, "moved once shown");
  line.stop("done");
  m.stop();
});

test("an app switch and straight back (within QUICK_RETURN_MS) on a line still open tries no better way at once; a longer absence does", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: false, ms: 1 }], [PRIMARY, { opens: true, ms: 1 }]]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }]]));
  let clock = 1_000_000;
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN)], upgradeEvery: 0, upgradeSoon: 10, upgradeAfter: 0, upgradeWins: 1, now: () => clock });
  const { line } = lineOver(m);
  line.dial();
  await until(() => line.state === "open", 3_000, "the line open");
  await sleep(100);
  ways.set(LAN_E2E, { opens: true, ms: 1 });
  const tries = of(LAN_E2E).length;
  m.setVisible(false);
  clock += QUICK_RETURN_MS - 500;
  m.setVisible(true);
  await sleep(150);
  assert.equal(of(LAN_E2E).length, tries, "back within a moment: nothing tried");
  assert.notEqual(m.snapshot().activeRouteKind, "lan", "the line stayed where it was");
  assert.equal(QUICK_RETURN_MS, 15_000, "a peek at another app and back is no reason to move the line");
  m.setVisible(false);
  clock += QUICK_RETURN_MS + 1;
  m.setVisible(true);
  await until(() => m.snapshot().activeRouteKind === "lan", 3_000, "away a while: better ways tried soon");
  line.stop("done");
  m.stop();
});

test("back within QUICK_RETURN_MS on a line that is down, it is dialled at once, not after its wait", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: false, ms: 1 }], [PRIMARY, { opens: true, ms: 1 }]]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }]]));
  let clock = 1_000_000;
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN)], upgradeEvery: 0, upgradeSoon: 10, upgradeAfter: 0, upgradeWins: 1, dropCooldown: 0, now: () => clock });
  const { line } = lineOver(m);
  // The wait after the drop is long: only the return dials.
  line.opts.waitFirst = 60_000;
  line.dial();
  await until(() => line.state === "open", 3_000, "the line open");
  await sleep(100);
  m.setVisible(false);
  (line as unknown as { wait: number }).wait = 60_000;
  of(PRIMARY).find((f) => f.readyState === 1)!.drop();
  assert.equal(line.state, "offline");
  clock += 3_000;
  // As the engine takes a show (`shown`): the ways first, then the line.
  m.setVisible(true);
  line.nudge();
  assert.equal(line.state, "dialling", "at once, not after the wait");
  await until(() => line.state === "open", 3_000, "open again");
  line.stop("done");
  m.stop();
});

test("a chosen way is moved to make-before-break; choosing none goes back to racing them all", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: true, ms: 1 }], [PRIMARY, { opens: true, ms: 1 }]]);
  const { Socket, e2eSocket } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }]]));
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN)], upgradeSoon: 60_000 });
  const { line, states } = lineOver(m);
  line.dial();
  await until(() => m.snapshot().activeRouteKind === "lan" && line.state === "open", 3_000, "on the local network");
  const custom = m.snapshot().routes.find((r) => r.kind === "custom")!.id;
  const opened = states.length;
  m.select(custom);
  await until(() => m.snapshot().activeRouteKind === "custom", 3_000, "on the chosen way");
  assert.deepEqual(states.slice(opened), [], "never offline while it moved");
  assert.equal(m.snapshot().pinnedRouteId, custom);
  assert.equal(await m.upgrade(), false, "a chosen way is never moved off");
  assert.throws(() => m.select("nope"), /no way/);
  m.select(null);
  assert.equal(m.snapshot().pinnedRouteId, null);
  const probed = await m.probe();
  assert.equal(probed.routes.find((r) => r.kind === "lan")!.state, "ok");
  assert.ok(typeof probed.routes.find((r) => r.kind === "lan")!.rttMs === "number");
  line.stop("done");
  m.stop();
});

test("a way chosen while a dial over the others has only just begun races the chosen way at once, not after that dial gives up", async () => {
  // Every way hangs: the dial begun over them would wait out its whole time.
  const ways = new Map<string, Way>([[LAN_E2E, { opens: false, ms: 2_000 }], [PRIMARY, { opens: false, ms: 2_000 }]]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }]]));
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN)], dialMost: 10_000, stagger: 10 });
  const { line } = lineOver(m);
  line.dial();
  await until(() => of(PRIMARY).length > 0, 1_000, "the race under way");
  assert.equal(line.state, "dialling");
  const custom = m.snapshot().routes.find((r) => r.kind === "custom")!.id;
  // The person picks the paired way, answering now, a moment into a dial that would hang 2 s.
  ways.set(PRIMARY, { opens: true, ms: 1 });
  const t0 = Date.now();
  m.select(custom);
  await until(() => line.state === "open", 1_000, "open on the chosen way at once");
  assert.ok(Date.now() - t0 < 1_000);
  assert.equal(m.snapshot().activeRouteKind, "custom");
  assert.notEqual(of(PRIMARY)[0]!.readyState, 1, "the first race's socket was given up");
  line.stop("done");
  m.stop();
});

test("with no way usable the dial fails, saying why, and the line waits to dial again", async () => {
  const { Socket } = fakes(new Map());
  const { fetchJson } = pills(new Map());
  const m = multi({ socket: Socket, fetchJson, hubKey: KEY, routes: [] });
  const whys: string[] = [];
  const line = new Line({ url: PRIMARY, socket: m.socketClass(), greet: () => [], frame: () => {}, state: (s, why) => s === "offline" && why && whys.push(why), waitFirst: 1_000, waitMost: 1_000 });
  m.attach(line);
  line.dial();
  await until(() => whys.length > 0, 3_000, "the dial failed");
  assert.match(whys[0]!, /no way reached the hub \(custom: /);
  line.stop("done");
  m.stop();
});

// ------------------------------------------------- never trusting a way given

const HTTP_HUB = "http://hub.local:7420/";
const HTTP_FEED = "ws://hub.local:7420/";
const HTTP_E2E = "ws://hub.local:7420/e2e";

test("a plain http:// way given by hand goes only end to end, or not at all: never a plain socket with the token", async () => {
  // The checks read http: as the ws: a WebSocket dials it as.
  const given: Route = { id: "manual", kind: "custom", url: HTTP_HUB };
  assert.equal(needsE2e(given), true);
  assert.equal(mixedContentBlocked(given, true), true);
  assert.equal(needsE2e({ id: "s", kind: "custom", url: "https://hub.example.com/" }), false);
  // This machine is exactly what the hub says it is (`proto/src/api.rs` `loopback`): no `*.localhost`, no `localhost.`.
  for (const here of ["localhost", "LOCALHOST", "127.0.0.1", "127.9.8.7", "::1", "[::1]"]) assert.equal(isLoopbackHost(here), true, here);
  for (const far of ["hub.localhost", "localhost.", "127.0.0.1.", "127.0.0.256", "127.1", "128.0.0.1", "::2", "localhost.evil.example"]) assert.equal(isLoopbackHost(far), false, far);
  assert.equal(needsE2e({ id: "n", kind: "custom", url: "ws://hub.localhost:7420/" }), true, "a *.localhost name goes end to end");
  assert.equal(needsE2e({ id: "d", kind: "custom", url: "ws://localhost.:7420/" }), true, "so does localhost.");
  assert.equal(mixedContentBlocked({ id: "n", kind: "custom", url: "ws://hub.localhost:7420/" }, true), true, "and a secure page blocks it");
  assert.throws(() => feedOf("ftp://hub.local/"), /not a hub address/);

  // With the hub's Ed25519 key: kept as its feed, and dialled only through the handshake.
  const ways = new Map<string, Way>([[HTTP_E2E, { opens: true, ms: 1 }], [PRIMARY, { opens: false, ms: 1 }]]);
  const { Socket, e2eSocket, made, of } = fakes(ways);
  const { fetchJson, asked } = pills(new Map());
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [given] });
  assert.equal(m.snapshot().routes.find((r) => r.id === "manual")?.url, HTTP_FEED, "kept as its feed");
  const { line } = lineOver(m);
  line.dial();
  await until(() => m.snapshot().activeRouteId === "manual" && line.state === "open", 3_000, "on the way given");
  const e2e = of(HTTP_E2E)[0]!;
  assert.equal(e2e.key, E2E, "through the handshake, against the pinned key");
  assert.equal(e2e.sent.length, 1, "the hello went only once the hub proved its key");
  assert.equal(made.filter((f) => f.url.includes("hub.local") && f.key === undefined).length, 0, "never a plain socket to it");
  assert.ok(!asked.some((u) => u.includes("hub.local")), "no /pill.json, whose key anyone can echo, stood in for the proof");
  line.stop("done");
  m.stop();

  // With no Ed25519 key: unverified, and nothing ever made to it.
  const none = fakes(new Map<string, Way>([[PRIMARY, { opens: true, ms: 1 }]]));
  const m2 = multi({ socket: none.Socket, e2eSocket: none.e2eSocket, fetchJson, hubKey: KEY, routes: [given] });
  const two = lineOver(m2);
  two.line.dial();
  await until(() => two.line.state === "open", 3_000, "open on the paired way");
  assert.equal(m2.snapshot().activeRouteKind, "custom");
  assert.equal(m2.snapshot().activeRouteId === "manual", false);
  assert.equal(m2.snapshot().routes.find((r) => r.id === "manual")?.state, "unverified");
  assert.equal(none.made.filter((f) => f.url.includes("hub.local")).length, 0, "fails closed: nothing dialled");
  two.line.stop("done");
  m2.stop();

  // On a secure page it is blocked; any other scheme, or no known kind, is left out.
  const m3 = multi({ socket: none.Socket, e2eSocket: none.e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, pageSecure: true, routes: [given, { id: "ftp", kind: "custom", url: "ftp://hub.local/" }, { id: "js", kind: "custom", url: "javascript:alert(1)" }, { id: "odd", kind: "nope" as Route["kind"], url: "wss://x.example/" }] });
  assert.deepEqual(m3.snapshot().routes.map((r) => [r.id, r.state]), [["manual", "blocked"], ["custom:" + PRIMARY, "idle"]]);
  m3.stop();
});

test("a chosen way whose probe closes while the line waits is never moved onto: the wait ends at once, and the line dials it afresh", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: true, ms: 1 }], [PRIMARY, { opens: true, ms: 1 }]]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }]]));
  let idle = false;
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN)], upgradeSoon: 60_000, selectWait: 3_000, idle: () => idle });
  const { line, states } = lineOver(m);
  line.dial();
  await until(() => m.snapshot().activeRouteKind === "lan" && line.state === "open", 3_000, "on the local network");
  const custom = m.snapshot().routes.find((r) => r.kind === "custom")!.id;
  const opened = states.length;
  m.select(custom);
  // Proved, and held open while something is in flight...
  await until(() => of(PRIMARY).some((f) => f.readyState === 1), 3_000, "the chosen way proved");
  const probe = of(PRIMARY).find((f) => f.readyState === 1)!;
  await sleep(50);
  assert.equal(m.snapshot().activeRouteKind, "lan", "still where it was, waiting for nothing in flight");
  // ...when the hub closes it (no hello in time), or the way drops.
  const t0 = Date.now();
  probe.drop(1000);
  await until(() => states.slice(opened).includes("offline"), 3_000, "the line dialled afresh");
  assert.ok(Date.now() - t0 < 1_000, "the wait ended as the probe closed, not at selectWait");
  await until(() => m.snapshot().activeRouteKind === "custom" && line.state === "open", 3_000, "on the chosen way, freshly dialled");
  assert.equal(probe.sent.length, 0, "no hello went into the closed probe");
  const fresh = of(PRIMARY).find((f) => f.readyState === 1)!;
  assert.notEqual(fresh, probe);
  assert.equal(fresh.sent.length, 1, "the hello went on the fresh socket");
  line.stop("done");
  m.stop();
});

test("a probe that closed without a word is refused at the move: no swap onto a closed socket", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: true, ms: 1 }], [PRIMARY, { opens: true, ms: 1 }]]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }]]));
  let idle = false;
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN)], upgradeSoon: 60_000, selectWait: 3_000, idle: () => idle });
  const { line, states } = lineOver(m);
  line.dial();
  await until(() => m.snapshot().activeRouteKind === "lan" && line.state === "open", 3_000, "on the local network");
  const custom = m.snapshot().routes.find((r) => r.kind === "custom")!.id;
  const opened = states.length;
  m.select(custom);
  await until(() => of(PRIMARY).some((f) => f.readyState === 1), 3_000, "the chosen way proved");
  const probe = of(PRIMARY).find((f) => f.readyState === 1)!;
  // Closed, its close not yet heard; then the line goes idle and the move is tried.
  probe.readyState = 3;
  idle = true;
  await until(() => states.slice(opened).includes("offline"), 3_000, "the line dialled afresh");
  await until(() => m.snapshot().activeRouteKind === "custom" && line.state === "open", 3_000, "on the chosen way");
  assert.equal(probe.sent.length, 0, "nothing went into the closed probe");
  line.stop("done");
  m.stop();
});

/** The ways that dropped lately, as `MultiLine` counts them. */
const dropsOf = (m: MultiLine) => (m as unknown as { drops: Map<string, unknown> }).drops;

test("the hub updating, or the line closed on purpose, is no drop: the way is not put last", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: true, ms: 1 }], [PRIMARY, { opens: true, ms: 1 }]]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }]]));
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN)], dropCooldown: 60_000, upgradeSoon: 60_000 });
  const { line } = lineOver(m);
  line.dial();
  await until(() => m.snapshot().activeRouteKind === "lan" && line.state === "open", 3_000, "on the local network");
  // The hub says it updates, then closes the line.
  line.bye("updating", "the hub is updating to 0.3.0");
  of(LAN_E2E).find((f) => f.readyState === 1)!.drop(1001);
  await until(() => line.state === "open", 3_000, "open again");
  assert.equal(m.snapshot().activeRouteKind, "lan", "the local network went first again: an update is no drop");
  assert.equal(dropsOf(m).size, 0);
  line.welcomed();
  // Restarted on purpose: no drop either.
  line.restart("again");
  await until(() => line.state === "open", 3_000, "open again");
  assert.equal(m.snapshot().activeRouteKind, "lan");
  assert.equal(dropsOf(m).size, 0);
  // A real drop still counts.
  of(LAN_E2E).find((f) => f.readyState === 1)!.drop();
  await until(() => line.state === "open", 3_000, "open again");
  assert.equal(m.snapshot().activeRouteKind, "custom", "a way that really dropped goes last");
  assert.equal(dropsOf(m).size, 1);
  line.stop("done");
  m.stop();

  // A line's own socket, taken on as the paired way's: closed on purpose, or by an update, no drop; dropped, one.
  for (const how of ["restart", "updating", "dropped"] as const) {
    const own = fakes(new Map<string, Way>([[PRIMARY, { opens: true, ms: 1 }]]));
    let m2: MultiLine | null = null;
    const plain = new Line({ url: PRIMARY, socket: own.Socket, greet: () => [], frame: () => {}, state: (s) => m2?.lineState(s), waitFirst: 20, waitMost: 100 });
    plain.dial();
    await until(() => plain.state === "open", 3_000, "open on its own socket");
    m2 = multi({ socket: own.Socket, fetchJson, hubKey: KEY, routes: [], upgradeSoon: 60_000 });
    plain.opts.socket = m2.socketClass();
    m2.attach(plain);
    m2.adopt();
    assert.equal(m2.snapshot().activeRouteKind, "custom", how);
    if (how === "restart") plain.restart("on purpose");
    else {
      if (how === "updating") plain.bye("updating", "the hub is updating");
      own.of(PRIMARY)[0]!.drop(1001);
    }
    assert.equal(plain.state, "offline", how);
    assert.equal(m2.snapshot().activeRouteId, null, how);
    assert.equal(dropsOf(m2).size, how === "dropped" ? 1 : 0, how);
    plain.stop("done");
    m2.stop();
  }
});

test("a line still dialling its own socket when the ways come is taken on as the paired way's once it opens", async () => {
  const ways = new Map<string, Way>([[LAN_E2E, { opens: true, ms: 1 }], [PRIMARY, { opens: true, ms: 60 }]]);
  const { Socket, e2eSocket } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }]]));
  const states: LineState[] = [];
  let m: MultiLine | null = null;
  const plain = new Line({ url: PRIMARY, socket: Socket, greet: () => [{ t: "ping", n: 1 }], frame: () => {}, state: (s) => (states.push(s), m?.lineState(s)), waitFirst: 20, waitMost: 100 });
  plain.dial();
  assert.equal(plain.state, "dialling");
  m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [route("lan", LAN)], upgradeAfter: 0, upgradeWins: 1, upgradeSoon: 10 });
  plain.opts.socket = m.socketClass();
  m.attach(plain);
  m.adopt(); // not open yet: nothing to take on
  assert.equal(m.snapshot().activeRouteId, null);
  await until(() => plain.state === "open", 3_000, "open on its own socket");
  const opened = states.length;
  await until(() => m!.snapshot().activeRouteKind !== null, 3_000, "taken on");
  // Taken on as the paired way's, then moved up, never offline.
  await until(() => m!.snapshot().activeRouteKind === "lan", 3_000, "moved to the better way");
  assert.deepEqual(states.slice(opened), [], "never offline");
  plain.stop("done");
  m.stop();
});

test("a key change caught before the ways came is trusted into them too: they pin the new key", async () => {
  const m = multi({ hubKey: KEY, routes: [] });
  assert.equal(m.trust(), null, "nothing to trust");
  const caught: HubKeyChanged = { key: "hub_key", pinned: KEY, said: OTHER, routeId: null, primary: true };
  assert.deepEqual(m.trust(caught), caught);
  assert.equal(m.hubKey, OTHER, "the trusted key pinned");
  // The welcome with it is no longer refused.
  assert.equal(m.welcome(OTHER, null), null);
  const e2e: HubKeyChanged = { key: "hub_e2e_key", pinned: E2E, said: E2E_OTHER, routeId: null, primary: true };
  m.trust(e2e);
  assert.equal(m.e2eKey, E2E_OTHER);
  m.stop();
});

test("a relay way given malformed is left out, never throwing, and a good one is kept", () => {
  const m = multi({ hubKey: KEY, e2eKey: E2E, routes: [] });
  const bad = [
    { relayUrl: 42, hubKey: E2E },
    { relayUrl: "https://relay.example.com", hubKey: "short" },
    { relayUrl: "https://relay.example.com", hubKey: 7 },
    { relayUrl: "ftp://relay.example.com", hubKey: E2E },
    { relayUrl: "not a url", hubKey: E2E },
    { hubKey: E2E },
    null,
    "https://relay.example.com",
  ].map((relay, i) => ({ id: `bad${i}`, kind: "relay", url: `https://relay.example.com/pair/${i}`, relay }) as unknown as Route);
  const good = relayRoute("https://relay.example.com", E2E, "abcdefghijklmnopqrstuvwxyz234567");
  assert.doesNotThrow(() => m.setRoutes([...bad, good]));
  assert.deepEqual(m.snapshot().routes.map((r) => r.kind).sort(), ["custom", "relay"]);
  assert.equal(m.snapshot().routes.find((r) => r.kind === "relay")?.id, good.id);
  m.stop();
});

test("the way that answered last is dialled first and at once, opened while it is checked; nothing goes down it before its /pill.json names the hub pinned; slow, the others race after `fastWait`", async () => {
  const last: LastRoute = { id: `custom:${PRIMARY}`, kind: "custom", url: PRIMARY, hubKey: KEY, at: 1 };
  // 1. It answers: dialled first, though the tailnet ranks above it; its socket opened while its /pill.json is asked,
  // and the hello sent only once that answered. Kept again.
  {
    const ways = new Map<string, Way>([[TAIL, { opens: true, ms: 40 }], [PRIMARY, { opens: true, ms: 5 }]]);
    const f = fakes(ways);
    const p = pills(new Map([[TAIL, { hub_key: KEY }], [PRIMARY, { hub_key: KEY }]]));
    let atAnswer: { made: number; sent: number } | null = null;
    const slowJson = async (url: string) => {
      await sleep(60);
      const primary = f.of(PRIMARY)[0];
      if (url === pillJsonOf(PRIMARY)) atAnswer = { made: f.of(PRIMARY).length, sent: primary?.sent.length ?? -1 };
      return p.fetchJson(url);
    };
    const won: LastRoute[] = [];
    const m = multi({ socket: f.Socket, fetchJson: slowJson, hubKey: KEY, routes: [route("tailscale", TAIL)], lastRoute: last, fastWait: 200, upgradeSoon: 60_000, won: (r) => won.push(r) });
    const { line } = lineOver(m);
    line.dial();
    await until(() => line.state === "open", 3_000, "the line open");
    assert.equal(m.snapshot().activeRouteKind, "custom");
    assert.equal(f.made[0]!.url, PRIMARY, "the way that answered last dialled first");
    assert.equal(f.of(TAIL).length, 0, "no other way dialled while it answered in time");
    assert.deepEqual(atAnswer, { made: 1, sent: 0 }, "its socket was open while it was checked, and nothing went down it before");
    assert.equal(f.of(PRIMARY)[0]!.sent.length, 1, "the hello went once it proved the hub");
    assert.equal(won.at(-1)?.url, PRIMARY);
    assert.equal(won.at(-1)?.hubKey, KEY);
    // The next dial in this session races best first again, checked as ever.
    line.restart("again");
    await until(() => line.state === "open" && f.of(TAIL).length > 0, 3_000, "open again");
    assert.ok(p.asked.includes(pillJsonOf(TAIL)));
    line.stop("done");
    m.stop();
  }
  // 2. The way kept now reaches another hub: its socket opens, but its /pill.json names another key. Nothing goes down
  // it, it is a mismatch left out a while, and the line comes up on another way: no sign-out, nothing forgotten.
  {
    const ways = new Map<string, Way>([[TAIL, { opens: true, ms: 5 }], [PRIMARY, { opens: true, ms: 20 }]]);
    const f = fakes(ways);
    const p = pills(new Map([[TAIL, { hub_key: OTHER }], [PRIMARY, { hub_key: KEY }]]));
    const changed: HubKeyChanged[] = [];
    const signedOut: string[] = [];
    const m = multi({ socket: f.Socket, fetchJson: p.fetchJson, hubKey: KEY, routes: [route("tailscale", TAIL)], lastRoute: { id: `tailscale:${TAIL}`, kind: "tailscale", url: TAIL, hubKey: KEY, at: 1 }, fastWait: 200, upgradeSoon: 60_000, keyChanged: (c) => changed.push(c) });
    const { line } = lineOver(m, (why) => signedOut.push(why));
    line.dial();
    await until(() => line.state === "open", 3_000, "the line open");
    assert.equal(f.made[0]!.url, TAIL, "the way kept dialled first");
    assert.equal(m.snapshot().activeRouteKind, "custom", "the line came up on another way");
    assert.equal(stateOf(m, "tailscale"), "mismatch");
    for (const sock of f.of(TAIL)) {
      assert.equal(sock.sent.length, 0, "nothing of the device's went down the way to another hub");
      await until(() => sock.readyState === 3, 1_000, "its socket closed");
    }
    assert.deepEqual(signedOut, [], "never signed out");
    assert.deepEqual(changed, [], "another way's other hub is no key change of the paired hub");
    line.stop("done");
    m.stop();
  }
  // 3. It does not open in time: the other ways race from `fastWait` on, and the first to open wins.
  {
    const ways = new Map<string, Way>([[TAIL, { opens: true, ms: 5 }], [PRIMARY, { opens: true, ms: 2_000 }]]);
    const f = fakes(ways);
    const p = pills(new Map([[TAIL, { hub_key: KEY }], [PRIMARY, { hub_key: KEY }]]));
    const m = multi({ socket: f.Socket, fetchJson: p.fetchJson, hubKey: KEY, routes: [route("tailscale", TAIL)], lastRoute: last, fastWait: 80, dialMost: 5_000, upgradeSoon: 60_000 });
    const { line } = lineOver(m);
    const t0 = Date.now();
    line.dial();
    await until(() => line.state === "open", 3_000, "the line open");
    assert.equal(m.snapshot().activeRouteKind, "tailscale");
    assert.equal(f.made[0]!.url, PRIMARY);
    assert.ok(Date.now() - t0 >= 80, "the others waited for `fastWait`");
    assert.ok(Date.now() - t0 < 1_500, "and not for the way that answered last");
    line.stop("done");
    m.stop();
  }
});
