// The host of a View never hands the View the member's own sidebar (#19528 Note 4). The device's copy holds every
// View and pinned Deliverable the member sees, in every scope; a View's bridge strips pins from what it may list
// (`without_pins`, the hub's), and the host must never get round that by sending the sidebar model into the frame.
//
// Held two ways: by the source (the host's file reads nothing of the sidebar list and posts nothing of its own; the
// screen that mounts a View gives the runtime no list of Views), and by the wire (a View mounted on the stand-in DOM
// with the real host, whose device copy is full of pins, hears none of them whatever it asks).

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load, loadMany } from "./ts.mjs";
import { Doc, Target, FakeEvent, fakeClock, flush } from "./sidebar-pages-dom.mjs";
import { FakeChannel } from "./sidebar-pages-port.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (rel) => readFileSync(resolve(SRC, rel), "utf8");
/** The code alone: comments taken out, so a comment that names what is refused is never read as doing it. */
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");

// What would carry the sidebar model: the device copy's list of Views, the helpers that cut it, the hub's own list.
const SIDEBAR_MODEL = [/\buseViews\b/, /\bviewsOf\b/, /\bpinnedIn\b/, /\ballIn\b/, /\bslotOf\b/, /\bhasPinned\b/, /\bpinOf\b/, /["']sidebar_page\.list["']/, /["']sidebar_page_list["']/, /useRows\(\s*["']sidebar_page["']/, /kind:\s*["']sidebar_page["']/];

test("the host's file reads nothing of the sidebar list and posts nothing of its own", () => {
  assert.ok(existsSync(resolve(SRC, "views/viewHost.ts")), "the host lives in views/viewHost.ts");
  const host = code(source("views/viewHost.ts"));
  for (const re of SIDEBAR_MODEL) assert.doesNotMatch(host, re, `viewHost.ts names ${re}`);
  assert.doesNotMatch(host, /from\s+["']\.\/data["']/, "no import of the views list");
  assert.doesNotMatch(host, /from\s+["']\.\/model["']/, "no import of the sidebar's rules");
  assert.doesNotMatch(host, /\.postMessage\s*\(/, "the runtime's channel is the only wire into the frame");
  assert.doesNotMatch(host, /\bthe\(\)\.(list|row|picks|watchList|watchRow|watchPicks)\s*\(/, "no read of the device copy's rows");
});

test("no View screen posts into a frame itself, and the one that mounts a View gives the runtime no list of Views", () => {
  const files = readdirSync(resolve(SRC, "views")).filter((f) => /\.(ts|tsx)$/.test(f));
  for (const f of files) assert.doesNotMatch(code(source(`views/${f}`)), /\.postMessage\s*\(/, `views/${f} posts a message`);
  const mounts = files.filter((f) => /\bmountPage\s*\(/.test(code(source(`views/${f}`))));
  assert.ok(mounts.length >= 1, "a View screen mounts the runtime");
  for (const f of mounts) {
    const text = code(source(`views/${f}`));
    // The options handed to mountPage: from its call to the matching close, read loosely by depth.
    for (const at of [...text.matchAll(/\bmountPage\s*\(/g)].map((m) => m.index)) {
      let depth = 0;
      let end = at;
      for (let i = text.indexOf("(", at); i < text.length; i++) {
        if (text[i] === "(") depth++;
        else if (text[i] === ")" && --depth === 0) {
          end = i;
          break;
        }
      }
      const opts = text.slice(at, end);
      for (const re of SIDEBAR_MODEL) assert.doesNotMatch(opts, re, `views/${f}: mountPage's options name ${re}`);
      assert.doesNotMatch(opts, /\bviews\(\)/, `views/${f}: mountPage's options read the views list`);
    }
  }
});

test("the host knows the View it serves by its id and version alone (HostView), never a list", () => {
  const host = code(source("views/viewHost.ts"));
  const m = /export interface HostView \{([^}]*)\}/.exec(host);
  assert.ok(m, "viewHost.ts declares HostView");
  const fields = m[1].split(/[;\n]/).map((l) => l.trim()).filter(Boolean).map((l) => l.replace(/[?]?:.*$/, "").replace(/^readonly\s+/, ""));
  assert.deepEqual(fields.sort(), ["id", "version"], `HostView holds ${JSON.stringify(fields)}`);
  // And the screen hands it no more than those two.
  const screen = code(source("views/ViewScreen.tsx"));
  // The version is the one the frame shows (F2: a dirty mount keeps its own, never relabelled with the live row's).
  assert.match(screen, /view: \(\) => \(\{ id: v\(\)\.id, version: mounted \|\| v\(\)\.version \}\)/, "ViewScreen gives makeHost more than {id, version}");
});

// ------------------------------------------------------------------------------------------------ on the wire

// The device copy, as the stand-in `the()` holds it: the member's sidebar with pins in two scopes. A host that reached
// for it would have these ids to send.
const PINS = ["spg_PINHOME00000000000000000A", "spg_PINPROJ00000000000000000B"];
const PINNED_DELIVERABLES = ["del_SECRETPLAN0000000000000000", "del_SALARIES000000000000000000"];
const COPY = [
  { id: PINS[0], deliverable: PINNED_DELIVERABLES[0], title: "Secret plan", status: "pinned" },
  { id: PINS[1], project: "prj_1", deliverable: PINNED_DELIVERABLES[1], title: "Salaries", status: "pinned" },
  { id: "spg_SELF00000000000000000000", title: "Habits", status: "pinned" },
];
// Every read and command the host makes, and what the hub answers: the bridge's answers hold no pin (it strips them).
globalThis.__s4Host = {
  reads: [],
  sends: [],
  read: async (name, args) => {
    globalThis.__s4Host.reads.push({ name, args });
    // As the hub's bridge answers a read (`sidebar_page_bridge.rs`): the read's own answer inside `{ tool, read, answer }`.
    if (name === "sidebar_page.call" && args.tool === "record.rows") return { tool: "record.rows", read: true, answer: { rows: [{ id: "prj_1", name: "Cobalt" }, { id: "prj_2", name: "Harbor" }], total: 2, truncated: false, next_cursor: null } };
    if (name === "sidebar_page.call" && args.tool === "sidebar_page_list") return { pages: [{ id: "spg_SELF00000000000000000000", title: "Habits" }], total: 1 };
    if (name === "sidebar_page.call") return { ok: true, tool: args.tool };
    if (name === "sidebar_page.store_get") return { key: args.key, value: { theme: "warm" }, entry_rev: 1 };
    if (name === "sidebar_page.dataset_get") return { name: args.name, state: "fresh", data: [{ day: "Mon", n: 3 }] };
    if (name === "sidebar_page.action_run") return { ok: true };
    throw new Error(`unexpected read ${name}`);
  },
  send: (name, args) => {
    globalThis.__s4Host.sends.push({ name, args });
    return { answer: Promise.resolve({ ok: true, output: { entry_rev: 2 } }) };
  },
  the: () => ({
    onSidebarPageStoreChanged: () => () => {},
    // The member's own sidebar, there to be read by a host that should not.
    list: () => COPY.map((r) => r.id),
    row: (_kind, key) => COPY.find((r) => r.id === key) ?? null,
  }),
};

test("a View mounted with the real host hears none of the member's pins, whatever it asks", async () => {
  // The host must compile on its own: a guard that skipped when it did not would hold nothing (Review 1 M10).
  const [H, S] = await loadMany(["views/viewHost", "sidebar-pages/sandbox"], {
    "../sync": "const read = (...a) => globalThis.__s4Host.read(...a); const send = (...a) => globalThis.__s4Host.send(...a); const the = () => globalThis.__s4Host.the();",
    "../kit/Toast": "const toast = () => {};",
  });
  assert.equal(typeof H.makeHost, "function", "viewHost.ts makes the host (makeHost)");
  let stopAll = () => {};
  const host = H.makeHost({
    view: () => ({ id: "spg_SELF00000000000000000000", version: 3 }),
    route: { get: () => ({ week: "12" }), set() {}, subscribe: () => () => {} },
    menu: async () => null,
    confirm: async () => false,
    select: async () => null,
    open() {},
    onStop: (stop) => (stopAll = stop),
  });
  const doc = new Doc();
  const win = new Target();
  const parent = doc.createElement("div");
  doc.body.append(parent);
  let n = 0;
  const m = S.mountPage(
    { parent, html: "<main class=u-page></main><script>pill.ready()</script>", kitCss: "", theme: { mode: "dark", frame: "desk", pointer: "fine", safeB: 0, kb: 0 }, host, pageId: "spg_SELF00000000000000000000", memberStore: true, localStorage: {} },
    { doc, win, clock: fakeClock(), random: (b) => b.fill(++n) },
  );
  try {
    const frame = m.frame;
    // Loaded from the sandbox host page, never srcdoc: handed its document on its own channel, then written in place.
    assert.equal(frame.hasAttribute("srcdoc"), false);
    const channel = /^\/sandbox\/frame\.html#([0-9a-f]{32})$/.exec(frame.getAttribute("src"))[1];
    frame.load();
    win.dispatchEvent(new FakeEvent("message", { source: frame.contentWindow, data: { type: "pill-frame-ready", channel }, ports: [] }));
    const handed = frame.contentWindow.posted.find((p) => p.msg.type === "pill-frame-doc")?.msg;
    assert.equal(handed?.channel, channel, "the View's document is handed on its channel");
    frame.load();
    const token = /"token":"([0-9a-f]{32})"/.exec(handed.html)[1];
    const ch = new FakeChannel();
    win.dispatchEvent(new FakeEvent("message", { source: frame.contentWindow, data: { pill: token, t: "hello", kit: 1 }, ports: [ch.port2] }));
    const say = (data) => ch.port2.onmessage?.({ data: structuredClone(data) });
    let id = 0;
    const calls = [
      ["call", ["sidebar_page_list", {}]],
      ["call", ["thread_list", {}]],
      ["data.list", ["projects", {}]],
      ["store.get", ["prefs"]],
      ["store.get", ["prefs", { scope: "member" }]],
      ["actions.cached", ["rows"]],
      ["route.get", []],
      ["files.list", ["nod_1", "/tmp"]],
    ];
    for (const [method, a] of calls) say({ t: "call", id: ++id, m: method, a });
    say({ t: "ready" });
    for (let i = 0; i < 6; i++) await flush();
    const out = ch.port2.sent;
    assert.ok(out.length >= calls.length, `the View was answered (${out.length} messages)`);
    const wire = JSON.stringify(out);
    for (const pin of [...PINS, ...PINNED_DELIVERABLES]) assert.ok(!wire.includes(pin), `the frame heard ${pin}`);
    assert.ok(!/Secret plan|Salaries/.test(wire), "no pinned title reached the frame");
    assert.ok(!/"del_[0-9A-Z]{20,}"/.test(wire), "no Deliverable id at all");
    // Every read went to the hub as this View, through its own bridge: none listed the sidebar outside it.
    for (const r of globalThis.__s4Host.reads) {
      assert.notEqual(r.name, "sidebar_page.list", "the host never lists the sidebar itself");
      if (r.args?.page !== undefined) assert.equal(r.args.page, "spg_SELF00000000000000000000", `${r.name} names this View alone`);
    }
  } finally {
    stopAll();
    m.destroy();
  }
});

// ------------------------------------------------------------------------------------------------ the clipboard (Wave 2)

test("pill.clipboard.write reaches the app's own copy (copyText) through the real host, and says whether it copied", async () => {
  const copied = [];
  let answer = true;
  globalThis.__s4Clip = (t) => (copied.push(t), Promise.resolve(answer));
  const [H, S] = await loadMany(["views/viewHost", "sidebar-pages/sandbox"], {
    "../sync": "const read = (...a) => globalThis.__s4Host.read(...a); const send = (...a) => globalThis.__s4Host.send(...a); const the = () => globalThis.__s4Host.the();",
    "../kit/Toast": "const toast = () => {};",
    "../clipboard": "const copyText = (...a) => globalThis.__s4Clip(...a);",
  });
  // By the source too: the app's one copy (its selection fallback where the Clipboard API is not there), never its own.
  const text = code(source("views/viewHost.ts"));
  assert.match(text, /import \{ copyText \} from "\.\.\/clipboard";/);
  assert.match(text, /clipboard: \{ write: \(text\) => \(userActive\(\) \? copyText\(text\) : Promise\.resolve\(false\)\) \}/);
  assert.doesNotMatch(text, /navigator\s*\??\.\s*clipboard/, "the host copies through copyText alone");
  let stopAll = () => {};
  const host = H.makeHost({
    view: () => ({ id: "spg_SELF00000000000000000000", version: 3 }),
    route: { get: () => ({}), set() {}, subscribe: () => () => {} },
    menu: async () => null,
    confirm: async () => false,
    select: async () => null,
    open() {},
    onStop: (stop) => (stopAll = stop),
  });
  assert.equal(typeof host.clipboard?.write, "function", "the host answers pill.clipboard.write");
  assert.equal(await host.clipboard.write("direct"), true);
  const doc = new Doc();
  const win = new Target();
  const parent = doc.createElement("div");
  doc.body.append(parent);
  let n = 0;
  const m = S.mountPage(
    { parent, html: "<main class=u-page></main><script>pill.ready()</script>", kitCss: "", theme: { mode: "dark", frame: "desk", pointer: "fine", safeB: 0, kb: 0 }, host, pageId: "spg_SELF00000000000000000000", localStorage: {} },
    { doc, win, clock: fakeClock(), random: (b) => b.fill(++n) },
  );
  try {
    const frame = m.frame;
    const channel = /^\/sandbox\/frame\.html#([0-9a-f]{32})$/.exec(frame.getAttribute("src"))[1];
    frame.load();
    win.dispatchEvent(new FakeEvent("message", { source: frame.contentWindow, data: { type: "pill-frame-ready", channel }, ports: [] }));
    const handed = frame.contentWindow.posted.find((p) => p.msg.type === "pill-frame-doc")?.msg;
    frame.load();
    const token = /"token":"([0-9a-f]{32})"/.exec(handed.html)[1];
    const ch = new FakeChannel();
    win.dispatchEvent(new FakeEvent("message", { source: frame.contentWindow, data: { pill: token, t: "hello", kit: 1 }, ports: [ch.port2] }));
    const say = (data) => ch.port2.onmessage?.({ data: structuredClone(data) });
    say({ t: "ready" });
    say({ t: "call", id: 1, m: "clipboard.write", a: ["https://pill.dev/v/links"] });
    for (let i = 0; i < 6; i++) await flush();
    answer = false;
    say({ t: "call", id: 2, m: "clipboard.write", a: ["refused"] });
    for (let i = 0; i < 6; i++) await flush();
    const reply = (id) => ch.port2.sent.find((x) => x?.t === "reply" && x.id === id);
    assert.deepEqual(copied, ["direct", "https://pill.dev/v/links", "refused"], "each text reached copyText as the View sent it");
    assert.equal(reply(1)?.ok, true, JSON.stringify(reply(1)));
    assert.equal(reply(1)?.value, true, "copied: true");
    assert.equal(reply(2)?.ok, true, "a copy the app could not make is answered, never refused");
    assert.equal(reply(2)?.value, false, "not copied: false");
  } finally {
    stopAll();
    m.destroy();
    delete globalThis.__s4Clip;
  }
});

test("pill.clipboard.write with no tap or key press in the app (userActivation not active) copies nothing and answers false", async () => {
  const copied = [];
  globalThis.__s4Clip = (t) => (copied.push(t), Promise.resolve(true));
  const [H] = await loadMany(["views/viewHost"], {
    "../sync": "const read = (...a) => globalThis.__s4Host.read(...a); const send = (...a) => globalThis.__s4Host.send(...a); const the = () => globalThis.__s4Host.the();",
    "../kit/Toast": "const toast = () => {};",
    "../clipboard": "const copyText = (...a) => globalThis.__s4Clip(...a);",
  });
  const was = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const activation = { isActive: false };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userActivation: activation } });
  let stopAll = () => {};
  try {
    const host = H.makeHost({
      view: () => ({ id: "spg_SELF00000000000000000000", version: 3 }),
      route: { get: () => ({}), set() {}, subscribe: () => () => {} },
      menu: async () => null,
      confirm: async () => false,
      select: async () => null,
      open() {},
      onStop: (stop) => (stopAll = stop),
    });
    assert.equal(H.userActive(), false);
    assert.equal(await host.clipboard.write("background"), false, "no tap: not copied");
    assert.deepEqual(copied, [], "copyText never called without a tap");
    activation.isActive = true;
    assert.equal(H.userActive(), true);
    assert.equal(await host.clipboard.write("tapped"), true, "in a tap: copied");
    assert.deepEqual(copied, ["tapped"]);
    // A browser that does not say (no userActivation): taken as active, its own clipboard rule decides.
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
    assert.equal(H.userActive(), true);
  } finally {
    stopAll();
    if (was) Object.defineProperty(globalThis, "navigator", was);
    else delete globalThis.navigator;
    delete globalThis.__s4Clip;
  }
});

// ------------------------------------------------------------------------------------------------ pill.data

const HOST_STUBS = {
  "../sync": "const read = (...a) => globalThis.__s4Host.read(...a); const send = (...a) => globalThis.__s4Host.send(...a); const the = () => globalThis.__s4Host.the();",
  "../kit/Toast": "const toast = () => {};",
};

test("rowsOf reads the rows inside the bridge's envelope ({ tool, read, answer }), and every shape it read before", async () => {
  const H = await load("views/viewHost", HOST_STUBS);
  const rows = [{ id: "prj_1" }, { id: "prj_2" }];
  assert.deepEqual(H.rowsOf({ tool: "record.rows", read: true, answer: { rows, total: 2, truncated: false, next_cursor: null } }), rows, "the bridge's envelope");
  assert.deepEqual(H.rowsOf({ tool: "record.rows", read: true, answer: rows }), rows, "an envelope round a bare list");
  assert.deepEqual(H.rowsOf({ tool: "record.rows", read: true, answer: { entries: rows } }), rows, "an envelope round entries");
  assert.deepEqual(H.rowsOf({ rows }), rows, "the read's own answer");
  assert.deepEqual(H.rowsOf({ items: rows }), rows);
  assert.deepEqual(H.rowsOf(rows), rows, "a bare list");
  // A row that names a field `answer` is a row, never an envelope.
  assert.deepEqual(H.rowsOf({ rows: [{ id: "ask_1", answer: "yes" }], answer: "ignored" }), [{ id: "ask_1", answer: "yes" }]);
  for (const empty of [null, undefined, {}, { tool: "record.rows", read: true, answer: null }, { tool: "record.rows", read: true, answer: {} }, { answer: "text" }]) {
    assert.deepEqual(H.rowsOf(empty), [], `${JSON.stringify(empty)} holds no rows`);
  }
});

test("pill.data.list and pill.data.subscribe hand a View the rows the hub's bridge answered, queried", async () => {
  const H = await load("views/viewHost", HOST_STUBS);
  let stopAll = () => {};
  const host = H.makeHost({
    view: () => ({ id: "spg_SELF00000000000000000000", version: 3 }),
    route: { get: () => ({}), set() {}, subscribe: () => () => {} },
    menu: async () => null,
    confirm: async () => false,
    select: async () => null,
    open() {},
    onStop: (stop) => (stopAll = stop),
  });
  try {
    const listed = await host.data.list("projects", {});
    assert.deepEqual(listed.map((r) => r.name), ["Cobalt", "Harbor"], "pill.data.list reads inside the envelope");
    assert.deepEqual((await host.data.list("projects", { sort: "-name", limit: 1 })).map((r) => r.id), ["prj_2"], "and queries what it read");
    assert.deepEqual((await host.data.list("projects", { filter: { name: "Cobalt" } })).map((r) => r.id), ["prj_1"]);
    const emitted = [];
    host.data.subscribe("projects", {}, (rows) => emitted.push(rows));
    for (let i = 0; i < 4; i++) await flush();
    assert.equal(emitted.length, 1, "pill.data.subscribe emits the first read");
    assert.deepEqual(emitted[0].map((r) => r.name), ["Cobalt", "Harbor"], "pill.data.subscribe reads inside the envelope");
    const read = globalThis.__s4Host.reads.findLast((r) => r.name === "sidebar_page.call" && r.args.tool === "record.rows");
    assert.equal(read?.args.page, "spg_SELF00000000000000000000", "read through this View's own bridge");
    assert.deepEqual(read?.args.args, { collection: "projects", limit: 1000 });
  } finally {
    stopAll();
  }
});

test("pill.discuss: the host hands the brief to the screen, which pins it to the View's own project and never sends it", async () => {
  const [H] = await loadMany(["views/viewHost"], {
    "../sync": "const read = (...a) => globalThis.__s4Host.read(...a); const send = (...a) => globalThis.__s4Host.send(...a); const the = () => globalThis.__s4Host.the();",
    "../kit/Toast": "const toast = () => {};",
    "../clipboard": "const copyText = () => Promise.resolve(false);",
  });
  const deps = (extra = {}) => ({
    view: () => ({ id: "spg_SELF00000000000000000000", version: 3 }),
    route: { get: () => ({}), set() {}, subscribe: () => () => {} },
    menu: async () => null,
    confirm: async () => false,
    select: async () => null,
    open() {},
    ...extra,
  });
  assert.equal(H.makeHost(deps()).discuss, undefined, "no discussion offered when the screen gives none");
  const heard = [];
  const host = H.makeHost(deps({ discuss: (b) => heard.push(b) }));
  assert.equal(await host.discuss({ title: "FND-014" }), null);
  assert.deepEqual(heard, [{ title: "FND-014" }]);
  // With no tap or key press in the app, a View opens no discussion: refused, nothing handed on.
  const was = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userActivation: { isActive: false } } });
  try {
    assert.throws(() => host.discuss({ title: "on load" }), /only from a tap or a key press/);
    assert.deepEqual(heard, [{ title: "FND-014" }], "nothing reached the screen");
  } finally {
    if (was) Object.defineProperty(globalThis, "navigator", was);
    else delete globalThis.navigator;
  }

  const { viewDiscussion } = await load("views/discuss");
  const view = { project: "prj_cobalt", title: "Findings", slug: "findings", deliverable: null, wiki_page: null };
  const b = viewDiscussion(view, { title: "FND-014", subject: "FND-014 · OpenSSL", kind: "Finding", facts: [["Severity", "Critical"]], instruction: "Help me decide.", prompt: "Anything to add?", context: "receipts" });
  // Its context is never carried: nothing reaches Hive that the member does not see in the brief.
  assert.deepEqual(b, { project: "prj_cobalt", kind: "Finding", subject: "FND-014 · OpenSSL", title: "FND-014", facts: [["Severity", "Critical"]], instruction: "Help me decide.", prompt: "Anything to add?", contextNote: null });
  assert.equal("context" in b, false, "no hidden text");
  // A brief has no say in where it goes: only the View's project, Home's for a Home View.
  assert.equal(viewDiscussion(view, { title: "x", project: "prj_other" }).project, "prj_cobalt");
  assert.deepEqual(viewDiscussion({ ...view, project: null }, { title: "x" }), { project: null, kind: "Findings", title: "x", facts: [], instruction: "x", contextNote: null });
  // The screen wires it to Pill's own New discussion (route.discussBrief), never a send.
  const screen = code(source("views/ViewScreen.tsx"));
  assert.match(screen, /discuss: \(b\) => discussBrief\(viewDiscussion\(untrack\(v\), b\)\)/);
  assert.doesNotMatch(code(source("views/discuss.ts")), /thread\.send|send\(/, "nothing is sent for the member");
});

test("pill.data reads the rows of the hub's bridged answer ({ tool, read: true, answer }), as it does a bare one", async () => {
  const [H] = await loadMany(["views/viewHost"], {
    "../sync": "const read = (...a) => globalThis.__s4Host.read(...a); const send = (...a) => globalThis.__s4Host.send(...a); const the = () => globalThis.__s4Host.the();",
    "../kit/Toast": "const toast = () => {};",
    "../clipboard": "const copyText = () => Promise.resolve(false);",
  });
  const rows = [{ id: "thr_1", title: "Gateway release triage" }, { id: "thr_2", title: "Other" }];
  // As `sidebar_page_bridge::call` answers a `record.rows` read (job_01MACXK6K1WDKH4TVX3P0XCX4Y: every View read none).
  assert.deepEqual(H.rowsOf({ tool: "record.rows", read: true, answer: { collection: "threads", rows } }), rows);
  assert.deepEqual(H.rowsOf({ rows }), rows, "a bare answer as before");
  assert.deepEqual(H.rowsOf(rows), rows);
  assert.deepEqual(H.rowsOf({ tool: "record.rows", read: true, answer: null }), []);
  assert.deepEqual(H.rowsOf({ ok: true, tool: "x" }), [], "a command's answer has no rows");
});

test("pill.data follows a read's pages (next_cursor) to its bound, then filters over all of them", async () => {
  const asked = [];
  const prev = globalThis.__s4Host;
  globalThis.__s4Host = {
    read: async (name, args) => {
      if (name !== "sidebar_page.call") return null;
      asked.push(args.args);
      const page = args.args.cursor ? Number(args.args.cursor) : 0;
      const rows = [{ id: `thr_${page}a`, title: page === 2 ? "Gateway release triage" : `t${page}a` }, { id: `thr_${page}b`, title: `t${page}b` }];
      return { tool: "record.rows", read: true, answer: { collection: "threads", rows, ...(page < 6 ? { next_cursor: String(page + 1) } : {}) } };
    },
    send: async () => ({}),
    the: () => ({ onSidebarPageStoreChanged: () => () => {}, onViewContractChanged: () => () => {}, onLineOpen: () => () => {} }),
  };
  const [H] = await loadMany(["views/viewHost"], {
    "../sync": "const read = (...a) => globalThis.__s4Host.read(...a); const send = (...a) => globalThis.__s4Host.send(...a); const the = () => globalThis.__s4Host.the();",
    "../kit/Toast": "const toast = () => {};",
    "../clipboard": "const copyText = () => Promise.resolve(false);",
  });
  const host = H.makeHost({ view: () => ({ id: "spg_SELF00000000000000000000", version: 3 }), route: { get: () => ({}), set() {}, subscribe: () => () => {} }, menu: async () => null, confirm: async () => false, select: async () => null, open() {} });
  // The row it looks for is on the third page: found.
  assert.deepEqual(await host.data.list("threads", { filter: { title: "Gateway release triage" } }), [{ id: "thr_2a", title: "Gateway release triage" }]);
  // Bounded: at most DATA_PAGES_MOST pages, each asking what is left of DATA_ROWS_MOST.
  assert.equal(asked.length, H.DATA_PAGES_MOST);
  assert.deepEqual(asked.map((a) => a.cursor ?? null), [null, "1", "2", "3", "4"]);
  assert.equal(asked[0].limit, H.DATA_ROWS_MOST);
  assert.equal(asked[1].limit, H.DATA_ROWS_MOST - 2);
  assert.equal(H.nextCursorOf({ tool: "x", read: true, answer: { rows: [], next_cursor: "c" } }), "c");
  assert.equal(H.nextCursorOf({ rows: [] }), null);
  globalThis.__s4Host = prev;
});
