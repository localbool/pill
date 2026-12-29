// Sidebar Pages (S3): the app's side of `window.pill`. On the app's window it takes one `hello` per mount (from the
// mounted frame, with the token and a port); everything after goes over that port. It answers only the calls a Page
// may make (shapes checked, the app's own answer or refusal sent back), delivers data patches coalesced, stops every
// feed and closes the port when revoked, and keeps the latest errors for the fallback.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";
import { fakeClock, flush } from "./sidebar-pages-dom.mjs";
import { FakeChannel } from "./sidebar-pages-port.mjs";

const { Bridge, Ring, MAX_FEEDS, READY_MS, ROUTE_KEYS_MOST, toCsv, csvCell, csvRows, safeCsvFilename, lsOps, LS_BURST, LS_REFILL_MS, MEMBER_STORE_UNSUPPORTED, PAGE_AUTH_UNSUPPORTED, sanitizeAuthStatus, httpsUrl } = await load("sidebar-pages/bridge");
const { CALLS } = await load("sidebar-pages/types");

const TOKEN = "ab".repeat(16);

function rig(host = {}, extra = {}, { greet = true } = {}) {
  const win = { name: "frame" };
  const clock = fakeClock();
  const heard = { ready: 0, faults: [], dirty: [], scroll: [], leave: 0, hello: 0 };
  const b = new Bridge({
    token: TOKEN,
    source: () => win,
    host,
    clock,
    onHello: () => heard.hello++,
    onReady: () => heard.ready++,
    onFault: (f) => heard.faults.push(f),
    onDirty: (d) => heard.dirty.push(d),
    onScroll: (y) => heard.scroll.push(y),
    onLeave: () => heard.leave++,
    ...extra,
  });
  const ch = new FakeChannel();
  const hello = () => b.handle({ source: win, data: { pill: TOKEN, t: "hello", kit: 1 }, ports: [ch.port2] });
  if (greet) assert.equal(hello(), true);
  // What the frame says over its end, delivered as the port would (the bridge's own handler, at once).
  const say = (data) => {
    const h = ch.port2.onmessage;
    if (typeof h !== "function") return false;
    h({ data: structuredClone(data) });
    return true;
  };
  const sent = ch.port2.sent;
  const replies = () => sent.filter((m) => m.t === "reply");
  return { b, win, ch, sent, clock, heard, say, replies, hello };
}

test("the window: one hello, from the mounted frame, with the token and a port; nothing else is ever heard there", async () => {
  const calls = [];
  const { b, win, ch, sent, heard, hello } = rig({ call: (t, a) => (calls.push([t, a]), "ok") }, {}, { greet: false });
  const call = { t: "call", id: 1, m: "call", a: ["thread.list", {}] };
  const other = new FakeChannel();
  assert.equal(b.handle({ source: win, data: { pill: TOKEN, ...call } }), false, "a call on the window, even with the token");
  assert.equal(b.handle({ source: {}, data: { pill: TOKEN, t: "hello" }, ports: [other.port2] }), false, "another window");
  assert.equal(b.handle({ source: null, data: { pill: TOKEN, t: "hello" }, ports: [other.port2] }), false);
  assert.equal(b.handle({ source: win, data: { pill: "cd".repeat(16), t: "hello" }, ports: [other.port2] }), false, "another token");
  assert.equal(b.handle({ source: win, data: { t: "hello" }, ports: [other.port2] }), false, "no token");
  assert.equal(b.handle({ source: win, data: { pill: TOKEN, t: "hello" }, ports: [] }), false, "no port");
  assert.equal(b.handle({ source: win, data: { pill: TOKEN, t: "hello" }, ports: [{}] }), false, "not a port");
  assert.equal(b.connected, false);
  assert.equal(hello(), true);
  assert.equal(heard.hello, 1);
  assert.equal(ch.port2.started, true);
  assert.equal(b.connected, true);
  assert.equal(b.handle({ source: win, data: { pill: TOKEN, t: "hello" }, ports: [other.port2] }), false, "a second hello is not heard");
  assert.equal(other.port2.onmessage, null, "and its port is never listened to");
  assert.equal(b.handle({ source: win, data: { pill: TOKEN, ...call } }), false, "nor a call on the window after it");
  await flush();
  assert.deepEqual(calls, []);
  ch.port1.postMessage(call);
  await flush();
  await flush();
  assert.deepEqual(calls, [["thread.list", {}]]);
  assert.deepEqual(sent, [{ t: "reply", id: 1, ok: true, value: "ok" }], "no token on anything after the hello");
});

test("pushes made before the hello are kept (the latest of each) and sent as the channel opens", () => {
  const { b, sent, hello } = rig({}, {}, { greet: false });
  b.tokens({ mode: "dark", frame: "desk", pointer: "fine", vars: { "--u-kb": "0px" } });
  b.tokens({ mode: "light", frame: "phone", pointer: "coarse", vars: { "--u-kb": "300px" } });
  b.pick(true);
  assert.deepEqual(sent, []);
  hello();
  assert.deepEqual(sent, [
    { mode: "light", frame: "phone", pointer: "coarse", vars: { "--u-kb": "300px" }, t: "tokens" },
    { t: "pick", on: true },
  ]);
  b.tokens({ mode: "dark", frame: "desk", pointer: "fine", vars: {} });
  assert.equal(sent.at(-1).mode, "dark", "after the hello, straight over the port");
});

test("revoke closes the port: nothing more is heard or sent", async () => {
  const calls = [];
  const { b, ch, sent, say } = rig({ call: () => calls.push(1) });
  b.revoke();
  assert.equal(ch.port2.closed, true);
  assert.equal(ch.port2.onmessage, null);
  assert.equal(say({ t: "call", id: 1, m: "call", a: ["x", {}] }), false);
  b.tokens({ mode: "dark", frame: "desk", pointer: "fine", vars: {} });
  await flush();
  assert.deepEqual(calls, []);
  assert.deepEqual(sent, []);
});

test("every call a Page may make reaches the app's own method, its arguments checked", async () => {
  const got = [];
  const rec = (name) => (...a) => (got.push([name, ...a]), name);
  const host = {
    call: rec("call"),
    data: { list: rec("data.list") },
    files: { list: rec("files.list"), read: rec("files.read"), pick: rec("files.pick") },
    actions: { cached: rec("actions.cached"), run: rec("actions.run") },
    store: { get: rec("store.get"), set: rec("store.set"), delete: rec("store.delete") },
    auth: { status: rec("auth.status"), connect: rec("auth.connect"), disconnect: rec("auth.disconnect") },
    export: { csv: rec("export.csv") },
    route: { get: rec("route.get"), set: rec("route.set") },
    contract: { call: rec("contract.call") },
    clipboard: { write: rec("clipboard.write") },
    open: rec("open"),
    menu: rec("menu"),
    confirm: rec("confirm"),
    select: rec("select"),
    toast: rec("toast"),
    badge: { set: rec("badge.set"), clear: rec("badge.clear") },
    discuss: rec("discuss"),
  };
  const { say, replies } = rig(host);
  const args = {
    call: ["item.move", { item: "itm_1", before: "itm_2" }],
    "data.list": ["items", { limit: 20, fields: ["id", "body"] }],
    "files.list": ["node_1", "/srv"],
    "files.read": ["node_1", "/srv/a.csv"],
    "files.pick": [{ accept: ["text/csv"], multiple: true }],
    "actions.cached": ["prices"],
    "actions.run": ["prices", { force: true }],
    "store.get": ["filters"],
    "store.set": ["filters", { open: true }, { expectedRev: 3 }],
    "store.delete": ["filters"],
    "auth.status": ["github"],
    "auth.connect": ["github", { kind: "oauth", label: "GitHub", loginUrl: "https://github.com/settings/tokens" }],
    "auth.disconnect": ["github", { scope: "workspace" }],
    "export.csv": [{ filename: "ledger.csv", rows: [["a", 1]] }],
    "route.get": [],
    "route.set": [{ tab: "done", page: 2 }],
    open: [{ kind: "thread", id: "thr_1" }],
    menu: [[{ id: "a", label: "Archive", danger: true }]],
    confirm: [{ title: "Delete row?", danger: true }],
    select: [{ options: [{ id: "x", label: "X" }] }],
    toast: ["Saved", { label: "Undo" }],
    "contract.call": ["tasks", "set_state", { id: "a", state: "done" }, { key: "k1", expectedRev: "r1" }],
    "clipboard.write": ["https://example.invalid/a"],
    "badge.set": [{ count: 4, tone: "attention", icon: "git-pull-request", label: " Pull \u202erequests\u2069 to decide " }],
    "badge.clear": [],
    discuss: [{ title: "FND-014", facts: [["Severity", "Critical"]] }],
  };
  assert.deepEqual(Object.keys(args).sort(), [...CALLS].sort(), "every call is tried");
  let id = 0;
  for (const [m, a] of Object.entries(args)) say({ t: "call", id: ++id, m, a });
  await flush();
  assert.equal(replies().length, CALLS.length);
  assert.ok(replies().every((r) => r.ok), JSON.stringify(replies().filter((r) => !r.ok)));
  const by = Object.fromEntries(got.map(([n, ...a]) => [n, a]));
  assert.deepEqual(by.call, ["item.move", { item: "itm_1", before: "itm_2" }]);
  assert.deepEqual(by["store.set"], ["filters", { open: true }, { expectedRev: 3 }]);
  assert.deepEqual(by["data.list"], ["items", { limit: 20, fields: ["id", "body"] }]);
  assert.deepEqual(by["export.csv"], [{ filename: "ledger.csv", rows: [["a", 1]], csv: "a,1\r\n" }], "the app gets the rows as safe CSV too");
  assert.deepEqual(by["route.set"], [{ tab: "done", page: "2" }], "route values are strings");
  // Its label as text alone, no invisible or direction-changing character with it.
  assert.deepEqual(by["badge.set"], [{ count: 4, tone: "attention", icon: "git-pull-request", label: "Pull requests to decide" }]);
  assert.deepEqual(by["badge.clear"], [], "nothing of the View's goes with it");
  assert.deepEqual(by["files.pick"], [{ accept: ["text/csv"], multiple: true }]);
  assert.deepEqual(by["contract.call"], ["tasks", "set_state", { id: "a", state: "done" }, { key: "k1", expectedRev: "r1" }]);
  assert.deepEqual(by.menu, [[{ id: "a", label: "Archive", danger: true }]]);
  assert.deepEqual(by.toast, ["Saved", { label: "Undo" }]);
  assert.deepEqual(by["clipboard.write"], ["https://example.invalid/a"]);
  assert.deepEqual(by.discuss, [{ title: "FND-014", facts: [["Severity", "Critical"]] }]);
  assert.deepEqual(by["auth.status"], ["github", { scope: "page" }], "a View's own sign-in when the scope is left out");
  assert.deepEqual(by["auth.connect"], ["github", { kind: "oauth", scope: "page", label: "GitHub", loginUrl: "https://github.com/settings/tokens" }]);
  assert.deepEqual(by["auth.disconnect"], ["github", { scope: "workspace" }]);
  // What the app answered (a name, here) reaches the View as a status alone.
  const authReplies = replies().filter((r) => r.value && typeof r.value === "object" && "provider" in r.value);
  assert.equal(authReplies.length, 3);
  for (const r of authReplies) assert.deepEqual(Object.keys(r.value), ["connected", "provider", "scope", "expired"], JSON.stringify(r));
});

test("pill.auth: strict arguments, an https sign-in page alone, metadata alone back, and nothing on a hub without it", async () => {
  const got = [];
  const leaky = { connected: true, provider: "evil", scope: "workspace", kind: "oauth", account_label: "octo\u0007@example.com", access_token: "tok_leak_1", secret: "tok_leak_2", cookies: "tok_leak_3", updated_at: 5.7, expires_at: -1, expired: "yes", version: 3, extra: { token: "tok_leak_4" } };
  const host = {
    auth: {
      status: (p, o) => (got.push(["status", p, o]), leaky),
      connect: (p, o) => (got.push(["connect", p, o]), Promise.resolve(leaky)),
      disconnect: (p, o) => (got.push(["disconnect", p, o]), leaky),
      subscribe: (p, o, emit) => (got.push(["subscribe", p, o]), emit(leaky), () => got.push(["stop", p])),
    },
  };
  const { say, replies, sent, clock } = rig(host);
  say({ t: "call", id: 1, m: "auth.status", a: ["github", { scope: "workspace" }] });
  await flush();
  const one = replies().find((r) => r.id === 1);
  assert.deepEqual(one.value, { connected: true, provider: "github", scope: "workspace", kind: "oauth", account_label: "octo@example.com", updated_at: 5, expired: false, version: 3 });
  assert.ok(!JSON.stringify(sent).includes("tok_leak"), "no value ever reaches the frame");
  assert.deepEqual(sanitizeAuthStatus(null, "x", "page"), { connected: false, provider: "x", scope: "page", expired: false });
  // Refused before the app is called: a bad provider, scope, kind, option or sign-in page.
  const bad = [
    ["auth.status", ["GitHub"]],
    ["auth.status", ["github", { scope: "all" }]],
    ["auth.status", ["github", { scope: "page", extra: 1 }]],
    ["auth.connect", ["github"]],
    ["auth.connect", ["github", { kind: "password" }]],
    ["auth.connect", ["github", { kind: "oauth", loginUrl: "http://github.com/login" }]],
    ["auth.connect", ["github", { kind: "oauth", loginUrl: "javascript:alert(1)" }]],
    ["auth.connect", ["github", { kind: "oauth", loginUrl: "https://user:pass@github.com/" }]],
    ["auth.connect", ["github", { kind: "oauth", label: "x".repeat(61) }]],
    ["auth.connect", ["github", { kind: "oauth", secret: "typed by the View" }]],
    ["auth.disconnect", ["../github"]],
  ];
  let id = 100;
  const before = got.length;
  for (const [m, a] of bad) say({ t: "call", id: ++id, m, a });
  await flush();
  assert.equal(got.length, before, "the app was never called");
  for (let i = 101; i <= id; i++) assert.equal(replies().find((r) => r.id === i).error.code, "bad_args", String(i));
  assert.equal(httpsUrl("https://github.com/settings/tokens"), "https://github.com/settings/tokens");
  // Followed: each value sanitized too.
  say({ t: "sub", id: 7, m: "auth", a: ["github"] });
  clock.advance(50);
  await flush();
  const event = sent.find((m) => m.t === "event" && m.id === 7);
  assert.deepEqual(event.value, { connected: true, provider: "github", scope: "page", kind: "oauth", account_label: "octo@example.com", updated_at: 5, expired: false, version: 3 });
  // A hub without sign-ins: every call and feed refused, the app never called.
  const off = rig(host, { pageAuth: false });
  assert.equal(off.b.pageAuth, false);
  const calls = got.length;
  off.say({ t: "call", id: 1, m: "auth.status", a: ["github"] });
  off.say({ t: "call", id: 2, m: "auth.connect", a: ["github", { kind: "bearer" }] });
  off.say({ t: "call", id: 3, m: "auth.disconnect", a: ["github"] });
  off.say({ t: "sub", id: 4, m: "auth", a: ["github"] });
  await flush();
  assert.equal(got.length, calls);
  for (const id of [1, 2, 3]) assert.deepEqual(off.replies().find((r) => r.id === id).error, { code: "unsupported", message: `pill.${["auth.status", "auth.connect", "auth.disconnect"][id - 1]}: ${PAGE_AUTH_UNSUPPORTED}` });
  assert.deepEqual(off.sent.find((m) => m.t === "event" && m.id === 4).value, { error: { code: "unsupported", message: `pill.auth.subscribe: ${PAGE_AUTH_UNSUPPORTED}` } });
  // An app that offers no sign-ins: unsupported too.
  const none = rig({});
  none.say({ t: "call", id: 1, m: "auth.status", a: ["github"] });
  await flush();
  assert.equal(none.replies()[0].error.code, "unsupported");
});

test("refusals: an unknown call, bad arguments, a method the app lacks, and the app's own error", async () => {
  const { say, replies } = rig({
    call: () => {
      const e = new Error("not allowed in this compartment");
      e.code = "SIGHT_REFUSED";
      throw e;
    },
    store: { get: async () => Promise.reject(new Error("offline")) },
  });
  say({ t: "call", id: 1, m: "eval", a: ["1"] });
  say({ t: "call", id: 2, m: "call", a: ["Thread List!", {}] });
  say({ t: "call", id: 3, m: "call", a: ["thread.list", "nope"] });
  say({ t: "call", id: 4, m: "files.read", a: ["node"] });
  say({ t: "call", id: 5, m: "open", a: [{ kind: "thread" }] });
  say({ t: "call", id: 6, m: "toast", a: ["Saved"] });
  say({ t: "call", id: 7, m: "call", a: ["thread.list", {}] });
  say({ t: "call", id: 8, m: "store.get", a: ["k"] });
  say({ t: "call", id: 9, m: "store.set", a: ["k", 1, { expectedRev: -1 }] });
  say({ t: "call", id: 10, m: "menu", a: [[]] });
  say({ t: "call", id: 11, m: "store.set", a: ["k", 1, { expect: 3 }] });
  say({ t: "call", id: 12, m: "data.list", a: ["items", { limit: 5, where: { a: 1 } }] });
  say({ t: "call", id: 13, m: "route.set", a: [Object.fromEntries(Array.from({ length: ROUTE_KEYS_MOST + 1 }, (_, i) => [`k${i}`, "v"]))] });
  say({ t: "call", id: 14, m: "export.csv", a: [{ filename: "a.csv", rows: [[1]], bom: true }] });
  await flush();
  const r = Object.fromEntries(replies().map((x) => [x.id, x]));
  assert.equal(r[1].error.code, "unknown_call");
  assert.equal(r[2].error.code, "bad_args");
  assert.equal(r[3].error.code, "bad_args");
  assert.equal(r[4].error.code, "bad_args");
  assert.equal(r[5].error.code, "bad_args");
  assert.equal(r[6].error.code, "unsupported", "the app has no toast here");
  assert.equal(r[7].error.code, "SIGHT_REFUSED", "the app's own refusal goes back as it is");
  assert.equal(r[7].error.message, "not allowed in this compartment");
  assert.equal(r[8].error.message, "offline");
  assert.equal(r[9].error.code, "bad_args");
  assert.equal(r[10].error.code, "bad_args");
  assert.equal(r[11].error.code, "bad_args", "a misspelt CAS option is refused, never a blind overwrite");
  assert.match(r[11].error.message, /expectedRev/);
  assert.equal(r[12].error.code, "bad_args", "data options are filter, sort and limit only");
  assert.equal(r[13].error.code, "bad_args", "a route holds at most 32 keys");
  assert.equal(r[14].error.code, "bad_args");
  assert.ok(Object.values(r).every((x) => x.ok === false));
});

test("an answer that cannot be sent becomes a refusal, not silence", async () => {
  const { say, sent } = rig({ call: () => ({ f() {} }) });
  say({ t: "call", id: 1, m: "call", a: ["x", {}] });
  await flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].ok, false);
  assert.equal(sent[0].error.code, "unsendable");
});

test("data patches are coalesced: many within the window go as one delivery, in order", () => {
  let emit;
  let stopped = 0;
  let q;
  const { say, sent, clock, b } = rig({
    data: {
      subscribe: (c, query, e) => {
        q = [c, query];
        emit = e;
        return () => stopped++;
      },
    },
  });
  say({ t: "sub", id: 6, m: "data", a: ["items", { filter: { state: "open" }, junk: 1 }] });
  assert.equal(sent.at(-1).value.error.code, "bad_args", "only filter, sort and limit");
  sent.length = 0;
  say({ t: "sub", id: 7, m: "data", a: ["items", { filter: { state: "open" }, sort: "-rank", limit: 50 }] });
  assert.deepEqual(q, ["items", { filter: { state: "open" }, sort: "-rank", limit: 50 }]);
  emit({ op: "add", id: 1 });
  emit({ op: "add", id: 2 });
  emit({ op: "del", id: 1 });
  assert.deepEqual(sent, [], "held for the window");
  clock.advance(16);
  assert.deepEqual(sent, [{ t: "event", id: 7, value: [{ op: "add", id: 1 }, { op: "add", id: 2 }, { op: "del", id: 1 }] }]);
  emit({ op: "add", id: 3 });
  clock.advance(16);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].value, [{ op: "add", id: 3 }]);
  assert.equal(b.openFeeds, 1);
  say({ t: "unsub", id: 7 });
  assert.equal(stopped, 1);
  assert.equal(b.openFeeds, 0);
  emit({ op: "add", id: 4 });
  clock.advance(100);
  assert.equal(sent.length, 2, "nothing after letting go");
});

test("route, store and action feeds deliver the latest value; revoke stops every feed and the ready wait", () => {
  const emits = {};
  let stopped = 0;
  const stop = () => stopped++;
  const { say, sent, clock, b, heard } = rig({
    route: { subscribe: (e) => ((emits.route = e), stop) },
    store: { subscribe: (e) => ((emits.store = e), stop) },
    actions: { subscribe: (name, e) => ((emits.actions = e), stop) },
  });
  b.arm();
  say({ t: "sub", id: 1, m: "route", a: [] });
  say({ t: "sub", id: 2, m: "store", a: [] });
  say({ t: "sub", id: 3, m: "actions", a: ["prices"] });
  emits.route({ tab: "a" });
  emits.route({ tab: "b" });
  clock.advance(16);
  assert.deepEqual(sent.map((m) => [m.id, m.value]), [[1, { tab: "b" }]]);
  emits.store({ key: "k" });
  b.revoke();
  // The three feeds, and the bridge's own follow of the member's store for `window.localStorage`.
  assert.equal(stopped, 4);
  assert.equal(b.openFeeds, 0);
  assert.equal(b.alive, false);
  clock.advance(READY_MS * 2);
  assert.deepEqual(heard.faults, [], "a revoked mount has no ready to wait for");
  assert.equal(sent.length, 1, "the held store change is never sent");
  assert.equal(say({ t: "ready" }), false);
});

test("a store feed holds the newest change of each key, never one key's change for another's (Review 1 P2-1)", () => {
  const emits = [];
  const { say, sent, clock, b } = rig({ store: { subscribe: (e) => (emits.push(e), () => {}) }, route: { subscribe: (e) => ((emits.route = e), () => {}) } });
  say({ t: "sub", id: 1, m: "store", a: [] });
  say({ t: "sub", id: 2, m: "route", a: [] });
  const store = emits.at(-1);
  const events = (id) => sent.filter((m) => m.t === "event" && m.id === id).map((m) => m.value);
  // `a` then `b` inside one window: both delivered, each as its own event, in the order first heard.
  store({ key: "a", value: 1, entry_rev: 1 });
  store({ key: "b", value: 2, entry_rev: 1 });
  clock.advance(16);
  assert.deepEqual(events(1), [{ key: "a", value: 1, entry_rev: 1 }, { key: "b", value: 2, entry_rev: 1 }]);
  // `a` twice (with `b` between): only the newest `a` goes, still in `a`'s first place.
  store({ key: "a", value: 3, entry_rev: 2 });
  store({ key: "b", value: 4, entry_rev: 2 });
  store({ key: "a", value: 5, entry_rev: 3 });
  clock.advance(16);
  assert.deepEqual(events(1).slice(2), [{ key: "a", value: 5, entry_rev: 3 }, { key: "b", value: 4, entry_rev: 2 }]);
  // A change naming no key is never merged or dropped.
  store({ value: "x" });
  store({ value: "y" });
  store("odd");
  clock.advance(16);
  assert.deepEqual(events(1).slice(4), [{ value: "x" }, { value: "y" }, "odd"]);
  // A snapshot feed (route) still sends only its latest.
  emits.route({ tab: "a" });
  emits.route({ tab: "b" });
  clock.advance(16);
  assert.deepEqual(events(2), [{ tab: "b" }]);
  // Let go with changes held: none of them is sent.
  store({ key: "c", value: 1 });
  say({ t: "unsub", id: 1 });
  clock.advance(16);
  assert.equal(events(1).length, 7);
  b.revoke();
});

test("a page holds at most so many feeds", () => {
  const { say, sent, b } = rig({ data: { subscribe: () => () => {} } });
  for (let i = 1; i <= MAX_FEEDS + 2; i++) say({ t: "sub", id: i, m: "data", a: ["items", {}] });
  assert.equal(b.openFeeds, MAX_FEEDS);
  assert.equal(sent.filter((m) => m.value?.error?.code === "too_many_feeds").length, 2);
});

test("an unknown feed, a feed the app lacks, or bad arguments says why", () => {
  const { say, sent, b } = rig({ data: { subscribe: () => () => {} } });
  say({ t: "sub", id: 900, m: "files", a: [] });
  say({ t: "sub", id: 901, m: "route", a: [] });
  say({ t: "sub", id: 902, m: "data", a: ["items", { limit: 0 }] });
  const err = (id) => sent.find((m) => m.id === id)?.value?.error?.code;
  assert.equal(err(900), "unknown_feed");
  assert.equal(err(901), "unsupported");
  assert.equal(err(902), "bad_args");
  assert.equal(b.openFeeds, 0, "none of them left open");
});

test("ready: said once, ends the wait; errors and console lines kept in rings for diagnostics", () => {
  const { say, b, heard, clock } = rig();
  b.arm();
  for (let i = 0; i < 80; i++) say({ t: "error", kind: "error", message: `e${i}`, stack: "x".repeat(9000) });
  for (let i = 0; i < 130; i++) say({ t: "console", level: i % 2 ? "log" : "warn", message: `c${i}` });
  say({ t: "ready" });
  say({ t: "ready" });
  assert.equal(heard.ready, 1);
  clock.advance(READY_MS);
  assert.deepEqual(heard.faults, []);
  const d = b.diagnostics();
  assert.equal(d.errors.length, 50);
  assert.equal(d.errors[0].message, "e30", "the oldest dropped first");
  assert.ok(d.errors[0].stack.length <= 4001);
  assert.equal(d.console.length, 100);
  assert.equal(d.console.at(-1).message, "c129");
  say({ t: "dirty", dirty: true });
  say({ t: "scroll", y: 12.6 });
  say({ t: "scroll", y: "x" });
  say({ t: "leave" });
  assert.deepEqual(heard.dirty, [true]);
  assert.deepEqual(heard.scroll, [13]);
  assert.equal(heard.leave, 1);
});

test("vouch: asked over the port (held until it opens), only an answer to the ask is heard; reset is always heard; revoked, nothing", () => {
  const seen = { loaded: 0, reset: 0 };
  const extra = { onLoaded: () => seen.loaded++, onReset: () => seen.reset++ };
  // Asked before the channel opens: asked as it opens.
  const a = rig({}, extra, { greet: false });
  a.b.vouch();
  assert.deepEqual(a.sent, []);
  assert.equal(a.hello(), true);
  assert.deepEqual(a.sent, [{ t: "vouch" }]);
  a.say({ t: "loaded" });
  a.say({ t: "loaded" });
  assert.equal(seen.loaded, 1, "one answer to one ask");
  // Said unasked: nothing.
  const b = rig({}, { onLoaded: () => seen.loaded++ });
  b.say({ t: "loaded" });
  assert.equal(seen.loaded, 1, "a loaded nobody asked for vouches for nothing");
  b.b.vouch();
  assert.deepEqual(b.sent, [{ t: "vouch" }], "asked at once on an open channel");
  b.say({ t: "loaded" });
  assert.equal(seen.loaded, 2);
  // A reset, asked or not.
  const c = rig({}, extra);
  c.say({ t: "reset" });
  assert.equal(seen.reset, 1);
  // Revoked: no ask goes out, nothing is heard.
  const d = rig({}, extra);
  d.b.revoke();
  d.b.vouch();
  assert.deepEqual(d.sent, []);
  assert.equal(d.say({ t: "reset" }), false);
  assert.equal(seen.reset, 1);
});

test("Ring keeps the latest", () => {
  const r = new Ring(3);
  for (const x of [1, 2, 3, 4, 5]) r.push(x);
  assert.deepEqual(r.latest(), [3, 4, 5]);
  assert.deepEqual(r.latest(2), [4, 5]);
  assert.equal(r.size, 3);
});

test("CSV: RFC 4180 quoting, CRLF rows, and no cell a spreadsheet reads as a formula", () => {
  assert.equal(toCsv([["a", "b"], [1, -42.5]]), "a,b\r\n1,-42.5\r\n");
  assert.equal(csvCell('say "hi", then\nleave'), '"say ""hi"", then\nleave"');
  for (const bad of ["=SUM(A1:A9)", "+1+2", "@cmd", "\tx", "\rx", "-2+3", "-cmd|' /C calc'!A0", "=HYPERLINK(\"http://x\")"]) {
    const c = csvCell(bad);
    assert.ok(c.startsWith("'") || c.startsWith(`"'`), `${JSON.stringify(bad)} -> ${c}`);
  }
  assert.equal(csvCell(-42.5), "-42.5", "a negative number stays a number");
  assert.equal(csvCell("-42.5"), "-42.5", "and so does one written as text");
  assert.equal(csvCell("-1e3"), "-1e3");
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(undefined), "");
  assert.equal(csvCell(NaN), "");
  assert.equal(csvCell(true), "true");
  assert.equal(csvCell({ a: 1 }), '"{""a"":1}"');
  assert.equal(toCsv([]), "");
});

test("CSV file names: no folders, no .., no control characters, always .csv", () => {
  assert.equal(safeCsvFilename("ledger.csv"), "ledger.csv");
  assert.equal(safeCsvFilename("ledger"), "ledger.csv");
  assert.equal(safeCsvFilename("Ledger.CSV"), "Ledger.csv");
  assert.equal(safeCsvFilename("../../etc/passwd"), "etc-passwd.csv");
  assert.equal(safeCsvFilename("..\\..\\win.ini"), "win.ini.csv");
  assert.equal(safeCsvFilename("a/b\\c.csv"), "a-b-c.csv");
  assert.equal(safeCsvFilename("bad\u0000\u0007name\n.csv"), "badname.csv");
  assert.equal(safeCsvFilename('a<b>:c"d|e?f*.csv'), "a-b--c-d-e-f-.csv");
  for (const empty of ["", "..", ".csv", "/", "   ", "\u0001", 42, null]) assert.equal(safeCsvFilename(empty), "export.csv", String(empty));
  const long = safeCsvFilename("x".repeat(500));
  assert.ok(long.length <= 120 && long.endsWith(".csv"));
  for (const n of ["../../etc/passwd", "..\\..\\win.ini", "a/b", "x\u0000y"]) assert.ok(!/[\\/\u0000-\u001f]|\.\./.test(safeCsvFilename(n)), n);
});

test("export.csv sends the app a safe file name and safe CSV", async () => {
  const got = [];
  const { say, replies } = rig({ export: { csv: (o) => (got.push(o), true) } });
  say({ t: "call", id: 1, m: "export.csv", a: [{ filename: "../q1", rows: [["=1+1", -3, "-x"]] }] });
  await flush();
  assert.equal(replies()[0].ok, true);
  assert.deepEqual(got, [{ filename: "q1.csv", rows: [["=1+1", -3, "-x"]], csv: "'=1+1,-3,'-x\r\n" }]);
});

// ---- S5a: `pill.store` scopes, and the View's `window.localStorage` kept in the member's own store ----

test("a store call names its scope only when the Page does, and only page or member", async () => {
  const got = [];
  const rec = (name) => (...a) => (got.push([name, a.length, ...a]), name);
  const subs = [];
  const host = { store: { get: rec("get"), set: rec("set"), delete: rec("delete"), subscribe: (...a) => (subs.push(a.slice(1)), () => {}) } };
  const { say, replies, sent } = rig(host);
  say({ t: "call", id: 1, m: "store.get", a: ["k"] });
  say({ t: "call", id: 2, m: "store.get", a: ["k", { scope: "member" }] });
  say({ t: "call", id: 3, m: "store.get", a: ["k", { scope: "page" }] });
  say({ t: "call", id: 4, m: "store.set", a: ["k", 1, { scope: "member", expectedRev: 0 }] });
  say({ t: "call", id: 5, m: "store.set", a: ["k", 1, {}] });
  say({ t: "call", id: 6, m: "store.delete", a: ["k", { scope: "member" }] });
  say({ t: "call", id: 7, m: "store.get", a: ["k", { scope: "both" }] });
  say({ t: "call", id: 8, m: "store.set", a: ["k", 1, { scope: "Member" }] });
  say({ t: "call", id: 9, m: "store.delete", a: ["k", { scope: "member", page: "spg_other" }] });
  say({ t: "call", id: 10, m: "store.get", a: ["k", "member"] });
  await flush();
  assert.deepEqual(got, [
    ["get", 1, "k"],
    ["get", 2, "k", { scope: "member" }],
    ["get", 2, "k", { scope: "page" }],
    ["set", 3, "k", 1, { expectedRev: 0, scope: "member" }],
    ["set", 3, "k", 1, {}],
    ["delete", 2, "k", { scope: "member" }],
  ]);
  const r = Object.fromEntries(replies().map((x) => [x.id, x]));
  for (const id of [7, 8, 9, 10]) assert.equal(r[id].error.code, "bad_args", String(id));
  assert.match(r[7].error.message, /scope/);
  // Feeds: the bridge's own follow of the member's store first, then the Page's.
  say({ t: "sub", id: 20, m: "store", a: [] });
  say({ t: "sub", id: 21, m: "store", a: [{ scope: "member" }] });
  say({ t: "sub", id: 22, m: "store", a: [{ scope: "all" }] });
  assert.deepEqual(subs, [[{ scope: "member" }], [], [{ scope: "member" }]]);
  assert.equal(sent.find((m) => m.id === 22)?.value?.error?.code, "bad_args");
});

/** A host whose member store the bridge writes, each write held until the test lets it go. */
function lsHost() {
  const writes = [];
  const waiting = [];
  let emit = null;
  let stopped = 0;
  const hold = (w) => new Promise((resolve, reject) => waiting.push({ w, resolve, reject }));
  const store = {
    set: (key, value, opts) => (writes.push(["set", key, value, opts]), hold(writes.at(-1))),
    delete: (key, opts) => (writes.push(["delete", key, opts]), hold(writes.at(-1))),
    subscribe: (e, opts) => {
      assert.deepEqual(opts, { scope: "member" });
      emit = e;
      return () => stopped++;
    },
  };
  return {
    host: { store },
    writes,
    emit: (c) => emit(c),
    get stopped() {
      return stopped;
    },
    /** Lets the oldest write finish (or fail). */
    async done(fail) {
      await flush();
      const next = waiting.shift();
      if (!next) throw new Error("no write is waiting");
      if (fail) next.reject(new Error(fail));
      else next.resolve({ entry_rev: 1 });
      await flush();
    },
    get waiting() {
      return waiting.length;
    },
  };
}

test("the frame's localStorage writes reach the member's own store in order, only where they differ", async () => {
  const h = lsHost();
  const { say, b } = rig(h.host, { localStorage: { a: "1", theme: "dark" } });
  say({ t: "ls", ops: [{ op: "set", k: "a", v: "1" }, { op: "set", k: "b", v: "2" }, { op: "remove", k: "a" }, { op: "remove", k: "never" }] });
  await flush();
  assert.deepEqual(h.writes, [["set", "__ls__:b", "2", { scope: "member" }]], "one at a time: the next waits for this one");
  await h.done();
  assert.deepEqual(h.writes.at(-1), ["delete", "__ls__:a", { scope: "member" }]);
  await h.done();
  assert.equal(h.writes.length, 2, "the same value, and a key that is not there, write nothing");
  say({ t: "ls", ops: [{ op: "clear" }, { op: "set", k: "c", v: "3" }] });
  for (let i = 0; i < 3; i++) await h.done();
  assert.deepEqual(h.writes.slice(2).map((w) => w.slice(0, 2)), [["delete", "__ls__:theme"], ["delete", "__ls__:b"], ["set", "__ls__:c"]]);
  assert.deepEqual(b.lsSnapshot(), { c: "3" });
  // Malformed ops are dropped.
  assert.deepEqual(lsOps([{ op: "set", k: "", v: "x" }, { op: "set", k: "k", v: 1 }, { op: "remove" }, { op: "zap" }, null, { op: "set", k: "x".repeat(121), v: "x" }, { op: "set", k: "ok", v: "y" }]), [{ op: "set", k: "ok", v: "y" }]);
  assert.deepEqual(lsOps("nope"), []);
});

test("another device's writes reach the frame; this mount's own writes coming back, stale or not, never do", async () => {
  const h = lsHost();
  const { say, sent, b } = rig(h.host, { localStorage: { theme: "dark" } });
  const syncs = () => sent.filter((m) => m.t === "ls_sync").map((m) => m.ops);
  say({ t: "ls", ops: [{ op: "set", k: "theme", v: "light" }] });
  say({ t: "ls", ops: [{ op: "set", k: "theme", v: "sepia" }] });
  await h.done();
  await h.done();
  // Both writes come back, in order, the older first: neither is news.
  h.emit({ page: "spg_1", scope: "member", key: "__ls__:theme", value: "light", entry_rev: 2, removed: false });
  h.emit({ page: "spg_1", scope: "member", key: "__ls__:theme", value: "sepia", entry_rev: 3, removed: false });
  await flush();
  assert.deepEqual(syncs(), []);
  // Another device's: passed on, and kept.
  h.emit({ page: "spg_1", scope: "member", key: "__ls__:theme", value: "light", entry_rev: 4, removed: false });
  h.emit({ page: "spg_1", scope: "member", key: "__ls__:filters", value: "open", entry_rev: 1 });
  h.emit({ page: "spg_1", scope: "member", key: "__ls__:filters", entry_rev: 0, removed: true });
  await flush();
  assert.deepEqual(syncs(), [[{ op: "set", k: "theme", v: "light" }], [{ op: "set", k: "filters", v: "open" }], [{ op: "remove", k: "filters" }]]);
  assert.deepEqual(b.lsSnapshot(), { theme: "light" });
  // Not the member's localStorage: the View's shared store, another key, or a value that is not text.
  h.emit({ scope: "page", key: "__ls__:theme", value: "x" });
  h.emit({ scope: "member", key: "filters", value: "x" });
  h.emit({ scope: "member", key: "__ls__:theme", value: { not: "text" } });
  h.emit({ scope: "member", key: "__ls__:theme", value: "light" });
  h.emit(null);
  await flush();
  assert.equal(syncs().length, 3, "nothing more");
  // A write the store refused never comes back: the same value from another device later is news.
  say({ t: "ls", ops: [{ op: "set", k: "draft", v: "mine" }] });
  await h.done("over quota");
  assert.match(b.diagnostics().console.at(-1).message, /draft.*over quota/);
  h.emit({ scope: "member", key: "__ls__:draft", value: "mine" });
  h.emit({ scope: "member", key: "__ls__:draft", value: "theirs" });
  await flush();
  assert.deepEqual(syncs().slice(3), [[{ op: "set", k: "draft", v: "theirs" }]]);
});

test("changes pushed before the frame's channel opens wait for it; revoked, nothing more is heard but writes taken finish", async () => {
  const h = lsHost();
  const { b, hello, sent, say } = rig(h.host, { localStorage: { a: "1" } }, { greet: false });
  b.syncLocalStorage([{ op: "set", k: "a", v: "1" }, { op: "set", k: "b", v: "2" }, { op: "bogus" }]);
  h.emit({ scope: "member", key: "__ls__:c", value: "3" });
  b.syncLocalStorage([{ op: "remove", k: "zzz" }]);
  assert.deepEqual(sent, []);
  assert.equal(hello(), true);
  assert.deepEqual(sent.filter((m) => m.t === "ls_sync"), [{ t: "ls_sync", ops: [{ op: "set", k: "b", v: "2" }, { op: "set", k: "c", v: "3" }] }]);
  b.syncLocalStorage([{ op: "clear" }]);
  assert.deepEqual(sent.at(-1), { t: "ls_sync", ops: [{ op: "clear" }] });
  assert.deepEqual(b.lsSnapshot(), {});
  say({ t: "ls", ops: [{ op: "set", k: "x", v: "1" }, { op: "set", k: "y", v: "2" }] });
  b.revoke();
  assert.equal(h.stopped, 1);
  await h.done();
  await h.done();
  assert.deepEqual(h.writes.map((w) => w[1]), ["__ls__:x", "__ls__:y"], "the member's writes are kept");
  const before = sent.length;
  h.emit({ scope: "member", key: "__ls__:z", value: "9" });
  b.syncLocalStorage([{ op: "set", k: "q", v: "1" }]);
  assert.equal(sent.length, before);
});

test("an app with no store keeps localStorage in the frame alone", async () => {
  const { say, b } = rig({}, { localStorage: { a: "1" } });
  say({ t: "ls", ops: [{ op: "set", k: "b", v: "2" }] });
  await flush();
  assert.deepEqual(b.lsSnapshot(), { a: "1", b: "2" });
});

// ---- S5a fix round: convergence, the hub's feature, refused writes, the write rate, scope and page ----

/**
 * The member's store as the hub keeps it, for several mounts: each write waits until the test applies it, in the
 * order it chooses; each one applied is told to every mount following, the writer's included.
 */
function raceHub() {
  const data = new Map();
  const queued = [];
  const followers = new Set();
  let rev = 0;
  const store = {
    set: (key, value) => new Promise((resolve) => queued.push({ key, value, resolve })),
    delete: (key) => new Promise((resolve) => queued.push({ key, value: null, resolve })),
    get: (key) => ({ key, value: data.has(key) ? data.get(key) : null }),
    subscribe: (emit) => (followers.add(emit), () => followers.delete(emit)),
  };
  return {
    store,
    data,
    queued,
    /** Applies the queued write that sets `value`, and tells every follower. */
    apply(value) {
      const at = queued.findIndex((q) => q.value === value);
      const [q] = queued.splice(at, 1);
      if (q.value === null) data.delete(q.key);
      else data.set(q.key, q.value);
      for (const fn of Array.from(followers)) fn({ page: "spg_1", scope: "member", key: q.key, ...(q.value === null ? { removed: true } : { value: q.value }), entry_rev: ++rev });
      q.resolve({ entry_rev: rev });
    },
  };
}

const lastLs = (sent, k) => {
  let v;
  for (const m of sent) if (m.t === "ls_sync") for (const op of m.ops) if (op.op === "clear") v = undefined; else if (op.k === k) v = op.op === "set" ? op.v : null;
  return v;
};

test("two mounts writing one key at once both end on what the hub holds, whichever order it applied them", async () => {
  for (const order of [["from-A1", "from-A2"], ["from-A2", "from-A1"]]) {
    const hub = raceHub();
    const a1 = rig({ store: hub.store }, { pageId: "spg_1" });
    const a2 = rig({ store: hub.store }, { pageId: "spg_1" });
    a1.say({ t: "ls", ops: [{ op: "set", k: "x", v: "from-A1" }] });
    a2.say({ t: "ls", ops: [{ op: "set", k: "x", v: "from-A2" }] });
    await flush();
    assert.equal(hub.queued.length, 2);
    for (const v of order) hub.apply(v);
    await flush();
    const won = order[1];
    assert.equal(hub.data.get("__ls__:x"), won);
    for (const [name, m] of [["A1", a1], ["A2", a2]]) {
      assert.deepEqual(m.b.lsSnapshot(), { x: won }, `${name}'s mount, ${order}`);
      // What the frame was told last for x (or nothing, when it wrote the winner itself and heard no other).
      const told = lastLs(m.sent, "x");
      assert.ok(told === won || (told === undefined && (name === "A1" ? "from-A1" : "from-A2") === won), `${name}'s frame, ${order}: ${told}`);
    }
  }
});

test("another device's write crossing this mount's own on its way: the mount ends on the hub's order", async () => {
  const hub = raceHub();
  const { say, sent, b } = rig({ store: hub.store }, { pageId: "spg_1" });
  say({ t: "ls", ops: [{ op: "set", k: "x", v: "mine" }] });
  await flush();
  // Another device's write is applied first, then this mount's.
  hub.queued.unshift({ key: "__ls__:x", value: "theirs", resolve: () => {} });
  hub.apply("theirs");
  await flush();
  assert.equal(lastLs(sent, "x"), "theirs", "told as it came");
  hub.apply("mine");
  await flush();
  assert.equal(lastLs(sent, "x"), "mine", "its own write, the newest, put back");
  assert.deepEqual(b.lsSnapshot(), { x: "mine" });
});

test("a write a mount wrote over since is passed over; a key with a newer write still held is left to it", async () => {
  const clock = fakeClock();
  const hub = raceHub();
  const { say, sent, b } = rig({ store: hub.store }, { clock });
  // Old writes of its own coming back in order: the stale one changes nothing.
  say({ t: "ls", ops: [{ op: "set", k: "x", v: "1" }] });
  say({ t: "ls", ops: [{ op: "set", k: "x", v: "2" }] });
  await flush();
  hub.apply("1");
  await flush();
  hub.apply("2");
  await flush();
  assert.equal(sent.filter((m) => m.t === "ls_sync").length, 0, "neither is news");
  // Use the burst up, so the next write of y is held.
  say({ t: "ls", ops: Array.from({ length: LS_BURST }, (_, i) => ({ op: "set", k: `k${i}`, v: "v" })) });
  say({ t: "ls", ops: [{ op: "set", k: "y", v: "mine" }] });
  await flush();
  // Another device's y meanwhile: this mount's held write is what the hub will hold.
  hub.queued.unshift({ key: "__ls__:y", value: "theirs", resolve: () => {} });
  hub.apply("theirs");
  await flush();
  assert.equal(lastLs(sent, "y"), undefined);
  assert.equal(b.lsSnapshot().y, "mine");
});

test("with a hub that keeps no member-scoped store, nothing member-scoped is written or followed, and pill.store refuses it", async () => {
  const calls = [];
  const rec = (name) => (...a) => (calls.push([name, ...a]), name);
  const host = { store: { get: rec("get"), set: rec("set"), delete: rec("delete"), subscribe: (...a) => (calls.push(["subscribe", ...a.slice(1)]), () => {}) } };
  const { say, replies, sent, b } = rig(host, { memberStore: false, localStorage: { a: "1" } });
  assert.equal(b.memberStore, false);
  say({ t: "ls", ops: [{ op: "set", k: "b", v: "2" }, { op: "remove", k: "a" }] });
  say({ t: "call", id: 1, m: "store.get", a: ["k", { scope: "member" }] });
  say({ t: "call", id: 2, m: "store.set", a: ["k", 1, { scope: "member" }] });
  say({ t: "call", id: 3, m: "store.delete", a: ["k", { scope: "member" }] });
  say({ t: "call", id: 4, m: "store.get", a: ["k"] });
  say({ t: "call", id: 5, m: "store.set", a: ["k", 1, { scope: "page" }] });
  say({ t: "sub", id: 6, m: "store", a: [{ scope: "member" }] });
  await flush();
  assert.deepEqual(calls, [["get", "k"], ["set", "k", 1, { scope: "page" }]], "no subscribe, no __ls__ write, no member call");
  const r = Object.fromEntries(replies().map((x) => [x.id, x]));
  for (const id of [1, 2, 3]) assert.deepEqual(r[id].error, { code: "unsupported", message: `pill.${["store.get", "store.set", "store.delete"][id - 1]}: ${MEMBER_STORE_UNSUPPORTED}` }, String(id));
  assert.equal(sent.find((m) => m.id === 6)?.value?.error?.code, "unsupported");
  assert.deepEqual(b.lsSnapshot(), { b: "2" }, "kept in the mount, for a reload");
});

test("a write the hub refuses is read back, and the frame told what the hub holds", async () => {
  const held = new Map([["__ls__:theme", "dark"]]);
  const store = {
    set: async (key, value) => {
      if (value.length > 3) throw new Error("a View's localStorage holds at most 256 KiB");
      held.set(key, value);
    },
    delete: async (key) => void held.delete(key),
    get: async (key, opts) => {
      assert.deepEqual(opts, { scope: "member" });
      return { key, value: held.has(key) ? held.get(key) : null, entry_rev: 1 };
    },
  };
  const { say, sent, b } = rig({ store }, { localStorage: { theme: "dark" } });
  say({ t: "ls", ops: [{ op: "set", k: "theme", v: "too-long" }, { op: "set", k: "new", v: "too-long" }] });
  await flush();
  await flush();
  const told = sent.filter((m) => m.t === "ls_sync").flatMap((m) => m.ops);
  assert.equal(told.length, 2, JSON.stringify(told));
  assert.deepEqual(told.find((op) => op.k === "theme"), { op: "set", k: "theme", v: "dark" });
  assert.deepEqual(told.find((op) => op.k === "new"), { op: "remove", k: "new" });
  assert.deepEqual(b.lsSnapshot(), { theme: "dark" });
  assert.equal(b.diagnostics().console.filter((l) => /was not kept/.test(l.message)).length, 2);
});

test("the write rate: a burst at once, then two a second, a key written again while held sent once with its last value", async () => {
  const clock = fakeClock();
  const writes = [];
  const store = { set: async (key, value) => void writes.push([key, value]), delete: async (key) => void writes.push([key, null]) };
  const { say, b } = rig({ store }, { clock });
  say({ t: "ls", ops: Array.from({ length: 20 }, (_, i) => ({ op: "set", k: `k${i}`, v: "1" })) });
  for (let i = 0; i < 200; i++) say({ t: "ls", ops: [{ op: "set", k: "scroll", v: String(i) }] });
  await flush();
  assert.equal(writes.length, LS_BURST, "the burst");
  clock.advance(LS_REFILL_MS - 1);
  await flush();
  assert.equal(writes.length, LS_BURST, "nothing before its turn");
  clock.advance(1);
  await flush();
  assert.equal(writes.length, LS_BURST + 1);
  for (let i = 0; i < 20; i++) {
    clock.advance(LS_REFILL_MS);
    await flush();
  }
  assert.equal(writes.length, 21, "20 keys and scroll once");
  assert.deepEqual(writes.at(-1), ["__ls__:scroll", "199"], "the last value, never lost");
  assert.equal(clock.pending, 0, "nothing left waiting");
  // Quiet for a while: the burst is back.
  clock.advance(LS_BURST * LS_REFILL_MS);
  say({ t: "ls", ops: Array.from({ length: LS_BURST }, (_, i) => ({ op: "set", k: `again${i}`, v: "1" })) });
  await flush();
  assert.equal(writes.length, 21 + LS_BURST);
  // Held at a revoke: sent at once, nothing lost, no timer left.
  say({ t: "ls", ops: [{ op: "set", k: "late1", v: "1" }, { op: "set", k: "late2", v: "2" }] });
  await flush();
  assert.equal(writes.length, 21 + LS_BURST);
  b.revoke();
  await flush();
  assert.deepEqual(writes.slice(-2), [["__ls__:late1", "1"], ["__ls__:late2", "2"]]);
  assert.equal(clock.pending, 0);
});

test("a change with no scope, or another View's, is never this mount's", async () => {
  let emit = null;
  const store = { set: async () => {}, delete: async () => {}, subscribe: (e) => ((emit = e), () => {}) };
  const { sent } = rig({ store }, { pageId: "spg_mine" });
  emit({ key: "__ls__:a", value: "no scope" });
  emit({ scope: "member", page: "spg_other", key: "__ls__:a", value: "another View's" });
  emit({ scope: "member", page: "spg_mine", key: "__ls__:a", value: "mine" });
  emit({ scope: "member", key: "__ls__:b", value: "no page named" });
  await flush();
  assert.deepEqual(sent.filter((m) => m.t === "ls_sync").flatMap((m) => m.ops), [{ op: "set", k: "a", v: "mine" }, { op: "set", k: "b", v: "no page named" }]);
});

// ---- S5a micro-fix (Review 2 #12558): changes crossing on the port, pill.call on an older hub, read backs ----

test("another device's change reaching the bridge before the frame's own write: the frame ends on the hub's value (set and clear)", async () => {
  // set: the remote x=theirs is heard first (the frame takes it after its own flush), then the frame's x=mine,
  // which the hub applies last.
  {
    const hub = raceHub();
    const { say, sent, b } = rig({ store: hub.store });
    hub.queued.push({ key: "__ls__:x", value: "theirs", resolve: () => {} });
    hub.apply("theirs");
    say({ t: "ls", ops: [{ op: "set", k: "x", v: "mine" }] });
    await flush();
    hub.apply("mine");
    await flush();
    assert.equal(hub.data.get("__ls__:x"), "mine");
    assert.deepEqual(b.lsSnapshot(), { x: "mine" });
    assert.equal(lastLs(sent, "x"), "mine", "the frame, which took theirs, is told mine");
  }
  // clear: the remote y=b is heard first, then the frame's [clear], whose delete of y the hub applies last.
  {
    const hub = raceHub();
    const { say, sent, b } = rig({ store: hub.store });
    hub.queued.push({ key: "__ls__:y", value: "b", resolve: () => {} });
    hub.apply("b");
    say({ t: "ls", ops: [{ op: "clear" }] });
    await flush();
    hub.apply(null);
    await flush();
    assert.equal(hub.data.has("__ls__:y"), false);
    assert.deepEqual(b.lsSnapshot(), {});
    assert.equal(lastLs(sent, "y"), null, "the frame, which took y=b, is told it is gone");
  }
});

test("pill.call of the store's own tools with a member scope is refused when the hub keeps no member-scoped store", async () => {
  const calls = [];
  const { say, replies } = rig({ call: (tool, args) => (calls.push([tool, args]), "ok") }, { memberStore: false });
  const tries = [
    ["sidebar_page.store_set", { key: "k", value: 1, scope: "member" }],
    ["sidebar_page_store_set", { key: "k", value: 1, scope: "Member" }],
    ["sidebar_page.store_get", { key: "k", scope: { kind: "member" } }],
    ["sidebar_page_store_get", { scope: "member" }],
    ["sidebar_page.store_set", { key: "k", value: 1, scope: "page" }],
    ["sidebar_page.store_get", { key: "k", scope: null }],
    ["sidebar_page.store_get", { key: "k" }],
    ["wiki.read", { slug: "x", scope: "member" }],
  ];
  tries.forEach(([tool, args], i) => say({ t: "call", id: i + 1, m: "call", a: [tool, args] }));
  await flush();
  const r = Object.fromEntries(replies().map((x) => [x.id, x]));
  for (const id of [1, 2, 3, 4]) assert.deepEqual(r[id].error, { code: "unsupported", message: `pill.call: ${MEMBER_STORE_UNSUPPORTED}` }, String(id));
  for (const id of [5, 6, 7, 8]) assert.equal(r[id].ok, true, String(id));
  assert.deepEqual(calls.map(([tool]) => tool), ["sidebar_page.store_set", "sidebar_page.store_get", "sidebar_page.store_get", "wiki.read"]);
  // A hub that keeps it: sent as asked.
  const ok = rig({ call: () => "ok" });
  ok.say({ t: "call", id: 1, m: "call", a: ["sidebar_page.store_set", { key: "k", value: 1, scope: "member" }] });
  await flush();
  assert.equal(ok.replies()[0].ok, true);
});

test("a refused write is read back even when an older write of the key never came back; not when a newer one is on its way", async () => {
  const held = new Map([["__ls__:k", "a"]]);
  const refuse = new Set(["bad", "bad2"]);
  const gets = [];
  const store = {
    set: async (key, value) => {
      if (refuse.has(value)) throw new Error("refused");
      held.set(key, value);
    },
    delete: async () => {},
    get: async (key) => (gets.push(key), { value: held.has(key) ? held.get(key) : null }),
  };
  const { say, sent, b } = rig({ store }, { localStorage: { k: "a" } });
  // `ok` is written but never comes back (an echo lost while the line was down); then `bad` is refused.
  say({ t: "ls", ops: [{ op: "set", k: "k", v: "ok" }] });
  say({ t: "ls", ops: [{ op: "set", k: "k", v: "bad" }] });
  await flush();
  await flush();
  assert.deepEqual(gets, ["__ls__:k"], "read back: only an older write was still looked for");
  assert.equal(lastLs(sent, "k"), "ok");
  assert.deepEqual(b.lsSnapshot(), { k: "ok" });
  // A refused write with a newer one sent after it: that one is what the store will hold, nothing is read.
  let release;
  store.set = (key, value) => {
    if (refuse.has(value)) return Promise.reject(new Error("refused"));
    return new Promise((r) => (release = () => (held.set(key, value), r())));
  };
  say({ t: "ls", ops: [{ op: "set", k: "k", v: "bad2" }] });
  say({ t: "ls", ops: [{ op: "set", k: "k", v: "newest" }] });
  await flush();
  await flush();
  assert.equal(gets.length, 1, "no read back while a newer write is on its way");
  release();
  await flush();
});

test("a read back answered after a newer change of the key is dropped", async () => {
  let answer;
  let emit = null;
  const store = {
    set: async () => {
      throw new Error("refused");
    },
    delete: async () => {},
    get: () => new Promise((r) => (answer = r)),
    subscribe: (e) => ((emit = e), () => {}),
  };
  const { say, sent, b } = rig({ store }, { localStorage: { k: "old" } });
  say({ t: "ls", ops: [{ op: "set", k: "k", v: "refused" }] });
  await flush();
  assert.equal(typeof answer, "function", "read back started");
  // Another device's change of k comes first; then the read back answers with what it read before.
  emit({ scope: "member", key: "__ls__:k", value: "theirs", entry_rev: 3 });
  answer({ value: "old" });
  await flush();
  assert.equal(lastLs(sent, "k"), "theirs");
  assert.deepEqual(b.lsSnapshot(), { k: "theirs" });
});

test("one device writing a key twice, the first write's echo arriving while the second is on the port: the View is never told its own older value", async () => {
  const hub = raceHub();
  const { say, sent, b } = rig({ store: hub.store });
  // v1 reaches the bridge and goes to the hub; v2 is flushed by the frame but still on the port.
  say({ t: "ls", ops: [{ op: "set", k: "x", v: "v1" }] });
  await flush();
  hub.apply("v1");
  await flush();
  assert.equal(lastLs(sent, "x"), undefined, "v1's echo: nothing told");
  say({ t: "ls", ops: [{ op: "set", k: "x", v: "v2" }] });
  await flush();
  hub.apply("v2");
  await flush();
  assert.equal(sent.filter((m) => m.t === "ls_sync").length, 0, "no ls_sync for x at any point");
  assert.deepEqual(b.lsSnapshot(), { x: "v2" });
  // Told another device's change since, then written again: that write's echo is told once (the change may have
  // crossed it on the port), and the next own write's echo is not.
  hub.queued.push({ key: "__ls__:x", value: "theirs", resolve: () => {} });
  hub.apply("theirs");
  say({ t: "ls", ops: [{ op: "set", k: "x", v: "v3" }] });
  await flush();
  hub.apply("v3");
  await flush();
  say({ t: "ls", ops: [{ op: "set", k: "x", v: "v4" }] });
  await flush();
  hub.apply("v4");
  await flush();
  assert.deepEqual(sent.filter((m) => m.t === "ls_sync").map((m) => m.ops), [[{ op: "set", k: "x", v: "theirs" }], [{ op: "set", k: "x", v: "v3" }]]);
});

test("pill.auth: a feed the app refuses after it opened ends, and a View's words for the sheet carry no hidden or reordering characters", async () => {
  const got = [];
  let refuse;
  const host = {
    auth: {
      connect: (p, o) => (got.push(o), { connected: false, provider: p, scope: o.scope, expired: false }),
      subscribe: (p, o, emit, fail) => {
        refuse = fail;
        return () => got.push(["stop", p]);
      },
    },
  };
  const { say, sent, clock } = rig(host);
  say({ t: "sub", id: 9, m: "auth", a: ["github", { scope: "workspace" }] });
  await flush();
  assert.equal(typeof refuse, "function", "the app is handed how to refuse it");
  refuse(Object.assign(new Error("a View in a sealed project uses only its own sign-ins"), { code: "sealed" }));
  clock.advance(50);
  await flush();
  const told = sent.filter((m) => m.t === "event" && m.id === 9);
  assert.deepEqual(told.map((m) => m.value), [{ error: { code: "sealed", message: "a View in a sealed project uses only its own sign-ins" } }]);
  // Let go: refused again or unsubscribed, nothing more is sent.
  refuse(new Error("again"));
  say({ t: "unsub", id: 9 });
  await flush();
  assert.equal(sent.filter((m) => m.t === "event" && m.id === 9).length, 1);
  // Bidi and format characters go from the label and the hint; a label of nothing else is left out.
  say({ t: "call", id: 1, m: "auth.connect", a: ["github", { kind: "bearer", label: "Git\u202EbuHt\u200B", hint: "\u2066Paste\u2069 a token\uFEFF" }] });
  say({ t: "call", id: 2, m: "auth.connect", a: ["github", { kind: "bearer", label: "\u200F\u202A" }] });
  await flush();
  assert.deepEqual(got.filter((o) => !Array.isArray(o)), [
    { kind: "bearer", scope: "page", label: "GitbuHt", hint: "Paste a token" },
    { kind: "bearer", scope: "page" },
  ]);
});

test("pill.menu: a tick, a quiet word and rules between groups go on to the host, with the box it was pressed in when that is whole", async () => {
  const got = [];
  const { say, replies } = rig({ menu: (...a) => (got.push(a), "a") });
  const one = [{ id: "a", label: "Archive" }];
  const calls = [
    // Every field named goes on, anything else is left off; a rule that parts nothing is dropped.
    [{ items: ["-", { id: "a", label: "Squash", checked: true, hint: " Default\u202e ", icon: "x" }, "-", "-", { id: "b", label: "Rebase", checked: false }, "-"], anchor: { x: 10, y: 20, w: 90, h: 28, top: 1 } }],
    // `checked` and `hint` only as what they are said to be; a long hint is cut, never refused.
    [[{ id: "a", label: "Archive", checked: "yes", hint: 4 }, { id: "b", label: "Bin", hint: "x".repeat(60) }]],
    // No whole box: the menu still opens, with none.
    ...[undefined, null, {}, { x: 1, y: 2 }, { x: 1, y: 2, w: 3, h: NaN }, { x: Infinity, y: 2, w: 3, h: 4 }, { x: "1", y: 2, w: 3, h: 4 }, [1, 2, 3, 4]].map((anchor) => [{ items: one, anchor }]),
    [{ items: one, anchor: { x: -5.5, y: 0, w: -3, h: 0 } }],
    // Nothing to choose, or a line that is no item.
    [["-", "-"]],
    [["--"]],
    [Array.from({ length: 41 }, () => "-")],
  ];
  calls.forEach((a, i) => say({ t: "call", id: i + 1, m: "menu", a }));
  await flush();
  await flush();
  const r = (id) => replies().find((x) => x.id === id);
  assert.deepEqual(got[0], [[{ id: "a", label: "Squash", checked: true, hint: "Default" }, "-", { id: "b", label: "Rebase", checked: false }], { x: 10, y: 20, w: 90, h: 28 }]);
  assert.deepEqual(got[1], [[{ id: "a", label: "Archive" }, { id: "b", label: "Bin", hint: "x".repeat(40) }]]);
  for (let i = 2; i < 10; i++) assert.deepEqual(got[i], [one], `no anchor for ${JSON.stringify(calls[i][0].anchor)}`);
  assert.deepEqual(got[10], [one, { x: -5.5, y: 0, w: 0, h: 0 }], "where it is held is the host's to say");
  assert.equal(got.length, 11);
  for (const id of [12, 13, 14]) assert.equal(r(id).error?.code, "bad_args", `${id}: ${JSON.stringify(r(id))}`);
  assert.equal(r(1).value, "a");
});

test("pill.badge.set takes the 27 icons a sidebar row does, and says so; one kit 3 draws inside a View alone is refused", async () => {
  const { ICON_NAMES, KIT_ICON_NAMES } = await load("sidebar-pages/icons");
  assert.equal(ICON_NAMES.length, 27);
  assert.equal(KIT_ICON_NAMES.length, 81);
  const got = [];
  const { say, replies } = rig({ badge: { set: (b) => (got.push(b.icon), null), clear: () => null } });
  const inside = KIT_ICON_NAMES.filter((n) => !ICON_NAMES.includes(n));
  const tried = [...ICON_NAMES, ...inside, "no-such-icon"];
  tried.forEach((icon, i) => say({ t: "call", id: i + 1, m: "badge.set", a: [{ count: 1, icon }] }));
  await flush();
  await flush();
  assert.deepEqual(got, [...ICON_NAMES], "each of the 27, and no other");
  const refused = replies().filter((r) => !r.ok);
  assert.equal(refused.length, inside.length + 1);
  for (const r of refused) {
    assert.equal(r.error.code, "bad_args");
    assert.ok(r.error.message.startsWith("pill.badge.set: expected `icon` as one of the 27 sidebar icons (") && r.error.message.includes("git-pull-request"), r.error.message);
    assert.doesNotMatch(r.error.message, /pill\.icons/, "never the 81 of pill.icons");
  }
  // No name at all: refused too (in the smoke check's words, held by the parity test).
  for (const [i, icon] of ["", 4, null].entries()) say({ t: "call", id: 200 + i, m: "badge.set", a: [{ count: 1, icon }] });
  await flush();
  await flush();
  for (const id of [200, 201, 202]) assert.equal(replies().find((r) => r.id === id)?.error?.code, "bad_args");
  assert.equal(got.length, 27);
});

test("forgiving forms: menu({ items }), confirm({ confirmLabel }), export.csv rows as objects, and pill.clipboard.write", async () => {
  const got = [];
  const rec = (name, v) => (...a) => (got.push([name, ...a]), v);
  const host = { menu: rec("menu", "a"), confirm: rec("confirm", true), export: { csv: rec("csv", null) }, clipboard: { write: rec("clip", "yes") } };
  const { say, replies } = rig(host);
  const calls = [
    ["menu", [{ items: [{ id: "a", label: "Archive" }], anchor: { x: 1, y: 2 } }]],
    ["menu", [{ items: [{ id: "a", label: "Archive" }], at: 1 }]],
    ["menu", [{ items: [] }]],
    ["menu", [{ anchor: {} }]],
    ["confirm", [{ title: "Delete?", confirmLabel: "Delete" }]],
    ["confirm", [{ title: "Delete?", confirm: "Remove", confirmLabel: "Delete" }]],
    ["confirm", [{ title: "Delete?", confirmLabel: "" }]],
    ["export.csv", [{ filename: "links", rows: [{ url: "a", n: 1 }, { tag: "=x", url: "b" }] }]],
    ["export.csv", [{ filename: "links", rows: [{}] }]],
    ["export.csv", [{ filename: "links", rows: [{ a: 1 }, [1]] }]],
    ["export.csv", [{ filename: "links", rows: [] }]],
    ["clipboard.write", ["copied"]],
    ["clipboard.write", [""]],
    ["clipboard.write", ["x".repeat(256 * 1024 + 1)]],
    ["clipboard.write", ["\u00e9".repeat(128 * 1024 + 1)]],
    ["clipboard.write", [{ text: "x" }]],
  ];
  calls.forEach(([m, a], i) => say({ t: "call", id: i + 1, m, a }));
  await flush();
  await flush();
  const r = (id) => replies().find((x) => x.id === id);
  assert.equal(r(1).ok, true);
  for (const id of [2, 3, 4, 7, 9, 10, 13, 14, 15, 16]) assert.equal(r(id).ok, false, `${id}: ${JSON.stringify(calls[id - 1])}`);
  for (const id of [2, 3, 4, 7, 9, 10, 13, 14, 15, 16]) assert.equal(r(id).error.code, "bad_args", String(id));
  assert.match(r(2).error.message, /^pill\.menu: expected \{ items \} with only `items`, `anchor` \(not `at`\)$/);
  assert.match(r(13).error.message, /^pill\.clipboard\.write: expected text of 1 byte to 256 KiB$/);
  for (const id of [5, 6, 8, 11, 12]) assert.equal(r(id).ok, true, String(id));
  assert.equal(r(12).value, false, "the host's answer is copied only when it says true");
  const by = got.map(([n, ...a]) => [n, a]);
  assert.deepEqual(by[0], ["menu", [[{ id: "a", label: "Archive" }]]], "the items alone: half a box is no anchor");
  assert.deepEqual(by[1], ["confirm", [{ title: "Delete?", confirm: "Delete" }]]);
  assert.deepEqual(by[2], ["confirm", [{ title: "Delete?", confirm: "Remove" }]], "confirm wins over confirmLabel");
  assert.deepEqual(by[3], ["csv", [{ filename: "links.csv", rows: [["url", "n", "tag"], ["a", 1, null], ["b", null, "=x"]], csv: "url,n,tag\r\na,1,\r\nb,,'=x\r\n" }]]);
  assert.deepEqual(by[4], ["csv", [{ filename: "links.csv", rows: [], csv: "" }]]);
  assert.deepEqual(by[5], ["clip", ["copied"]]);
  // The rows' own shape check.
  assert.deepEqual(csvRows([["a"], ["b"]]), [["a"], ["b"]]);
  assert.deepEqual(csvRows([{ b: 1 }, { a: 2, b: 3 }]), [["b", "a"], [1, null], [3, 2]]);
  for (const bad of [null, "a,b", [{}], [1, 2], [{ a: 1 }, null], [["a"], { a: 1 }]]) assert.equal(csvRows(bad), null, JSON.stringify(bad));
  assert.equal(csvRows([[1], [2]], 1), null, "past the most rows");
});

test("pill.clipboard.write: an app with no clipboard, or one whose copy fails, answers false and never refuses", async () => {
  for (const host of [{}, { clipboard: {} }, { clipboard: { write: () => Promise.reject(new Error("denied")) } }, { clipboard: { write: () => { throw new Error("sync"); } } }]) {
    const { say, replies } = rig(host);
    say({ t: "call", id: 1, m: "clipboard.write", a: ["copied"] });
    await flush();
    await flush();
    assert.deepEqual(replies(), [{ t: "reply", id: 1, ok: true, value: false }], JSON.stringify(Object.keys(host)));
  }
});

test("pill.discuss: the brief is held to its keys and caps, made plain, and handed to the app's own discussion", async () => {
  const got = [];
  const { say, replies } = rig({ discuss: (b) => (got.push(b), null) });
  let id = 0;
  const ask = async (a) => {
    say({ t: "call", id: ++id, m: "discuss", a: [a] });
    await flush();
    return replies().find((r) => r.id === id);
  };
  const good = await ask({
    title: "  FND-014\u0007 OpenSSL\u202E bypass ",
    subject: "FND-014 · OpenSSL X.509 name-constraint bypass",
    kind: "Finding",
    facts: [["Severity", "Critical"], ["Aliases", "CVE-2026-4102\nvs GHSA-8f2p-9x4q"]],
    instruction: "Line one\r\nLine two\u0000",
    prompt: "What should we do?",
    context: "rcpt-trivy-8a1f\trcpt-sarif-4c9e",
  });
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.deepEqual(got[0], {
    title: "FND-014 OpenSSL bypass",
    subject: "FND-014 · OpenSSL X.509 name-constraint bypass",
    kind: "Finding",
    facts: [["Severity", "Critical"], ["Aliases", "CVE-2026-4102 vs GHSA-8f2p-9x4q"]],
    instruction: "Line one\nLine two",
    prompt: "What should we do?",
    context: "rcpt-trivy-8a1f\trcpt-sarif-4c9e",
  });
  const refused = async (a, why) => {
    const r = await ask(a);
    assert.equal(r.ok, false, JSON.stringify(a));
    assert.match(r.error.message, why);
  };
  await refused("FND-014", /a brief as \{ title/);
  await refused({ title: "x", project: "prj_other" }, /a brief with only .* \(not `project`\)/);
  await refused({ title: "x".repeat(121) }, /`title` as 1 to 120 characters/);
  await refused({ title: "\u0001\u0002" }, /`title` as 1 to 120 characters/);
  await refused({ title: "x", kind: "k".repeat(41) }, /`kind` as 1 to 40 characters/);
  await refused({ title: "x", facts: Array.from({ length: 13 }, (_, i) => [`k${i}`, "v"]) }, /at most 12 \[label, value\] pairs/);
  await refused({ title: "x", facts: [["only one"]] }, /each fact as a \[label, value\] pair/);
  await refused({ title: "x", facts: [["k", "v".repeat(161)]] }, /fact labels and values of 1 to 160/);
  await refused({ title: "x", instruction: "i".repeat(1001) }, /`instruction` as 1 to 1000/);
  await refused({ title: "x", prompt: "p".repeat(201) }, /`prompt` as 1 to 200/);
  await refused({ title: "x", context: "c".repeat(8001) }, /`context` as 1 to 8000/);
  assert.equal(got.length, 1, "nothing refused reached the app");
  // An app that offers no discussion refuses it plainly.
  const none = rig({});
  none.say({ t: "call", id: 1, m: "discuss", a: [{ title: "x" }] });
  await flush();
  assert.equal(none.replies()[0].ok, false);
  assert.match(none.replies()[0].error.message, /does not offer pill\.discuss|unsupported/);
});
