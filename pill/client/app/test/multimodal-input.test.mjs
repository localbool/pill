// What a turn takes beside text (thread/turnInput.ts), a model's input tags and overrides (settings/authModel.ts,
// settings/harnessAuth.ts), and media files named and drawn as what they are (attach/). Without a page. The word of a
// draft's chips on which files go by their path is
// the hub's own rule read from the same rows: the tables it copies are held here to the hub's source
// (crates/hub/src/attachments.rs), so a harness that starts sending audio, or a new limit, fails this test first.
// Whether the composer knows its accounts is held on the real engine over a played hub (`client/sync` built).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { load } from "./ts.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = readFileSync(resolve(here, "../../../crates/hub/src/attachments.rs"), "utf8");
const T = await load("thread/turnInput");
const A = await load("settings/authModel");
const H = await load("settings/harnessAuth");
const F = await load("attach/fileIcon");
const P = await load("attach/pastedFiles");
const MIB = 1 << 20;

/** A Rust function's body, from its line to the closing brace at the margin. */
const body = (name) => {
  const at = HUB.indexOf(`pub fn ${name}(`);
  assert.ok(at >= 0, `the hub has ${name}`);
  return HUB.slice(at, HUB.indexOf("\n}", at));
};

test("each harness sends what the hub's harness_input says, and no other", () => {
  const arms = {};
  for (const m of body("harness_input").matchAll(/^ {8}"([a-z-]+)" => (ModelInput \{[\s\S]*?^ {8}\}|image_in\([^\n]*\)),$/gm)) {
    const has = (field) => new RegExp(`\\b${field}: Some`).test(m[2]);
    arms[m[1]] = [/image_in\(/.test(m[2]) && "image", has("pdf") && "pdf", has("audio") && "audio", has("video") && "video"].filter(Boolean);
  }
  assert.ok(Object.keys(arms).length >= 7, `the arms were read: ${Object.keys(arms)}`);
  assert.deepEqual(T.HARNESS_INPUT, arms);
  assert.match(body("harness_input"), /_ => ModelInput::default\(\)/, "any other harness: text alone");
});

test("the PDF sizes are the hub's", () => {
  const mib = (name) => Number(new RegExp(`pub const ${name}: u64 = (\\d+) << 20;`).exec(HUB)?.[1]) * MIB;
  assert.equal(T.CLAUDE_CODE_MOST, mib("CLAUDE_REQUEST_RAW_MOST"));
  assert.equal(T.CLAUDE_CODE_MOST, mib("CLAUDE_PDF_RAW_MOST"));
  const pdf = body("pdf_input");
  const most = (arm) => {
    const said = new RegExp(`${arm} => DocIn \\{ max_bytes: ([^,]+),`).exec(pdf)?.[1];
    return said === "CLAUDE_PDF_RAW_MOST" ? mib(said) : Number(/^(\d+) << 20$/.exec(said)?.[1]) * MIB;
  };
  assert.deepEqual(T.PDF_MOST, { claude: most('Some\\("claude"\\)'), gemini: most('Some\\("gemini"\\)'), codex: most('Some\\("codex"\\)') });
  assert.equal(T.PDF_MOST_ELSE, most("_"));
});

const caps = (said) => ({ supports_tools: true, supports_reasoning: true, supports_vision: false, is_small_fast: false, ...said });
const entry = (id, said, more = {}) => ({ id, source: "discovered", enabled: true, caps: caps(said), ...Object.fromEntries(["vision", "pdf", "audio", "video"].filter((k) => `supports_${k}` in said).map((k) => [`${k}_known`, true])), ...more });
const account = (name, provider, models, more = {}) => ({ name, provider, kind: "sign_in", state: "ok", models: Object.fromEntries(Object.keys(models).map((m) => [m, ""])), catalog: { models }, ...more });
const ALL = { supports_vision: true, supports_pdf: true, supports_audio: true, supports_video: true };
const at = (model, harness, accounts, more = {}) => ({ model: { name: model, accounts: [] }, harness, accounts, auth: { mode: "account", account: accounts[0] ?? null, explicit: false }, pillRouter: null, routing: null, ...more });
const tags = (x) => {
  const t = T.turnInput(x);
  return T.MEDIA.filter((k) => t[k] === true);
};

test("a turn takes what its model is said to take, cut to what its harness sends", () => {
  const claude = account("Claude Max", "claude", { "claude-opus-5-6": entry("claude-opus-5-6", ALL) });
  assert.deepEqual(tags(at("claude-opus-5-6", "claude-code", [claude])), ["image", "pdf"], "no audio or video on Claude Code, whatever the catalog says");
  assert.deepEqual(tags(at("claude-opus-5-6", "opencode", [claude])), ["image"], "the same model on OpenCode: pictures alone");
  assert.deepEqual(tags(at("claude-opus-5-6", "some-agent", [claude])), [], "a harness nobody probed: text alone");
  // Unsaid is no, never a guess from the id; pictures no one spoke for are not known.
  const unsaid = T.turnInput(at("claude-opus-5-6", "claude-code", [account("C", "claude", { "claude-opus-5-6": entry("claude-opus-5-6", {}) })]));
  assert.equal(unsaid.pdf, false);
  assert.equal(unsaid.image, null);
  // An entry's flag with no one's word behind it is not trusted.
  const stale = account("C", "claude", { "claude-opus-5-6": { ...entry("claude-opus-5-6", {}), caps: caps({ supports_pdf: true }) } });
  assert.equal(T.turnInput(at("claude-opus-5-6", "claude-code", [stale])).pdf, false);
  assert.equal(T.turnInput(at("x", null, [claude])), null);
  assert.equal(T.turnInput({ ...at("x", "codex", [claude]), model: undefined }), null);
});

test("whose word counts: the bound account's alone, a member's over a provider's, never one that is off or another maker's", () => {
  const yes = account("A", "claude", { m: entry("m", { supports_pdf: true }) });
  const no = account("B", "claude", { m: entry("m", { supports_pdf: false }, { caps_set: true }) });
  const pdf = (accounts, more) => T.turnInput(at("m", "claude-code", accounts, more)).pdf;
  assert.equal(pdf([yes, no]), false, "the member's word first");
  assert.equal(pdf([yes, no], { bound: "A" }), true, "bound to A: A alone");
  assert.equal(pdf([{ ...yes, state: "off" }]), false);
  assert.equal(pdf([account("G", "gemini", { m: entry("m", { supports_pdf: true }) })]), false, "Gemini's account serves no Claude Code turn");
  assert.equal(pdf([{ ...yes, provider: "custom", api: { harnesses: ["codex"] } }]), false, "a provider scoped to Codex");
  assert.equal(pdf([{ ...yes, provider: "custom", api: { harnesses: ["claude-code"] } }]), true);
  assert.equal(T.turnInput({ ...at("m", "claude-code", [yes]), model: { name: "m", input: { image: { max_bytes: 1 } } } }).pdf, false, "the model row's own word over every account's");
  const own = { pdf: { max_bytes: 20 * MIB }, max_inline_total: 8 * MIB };
  assert.equal(T.turnInput({ ...at("m", "claude-code", [yes]), model: { name: "m", input: own } }).pdfMost, 8 * MIB, "one PDF past what all may hold together is past it alone");
});

test("on pill-router its word alone counts, and one from before it said so speaks of nothing", () => {
  const acct = account("Claude Max", "claude", { "claude-opus-5-6": entry("claude-opus-5-6", ALL) });
  const pr = (input) => ({ enabled: true, models: { "claude-opus-5-6": { id: "claude-opus-5-6", wires: ["anthropic"], enabled: true, ...(input ? { input } : {}) } } });
  const on = (input) => at("claude-opus-5-6", "claude-code", [acct], { auth: { mode: "pill_router", explicit: true }, pillRouter: pr(input) });
  assert.deepEqual(tags(on({ modalities: ["text", "image"] })), ["image"]);
  const small = T.turnInput(on({ modalities: ["text", "image", "pdf"], limits: { inline_max_bytes: 5 * MIB } }));
  assert.equal(small.pdfMost, 5 * MIB, "its inline limit cuts the PDF's");
  const old = T.turnInput(on(null));
  assert.deepEqual([old.image, old.pdf], [null, false]);
});

test("the accounts stay known while they are read again, never once any or the workspace row went missing, until all are in", () => {
  /** How many are known after each of `steps` (loaded, rows held, the workspace row held) in turn, as the composer's memo carries it. */
  const known = (...steps) => {
    let was = null;
    return steps.map(([loaded, held, workspace]) => (was = T.accountsKnownOf(was, loaded, held, workspace)));
  };
  assert.deepEqual(known([false, 0, false], [false, 2, true], [true, 3, true]), [null, null, 3], "first read: only once all are in");
  assert.deepEqual(known([true, 3, true], [false, 3, true], [true, 3, true]), [3, 3, 3], "a reconnect holding what it had: no blink");
  assert.deepEqual(known([true, 3, true], [false, 0, true]), [3, null], "emptied by a resync cut short");
  assert.deepEqual(known([true, 3, true], [false, 1, true]), [3, null], "cut to some, never seen at none");
  assert.deepEqual(known([true, 3, true], [false, 1, true], [false, 3, true], [true, 3, true]), [3, null, null, 3], "as many again is not all again, until read whole");
  assert.deepEqual(known([true, 3, true], [false, 3, false], [false, 3, true], [true, 3, true]), [3, null, null, 3], "the workspace row gone: its pill-router and routing are not known to be none");
  assert.deepEqual(known([true, 3, false]), [null], "nor on accounts read whole before it is in");
  assert.deepEqual(known([true, 0, true], [false, 0, true], [true, 0, true]), [0, 0, 0], "a workspace with no accounts, on pill-router alone: no blink either");
  assert.deepEqual(known([true, 0, true], [false, 0, false]), [0, null]);
  assert.deepEqual(known([true, 3, true], [true, 2, true], [false, 2, true]), [3, 2, 2], "one removed while read whole: the count follows");
  assert.deepEqual(known([true, 2, true], [false, 3, true]), [2, 2], "one more come in while read again");
});

const file = (name, mime = "", size = 1000) => ({ id: name, name, mime, size });
const OPUS = { image: true, audio: false, video: false, pdf: true, pdfMost: 22 * MIB };

const goes = (files, input) => Object.fromEntries(T.byPath(files, input));

/**
 * The composer's word on its accounts as it is wired: the app's own `sync.ts` on Solid's browser build (Node resolves
 * the server's, which runs no effects), over the real engine and `Pill`, on a socket the test plays the hub on. What
 * `accountsKnown` passes is read from Composer.tsx itself. Three accounts, the second alone said to take PDFs, and a
 * PDF in the draft: `labels` is each word its chip was given, `known` each value the memo held, in turn.
 */
const composerOn = async (t, held) => {
  const passes = /const accountsKnown = createMemo\(\(was\?: number \| null\) => (accountsKnownOf\(.+\))\);\n/.exec(readFileSync(resolve(here, "../src/thread/Composer.tsx"), "utf8"))?.[1];
  assert.ok(passes, "Composer.tsx says accountsKnown in one line");
  const wired = new Function("accountsKnownOf", "accountsRead", "tagAccounts", "lineReady", "m", "was", `return ${passes};`);
  const solidUrl = pathToFileURL(resolve(dirname(createRequire(import.meta.url).resolve("solid-js/package.json")), "dist/solid.js")).href;
  const { createEffect, createMemo, createRoot, flush } = await import(solidUrl);
  const names = /import\s*\{([^}]*)\}\s*from\s*"solid-js";/.exec(readFileSync(resolve(here, "../src/sync.ts"), "utf8"))[1];
  // The sync package as built (`npm run build` in client/sync): the app's own name for it is its bundler's alias.
  const built = (path) => new URL(`../../sync/dist/src/${path}`, import.meta.url).href;
  const sync = await load("sync", {
    "@pill/sync": `import { Pill, ROOT_DEPTH, directRoute, isE2eKey, isHubKey, kindOfFeed, rankOf, reachingOf, relayRoute, wayOf } from "${built("index.js")}";`,
    "solid-js": `import {${names}} from "${solidUrl}";`,
  });
  const { Engine } = await import(built("engine.js"));

  // The hub's end: every line dialled opens by itself, and hears and drops only as told.
  const lines = [];
  class Line {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    bufferedAmount = 0;
    hello = false;
    constructor() {
      lines.push(this);
      setImmediate(() => ((this.readyState = 1), this.onopen?.({ type: "open" })));
    }
    send(data) {
      if (data[1] === 0 && JSON.parse(new TextDecoder().decode(data.subarray(2))).t === "hello") this.hello = true;
    }
    hear(...frames) {
      for (const frame of frames) {
        const body = new TextEncoder().encode(JSON.stringify(frame));
        const out = new Uint8Array(body.length + 2);
        out[0] = 1;
        out.set(body, 2);
        this.onmessage?.({ data: out.buffer });
      }
    }
    close() {
      this.drop();
    }
    drop() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.onclose?.({ type: "close", code: 1006, reason: "" });
    }
  }
  let engine;
  const had = globalThis.Worker;
  const { port1, port2 } = new MessageChannel();
  globalThis.Worker = function () {
    port1.onmessage = ({ data }) => {
      if (data.op !== "init") return engine.handle(data);
      engine = new Engine({ url: data.url, token: data.token, workingSet: data.workingSet, socket: Line, post: (m) => port1.postMessage(m), locks: null, healthz: null, waitFirst: 5, waitMost: 20 });
      void engine.start();
    };
    return port2;
  };
  let dispose = () => {};
  t.after(() => {
    dispose();
    engine?.stop();
    port1.close();
    if (had === undefined) delete globalThis.Worker;
    else globalThis.Worker = had;
  });
  await sync.start("wss://hub.example.com/", "token", null);

  const known = [];
  const labels = [];
  let rows;
  createRoot((d) => {
    dispose = d;
    const accountsRead = sync.useRowsLoaded("account", () => ({ kind: "account" }));
    const workspace = sync.useRows("workspace", () => ({ kind: "workspace" }));
    const m = { workspace: () => workspace()[0] };
    rows = accountsRead.rows;
    const accountsKnown = createMemo((was) => wired(T.accountsKnownOf, accountsRead, rows, sync.lineReady, m, was));
    const label = createMemo(() => (accountsKnown() === null ? "" : (T.byPath([file("a.pdf")], T.turnInput(at("m", "claude-code", rows()))).get("a.pdf") ?? "")));
    createEffect(accountsKnown, (n) => void known.push(n));
    createEffect(label, (l) => void labels.push(l));
  });
  const until = async (ok, what) => {
    for (let i = 0; i < 1000; i++) {
      flush();
      if (ok()) return;
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.fail(`never: ${what} (known ${JSON.stringify(known)}, held ${rows().length}, ${JSON.stringify(sync.the().status.sync)})`);
  };
  /** Everything said so far has been drawn: a few turns of the channel with nothing more to come. */
  const drawn = async () => {
    for (let i = 0; i < 10; i++) (await new Promise((r) => setTimeout(r, 5)), flush());
  };

  const put = (kind, row) => ({ change: "put", row: { kind, row: { rev: 1, ...row } } });
  const all = ["A", "B", "C"].slice(0, held).map((name) => account(name, "claude", name === "B" ? { m: entry("m", { supports_pdf: true }) } : { [`${name}-own`]: entry(`${name}-own`, {}) }));
  let rev = 50;
  /** The core rows sent whole, with the first `n` accounts. */
  const core = (n) => ({ t: "rows", reset: ["core"], changes: [put("workspace", { name: "W" }), ...all.slice(0, n).map((a) => put("account", a))] });
  const ended = () => ["core", "first", "threads", undefined].map((part) => ({ t: "caught_up", rev, ...(part ? { part } : {}) }));
  const hub = {
    line: () => lines.at(-1),
    /** The newest line, dialled and said hello on, welcomed. */
    welcome: async (n) => {
      await until(() => lines.length === n && lines[n - 1].hello, `line ${n}'s hello`);
      hub.line().hear({ t: "welcome", member: "mem_01JD0000000000000000000003", rev, batch_ms: 100, screenful: 400, warm_most: 64, version: 1, features: ["catch_up_parts", "working_set"] });
    },
    /** A catch-up sent whole; or, on a copy that is current, one with nothing new. */
    whole: (n = held) => hub.line().hear(core(n), { t: "rows", reset: ["threads", "open"], changes: [] }, ...ended()),
    current: () => hub.line().hear(...ended()),
    cut: (n) => (hub.line().hear(core(n)), hub.line().drop()),
    behind: () => hub.line().hear({ t: "behind", from: rev }),
    /** Part of a catch-up of changes alone (no `reset`): the account `name` gone, what follows it still to come. */
    gone: (name) => hub.line().hear({ t: "rows", changes: [{ change: "gone", row: { kind: "account", id: name }, rev: rev + 1 }] }),
    /** The rest of it: `row` in its place, and its end. */
    replaced: (row) => (rev++, hub.line().hear({ t: "rows", changes: [put("account", { ...row, rev })] }, ...ended())),
    remove: (name) => hub.line().hear({ t: "rows", from: rev, to: ++rev, changes: [{ change: "gone", row: { kind: "account", id: name }, rev }] }),
  };
  await hub.welcome(1);
  hub.whole();
  await until(() => known.at(-1) === held, "the accounts known");
  return { sync, hub, known, labels, until, drawn, rows: () => rows() };
};
/** The app is just back from the background, its quiet (`RESUME_QUIET_MS`) held open however slow the machine. */
const resumed = (sync) => {
  sync.the().resumed();
  sync.the().quietUntil = Date.now() + 60_000;
};

for (const [what, left] of [["some", 1], ["none", 0]])
  test(`a resync cut short with ${what} of the accounts, just after a resume: the page is told, and nothing said by path`, async (t) => {
    const { sync, hub, known, labels, until, drawn, rows } = await composerOn(t, 3);
    resumed(sync);
    hub.line().drop();
    await hub.welcome(2);
    hub.cut(left);
    await until(() => rows().length === left, "what the cut resync brought");
    await drawn();
    assert.equal(sync.status().caughtUp, false, "a copy sent again from nothing is said at once, resumed or not");
    assert.deepEqual(known.slice(known.indexOf(3)), [3, null]);
    assert.deepEqual(labels, [""], "never by path: the account that takes PDFs is only missing");
    await hub.welcome(3);
    hub.whole();
    await until(() => known.at(-1) === 3, "known again once all are in");
    assert.deepEqual(labels, [""]);
  });

test("a `behind` resync cut short: not caught up, and not known, until all are in", async (t) => {
  const { sync, hub, known, labels, until, drawn, rows } = await composerOn(t, 3);
  hub.behind();
  hub.cut(1);
  await until(() => rows().length === 1, "what the cut resync brought");
  await drawn();
  assert.equal(sync.status().caughtUp, false, "its accounts were let go to be sent again");
  assert.deepEqual(known.slice(known.indexOf(3)), [3, null]);
  assert.deepEqual(labels, [""]);
  await hub.welcome(2);
  hub.whole();
  await until(() => known.at(-1) === 3, "known again once all are in");
  assert.deepEqual(labels, [""]);
});

// Nothing is sent whole here, so the page goes on being told `caughtUp`, and the list loaded, over the part that came:
// the engine's own word (`lineReady`) alone says the rest is still to come.
for (const [what, resync] of [
  ["on a line fallen behind", async (_sync, hub) => hub.behind()],
  ["just after a resume", async (sync, hub) => (resumed(sync), hub.line().drop(), await hub.welcome(2))],
])
  test(`a resync of changes alone, ${what}, cut short with an account gone and the one in its place not in: nothing said by path`, async (t) => {
    const { sync, hub, known, labels, until, drawn, rows } = await composerOn(t, 3);
    await resync(sync, hub);
    hub.gone("B");
    hub.line().drop();
    await until(() => rows().length === 2, "what the cut resync brought");
    await drawn();
    assert.equal(sync.status().caughtUp, true, "the page is told nothing");
    assert.deepEqual(known.slice(known.indexOf(3)), [3, null]);
    assert.deepEqual(labels, [""], "never by path: the account that takes PDFs is only on its way");
    await hub.welcome(what === "just after a resume" ? 3 : 2);
    hub.replaced(account("D", "claude", { m: entry("m", { supports_pdf: true }) }));
    await until(() => known.at(-1) === 3, "known again once all are in");
    assert.deepEqual(labels, [""]);
  });

for (const held of [3, 0])
  test(`an ordinary reconnect, a resume's and a whole \`behind\` resync never blink with ${held} accounts`, async (t) => {
    const { sync, hub, known, until, drawn } = await composerOn(t, held);
    const ready = () => until(() => sync.lineReady() && sync.status().caughtUp, "the line ready again");
    hub.line().drop();
    await until(() => !sync.lineReady(), "the line gone");
    await hub.welcome(2);
    await drawn();
    hub.current();
    await ready();
    resumed(sync);
    hub.line().drop();
    await until(() => !sync.lineReady(), "the line gone");
    await hub.welcome(3);
    await drawn();
    hub.current();
    await ready();
    hub.behind();
    await until(() => !sync.lineReady(), "catching up");
    hub.whole();
    await ready();
    await drawn();
    assert.deepEqual(known.slice(known.indexOf(held)), [held]);
  });

test("an account removed on a live line is counted out: a reconnect after it changes nothing", async (t) => {
  const { sync, hub, known, until, drawn } = await composerOn(t, 3);
  hub.remove("C");
  await until(() => known.at(-1) === 2, "two known");
  hub.line().drop();
  await until(() => !sync.lineReady(), "the line gone");
  await hub.welcome(2);
  hub.current();
  await until(() => sync.lineReady(), "the line ready again");
  await drawn();
  assert.deepEqual(known.slice(known.indexOf(3)), [3, 2]);
});

test("only files sure to go by path are named, each with the limit it is past", () => {
  assert.deepEqual(goes([file("a.png"), file("b.pdf"), file("notes.txt"), file("x.zip")], OPUS), {}, "shown, or no media at all");
  assert.deepEqual(goes([file("a.mov"), file("b.mp3")], OPUS), { "a.mov": "sent by path", "b.mp3": "sent by path" });
  assert.deepEqual(goes([file("big.pdf", "", 22 * MIB + 1)], OPUS), { "big.pdf": "over 22 MB, sent by path" });
  assert.deepEqual(goes([file("big.pdf", "", 22 * MIB)], OPUS), {}, "at the limit it goes");
  assert.deepEqual(goes([file("a.pdf", "", 12 * MIB), file("b.pdf", "", 12 * MIB)], OPUS), {}, "past the limit only together: the first may go by path for its pages, and the second natively");
  assert.deepEqual(goes([file("a.pdf", "", 12 * MIB), file("big.pdf", "", 23 * MIB), file("c.pdf", "", 12 * MIB)], OPUS), { "big.pdf": "over 22 MB, sent by path" }, "each judged alone");
  assert.deepEqual(goes([{ ...file("a.pdf"), size: null }], OPUS), {}, "a size not known is not judged");
  assert.deepEqual(goes([file("a.png")], { ...OPUS, image: null }), {}, "not known is never said");
  assert.deepEqual(goes([file("a.png")], { ...OPUS, image: false }), { "a.png": "sent by path" });
  assert.deepEqual(goes([file("a.mov")], null), {});
});

test("the files a field's chips carry: each once, still uploading too, never a reference", () => {
  const v = ["see ", { type: "att", value: "up_1", label: "a.mov", status: "pending", data: { mime: "video/quicktime", size: 9 } }, { type: "ref", value: "thr_1", label: "x" }, { type: "att", value: "att_2", label: "b.pdf", data: {} }, { type: "att", value: "att_2", label: "b.pdf", data: {} }];
  assert.deepEqual(T.carriedFiles(v), [{ id: "up_1", name: "a.mov", mime: "video/quicktime", size: 9 }, { id: "att_2", name: "b.pdf", mime: "", size: null }]);
});

test("a model's tags: PDF, Audio and Video right after Vision, only where said", () => {
  const every = { caps: caps({ ...ALL, context_window: 200000, is_small_fast: true }) };
  assert.deepEqual(A.capsTags(every, true), ["Tools", "Reasoning", "Vision", "PDF", "Audio", "Video", "200K context", "Small"]);
  // Where the hub does not offer them (`multimodal_input_controls`), or no one said: as before them.
  for (const media of [false, undefined]) assert.deepEqual(A.capsTags(every, media), ["Tools", "Reasoning", "Vision", "200K context", "Small"]);
  assert.deepEqual(A.inputCaps(true).map((c) => c.name), ["Vision", "PDF", "Audio", "Video"]);
  assert.deepEqual(A.inputCaps(false).map((c) => c.name), ["Vision"]);
  assert.deepEqual(A.capsTags({ id: "gemini-4-neon", caps: caps({}) }, true), ["Tools", "Reasoning"], "never guessed from a name");
  assert.deepEqual(A.capsTags({}, true), []);
  // Turning "Small and fast" off changes the capability and leaves the tier: the tag follows the capability.
  assert.deepEqual(A.capsTags({ tier: "small", caps: caps({ is_small_fast: false }) }), ["Tools", "Reasoning"]);
  assert.deepEqual(A.capsTags({ tier: "standard", caps: caps({ is_small_fast: true }) }), ["Tools", "Reasoning", "Small"]);
  assert.deepEqual(A.capsTags({ tier: "small" }), ["Small"], "no capabilities said: its tier");
  assert.deepEqual(A.capsTags({ tier: "small", caps: { supports_tools: true } }), ["Tools", "Small"], "nor this one of them");
});

test("pill-router's tags read input.modalities alone, never what a tier advertises", () => {
  assert.deepEqual(H.inputModalityTags({ input: { modalities: ["text", "video", "pdf", "smell", "image", "audio"] } }), ["Vision", "PDF", "Audio", "Video"]);
  assert.deepEqual(H.inputModalityTags({ input: { modalities: ["text"], tiers: [{ provider: "antigravity", modalities: ["image"], advertised: ["image", "audio"] }] } }), []);
  for (const m of [{}, { input: null }, { input: {} }, { input: { modalities: "image" } }]) assert.deepEqual(H.inputModalityTags(m), [], JSON.stringify(m));
});

test("an edit sends only what differs from what the model has, its context window too", () => {
  const now = caps({ supports_vision: true, context_window: 262144 });
  assert.equal(A.contextTyped(262144), "262144", "never rounded in its field");
  assert.equal(A.contextTyped(200000), "200K");
  assert.equal(A.contextTyped(null), "");
  const edit = (more, context = "262144") => A.capsEdit(now, { ...now, ...more }, context);
  assert.deepEqual(edit({}), {});
  assert.deepEqual(edit({ supports_pdf: true, supports_vision: false }), { supports_vision: false, supports_pdf: true });
  assert.deepEqual(edit({ supports_audio: false }), {}, "unsaid and off are the same: nothing becomes the member's word");
  assert.deepEqual(edit({}, "1M"), { context_window: 1000000 });
  assert.deepEqual(edit({}, "262,144"), {}, "the same window typed another way");
  assert.deepEqual(edit({}, ""), { context_window: 0 }, "emptied: forgotten");
  assert.equal(edit({}, "lots"), null);
  assert.deepEqual(A.capsEdit(undefined, { supports_audio: true }, ""), { supports_audio: true });
});

test("PDFs, audio and video are offered only where the hub's record says it keeps them", () => {
  const record = (name, ...keys) => [{ id: "x" }, { commands: [{ name, args: { properties: { caps: { anyOf: [{ properties: Object.fromEntries(keys.map((k) => [k, {}])) }, { type: "null" }] } } } }] }];
  const media = ["supports_pdf", "supports_audio", "supports_video"];
  assert.equal(A.mediaCapsTaken(record("account.set_model", "supports_vision", ...media)), true);
  assert.equal(A.mediaCapsTaken(record("account.set_model", "supports_vision")), false, "a hub from before them");
  assert.equal(A.mediaCapsTaken(record("account.update", ...media)), false);
  assert.equal(A.mediaCapsTaken(null), false);
});

test("media with no name of its own is named as what it is, and drawn so", () => {
  for (const [mime, name, kind] of [
    ["audio/mp4", "pasted-audio.m4a", "audio"],
    ["audio/x-m4a", "pasted-audio.m4a", "audio"],
    ["audio/x-wav", "pasted-audio.wav", "audio"],
    ["audio/aiff", "pasted-audio.aiff", "audio"],
    ["audio/webm;codecs=opus", "pasted-audio.weba", "audio"],
    ["audio/wav", "pasted-audio.wav", "audio"],
    ["audio/ogg", "pasted-audio.ogg", "audio"],
    ["audio/opus", "pasted-audio.opus", "audio"],
    ["audio/flac", "pasted-audio.flac", "audio"],
    ["audio/aac", "pasted-audio.aac", "audio"],
    ["video/x-msvideo", "pasted-video.avi", "video"],
    ["video/x-matroska", "pasted-video.mkv", "video"],
    ["video/mpeg", "pasted-video.mpeg", "video"],
    ["video/3gpp", "pasted-video.3gp", "video"],
    ["application/pdf", "pasted-file.pdf", "pdf"],
  ]) {
    assert.equal(P.nameFor(mime), name, mime);
    assert.equal(F.fileKind(name), kind, `${name} by its name alone, as a draft given back reads it`);
  }
  // `.3gp` is a video by its name alone; its type says it is a recording.
  assert.equal(P.nameFor("audio/3gpp"), "pasted-audio.3gp");
  assert.equal(F.fileKind("pasted-audio.3gp", "audio/3gpp"), "audio");
});
