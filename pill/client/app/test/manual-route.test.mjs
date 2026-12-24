// A way to the hub typed in by hand (`settings/manualRoute.ts`, Settings, Devices, Connections), with no page: an
// address asked which hub it is (`/pill.json`) before it is kept, refused when it is another hub or none, offered
// anyway when it cannot be reached; https pages refusing plain http to another machine; a pairing link read only for
// where it points and which hub it names (never its token); pill.link by name; and a typed way the hub does not list
// kept as proved only end to end.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SYNC_ROUTES = (up) => `import { directRoute, isE2eKey, isHubKey, isLanHost, isLoopbackHost, isTailscaleIp, kindOfFeed, mixedContentBlocked, pillJsonOf, rankOf, relayRoute, wayOf, withScheme } from "${up}sync/src/routes";`;
const hc = await load("hubConfig", { "@pill/sync": SYNC_ROUTES("../../") });
const mr = await load("settings/manualRoute", {
  "@pill/sync": `${SYNC_ROUTES("../../../")}\nimport { parsePairLink } from "../../../sync/src/relay";`,
});

const KEY = "hpk_0123456789abcdef0123";
const OTHER = "hpk_ffffffffffffffffffff";
const here = dirname(fileURLToPath(import.meta.url));
const v = JSON.parse(readFileSync(resolve(here, "../../../vendor/pill-link/web/test/vectors.json"), "utf8"));
const E2E = v.hub_key;

test("an address typed in is asked which hub it is: kept when it is this hub, refused when another, offered anyway when it cannot be reached", async () => {
  const said = new Map([
    ["http://192.168.1.20:7420/pill.json", { hub_key: KEY }],
    ["https://other.example.com/pill.json", { hub_key: OTHER }],
    ["https://blank.example.com/pill.json", { url: "/" }],
  ]);
  const asked = [];
  const fetchJson = async (url) => {
    asked.push(url);
    if (!said.has(url)) throw new Error("no answer");
    return said.get(url);
  };
  const ctx = { hubKey: KEY, e2eKey: E2E, relay: null, secure: false, fetchJson };
  const lan = await mr.typedRoute("192.168.1.20:7420", ctx);
  assert.equal(lan.route.kind, "lan");
  assert.equal(lan.route.url, "ws://192.168.1.20:7420/", "a bare private address is read as plain http, then a feed");
  assert.deepEqual(await mr.typedRoute("https://other.example.com", ctx), { why: "That address is another hub." });
  assert.deepEqual(await mr.typedRoute("blank.example.com", ctx), { why: "There's no Pill hub at that address." });
  const gone = await mr.typedRoute("mbp.tail1234.ts.net", ctx);
  assert.equal(gone.why, "Couldn't reach that address.");
  assert.equal(gone.anyway.kind, "tailscale");
  assert.equal(gone.anyway.url, "wss://mbp.tail1234.ts.net/");
  // Never asked for anything but /pill.json, and never sent anything of the device's.
  assert.ok(asked.every((u) => u.endsWith("/pill.json")));
  // An https page cannot reach plain http on another machine: said, and nothing asked.
  const before = asked.length;
  const blocked = await mr.typedRoute("http://192.168.1.20:7420", { ...ctx, secure: true });
  assert.match(blocked.why, /blocks plain http/);
  assert.equal(asked.length, before);
  assert.deepEqual(await mr.typedRoute("ftp://hub.example.com", ctx), { why: "Use an http or https address." });
  assert.deepEqual(await mr.typedRoute("https://me:pw@hub.example.com", ctx), { why: "Leave the name and password out of the address." });
  assert.deepEqual(await mr.typedRoute("  ", ctx), { why: "Type an address or paste a link." });
  assert.equal(mr.withScheme("localhost:7420"), "http://localhost:7420");
  assert.equal(mr.withScheme("hub.example.com"), "https://hub.example.com");
  assert.equal(mr.withScheme("100.64.0.10:7420"), "http://100.64.0.10:7420");
});

test("a Tailscale address typed in is plain http on the tailnet: read as the tailnet, asked over http, and refused only under https", async () => {
  const asked = [];
  const fetchJson = async (url) => {
    asked.push(url);
    if (url === "http://100.64.0.10:7420/pill.json" || url === "http://[fd7a:115c:a1e0::7]:7420/pill.json") return { hub_key: KEY };
    throw new Error("no answer");
  };
  const ctx = { hubKey: KEY, e2eKey: E2E, relay: null, secure: false, fetchJson };
  const v4 = await mr.typedRoute("100.64.0.10:7420", ctx);
  assert.equal(v4.route.kind, "tailscale");
  assert.equal(v4.route.url, "ws://100.64.0.10:7420/");
  const v6 = await mr.typedRoute("[fd7a:115c:a1e0::7]:7420", ctx);
  assert.equal(v6.route.kind, "tailscale");
  assert.equal(v6.route.url, "ws://[fd7a:115c:a1e0::7]:7420/");
  // A pairing link at a Tailscale address points there (its token unused); one just outside the range never.
  const link = await mr.typedRoute(`http://100.64.0.10:7420/#k=${KEY}&t=pd_x`, ctx);
  assert.equal(link.route.kind, "tailscale");
  const outside = await mr.typedRoute(`http://100.128.0.1:7420/#k=${KEY}&t=pd_x`, ctx);
  assert.match(outside.why, /plain http link/);
  // Under https the browser refuses it before anything is asked.
  const before = asked.length;
  assert.match((await mr.typedRoute("100.64.0.10:7420", { ...ctx, secure: true })).why, /blocks plain http/);
  assert.equal(asked.length, before);
});

test("a pairing link pasted gives where it points, never its token; one for another hub is refused; pill.link by name is the hub's relay", async () => {
  const fetchJson = async () => {
    throw new Error("never asked");
  };
  const ctx = { hubKey: KEY, e2eKey: E2E, relay: null, secure: true, fetchJson };
  const relay = await mr.typedRoute(`https://pill.link/pair/${v.hub_id}#k=${v.hub_key}&t=pd_secret`, ctx);
  assert.equal(relay.route.kind, "relay");
  assert.deepEqual(relay.route.relay, { relayUrl: "https://pill.link", hubKey: E2E });
  assert.ok(!JSON.stringify(relay.route).includes("pd_secret"), "the link's token is never kept");
  assert.deepEqual(await mr.typedRoute(`https://pill.link/pair/${v.hub_id}#k=${v.hub_key}&t=x`, { ...ctx, e2eKey: "B".repeat(42) + "A" }), { why: "That link is for another hub." });
  const direct = await mr.typedRoute(`https://mbp.tail1234.ts.net/#k=${KEY}&t=pd_x`, ctx);
  assert.equal(direct.route.kind, "tailscale");
  assert.deepEqual(await mr.typedRoute(`https://mbp.tail1234.ts.net/#k=${OTHER}&t=pd_x`, ctx), { why: "That link is for another hub." });
  assert.deepEqual(await mr.typedRoute("https://x/#k=junk&t=1", ctx), { why: "That link can't be read. Copy it again from the hub." });
  assert.deepEqual(await mr.typedRoute("pill.link", ctx), { why: "Turn on the pill.link relay first, in Places, Connection." });
  const offered = { id: "relay:o", kind: "relay", url: "https://pill.link/pair/x", relay: { relayUrl: "https://pill.link", hubKey: E2E } };
  assert.equal((await mr.typedRoute("https://pill.link/", { ...ctx, relay: offered })).route, offered);
});

test("a way typed in that the hub does not list is kept as proved end to end; one it lists, this machine and a relay are not", () => {
  const listed = new Set(["wss://mbp.tail1234.ts.net/"]);
  const typed = { id: "custom:wss://typed.example.com/", kind: "custom", url: "wss://typed.example.com/" };
  assert.equal(mr.typedWay(typed, listed).e2e, true);
  assert.equal(mr.typedWay({ id: "t", kind: "tailscale", url: "wss://mbp.tail1234.ts.net/" }, listed).e2e, undefined, "one the hub lists");
  assert.equal(mr.typedWay({ id: "l", kind: "local", url: "ws://localhost:7420/" }, listed).e2e, undefined, "this machine");
  const relay = { id: "r", kind: "relay", url: "https://pill.link/pair/x", relay: { relayUrl: "https://pill.link", hubKey: E2E } };
  assert.equal(mr.typedWay(relay, listed), relay, "a relay proves the hub end to end already");
  // Kept, read back and handed to the sync client with it; the paired way never carries it.
  let c = hc.migrate({ url: "wss://hub.example.com/", token: "pd_t" });
  c = hc.addRoute(c, hc.savedOf(mr.typedWay(typed, listed), "manual"));
  const again = hc.migrate(JSON.parse(JSON.stringify(c)));
  assert.equal(again.routes.find((r) => r.id === typed.id).e2e, true);
  assert.equal(hc.routesFor(again).find((r) => r.id === typed.id).e2e, true);
  const pairedMarked = hc.migrate({ ...again, routes: again.routes.map((r) => ({ ...r, e2e: true })) });
  assert.equal(pairedMarked.routes.find((r) => r.paired).e2e, undefined, "the paired way is trusted as it was paired");
  assert.equal(hc.routesFor(pairedMarked).find((r) => r.id === pairedMarked.routes.find((x) => x.paired).id).e2e, undefined);
});

test("a plain http pairing link to another machine says why; one to this machine is read", async () => {
  const ctx = { hubKey: KEY, e2eKey: E2E, relay: null, secure: false, fetchJson: async () => ({ hub_key: KEY }) };
  assert.match((await mr.typedRoute(`http://192.168.1.20:7420/#k=${KEY}&t=pd_x`, ctx)).why, /^A plain http link works on the hub's own computer or your tailnet only/);
  const local = await mr.typedRoute(`http://127.0.0.1:7420/#k=${KEY}&t=pd_x`, ctx);
  assert.equal(local.route?.kind, "local");
  assert.ok(!JSON.stringify(local.route).includes("pd_x"), "the link's token is never kept");
});
