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

/** `pill.data` over a stand-in hub that reads `rows` as `record.rows` does: `id`, `state` and `project` first, two to a page, `fields` alone (`opts.said`: what it says beside the rows). With `opts.brief`, a list's rows are brief and one row by its `id` is whole, unless `view` says. */
async function dataOver(rows, opts = {}) {
  const [H] = await loadMany(["views/viewHost"], HOST_STUBS);
  const asked = [];
  const prev = globalThis.__s4Host;
  globalThis.__s4Host = {
    ...prev,
    read: async (_name, { args }) => {
      asked.push(args);
      if (opts.refuse) throw new Error(opts.refuse);
      const state = args.state ?? (["asks", "notices"].includes(args.collection) && args.id === undefined ? "open" : "all");
      const about = (r) => r.project ?? r.scope?.project;
      const stateOf = (r) => (args.collection === "notices" ? (r.past ? "past" : "open") : (r.state ?? r.status));
      const seen = rows.filter((r) => (args.id === undefined || r.id === args.id) && (state === "all" || stateOf(r) === state) && (!args.project || about(r) === args.project));
      const at = Number(args.cursor ?? 0);
      const cut = opts.brief && !args.fields && (args.view ?? (args.id === undefined ? "brief" : "full")) === "brief" ? opts.brief : (r) => r;
      const page = seen.slice(at, at + Math.min(2, args.limit)).map(cut).map((r) => (args.fields ? Object.fromEntries(Object.entries(r).filter(([k]) => args.fields.includes(k))) : r));
      return { tool: "record.rows", read: true, answer: { rows: page, ...(typeof opts.said === "function" ? opts.said(at) : opts.said), ...(at + 2 < seen.length ? { next_cursor: String(at + 2) } : {}) } };
    },
  };
  const host = H.makeHost({ view: () => ({ id: "spg_SELF00000000000000000000", version: 3 }), route: { get: () => ({}), set() {}, subscribe: () => () => {} }, menu: async () => null, confirm: async () => false, select: async () => null, open() {} });
  return { list: host.data.list, asked, restore: () => (globalThis.__s4Host = prev) };
}

const COBALT = "prj_01JD0000000000000000000001";
const HARBOR = "prj_01JD0000000000000000000002";

test("pill.data asks the hub for a filter's state and project, on every page, so a match past the pages read is found", async () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: `itm_${i}`, state: i === 27 || i === 28 || i === 29 ? "later" : "open", project: i === 29 ? HARBOR : COBALT }));
  const d = await dataOver(rows);
  try {
    assert.deepEqual((await d.list("items", { filter: { state: "later" } })).map((r) => r.id), ["itm_27", "itm_28", "itm_29"]);
    assert.deepEqual(d.asked.map((a) => [a.state, a.cursor ?? null]), [["later", null], ["later", "2"]], "the same question on each page");
    assert.deepEqual((await d.list("items", { filter: { project: HARBOR } })).map((r) => r.id), ["itm_29"]);
    assert.equal(d.asked.at(-1).project, HARBOR);
    // One state in a list is that state; no project's id is matched here, never sent for the hub to refuse.
    assert.equal((await d.list("items", { filter: { state: ["later"], project: "Harbor" } })).length, 0);
    assert.deepEqual([d.asked.at(-1).state, "project" in d.asked.at(-1)], ["later", false]);
  } finally {
    d.restore();
  }
});

test("pill.data: a filter's id is the hub's own, so one row is found by one read wherever it lies, past the pages read", async () => {
  // Two to a page: the last is on page 40.
  const rows = Array.from({ length: 80 }, (_, i) => ({ id: `thr_${i}`, title: `t${i}`, state: i % 2 ? "running" : "done", project: COBALT }));
  const d = await dataOver(rows);
  try {
    assert.deepEqual(await d.list("threads", { filter: { id: "thr_79" }, fields: ["id", "title"], limit: 1 }), [{ id: "thr_79", title: "t79" }]);
    assert.equal(d.asked.length, 1, "one read");
    assert.deepEqual([d.asked[0].id, d.asked[0].fields], ["thr_79", ["id", "title"]]);
    // Beside the hub's others and one only the app knows; a key the View did not name is not asked for on its account.
    assert.deepEqual(await d.list("threads", { filter: { id: "thr_79", state: "running", project: COBALT, title: "t79" }, fields: ["state"] }), [{ state: "running" }]);
    assert.deepEqual([d.asked.at(-1).id, d.asked.at(-1).state, d.asked.at(-1).project, d.asked.at(-1).fields], ["thr_79", "running", COBALT, ["state", "title"]]);
    assert.deepEqual(await d.list("threads", { filter: { id: "thr_79", title: "t1" } }), []);
    assert.deepEqual(await d.list("threads", { filter: { id: "thr_none" } }), [], "none by that id: no rows, never a refusal");
    // Anything but one id is matched here, over the pages read, as before.
    assert.deepEqual((await d.list("threads", { filter: { id: ["thr_1", "thr_3"] } })).map((r) => r.id), ["thr_1", "thr_3"]);
    assert.ok(!("id" in d.asked.at(-1)), "a list is never sent as an id");
    assert.deepEqual(await d.list("threads", { filter: { id: "" } }), []);
    assert.ok(!("id" in d.asked.at(-1)));
  } finally {
    d.restore();
  }
});

test("pill.data: a filter's id with no `fields` gives the brief row a list gives; with `fields`, a whole row's keys", async () => {
  // As the hub has them (`reads.rs`): `enabled` and `last_run_at` are a brief routine's alone, `trigger` a whole one's.
  const rows = [1, 2, 3].map((n) => ({ id: `rtn_${n}`, title: `Sweep ${n}`, project: COBALT, trigger: { every: n } }));
  const brief = ({ trigger: _, ...r }) => ({ ...r, enabled: r.id !== "rtn_3", last_run_at: 7 });
  const d = await dataOver(rows, { brief });
  try {
    const listed = (await d.list("routines", {})).find((r) => r.id === "rtn_2");
    assert.deepEqual(await d.list("routines", { filter: { id: "rtn_2" } }), [listed], "the row the list holds");
    assert.deepEqual([d.asked.at(-1).id, d.asked.at(-1).view, "fields" in d.asked.at(-1)], ["rtn_2", "brief", false]);
    // The rest of the filter reads the brief row's own keys.
    assert.deepEqual((await d.list("routines", { filter: { id: "rtn_2", enabled: true } })).map((r) => r.id), ["rtn_2"]);
    assert.deepEqual(await d.list("routines", { filter: { id: "rtn_3", enabled: true } }), []);
    assert.equal((await d.list("routines", { filter: { id: "rtn_2" }, fields: [] }))[0].enabled, true, "an empty list names none");
    assert.equal(d.asked.at(-1).view, "brief");
    // Named fields are a whole row's: no `view`, and only them given.
    assert.deepEqual(await d.list("routines", { filter: { id: "rtn_2" }, fields: ["id", "trigger"] }), [{ id: "rtn_2", trigger: { every: 2 } }]);
    assert.deepEqual([d.asked.at(-1).fields, "view" in d.asked.at(-1)], [["id", "trigger"], false]);
    // A list is asked as it always was.
    await d.list("routines", { filter: { project: COBALT } });
    assert.ok(!("view" in d.asked.at(-1)));
  } finally {
    d.restore();
  }
});

test("pill.data: what the hub answered is not asked again of a row that does not say it", async () => {
  // A brief rule names its project under `scope`; a notice has no `state`; a decision's is its `status`.
  let d = await dataOver([{ id: "rul_1", scope: { project: COBALT } }, { id: "rul_2", scope: { project: HARBOR } }]);
  try {
    assert.deepEqual((await d.list("rules", { filter: { project: COBALT } })).map((r) => r.id), ["rul_1"]);
  } finally {
    d.restore();
  }
  d = await dataOver([{ id: "ntc_1", past: false }, { id: "ntc_2", past: true }]);
  try {
    assert.deepEqual((await d.list("notices", {})).map((r) => r.id), ["ntc_1"], "the open ones unless `state` says");
    assert.deepEqual((await d.list("notices", { filter: { state: "past" } })).map((r) => r.id), ["ntc_2"]);
    assert.deepEqual((await d.list("notices", { filter: { state: "all" } })).map((r) => r.id), ["ntc_1", "ntc_2"]);
    assert.deepEqual(await d.list("notices", { filter: { state: ["open", "past"] }, fields: ["id"] }), [{ id: "ntc_1" }, { id: "ntc_2" }]);
  } finally {
    d.restore();
  }
  d = await dataOver([{ id: "dec_1", status: "active" }, { id: "dec_2", status: "retracted" }]);
  try {
    assert.deepEqual((await d.list("decisions", { filter: { state: ["active", "superseded"] } })).map((r) => r.id), ["dec_1"]);
  } finally {
    d.restore();
  }
});

test("pill.data: each state a filter lists is read on its own, so many newer rows of one never crowd out another's", async () => {
  // An open ask older than more answered ones than one read's pages hold.
  const answered = Array.from({ length: 2 * 5 + 10 }, (_, i) => ({ id: `ask_a${i}`, state: "answered" }));
  const rows = [...answered, { id: "ask_old", state: "open" }, { id: "ask_w", state: "withdrawn" }];
  const d = await dataOver(rows);
  try {
    const [H] = await loadMany(["views/viewHost"], HOST_STUBS);
    const most = 2 * H.DATA_PAGES_MOST;
    assert.ok(answered.length > most, "more answered ones than the pages read");
    const first = answered.slice(0, most).map((r) => r.id);
    // Grouped by state, in the order listed; each with its own pages.
    assert.deepEqual((await d.list("asks", { filter: { state: ["answered", "open"] } })).map((r) => r.id), [...first, "ask_old"]);
    assert.deepEqual(d.asked.map((a) => [a.state, a.cursor ?? null]), [["answered", null], ["answered", "2"], ["answered", "4"], ["answered", "6"], ["answered", "8"], ["open", null]]);
    assert.equal(d.asked.at(-1).limit, H.DATA_ROWS_MOST, "its own row bound too");
    assert.deepEqual((await d.list("asks", { filter: { state: ["open", "answered"] } })).map((r) => r.id), ["ask_old", ...first]);
    // Sorted and cut over all of them together; unsorted, no more is read than `limit` asks for.
    assert.deepEqual((await d.list("asks", { filter: { state: ["answered", "open"] }, sort: "-id", limit: 1 })).map((r) => r.id), ["ask_old"]);
    d.asked.length = 0;
    assert.deepEqual((await d.list("asks", { filter: { state: ["open", "answered"] }, limit: 1 })).map((r) => r.id), ["ask_old"]);
    assert.deepEqual(d.asked.map((a) => a.state), ["open"]);
    // The same state twice is one read; `all` among them is every one; none listed is no row, and no read.
    d.asked.length = 0;
    assert.deepEqual((await d.list("asks", { filter: { state: ["open", " Open "] } })).map((r) => r.id), ["ask_old"]);
    assert.equal(d.asked.length, 1);
    d.asked.length = 0;
    await d.list("asks", { filter: { state: ["open", "all"] } });
    assert.ok(d.asked.every((a) => a.state === "all"));
    d.asked.length = 0;
    assert.deepEqual(await d.list("asks", { filter: { state: [] } }), []);
    assert.equal(d.asked.length, 0);
    await assert.rejects(d.list("asks", { filter: { state: Array.from({ length: H.DATA_STATES_MOST + 1 }, (_, i) => `s${i}`) } }), /at most 16 states/);
  } finally {
    d.restore();
  }
});

test("pill.data: a row whose state changed between two states' reads is given once, its `id` asked for and left off", async () => {
  const row = { id: "ask_1", state: "open", title: "Ship it?" };
  const d = await dataOver([row, { id: "ask_2", state: "answered", title: "Which one?" }]);
  const read = globalThis.__s4Host.read;
  globalThis.__s4Host.read = async (...a) => {
    const got = await read(...a);
    row.state = "answered";
    return got;
  };
  try {
    assert.deepEqual(await d.list("asks", { filter: { state: ["open", "answered"] }, fields: ["title"] }), [{ title: "Ship it?" }, { title: "Which one?" }]);
    assert.deepEqual(d.asked[0].fields, ["title", "id"]);
  } finally {
    d.restore();
  }
});

test("pill.data refuses `fields` no whole row has, by what the hub says of them, and never for a key it added itself", async () => {
  const rows = [{ id: "thr_1", title: "a", rev: 1 }];
  const refusals = [
    // As `check_fields` (projection.rs) says them, a paging note after.
    [["id", "titel"], { unknown_fields: ["titel"], note: "`titel` is no key of a row of `threads`: its keys are `id`, `title` (and, in a brief entry only, `updated_at`). 3 more; pass cursor=\"2\"" }, /`fields`: `titel`: no such key in a whole row of `threads`$/],
    [["id", "updated_at"], { note: "`updated_at` is in a brief entry only: ask `view: \"brief\"`." }, /`fields`: `updated_at`: no such key/],
    [["titel", "title_truncated", "updated_at", "id"], { unknown_fields: ["titel"], note: "`titel` is no key of a row of `threads`: its keys are `id`. `title_truncated`, `updated_at` are in a brief entry only: ask `view: \"brief\"`." }, /`titel`, `title_truncated`, `updated_at`: no such key/],
  ];
  for (const [fields, said, why] of refusals) {
    const d = await dataOver(rows, { said });
    try {
      await assert.rejects(d.list("threads", { fields }), why);
    } finally {
      d.restore();
    }
  }
  // A key its type's schema leaves out is told unknown of a page whose rows hold none, and is a key all the same.
  const later = [...rows, { id: "thr_2", rev: 2 }, { id: "thr_3", last_active_at: 5 }];
  const page = await dataOver(later, { said: (at) => (at === 0 ? { unknown_fields: ["last_active_at"] } : {}) });
  try {
    assert.deepEqual(await page.list("threads", { fields: ["id", "last_active_at"] }), [{ id: "thr_1" }, { id: "thr_2" }, { id: "thr_3", last_active_at: 5 }]);
  } finally {
    page.restore();
  }
  // A name only the sort or the filter used matches or orders nothing, as without `fields`.
  const d = await dataOver(rows, { said: { unknown_fields: ["nope"], note: "`nope` is no key of a row of `threads`: its keys are `id`, `title` (and, in a brief entry only, `updated_at`)." } });
  try {
    assert.deepEqual(await d.list("threads", { sort: "nope", fields: ["id"] }), [{ id: "thr_1" }]);
  } finally {
    d.restore();
  }
});

/**
 * A View following `pill.data` through the real bridge and host, over a stand-in hub (`answer(args)`: what `record.rows`
 * answers, or throws), its polls run by hand (`tick`). `told`: what the View's callback was given.
 */
async function following(answer, args) {
  const [H, B] = await loadMany(["views/viewHost", "sidebar-pages/bridge"], HOST_STUBS);
  const prev = globalThis.__s4Host;
  const real = { set: globalThis.setInterval, clear: globalThis.clearInterval };
  const timers = new Map();
  let reads = 0;
  globalThis.__s4Host = { ...prev, read: async (_name, { args: asked }) => (reads++, { tool: "record.rows", read: true, answer: await answer(asked) }) };
  globalThis.setInterval = (f, ms) => (timers.set(timers.size + 1, { f, ms }), timers.size);
  globalThis.clearInterval = (id) => timers.delete(id);
  const win = {};
  const clock = fakeClock();
  const host = H.makeHost({ view: () => ({ id: "spg_SELF00000000000000000000", version: 3 }), route: { get: () => ({}), set() {}, subscribe: () => () => {} }, menu: async () => null, confirm: async () => false, select: async () => null, open() {} });
  const bridge = new B.Bridge({ token: "ab".repeat(16), source: () => win, host, clock });
  const ch = new FakeChannel();
  const settle = async () => {
    for (let i = 0; i < 6; i++) await flush();
    clock.advance(1000);
  };
  bridge.handle({ source: win, data: { pill: "ab".repeat(16), t: "hello", kit: 1 }, ports: [ch.port2] });
  ch.port2.onmessage({ data: { t: "sub", id: 1, m: "data", a: args } });
  await settle();
  return {
    H,
    bridge,
    timers,
    reads: () => reads,
    told: () => ch.port2.sent.filter((m) => m.t === "event" && m.id === 1).map((m) => m.value),
    tick: async () => {
      for (const t of [...timers.values()]) t.f();
      await settle();
    },
    restore: () => {
      bridge.revoke();
      globalThis.__s4Host = prev;
      globalThis.setInterval = real.set;
      globalThis.clearInterval = real.clear;
    },
  };
}

test("pill.data.subscribe tells the View a refused query once (FeedError), and the feed ends: never asked again every 15 s", async () => {
  const rows = [{ id: "thr_1", title: "a" }];
  const bogus = "`fields`: `bogus` is no key of a row of `threads`: its keys are `id`, `title` (and, in a brief entry only, `updated_at`).";
  const cases = [
    // A brief row's key alone, a misspelt one beside real ones, none a key (the hub's own refusal), too many states.
    [["threads", { fields: ["id", "title", "updated_at"] }], () => ({ rows, note: "`updated_at` is in a brief entry only: ask `view: \"brief\"`." }), "`fields`: `updated_at`: no such key in a whole row of `threads`", 1],
    [["threads", { fields: ["id", "titel"] }], () => ({ rows, unknown_fields: ["titel"], note: "`titel` is no key of a row of `threads`: its keys are `id`, `title`." }), "`fields`: `titel`: no such key in a whole row of `threads`", 1],
    [["threads", { fields: ["bogus"] }], () => { throw new Error(bogus); }, bogus, 1],
    [["asks", { filter: { state: Array.from({ length: 17 }, (_, i) => `s${i}`) } }], () => ({ rows }), "a `filter` lists at most 16 states", 0],
  ];
  for (const [args, answer, message, reads] of cases) {
    const f = await following(answer, args);
    try {
      const said = JSON.stringify(args);
      assert.deepEqual(f.told(), [{ error: { code: "bad_args", message } }], said);
      assert.equal(f.bridge.openFeeds, 0, `${said}: the feed ended`);
      assert.equal(f.timers.size, 0, `${said}: its poll too`);
      await f.tick();
      assert.deepEqual([f.reads(), f.told().length], [reads, 1], `${said}: not asked again`);
    } finally {
      f.restore();
    }
  }
});

test("pill.data.subscribe keeps trying a read that failed for the line's or the hub's sake, and tells the View nothing of it", async () => {
  for (const why of ["offline", "the line dropped", "database is locked"]) {
    let down = true;
    const f = await following(
      () => {
        if (down) throw new Error(why);
        return { rows: [{ id: "thr_1" }] };
      },
      ["threads", { fields: ["id"] }],
    );
    try {
      assert.equal(f.H.FOLLOW_MS, [...f.timers.values()][0].ms);
      await f.tick();
      assert.deepEqual([f.told(), f.reads(), f.bridge.openFeeds], [[], 2, 1], why);
      down = false;
      await f.tick();
      assert.deepEqual(f.told(), [[[{ id: "thr_1" }]]], `${why}: the rows once it is back`);
      down = true;
      await f.tick();
      assert.deepEqual([f.told().length, f.bridge.openFeeds], [1, 1], `${why}: the View keeps what it had`);
    } finally {
      f.restore();
    }
  }
});

test("pill.data.subscribe reads one refresh at a time: a poll that comes while the last still reads is passed over", async () => {
  const waiting = [];
  const f = await following(() => new Promise((ok, no) => waiting.push({ ok, no })), ["threads", {}]);
  try {
    await f.tick();
    await f.tick();
    assert.equal(f.reads(), 1, "still the first");
    waiting[0].ok({ rows: [{ id: "thr_1" }] });
    await f.tick();
    assert.deepEqual(f.told(), [[[{ id: "thr_1" }]]]);
    await f.tick();
    assert.equal(f.reads(), 2, "read again once it is done");
    waiting[1].no(new Error("the line dropped"));
    await f.tick();
    await f.tick();
    assert.equal(f.reads(), 3, "and after one that failed");
  } finally {
    f.restore();
  }
});

test("pill.data: `fields` are asked of the hub with the keys the filter and sort read, and only the named ones given", async () => {
  const rows = [{ id: "itm_1", state: "open", body: "b", round: 2, claim: { thread: "thr_1" } }, { id: "itm_2", state: "open", body: "a", round: 1, claim: { thread: "thr_1" } }, { id: "itm_3", state: "open", body: "c", round: 0 }];
  const d = await dataOver(rows);
  try {
    assert.deepEqual(await d.list("items", { filter: { "claim.thread": "thr_1" }, sort: "-round", fields: ["id", "body"] }), [{ id: "itm_1", body: "b" }, { id: "itm_2", body: "a" }]);
    assert.deepEqual(d.asked[0].fields, ["id", "body", "claim", "round"]);
    await d.list("items", { filter: { state: "open" } });
    assert.ok(!("fields" in d.asked.at(-1)), "none named: the brief rows");
  } finally {
    d.restore();
  }
});

test("pill.data stops at `limit` rows found when unsorted, and reads on to its bound when sorted", async () => {
  const d = await dataOver(Array.from({ length: 30 }, (_, i) => ({ id: `itm_${i}`, n: i % 3 })));
  try {
    assert.deepEqual((await d.list("items", { limit: 3 })).map((r) => r.id), ["itm_0", "itm_1", "itm_2"]);
    assert.equal(d.asked.length, 2);
    d.asked.length = 0;
    assert.deepEqual((await d.list("items", { filter: { n: 2 }, limit: 2 })).map((r) => r.id), ["itm_2", "itm_5"]);
    assert.equal(d.asked.length, 3, "counted after the filter");
    d.asked.length = 0;
    await d.list("items", { sort: "-n", limit: 1 });
    assert.equal(d.asked.length, 5);
  } finally {
    d.restore();
  }
});

test("pill.data: a project the View may not see matches no row; any other refusal is told", async () => {
  let d = await dataOver([], { refuse: "there is no such thing this caller may see" });
  try {
    assert.deepEqual(await d.list("items", { filter: { project: HARBOR } }), []);
    await assert.rejects(d.list("items", {}), /no such thing/, "with no project named, it is no filter's");
  } finally {
    d.restore();
  }
  d = await dataOver([], { refuse: "the hub is away" });
  try {
    await assert.rejects(d.list("items", { filter: { project: HARBOR } }), /away/);
  } finally {
    d.restore();
  }
});

// ------------------------------------------------------------------------------------------------ a menu where it was pressed (Kit 3, W3)

// The browser's Solid, whose signals and effects run: the server's, which node resolves to, has none that do.
const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);
const [O] = await loadMany(["views/HostOverlays"], {
  "solid-js": `import { For, Show, createSignal } from "${SOLID}";`,
  "../kit/Sheet": 'const Sheet = "Sheet", Confirm = "Confirm";',
  "../kit/Button": 'const Btn = "Btn";',
  "../ui": 'const Ic = "Ic";',
  "./contracts": "const effectWord = String, humanLabel = String, mutationFields = () => [], mutationSummary = () => ({});",
});
const FRAME = { left: 280, top: 52, width: 1160, height: 848 };
/** The frame wholly on screen: what is seen of it starts at its own corner. */
const whole = (seen) => ({ seen, corner: { left: seen.left, top: seen.top } });
const later = () => new Promise((r) => setTimeout(r, 5));

/** Overlays over a stand-in for the app's one context menu: what is open, and each it opened. */
function overlaysOver(frame = FRAME) {
  let heard = () => {};
  const app = {
    open: null,
    locked: false,
    /** Set to a list: the frame has no focus yet, and each menu waits in it. */
    waits: null,
    specs: [],
    // As `ContextMenu.tsx`: a row chosen closes it, then runs.
    press(id) {
      const row = app.open.lines.find((l) => l !== "-" && l.id === id);
      app.dismiss();
      queueMicrotask(() => row.run());
    },
    dismiss() {
      app.open = null;
      heard(null);
    },
    put(spec) {
      app.open = spec;
      heard(spec.lines);
    },
  };
  const o = O.makeOverlays({
    frame: () => frame && whole(frame),
    locked: () => app.locked,
    rtl: () => false,
    settled: (then) => (app.waits ? app.waits.push(then) : then()),
    open: (spec) => (app.specs.push(spec), app.put(spec)),
    close: (lines) => app.open?.lines === lines && app.dismiss(),
    watch: (fn) => (heard = fn),
  });
  return { o, app };
}
const LINES = [{ id: "squash", label: "Squash and merge", checked: true, hint: "Default" }, "-", { id: "close", label: "Close", danger: true, disabled: true }];
const ANCHOR = { x: 900, y: 100, w: 90, h: 28 };

test("menuInFrame: under the box it was pressed in, over it with no room, and whole inside the frame wherever the box is said to be", () => {
  const size = { width: 208, height: 200 };
  const at = (anchor, more = {}) => O.menuInFrame({ frame: whole(FRAME), anchor, ...size, ...more });
  assert.deepEqual(at(ANCHOR), { left: 280 + 900, top: 52 + 100 + 28 + 4 }, "its lower left, 4px below");
  assert.deepEqual(at(ANCHOR, { rtl: true }), { left: 280 + 990 - 208, top: 184 }, "right to left: its lower right");
  assert.deepEqual(at({ x: 100, y: 800, w: 90, h: 28 }), { left: 380, top: 52 + 800 - 4 - 200 }, "no room under it: over it");
  const { left, top, width, height } = FRAME;
  // No room for it from the box's leading edge: its trailing edge in line instead, and only held in where neither fits.
  assert.equal(at({ x: 1040, y: 100, w: 90, h: 28 }).left, left + 1130 - 208, "near the right side: its right edges in line");
  assert.equal(at({ x: 1040, y: 100, w: 150, h: 28 }).left, left + width - 8 - 208, "the box itself runs past the side");
  assert.equal(at({ x: 30, y: 100, w: 90, h: 28 }, { rtl: true }).left, left + 30, "right to left, near the left side: its left edges in line");
  // A frame partly off the window: placed from its own corner, held inside what is seen of it.
  const off = { seen: { left: 0, top: 0, width: 900, height: 700 }, corner: { left: -120, top: -60 } };
  assert.deepEqual(at({ x: 300, y: 200, w: 90, h: 28 }, { frame: off }), { left: 180, top: 172 }, "under the box where it is seen");
  assert.deepEqual(at({ x: 20, y: 10, w: 90, h: 28 }, { frame: off }), { left: 8, top: 8 }, "a box off the window: at the edge seen");
  const far = [-1e9, -300, -1, 0, 5, 400, 1159, 1161, 5000, 1e9, Number.MAX_VALUE, -Number.MAX_VALUE];
  for (const rtl of [false, true])
    for (const x of far)
      for (const y of far)
        for (const w of [0, 90, 1e9])
          for (const h of [0, 28, 1e9]) {
            const p = at({ x, y, w, h }, { rtl });
            const inside = p.left >= left + 8 && p.top >= top + 8 && p.left + size.width <= left + width - 8 && p.top + size.height <= top + height - 8;
            assert.ok(inside, `${JSON.stringify({ x, y, w, h, rtl })} puts it at ${JSON.stringify(p)}, outside the frame`);
          }
});

test("overlays: a menu with an anchor opens the app's context menu there, its rows as given, and answers the row chosen", async () => {
  const was = [globalThis.document, globalThis.requestAnimationFrame];
  globalThis.document = { querySelector: () => null };
  globalThis.requestAnimationFrame = () => 0;
  try {
    const { o, app } = overlaysOver();
    const chosen = o.menu(LINES, ANCHOR);
    solid.flush();
    assert.equal(app.specs.length, 1);
    const { label, lines, x, y } = app.specs[0];
    assert.deepEqual([label, x, y], ["Choose", 1180, 184]);
    assert.deepEqual(lines.map((l) => (l === "-" ? l : [l.id, l.label, l.checked, l.hint, l.danger, l.disabled])), [["squash", "Squash and merge", true, "Default", undefined, undefined], "-", ["close", "Close", undefined, undefined, true, true]]);
    assert.equal(o.menuOver(), true, "presses in the frame are held while it is open");
    app.press("squash");
    assert.equal(await chosen, "squash", "the row chosen, though the menu closed first");
    solid.flush();
    assert.equal(o.menuOver(), false);

    // Each way it goes with nothing chosen answers null, once.
    for (const [how, go] of [
      ["Escape, a press elsewhere or the address moving", ({ app }) => app.dismiss()],
      ["another menu in its place", ({ app }) => app.put({ lines: [] })],
      ["the View gone", ({ o }) => o.close()],
      ["a new version of the View", ({ o }) => o.closeAsks()],
      ["the View's own next ask", ({ o }) => void o.confirm({ title: "Sure?" })],
    ]) {
      const w = overlaysOver();
      const answer = w.o.menu(LINES, ANCHOR);
      solid.flush();
      go(w);
      assert.equal(await answer, null, how);
      solid.flush();
      assert.equal(w.o.menuOver(), false, how);
      if (how !== "another menu in its place") assert.equal(w.app.open, null, `${how}: closed`);
      else assert.ok(w.app.open, "another menu is not the View's to close");
    }

    // A second menu answers the first, and is the one that stands.
    const two = overlaysOver();
    const first = two.o.menu(LINES, ANCHOR);
    solid.flush();
    const second = two.o.menu([{ id: "b", label: "B" }], ANCHOR);
    solid.flush();
    assert.equal(await first, null);
    await later();
    assert.equal(two.app.specs.length, 2);
    two.app.press("b");
    assert.equal(await second, "b");
  } finally {
    [globalThis.document, globalThis.requestAnimationFrame] = was;
  }
});

test("overlays: no anchor, a phone, or a frame too small for a menu is the sheet; a write's sheet is never taken down by a new version", async () => {
  for (const [how, frame, anchor] of [["no anchor", FRAME, undefined], ["a phone", null, ANCHOR], ["a narrow frame", { ...FRAME, width: 200 }, ANCHOR], ["a short frame", { ...FRAME, height: 100 }, ANCHOR]]) {
    const { o, app } = overlaysOver(frame);
    const answer = o.menu(LINES, anchor);
    solid.flush();
    assert.equal(app.specs.length, 0, how);
    assert.equal(o.menuOver(), false, how);
    o.closeAsks();
    assert.equal(await answer, null, how);
  }
  const { o, app } = overlaysOver();
  const write = o.mutation({ gate: "host", effect: "write", before: {}, after: {} });
  solid.flush();
  assert.equal(await o.menu(LINES, ANCHOR), null, "none opens over a write's sheet");
  assert.equal(app.specs.length, 0);
  let said = null;
  void write.next().then((v) => (said = v));
  o.closeAsks();
  await later();
  assert.equal(said, null, "the write is the host's own, not the document's");
  o.close();
  await later();
  assert.equal(said, "away");
  write.done();
});

test("overlays: a menu asked for by the press that gives the frame its focus opens once the focus is there, and not if it was dismissed by then", async () => {
  const was = [globalThis.document, globalThis.requestAnimationFrame];
  globalThis.document = { querySelector: () => null };
  globalThis.requestAnimationFrame = () => 0;
  try {
    const { o, app } = overlaysOver();
    app.waits = [];
    const answer = o.menu(LINES, ANCHOR);
    solid.flush();
    assert.deepEqual([app.specs.length, o.menuOver()], [0, true], "waiting, with the frame covered");
    // The menu before it closing says none is open: this one still waits.
    app.dismiss();
    await later();
    app.waits.shift()();
    solid.flush();
    assert.equal(app.specs.length, 1);
    app.press("squash");
    assert.equal(await answer, "squash");
    for (const [how, go] of [
      ["the App lock or a new version", (w) => w.o.closeAsks()],
      ["the View gone", (w) => w.o.close()],
      ["another menu opened", (w) => w.app.put({ lines: [] })],
    ]) {
      const w = overlaysOver();
      w.app.waits = [];
      const gone = w.o.menu(LINES, ANCHOR);
      solid.flush();
      go(w);
      assert.equal(await gone, null, how);
      w.app.waits.shift()();
      solid.flush();
      assert.deepEqual([w.app.specs.length, w.o.menuOver()], [0, false], how);
    }
  } finally {
    [globalThis.document, globalThis.requestAnimationFrame] = was;
  }
});

test("overlays: behind the App lock nothing a View asks for opens, and what was open goes as it comes up", async () => {
  const asks = [
    ["a menu where it was pressed", (o) => o.menu(LINES, ANCHOR), null],
    ["a menu as the sheet", (o) => o.menu(LINES), null],
    ["a confirm", (o) => o.confirm({ title: "Sure?" }), false],
    ["a select", (o) => o.select({ options: [{ id: "a", label: "A" }] }), null],
    ["a select of several", (o) => o.select({ options: [{ id: "a", label: "A" }], multiple: true }), []],
  ];
  const was = [globalThis.document, globalThis.requestAnimationFrame];
  globalThis.document = { querySelector: () => null };
  globalThis.requestAnimationFrame = () => 0;
  try {
    for (const [how, ask, dismissed] of asks) {
      const { o, app } = overlaysOver();
      app.locked = true;
      assert.deepEqual(await ask(o), dismissed, `${how}, asked behind the lock`);
      solid.flush();
      assert.deepEqual([app.specs.length, o.menuOver()], [0, false], how);
      // Open as the lock comes up: the screen says so (`closeAsks`), with the lock already up.
      app.locked = false;
      const open = ask(o);
      solid.flush();
      app.locked = true;
      o.closeAsks();
      assert.deepEqual(await open, dismissed, `${how}, open as the lock comes up`);
      solid.flush();
      assert.deepEqual([app.open, o.menuOver()], [null, false], how);
      // Unlocked, the View is answered as before.
      app.locked = false;
      const again = o.menu(LINES, ANCHOR);
      solid.flush();
      app.press("squash");
      assert.equal(await again, "squash", how);
    }
  } finally {
    [globalThis.document, globalThis.requestAnimationFrame] = was;
  }
  // The screen is what hears the lock.
  const screen = code(source("views/ViewScreen.tsx"));
  assert.match(screen, /locked: \(\) => untrack\(appLocked\)/);
  assert.match(screen, /createEffect\(appLocked, \(on\) => void \(on && overlays\.closeAsks\(\)\)\)/);
});

test("overlays: a menu that is never drawn is the sheet instead, the frame let go and the View still answered", async () => {
  const was = [globalThis.document, globalThis.requestAnimationFrame, Date.now];
  let now = 1000;
  globalThis.document = { querySelector: () => null };
  globalThis.requestAnimationFrame = (fn) => ((now += 500), setTimeout(fn, 0));
  Date.now = () => now;
  try {
    const { o, app } = overlaysOver();
    let said = "nothing yet";
    void o.menu(LINES, ANCHOR).then((v) => (said = v));
    solid.flush();
    assert.equal(o.menuOver(), true);
    for (let i = 0; i < 40 && o.menuOver(); i++) {
      await later();
      solid.flush();
    }
    assert.deepEqual([o.menuOver(), app.open], [false, null], "nothing stands over the frame, and its rows are taken back");
    assert.equal(said, "nothing yet", "the same question, asked as the sheet");
    o.closeAsks();
    await later();
    assert.equal(said, null);
  } finally {
    [globalThis.document, globalThis.requestAnimationFrame, Date.now] = was;
  }
});
