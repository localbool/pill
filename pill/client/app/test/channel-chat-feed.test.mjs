// A channel conversation's thread feed (chat/ChannelChat.tsx `ThreadFeed`), run as the page runs it: under Solid's
// browser builds, both the production one and the development one, with a `report` backed by a real signal setter as
// the sheet's is. Its window, its row, the line's status and each `channelSent` answer are the test's to hand it.
//
// It must never hand Solid anything as an effect's cleanup (a setter's value taken for one halts every effect of the
// page), hand up nothing while it does not know what it holds, keep the assistant writing from a turn's end mark until
// that turn's reply comes (every send of it, when the end mark says its newest send), let a thread that ran settle only
// once its sends are asked for at the row's newest rev, and never write for a thread opened idle. A status that changes
// while the line stays open moves nothing. An ask going out and coming back while the turn runs hands up once per
// answer, the sheet drawn the same; the line opening on a feed already shown leaves it as drawn. The development build
// says nothing of reads it would not track.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { SYNC_FRAMES, load } from "./ts.mjs";

const BUILD = process.env.CHANNEL_FEED_BUILD;

if (!BUILD) {
  // Each build in its own process: both import `@solidjs/signals`, and the `development` condition picks its core.
  for (const build of ["prod", "dev"]) {
    test(`ThreadFeed under Solid's ${build} build`, (t) => {
      const args = [...(build === "dev" ? ["--conditions=development"] : []), "--test", "--test-reporter=spec", fileURLToPath(import.meta.url)];
      // Not as a child of this run: a test process that inherits its context runs nothing and passes.
      const { NODE_TEST_CONTEXT: _, ...env } = process.env;
      const run = spawnSync(process.execPath, args, { env: { ...env, CHANNEL_FEED_BUILD: build }, encoding: "utf8" });
      const out = `${run.stdout}${run.stderr}`;
      for (const line of out.split("\n").filter((l) => /^\s*(✔|✖|ℹ (tests|pass|fail))/.test(l))) t.diagnostic(line.trim());
      assert.equal(run.status, 0, out);
      const passed = Number(/ℹ pass (\d+)/.exec(out)?.[1] ?? 0);
      assert.ok(passed >= 19 && /ℹ fail 0/.test(out), `its scenarios ran and passed:\n${out}`);
      // Only the development build warns, of a value it would never track: one read in an effect's callback, or read
      // directly in the component's body (run untracked under its strict-read label).
      assert.doesNotMatch(out, /STRICT_READ/, "no untracked reads");
    });
  }
} else {
  await scenarios(BUILD);
}

async function scenarios(build) {
  const require = createRequire(import.meta.url);
  const solidUrl = pathToFileURL(join(dirname(require.resolve("solid-js/package.json")), `dist/${build === "dev" ? "solid.dev.js" : "solid.js"}`)).href;
  const solid = await import(solidUrl);
  const { createComponent, createEffect, createMemo, createRoot, createSignal, flush, onCleanup } = solid;

  test(`the ${build} build runs on its own core`, () => {
    const core = import.meta.resolve("@solidjs/signals");
    assert.ok(build === "dev" ? core.endsWith("/dist/dev.js") : core.endsWith("/dist/prod/index.js"), core);
  });

  const { read } = await load("thread/blocks", SYNC_FRAMES);
  const { partsOf, stitch, feedReady, effectiveRunning, autoPaging, MAX_AUTO_PAGES } = await load("chat/parts", { "../ui": 'const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));' });
  const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));

  // What the feed reads from the app's sync: the line's status, its thread's window, and the worker's `channelSent`.
  const [status, setStatus] = createSignal({ line: "open" }, { ownedWrite: true });
  const [win, setWin] = createSignal(undefined, { ownedWrite: true });
  const asks = [];
  const the = () => ({
    channelSent(thread) {
      let ok, no;
      const p = new Promise((a, b) => ((ok = a), (no = b)));
      asks.push({ thread, ok, no });
      return p;
    },
  });
  // Each older page the feed asks for, counted: what comes back is the test's to hand it, as the worker's would.
  const mores = [];
  const useThread = () => ({
    window: win,
    more() {
      mores.push(1);
    },
  });

  // `ThreadFeed` as the app has it (or as `CHANNEL_CHAT_SRC` has it, for a negative control), its imports handed in.
  const file = process.env.CHANNEL_CHAT_SRC ? resolve(process.env.CHANNEL_CHAT_SRC) : fileURLToPath(new URL("../src/chat/ChannelChat.tsx", import.meta.url));
  const source = readFileSync(file, "utf8");
  const from = source.search(/^(export )?function ThreadFeed\(/m);
  assert.ok(from >= 0, "ChannelChat.tsx has ThreadFeed");
  const to = source.indexOf("\n}\n", from);
  const body = source.slice(from, to + 3).replace(/^export /, "");
  const deps = { createEffect, createMemo, createSignal, onCleanup, read, partsOf, feedReady, effectiveRunning, autoPaging, MAX_AUTO_PAGES, str, status, the, useThread };
  globalThis.__feedDeps = deps;
  const js = ts.transpileModule(`const { ${Object.keys(deps).join(", ")} } = globalThis.__feedDeps;\nexport ${body}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: false },
  }).outputText;
  const out = join(mkdtempSync(join(tmpdir(), "pill-feed-")), `feed-${build}.mjs`);
  writeFileSync(out, js);
  const { ThreadFeed } = await import(pathToFileURL(out).href);

  const NOOR = "ctc_noor";
  const chat = { channel: "iMessage", contact: NOOR, owner: false };
  const self = { kind: "thread", thread: "thr_noor" };
  const msg = (seq, text) => ({ seq, at: seq * 1000, block: seq, entry: { kind: "message", text, from: self, mentions: [], via: "iMessage" } });
  const start = (seq) => ({ seq, at: seq * 1000, block: 0, turn: { mark: "started", harness: "claude-code", model: "opus" } });
  const end = (seq, outcome = "completed") => ({ seq, at: seq * 1000, block: 0, turn: { mark: "ended", outcome } });
  // The end mark as the live tail serves it: the thread's newest channel send when the turn ended.
  const endSaying = (seq, sent_seq) => ({ ...end(seq), sent_seq });
  const words = (seq, text = "...") => ({ seq, at: seq * 1000, block: seq, entry: { kind: "text", text } });
  const send = (seq, at, text, extra = {}) => ({ seq, at: at * 1000, channel: "iMessage", contact: NOOR, messages: [text], ...extra });
  /** The sheet each report handed up drew, in order: what the page showed, beat by beat. */
  const drawn = (reports) => reports.filter(Boolean).map((p) => stitch([p]).map((x) => (x.kind === "wk" ? "Writing" : x.texts.join("+"))).join(" | "));
  const tick = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    flush();
  };

  /**
   * One feed on a sheet. `report` is the sheet's, as `ChannelChat` wrote it before it returned nothing: an arrow whose
   * value is the setter's, so only the feed's own effect stands between that value and Solid's cleanup.
   */
  const live = new Set();
  function mount(row0, line = { line: "open" }, opts = {}) {
    // A feed an earlier test left mounted (one that failed before its dispose) would still answer to the shared window.
    for (const d of live) d();
    live.clear();
    flush();
    asks.length = 0;
    mores.length = 0;
    setWin(undefined);
    setStatus(line);
    flush();
    const [row, setRow] = createSignal(row0, { ownedWrite: true });
    const [feeds, setFeeds] = createSignal({}, { ownedWrite: true });
    const reports = [];
    const report = (thread, parts) => (
      reports.push(parts),
      setFeeds((was) => {
        if (!parts && !(thread in was)) return was;
        const next = { ...was };
        if (parts) next[thread] = parts;
        else delete next[thread];
        return next;
      })
    );
    let dispose;
    createRoot((d) => {
      dispose = d;
      live.add(d);
      // As the sheet's `<ThreadFeed …/>` mounts it: through createComponent, whose dev build runs the body untracked
      // under a "<ThreadFeed>" strict-read label, so a direct read in the body warns here too.
      const props = {
        get thread() {
          return row();
        },
        chat,
        report,
        ...(opts.onPager ? { onPager: opts.onPager } : {}),
      };
      // As the sheet hands it: read through a getter each time, never copied once.
      if (opts.startedRev) Object.defineProperty(props, "startedRev", { get: opts.startedRev, enumerable: true });
      createComponent(ThreadFeed, props);
    });
    flush();
    const held = () => feeds().thr_noor;
    /** The sheet as `ChannelChat` draws this thread: nothing until it is handed up, then its bubbles and writing. */
    const sheet = () => {
      const p = held();
      if (!p) return "blank";
      const parts = stitch([p]);
      return parts.length === 0 ? "No messages yet" : parts.map((x) => (x.kind === "wk" ? "Writing" : x.texts.join("+"))).join(" | ");
    };
    return { setRow, sheet, reports, dispose: () => dispose() };
  }
  const load_ = (pieces, extra = {}) => {
    setWin({ thread: "thr_noor", pieces, loading: false, after: 0, ...extra });
    flush();
  };
  const answer = async (i, rev, sent) => {
    asks[i].ok({ thread: "thr_noor", rev, sent });
    await tick();
  };
  const answerAll = async (rev, sent) => {
    for (const a of asks) a.ok({ thread: "thr_noor", rev, sent });
    await tick();
  };

  test("#33571 R2 a helper's send comes in without the conversation's row moving: a thread it began moving asks again", async () => {
    const [began, setBegan] = createSignal(0, { ownedWrite: true });
    const m = mount({ id: "thr_noor", state: "warm", rev: 5 }, { line: "open" }, { startedRev: began });
    load_([msg(1, "book a table")]);
    await answerAll(5, [send(2, 2, "On it")]);
    assert.equal(m.sheet(), "book a table | On it");
    const before = asks.length;
    // A helper it began writes them on the line: the helper's row moves, never this one's.
    setBegan(9);
    flush();
    assert.equal(asks.length, before + 1, "its sends asked for again");
    assert.equal(asks[asks.length - 1].thread, "thr_noor", "the conversation's, which holds its helpers'");
    await answer(asks.length - 1, 9, [send(2, 2, "On it"), send(8, 8, "Booked for 7")]);
    assert.equal(m.sheet(), "book a table | On it | Booked for 7");
    // Nothing it began moved again: nothing more is asked.
    setBegan(9);
    flush();
    m.setRow({ id: "thr_noor", state: "warm", rev: 5 });
    flush();
    assert.equal(asks.length, before + 1);
    m.dispose();
  });

  test("mounting never hands Solid a cleanup that is not one, and the page's other effects go on", async () => {
    const [other, setOther] = createSignal(0, { ownedWrite: true });
    const seen = [];
    createRoot(() => createEffect(() => other(), (v) => void seen.push(v)));
    flush();
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    load_([msg(1, "book a table"), start(2), words(3)]);
    await answerAll(1, []);
    m.setRow({ id: "thr_noor", state: "running", rev: 2 });
    flush();
    await answerAll(2, [send(1, 2.5, "On it")]);
    assert.equal(m.sheet(), "book a table | On it | Writing");
    for (const v of [1, 2]) {
      setOther(v);
      flush();
    }
    assert.deepEqual(seen, [0, 1, 2], "reactivity still runs");
    m.dispose();
    flush();
    assert.equal(m.sheet(), "blank", "taken back when it goes");
  });

  test("a cold open says nothing (no 'No messages yet', no lone writing) until the transcript comes", async () => {
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    assert.equal(m.sheet(), "blank");
    setWin({ thread: "thr_noor", pieces: [], loading: true, after: 0 });
    flush();
    assert.equal(m.sheet(), "blank", "loading: nothing yet");
    load_([msg(1, "book a table"), start(2), words(3)]);
    assert.equal(m.sheet(), "book a table | Writing");
    m.dispose();
  });

  test("a thread that is truly empty says so once its sends have answered, or at once offline", async () => {
    let m = mount({ id: "thr_noor", state: "warm", rev: 1 });
    load_([]);
    assert.equal(m.sheet(), "blank", "its sends not in yet");
    await answerAll(1, []);
    assert.equal(m.sheet(), "No messages yet");
    m.dispose();
    m = mount({ id: "thr_noor", state: "warm", rev: 1 }, { line: "connecting" });
    load_([]);
    assert.equal(m.sheet(), "No messages yet");
    assert.equal(asks.length, 0);
    m.dispose();
  });

  test("a running thread whose window holds nothing said on the channel waits for its sends before it writes", async () => {
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    load_([words(30, "looking"), words(31, "still")], { after: 29 });
    assert.equal(m.sheet(), "blank", "no lone writing before its sends");
    await answer(0, 1, [send(1, 30.5, "Checking now")]);
    assert.equal(m.sheet(), "Checking now | Writing");
    m.dispose();
  });

  test("a steer, then the end mark before the reply: writing stays, and goes the moment the reply lands", async () => {
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    const base = [msg(1, "book a table"), start(2), words(3)];
    load_(base);
    await answer(0, 1, []);
    load_([...base, msg(4, "make it four")]);
    assert.equal(m.sheet(), "book a table+make it four | Writing");
    load_([...base, msg(4, "make it four"), words(5)]);
    assert.equal(m.sheet(), "book a table+make it four | Writing");
    const before = asks.length;
    load_([...base, msg(4, "make it four"), words(5), end(6)]);
    assert.equal(asks.length, before + 1, "the end mark asks for its sends");
    assert.equal(m.sheet(), "book a table+make it four | Writing", "no blank beat");
    await answer(asks.length - 1, 1, [send(1, 5.5, "Booked for four")]);
    assert.equal(m.sheet(), "book a table+make it four | Booked for four", "no writing under the reply, the row still running");
    m.setRow({ id: "thr_noor", state: "warm", rev: 2 });
    flush();
    await answer(asks.length - 1, 2, [send(1, 5.5, "Booked for four")]);
    assert.equal(m.sheet(), "book a table+make it four | Booked for four");
    m.dispose();
  });

  test("a turn that sends twice writes on from its end mark until its second send lands, never a beat without it (PROBE3)", async () => {
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    const base = [msg(1, "book a table"), start(2), words(3)];
    load_(base);
    await answer(0, 1, []);
    // "On it" goes out mid-turn: the row moves, and its ask brings it in.
    m.setRow({ id: "thr_noor", state: "running", rev: 2 });
    flush();
    await answer(asks.length - 1, 2, [send(101, 3.5, "On it")]);
    assert.equal(m.sheet(), "book a table | On it | Writing");
    const from = m.reports.length;
    // "Booked" goes out, and the end mark comes ahead of both the row's move and the ask it brings, saying 102.
    const before = asks.length;
    load_([...base, words(4), endSaying(5, 102)]);
    assert.equal(asks.length, before + 1, "the end mark asks for its sends");
    assert.equal(m.sheet(), "book a table | On it | Writing", "writing stays at the end mark");
    // The row moves with "Booked" and asks again; the end mark's ask answers first, without it.
    m.setRow({ id: "thr_noor", state: "running", rev: 3 });
    flush();
    assert.equal(m.sheet(), "book a table | On it | Writing");
    await answer(before, 2, [send(101, 3.5, "On it")]);
    assert.equal(m.sheet(), "book a table | On it | Writing", "an answer short of 102 keeps it");
    // Its answer holds both: the writing goes at once, the row still running.
    await answer(asks.length - 1, 3, [send(101, 3.5, "On it"), send(102, 4.5, "Booked")]);
    assert.equal(m.sheet(), "book a table | On it | Booked", "no writing under the second send");
    // Beat by beat, from the end mark on: writing, then the second send, and never "On it" standing alone.
    const beats = drawn(m.reports.slice(from));
    assert.ok(beats.length > 0);
    assert.ok(!beats.includes("book a table | On it"), JSON.stringify(beats));
    assert.equal(beats.at(-1), "book a table | On it | Booked");
    // The row settles idle: nothing comes back.
    m.setRow({ id: "thr_noor", state: "warm", rev: 4 });
    flush();
    await answer(asks.length - 1, 4, [send(101, 3.5, "On it"), send(102, 4.5, "Booked")]);
    assert.equal(m.sheet(), "book a table | On it | Booked");
    m.dispose();
  });

  test("a steer, then a turn that sends twice after it: writing under the steer until the second send lands", async () => {
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    const base = [msg(1, "book a table"), start(2), words(3), msg(4, "make it four"), words(5)];
    load_(base);
    await answer(0, 1, [send(101, 5.5, "On it")]);
    assert.equal(m.sheet(), "book a table+make it four | On it | Writing");
    const from = m.reports.length;
    load_([...base, words(6), endSaying(7, 102)]);
    assert.equal(m.sheet(), "book a table+make it four | On it | Writing", "a send after the steer is not yet all of it");
    await answer(asks.length - 1, 1, [send(101, 5.5, "On it"), send(102, 6.5, "Four at 7")]);
    assert.equal(m.sheet(), "book a table+make it four | On it | Four at 7");
    assert.ok(!drawn(m.reports.slice(from)).includes("book a table+make it four | On it"));
    m.dispose();
  });

  test("a turn's second send to another channel still says its sends are in, though it is not drawn here", async () => {
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    const base = [msg(1, "book a table"), start(2), words(3)];
    load_(base);
    await answer(0, 1, [send(101, 2.5, "On it")]);
    load_([...base, words(4), endSaying(5, 102)]);
    assert.equal(m.sheet(), "book a table | On it | Writing");
    await answer(asks.length - 1, 1, [send(101, 2.5, "On it"), send(102, 4.5, "Booked", { channel: "Telegram" })]);
    assert.equal(m.sheet(), "book a table | On it", "the Telegram send is not drawn, and the writing goes");
    m.dispose();
  });

  test("a silent turn whose end mark says no send stops writing at its end mark, the row still running", async () => {
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    load_([msg(1, "thanks!"), start(2), words(3)]);
    await answerAll(1, []);
    assert.equal(m.sheet(), "thanks! | Writing");
    load_([msg(1, "thanks!"), start(2), words(3), endSaying(4, 0)]);
    assert.equal(m.sheet(), "thanks!", "at once, before its ask answers");
    await answer(asks.length - 1, 1, []);
    assert.equal(m.sheet(), "thanks!");
    m.setRow({ id: "thr_noor", state: "warm", rev: 2 });
    flush();
    await answer(asks.length - 1, 2, []);
    assert.equal(m.sheet(), "thanks!");
    m.dispose();
  });

  test("a silent turn writes on while the row stops and moves in one push, and clears once that rev's sends answer", async () => {
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    load_([msg(1, "thanks!"), start(2), words(3), end(4)]);
    await answerAll(1, []);
    assert.equal(m.sheet(), "thanks! | Writing");
    m.setRow({ id: "thr_noor", state: "warm", rev: 2 });
    flush();
    assert.equal(m.sheet(), "thanks! | Writing", "its sends at rev 2 not asked yet");
    await answer(asks.length - 1, 2, []);
    assert.equal(m.sheet(), "thanks!");
    m.dispose();
  });

  test("an older ask settling late never clears a newer one", async () => {
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    load_([msg(1, "thanks!"), start(2), words(3), end(4)]);
    await answerAll(1, []);
    m.setRow({ id: "thr_noor", state: "warm", rev: 2 });
    flush();
    const older = asks.length - 1;
    m.setRow({ id: "thr_noor", state: "warm", rev: 3, title: "Dinner" });
    flush();
    const newer = asks.length - 1;
    assert.ok(newer > older);
    await answer(older, 2, []);
    assert.equal(m.sheet(), "thanks! | Writing", "the rev 3 ask is still out");
    await answer(newer, 3, []);
    assert.equal(m.sheet(), "thanks!");
    m.dispose();
  });

  test("an older ask at the same rev settling first never clears the newer one", async () => {
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    const live = [msg(1, "book a table"), start(2), words(3)];
    load_(live);
    await answerAll(1, []);
    m.setRow({ id: "thr_noor", state: "warm", rev: 2 });
    flush();
    const older = asks.length - 1;
    load_([...live, end(4)]);
    const newer = asks.length - 1;
    assert.ok(newer > older, "the end mark asks again at the same rev");
    await answer(older, 2, []);
    assert.equal(m.sheet(), "book a table | Writing", "the end mark's ask is still out");
    await answer(newer, 2, [send(1, 3.5, "Booked")]);
    assert.equal(m.sheet(), "book a table | Booked");
    m.dispose();
  });

  test("a cold open asks for its sends once, the turn it opens on already ended", async () => {
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    assert.equal(asks.length, 1, "asked on opening");
    load_([msg(1, "thanks!"), start(2), words(3), end(4)]);
    assert.equal(asks.length, 1, "the transcript's own end mark asks nothing more");
    await answerAll(1, [send(1, 3.5, "Any time")]);
    assert.equal(m.sheet(), "thanks! | Any time");
    load_([msg(1, "thanks!"), start(2), words(3), end(4), msg(5, "one more"), start(6), words(7)]);
    load_([msg(1, "thanks!"), start(2), words(3), end(4), msg(5, "one more"), start(6), words(7), end(8)]);
    assert.equal(asks.length, 2, "a turn that ends after it does");
    m.dispose();
  });

  test("an ask going out and coming back while the turn runs reports once per answer", async () => {
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    load_([msg(1, "book a table"), start(2), words(3)]);
    await answerAll(1, []);
    const reported = m.reports.length;
    for (let rev = 2; rev <= 11; rev++) {
      m.setRow({ id: "thr_noor", state: "running", rev });
      flush();
      await answer(asks.length - 1, rev, [send(1, 2.5, "On it")]);
    }
    assert.equal(m.sheet(), "book a table | On it | Writing");
    assert.equal(m.reports.length - reported, 10, "one for each answer, none for an ask going out or settling");
    const asked = asks.length;
    m.setRow({ id: "thr_noor", state: "running", rev: 11, title: "Dinner" });
    flush();
    await tick();
    assert.equal(asks.length, asked, "a row write at the same rev asks nothing");
    assert.equal(m.reports.length - reported, 10, "and hands up nothing");
    m.dispose();
  });

  test("a feed shown offline stays as it was when the line opens", async () => {
    let m = mount({ id: "thr_noor", state: "running", rev: 1 }, { line: "connecting" });
    load_([words(30, "looking"), words(31, "still")], { after: 29 });
    const seen = [m.sheet()];
    setStatus({ line: "open" });
    flush();
    seen.push(m.sheet());
    assert.equal(asks.length, 1, "asked once the line opens");
    await answer(0, 1, [send(1, 30.5, "Checking now")]);
    seen.push(m.sheet());
    assert.deepEqual(seen, ["Writing", "Writing", "Checking now | Writing"], "never blank between");
    m.dispose();
    m = mount({ id: "thr_noor", state: "warm", rev: 1 }, { line: "connecting" });
    load_([]);
    assert.equal(m.sheet(), "No messages yet");
    setStatus({ line: "open" });
    flush();
    assert.equal(m.sheet(), "No messages yet", "not blanked while its sends are asked");
    await answerAll(1, []);
    assert.equal(m.sheet(), "No messages yet");
    m.dispose();
  });

  test("an ask that fails settles as an answer does", async () => {
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    load_([msg(1, "thanks!"), start(2), words(3), end(4)]);
    await answerAll(1, []);
    m.setRow({ id: "thr_noor", state: "warm", rev: 2 });
    flush();
    asks.at(-1).no(new Error("line dropped"));
    await tick();
    assert.equal(m.sheet(), "thanks!");
    m.dispose();
  });

  test("a thread opened idle never writes", async () => {
    const m = mount({ id: "thr_noor", state: "warm", rev: 5 });
    const seen = [];
    load_([msg(1, "hi"), start(2), words(3), end(4)]);
    seen.push(m.sheet());
    await answerAll(5, [send(1, 3.5, "hello")]);
    seen.push(m.sheet());
    assert.ok(seen.every((s) => !s.includes("Writing")), JSON.stringify(seen));
    assert.equal(m.sheet(), "hi | hello");
    m.dispose();
  });

  test("a status that changes while the line stays open asks for nothing and hands up nothing again", async () => {
    const m = mount({ id: "thr_noor", state: "running", rev: 1 });
    load_([msg(1, "book a table"), start(2), words(3)]);
    await answerAll(1, []);
    const asked = asks.length;
    const reported = m.reports.length;
    for (const waiting of [1, 0, 1, 0]) {
      setStatus({ line: "open", waiting });
      flush();
    }
    await tick();
    assert.equal(asks.length - asked, 0, "no ask again");
    assert.equal(m.reports.length - reported, 0, "nothing handed up again");
    assert.equal(m.sheet(), "book a table | Writing");
    m.dispose();
  });

  // ----------------------------------------------------------------------------------------------------------------
  // #32663: a long thread whose newest window holds nothing said on the channel (the owner's one assistant thread,
  // across every line, its tool calls and wakes) reads back older pieces by itself, never saying it holds nothing first.

  test("a window holding nothing said here reads back older pieces by itself, and shows what was said once it comes", async () => {
    const m = mount({ id: "thr_noor", state: "warm", rev: 1 });
    load_([words(300, "checking the calendar"), words(301, "done")], { after: 299, more: true });
    assert.equal(mores.length, 0, "not before its sends have answered");
    await answerAll(1, []);
    assert.equal(mores.length, 1, "one older page asked for");
    assert.equal(m.sheet(), "blank", "never the empty line while it reads back");
    // The page is out: asked for once, never again for the same start.
    setWin({ thread: "thr_noor", pieces: [words(300), words(301)], loading: true, after: 299, more: true });
    flush();
    await tick();
    assert.equal(mores.length, 1, "the same start: never asked twice");
    assert.equal(m.sheet(), "blank");
    load_([msg(120, "book a table"), words(300), words(301)], { after: 99, more: true });
    assert.equal(m.sheet(), "book a table", "what was said, once its page came");
    assert.equal(mores.length, 1, "a message here: no more read back by itself");
    m.dispose();
  });

  test("a window whose older pieces are a moment behind asks for none: reading back starts, if it must, once it is whole", async () => {
    const older = { after: 40, more: true, pieces: [words(41), words(42)] };
    // What was said is in the rest of it: no page is ever asked for.
    const f = mount({ id: "thr_noor", rev: 1, state: "warm" });
    setWin({ ...older, after: 60, hydrating: true });
    await tick();
    for (const a of asks.splice(0)) a.ok({ sent: [] });
    await tick();
    assert.equal(mores.length, 0, "not while the rest is on its way");
    setWin({ ...older, pieces: [msg(41, "Hello"), words(42)] });
    await tick();
    assert.equal(mores.length, 0);
    assert.equal(drawn(f.reports).at(-1), "Hello");
    f.dispose();
    // It is not: read back from the whole window's start, once.
    const g = mount({ id: "thr_noor", rev: 1, state: "warm" });
    setWin({ ...older, after: 60, hydrating: true });
    await tick();
    for (const a of asks.splice(0)) a.ok({ sent: [] });
    await tick();
    assert.equal(mores.length, 0);
    setWin(older);
    await tick();
    assert.equal(mores.length, 1);
    g.dispose();
  });

  test("reading back stops at its cap: then the sheet is told it holds nothing, and Show earlier reads on", async () => {
    const pagers = [];
    const m = mount({ id: "thr_noor", state: "warm", rev: 1 }, { line: "open" }, { onPager: (thread, p) => pagers.push(p && { thread, hasMore: p.hasMore, loading: p.loading, more: typeof p.more }) });
    let after = 2_000;
    load_([words(after + 1)], { after, more: true });
    await answerAll(1, []);
    for (let i = 1; i <= MAX_AUTO_PAGES; i++) {
      assert.equal(m.sheet(), "blank", `page ${i}: still reading back`);
      after -= 200;
      load_([words(after + 1)], { after, more: true });
    }
    assert.equal(mores.length, MAX_AUTO_PAGES, "at most the cap");
    after -= 200;
    load_([words(after + 1)], { after, more: true });
    await tick();
    assert.equal(mores.length, MAX_AUTO_PAGES, "never past it");
    assert.equal(m.sheet(), "No messages yet", "handed up, empty: the sheet's Show earlier says there is more");
    const last = pagers.filter(Boolean).at(-1);
    assert.deepEqual(last, { thread: "thr_noor", hasMore: true, loading: false, more: "function" }, "where its transcript stands, for Show earlier");
    m.dispose();
    flush();
    assert.equal(pagers.at(-1), null, "taken back when it goes");
  });

  test("never reads back offline, at the thread's start, or with a message already said here", async () => {
    let m = mount({ id: "thr_noor", state: "warm", rev: 1 }, { line: "connecting" });
    load_([words(300)], { after: 299, more: true });
    await tick();
    assert.equal(mores.length, 0, "offline");
    assert.equal(m.sheet(), "No messages yet");
    m.dispose();
    m = mount({ id: "thr_noor", state: "warm", rev: 1 });
    load_([words(3)], { after: 0, more: false });
    await answerAll(1, []);
    assert.equal(mores.length, 0, "the thread's start is held");
    assert.equal(m.sheet(), "No messages yet");
    m.dispose();
    m = mount({ id: "thr_noor", state: "warm", rev: 1 });
    load_([msg(300, "hi"), words(301)], { after: 299, more: true });
    await answerAll(1, []);
    assert.equal(mores.length, 0, "a message said here");
    assert.equal(m.sheet(), "hi");
    m.dispose();
  });

  test("a send older than the window shows once the page that holds its turn comes", async () => {
    const m = mount({ id: "thr_noor", state: "warm", rev: 1 });
    load_([words(300), words(301)], { after: 299, more: true });
    await answerAll(1, [send(1, 150.5, "Booked for four")]);
    assert.equal(mores.length, 1);
    assert.equal(m.sheet(), "blank", "its send is older than the window: not drawn above the first message");
    load_([msg(150, "book a table"), words(300), words(301)], { after: 99, more: true });
    assert.equal(m.sheet(), "book a table | Booked for four");
    m.dispose();
  });


  // ----------------------------------------------------------------------------------------------------------------
  // #32663 Step 4: Show earlier reads on until one more message said here comes (at most MAX_AUTO_PAGES a press), the
  // pager busy all the while; a page that comes back with nothing stops the read back rather than holding it open.

  /** A feed mounted with its pager kept, and a way to move its window to an older start with nothing said here. */
  function withPager(row = { id: "thr_noor", state: "warm", rev: 1 }) {
    const pagers = [];
    const m = mount(row, { line: "open" }, { onPager: (thread, p) => pagers.push(p) });
    const pager = () => pagers.filter(Boolean).at(-1);
    let after = 5_000;
    const older = (extra = []) => {
      after -= 200;
      load_([...extra, words(after + 1)], { after, more: true });
    };
    return { m, pager, older, start: () => (load_([words(after + 1)], { after, more: true }), after) };
  }

  test("Show earlier on an empty chat reads on, page after page, until a message comes; a second press mid-read waits", async () => {
    const { m, pager, older } = withPager();
    load_([words(5_001)], { after: 5_000, more: true });
    await answerAll(1, []);
    for (let i = 0; i < MAX_AUTO_PAGES; i++) older();
    await tick();
    assert.equal(mores.length, MAX_AUTO_PAGES, "the read back as it opened");
    assert.equal(m.sheet(), "No messages yet");
    assert.equal(pager().loading, false, "Show earlier is free");
    pager().more();
    await tick();
    assert.equal(mores.length, MAX_AUTO_PAGES + 1, "a press reads on at once");
    assert.equal(pager().loading, true, "busy while it reads back");
    pager().more();
    await tick();
    assert.equal(mores.length, MAX_AUTO_PAGES + 1, "a second press mid-read asks nothing");
    older();
    older();
    await tick();
    assert.equal(mores.length, MAX_AUTO_PAGES + 3, "page after page while nothing said here comes");
    assert.equal(pager().loading, true, "busy page to page, never free between");
    older([msg(10, "book a table")]);
    await tick();
    assert.equal(mores.length, MAX_AUTO_PAGES + 3, "a message came: it stops");
    assert.equal(m.sheet(), "book a table");
    assert.equal(pager().loading, false);
    m.dispose();
  });

  test("Show earlier under messages already drawn reads on until one more comes, never blanking what is drawn", async () => {
    const { m, pager, older } = withPager();
    load_([msg(4_990, "see you then"), words(5_001)], { after: 4_980, more: true });
    await answerAll(1, []);
    assert.equal(mores.length, 0, "a message here: nothing read back as it opens");
    assert.equal(m.sheet(), "see you then");
    pager().more();
    await tick();
    assert.equal(mores.length, 1);
    older([msg(4_990, "see you then")]);
    await tick();
    assert.equal(mores.length, 2, "the page brought none more: on to the next");
    assert.equal(m.sheet(), "see you then", "what is drawn stays drawn");
    older([msg(30, "book a table"), msg(4_990, "see you then")]);
    await tick();
    assert.equal(mores.length, 2, "one more came: it stops");
    assert.equal(m.sheet(), "book a table | see you then");
    m.dispose();
  });

  test("a press on a line never written on reads at most MAX_AUTO_PAGES pages", async () => {
    const { m, pager, older } = withPager();
    load_([words(5_001)], { after: 5_000, more: true });
    await answerAll(1, []);
    for (let i = 0; i < MAX_AUTO_PAGES; i++) older();
    await tick();
    pager().more();
    await tick();
    for (let i = 0; i < MAX_AUTO_PAGES + 2; i++) older();
    await tick();
    assert.equal(mores.length, 2 * MAX_AUTO_PAGES, "the press's read back is bounded");
    assert.equal(m.sheet(), "No messages yet");
    assert.equal(pager().loading, false, "and Show earlier is free again");
    assert.equal(pager().hasMore, true);
    m.dispose();
  });

  test("a page that comes back with nothing stops the read back, and Show earlier asks for it again", async () => {
    const { m, pager } = withPager();
    load_([words(5_001)], { after: 5_000, more: true });
    await answerAll(1, []);
    assert.equal(mores.length, 1);
    setWin({ thread: "thr_noor", pieces: [words(5_001)], loading: true, after: 5_000, more: true });
    flush();
    await tick();
    assert.equal(m.sheet(), "blank", "while it is out");
    load_([words(5_001)], { after: 5_000, more: true });
    await tick();
    assert.equal(mores.length, 2, "asked once more: a failed page or a blinked line comes back with nothing too");
    assert.equal(m.sheet(), "blank", "still reading back");
    setWin({ thread: "thr_noor", pieces: [words(5_001)], loading: true, after: 5_000, more: true });
    flush();
    load_([words(5_001)], { after: 5_000, more: true });
    await tick();
    assert.equal(mores.length, 2, "then never again by itself");
    assert.equal(m.sheet(), "No messages yet", "it says what it holds, never blank for good");
    assert.equal(pager().loading, false, "Show earlier is free");
    pager().more();
    await tick();
    assert.equal(mores.length, 3, "a press asks for the same page again");
    m.dispose();
  });

  test("a press while the window is reading on its own is kept: it reads on once that read lands", async () => {
    const { m, pager, older } = withPager();
    load_([words(5_001)], { after: 5_000, more: true });
    await answerAll(1, []);
    for (let i = 0; i < MAX_AUTO_PAGES; i++) older();
    await tick();
    const was = mores.length;
    // The window reads older pieces for another reason (the device held them): the press still counts.
    setWin({ thread: "thr_noor", pieces: [words(3_801)], loading: true, after: 3_800, more: true });
    flush();
    pager().more();
    await tick();
    older();
    await tick();
    assert.equal(mores.length, was + 1, "it read on once the window was free");
    m.dispose();
  });

}
