// The person's order among the ways to one hub (`routes.ts` `rank`, `routeRank`) and a way the person typed in
// (`e2e`), compiled with the package's other tests (`npm test` runs `dist/test/routes.test.js`): ways sorted by
// the place the person gave them over their kind's tier, a place that is no number not taken, the line moved to a way
// put above the one in use without going offline, and a typed way dialled only end to end against the pinned key,
// never on its `/pill.json` alone.

import { test } from "node:test";
import assert from "node:assert/strict";

import { Line } from "../src/line.js";
import type { LineState } from "../src/line.js";
import { MultiLine } from "../src/multiline.js";
import type { MultiLineOptions } from "../src/multiline.js";
import { directRoute, needsE2e, pillJsonOf, rankOf, relayRoute, routeRank, sortRoutes } from "../src/routes.js";
import type { Route, RouteKind } from "../src/routes.js";
import { until } from "./hub.js";
import { sleep } from "./util.js";

const KEY = "hpk_0123456789abcdef0123";
/** The hub's Ed25519 key. */
const E2E = "A".repeat(43);
const PRIMARY = "wss://hub.example.com/";
const LAN = "ws://192.168.1.20:7420/";
const TAIL = "wss://mbp.tail1234.ts.net/";

const route = (kind: Exclude<RouteKind, "relay">, url: string): Route => directRoute(kind, url);
const ranked = (r: Route, rank: number): Route => ({ ...r, rank });

/** How each made-up address answers: opens after `ms`, or is refused. */
interface Way {
  opens: boolean;
  ms: number;
}

interface Fake {
  url: string;
  readyState: number;
  sent: unknown[];
  /** The key it was made to check, for an end-to-end socket. */
  key?: string;
}

/** Made-up WebSockets: each address opens or is refused as `ways` says; every one made is kept, with what it was sent. */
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
            this.onclose?.({ type: "close", code: 1006, reason: "refused" });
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
    };
  return {
    Socket: make() as unknown as typeof WebSocket,
    e2eSocket: (key: string) => make(key) as unknown as typeof WebSocket,
    of: (url: string) => made.filter((f) => f.url === url),
  };
}

/** `/pill.json` answers, by the feed they are beside. */
function pills(said: Map<string, Record<string, unknown>>) {
  const asked: string[] = [];
  const fetchJson = async (url: string) => {
    asked.push(url);
    for (const [feed, body] of said) if (pillJsonOf(feed) === url) return body;
    throw new Error("no answer");
  };
  return { fetchJson, asked };
}

function multi(extra: Partial<MultiLineOptions>): MultiLine {
  return new MultiLine({ primary: { url: PRIMARY }, pageSecure: false, stagger: 30, dialMost: 500, verifyMost: 200, upgradeEvery: 0, upgradeSoon: 10, ...extra });
}

function lineOver(m: MultiLine): { line: Line; states: LineState[] } {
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
  });
  m.attach(line);
  return { line, states };
}

test("a way's place: the one the person gave it, else its kind's tier; one that is no number is not taken", () => {
  assert.equal(routeRank(route("lan", LAN)), rankOf("lan"), "with no place given, the tier says");
  assert.equal(routeRank({ kind: "relay", rank: 0 }), 0);
  assert.equal(routeRank({ kind: "lan", rank: Number.NaN }), rankOf("lan"));
  assert.equal(routeRank({ kind: "lan", rank: Number.POSITIVE_INFINITY }), rankOf("lan"));
  assert.equal(routeRank({ kind: "custom", rank: "0" as unknown as number }), rankOf("custom"), "a place given as words is not one");
  // Ranked: the tailnet first, then the paired way, the local network last, whatever their tiers say.
  assert.deepEqual(
    sortRoutes([ranked(route("lan", LAN), 2), ranked(route("custom", PRIMARY), 1), ranked(route("tailscale", TAIL), 0)]).map((r) => r.kind),
    ["tailscale", "custom", "lan"],
  );
  // Ways of one place keep the order given; with none given the tiers still say.
  assert.deepEqual(sortRoutes([route("custom", PRIMARY), route("lan", LAN), relayRoute("https://pill.link", E2E)]).map((r) => r.kind), ["lan", "custom", "relay"]);
  assert.deepEqual(sortRoutes([ranked(route("custom", PRIMARY), 1), ranked(route("tailscale", TAIL), 1)]).map((r) => r.kind), ["custom", "tailscale"]);
});

test("a way typed in goes only end to end; this machine stays plain; a way the hub lists is checked as before", () => {
  const typed = { ...route("custom", "wss://typed.example.com/"), e2e: true };
  assert.equal(needsE2e(typed), true);
  assert.equal(needsE2e({ ...route("local", "ws://127.0.0.1:7420/"), e2e: true }), false);
  assert.equal(needsE2e({ ...route("local", "ws://[::1]:7420/"), e2e: true }), false);
  assert.equal(needsE2e(route("custom", "wss://typed.example.com/")), false);
  assert.equal(needsE2e({ ...relayRoute("https://pill.link", E2E), e2e: true }), false, "a relay proves the hub end to end already");
  assert.equal(needsE2e(route("lan", LAN)), true);
});

test("ways in the person's order go in that order, over their tiers; moving one above the way in use moves the line, never offline", async () => {
  const ways = new Map([
    [TAIL, { opens: true, ms: 1 }],
    [PRIMARY, { opens: true, ms: 1 }],
  ]);
  const { Socket, e2eSocket, of } = fakes(ways);
  const { fetchJson } = pills(new Map([[PRIMARY, { hub_key: KEY }], [TAIL, { hub_key: KEY }]]));
  const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [ranked(route("custom", PRIMARY), 0), ranked(route("tailscale", TAIL), 1)], upgradeAfter: 0, upgradeWins: 1 });
  const { line, states } = lineOver(m);
  line.dial();
  await until(() => line.state === "open", 3_000, "the line open");
  assert.equal(m.snapshot().activeRouteKind, "custom", "the paired way first, as the person put it, though the tailnet's tier is higher");
  await sleep(80);
  assert.equal(m.snapshot().activeRouteKind, "custom", "a way put lower is never moved to");
  const opened = states.length;
  m.setRoutes([ranked(route("tailscale", TAIL), 0), ranked(route("custom", PRIMARY), 1)]);
  await until(() => m.snapshot().activeRouteKind === "tailscale", 3_000, "moved to the way put above it");
  assert.deepEqual(states.slice(opened), [], "never offline while it moved");
  assert.equal(of(TAIL).filter((f) => f.readyState === 1).length, 1);
  line.stop("done");
  m.stop();
});

test("a way typed in is dialled only through /e2e with the pinned key, never on its /pill.json alone, whose key any host can copy", async () => {
  const TYPED = "wss://typed.example.com/";
  const TYPED_E2E = "wss://typed.example.com/e2e";
  const typed = { ...route("custom", TYPED), e2e: true };
  const ways = new Map([
    [TYPED_E2E, { opens: true, ms: 1 }],
    [TYPED, { opens: true, ms: 1 }],
    [PRIMARY, { opens: false, ms: 1 }],
  ]);
  {
    // A host that copied the hub's public key into its /pill.json: with no Ed25519 key known, never dialled.
    const { Socket, e2eSocket, of } = fakes(ways);
    const { fetchJson, asked } = pills(new Map([[TYPED, { hub_key: KEY }]]));
    const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, routes: [typed] });
    const { line } = lineOver(m);
    line.dial();
    await sleep(150);
    assert.equal(of(TYPED).length + of(TYPED_E2E).length, 0);
    assert.equal(m.snapshot().routes.find((r) => r.kind === "custom")?.state, "unverified");
    assert.ok(!asked.includes(pillJsonOf(TYPED)), "its /pill.json is not what proves it");
    line.stop("done");
    m.stop();
  }
  {
    const { Socket, e2eSocket, of } = fakes(ways);
    const { fetchJson, asked } = pills(new Map([[TYPED, { hub_key: KEY }]]));
    const m = multi({ socket: Socket, e2eSocket, fetchJson, hubKey: KEY, e2eKey: E2E, routes: [typed] });
    const { line } = lineOver(m);
    line.dial();
    await until(() => line.state === "open", 3_000, "the line open on the typed way");
    assert.equal(of(TYPED).length, 0, "never a plain socket to it");
    const e2e = of(TYPED_E2E);
    assert.equal(e2e.length, 1);
    assert.equal(e2e[0]?.key, E2E, "checked against the pinned Ed25519 key");
    assert.equal(e2e[0]?.sent.length, 1, "the hello went only inside the proved stream");
    assert.ok(!asked.includes(pillJsonOf(TYPED)));
    line.stop("done");
    m.stop();
  }
});
