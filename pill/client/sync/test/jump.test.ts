// Jumping far back in a thread (in-thread search, a link to an old message): one page `around` the piece is one
// round trip; the live tail is put aside and keeps taking live pieces; the window reads on both ways, and read on
// to the live tail it joins it; an answer to an earlier jump never lands over a later one; and a run on screen, its
// window and its parked tail together, stays within its bound however often it jumps. Driven without a hub: the
// line's sends are kept, and a stand-in store answers pages as the hub's `read_page` does.

import { test } from "node:test";
import assert from "node:assert/strict";

import { Engine, JUMP_WINDOW } from "../src/engine.js";
import { BOUNDS, Threads, liveLast } from "../src/threads.js";
import type { ClientFrame, HubFrame, Page, Piece, Pieces } from "../src/frames.js";
import type { Window } from "../src/protocol.js";

const SIZE = { wire: 0, json: 0, heard: 0, readMs: 0 };
const T = "thr_06A756D7000000000000000000";

/** Stored pieces 1..`count`: text, `perBlock` pieces to a block (one: no two join). */
function store(count: number, perBlock = 1): Piece[] {
  const out: Piece[] = [];
  for (let seq = 1; seq <= count; seq++) out.push(text(seq, Math.floor((seq - 1) / perBlock) + 1));
  return out;
}
const text = (seq: number, block: number, words = `w${seq} `): Piece => ({ seq, at: seq, block, entry: { kind: "text", text: words } as never });

/** Joins text of one block, as the hub's `join` does. */
function join(pieces: Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const p of pieces) {
    const last = out[out.length - 1];
    const words = (q: Piece) => (q.entry as { kind?: string; text?: string } | undefined)?.kind === "text";
    if (last && words(last) && words(p) && !last.retract && !p.retract && last.block === p.block && last.seq + 1 === (p.first ?? p.seq)) {
      out[out.length - 1] = { ...last, first: last.first ?? last.seq, seq: p.seq, entry: { kind: "text", text: `${(last.entry as { text: string }).text}${(p.entry as { text: string }).text}` } as never };
    } else out.push({ ...p });
  }
  return out;
}

/** The answer the hub's `read_page` gives (no bound in bytes). */
function serve(all: Piece[], f: Page): Pieces {
  const limit = f.limit ?? 400;
  let picked: Piece[];
  let hasOlder = false;
  let hasNewer = false;
  let from: number;
  if (f.around !== undefined) {
    const older = all.filter((p) => p.seq <= f.around!).reverse();
    const newer = all.filter((p) => p.seq > f.around!);
    let o = older.length ? 1 : 0;
    let n = o ? 0 : newer.length ? 1 : 0;
    let newerTurn = true;
    while (o + n < limit && (o < older.length || n < newer.length)) {
      const takeNewer = o < older.length && n < newer.length ? newerTurn : n < newer.length;
      newerTurn = !newerTurn;
      if (takeNewer) n++;
      else o++;
    }
    picked = [...older.slice(0, o).reverse(), ...newer.slice(0, n)];
    hasOlder = o < older.length;
    hasNewer = n < newer.length;
    from = f.around;
  } else if (f.after !== undefined) {
    const above = all.filter((p) => p.seq > f.after!);
    picked = above.slice(0, limit);
    hasNewer = above.length > limit;
    hasOlder = f.after > 0;
    from = f.after;
  } else {
    const below = all.filter((p) => p.seq < (f.before ?? Infinity));
    picked = below.slice(Math.max(0, below.length - limit));
    hasOlder = below.length > limit;
    from = Math.max(0, (f.before ?? 1) - 1);
  }
  const after = picked.length ? picked[0]!.seq - 1 : from;
  return {
    t: "pieces",
    thread: f.thread,
    after,
    pieces: join(picked),
    req: f.req,
    ...(hasOlder ? { has_older: true } : {}),
    ...(hasNewer ? { has_newer: true } : {}),
    ...(f.around !== undefined ? { window: true } : {}),
  };
}

function rig(windows = true) {
  const sent: ClientFrame[] = [];
  const line = { up: true };
  const engine = new Engine({ url: "ws://127.0.0.1:1/", token: "t", post: () => {}, offline: true, locks: null, saveEvery: 60_000 });
  (engine.line as unknown as { send(f: ClientFrame): boolean }).send = (f) => {
    if (!line.up) return false;
    sent.push(f);
    return true;
  };
  engine.ready = true;
  engine.windows = windows;
  const read = (f: HubFrame) => (engine as unknown as { frame(f: HubFrame, s: typeof SIZE): void }).frame(f, SIZE);
  const pages = () => sent.filter((f): f is Page => f.t === "page");
  const settle = async () => {
    await Promise.resolve();
    await Promise.resolve();
    engine.flush();
  };
  const threads = (engine as unknown as { threads: Threads }).threads;
  const view = (limit = 10): Window => (engine as unknown as { window(t: string, l: number): Window }).window(T, limit);
  const run = () => threads.run(T)!;
  return { engine, sent, read, pages, settle, threads, view, run, line };
}

/** The words of a run's pieces, in order. */
const words = (pieces: Piece[]) => pieces.map((p) => (p.entry as { text?: string } | undefined)?.text ?? "").join("");
const wordsOf = (all: Piece[], from: number, to: number) => words(all.filter((p) => p.seq >= from && p.seq <= to));
const holds = (pieces: Piece[], seq: number) => pieces.some((p) => (p.first ?? p.seq) <= seq && seq <= p.seq);

/** A thread of `count` stored pieces open with its last `held` live, watched for `limit` joined pieces. */
function opened(r: ReturnType<typeof rig>, all: Piece[], held = 200, limit = 10) {
  r.engine.handle({ op: "sub", sub: 1, what: { thread: T, limit } });
  const last = all.length;
  r.read({ t: "pieces", thread: T, after: last - held, pieces: join(all.slice(last - held)), live: true });
}

test("a jump far back is one round trip: one page around the piece, a window that holds it, the live tail put aside", async () => {
  const r = rig();
  const all = store(50_000);
  try {
    opened(r, all);
    await r.settle();
    const before = r.pages().length;
    assert.equal(r.engine.jumpTo(T, 12_345), "jumping");
    assert.equal(r.pages().length, before + 1, "one page asked for");
    const page = r.pages()[r.pages().length - 1]!;
    assert.deepEqual({ around: page.around, limit: page.limit, before: page.before, after: page.after }, { around: 12_345, limit: JUMP_WINDOW, before: undefined, after: undefined });
    assert.equal(r.view().jumping, 12_345);

    r.read(serve(all, page));
    await r.settle();
    assert.equal(r.pages().length, before + 1, "and nothing more: it landed in one round trip");
    const w = r.view();
    assert.equal(w.detached, true);
    assert.equal(w.jumped, 12_345);
    assert.equal(w.jumping, undefined);
    assert.ok(holds(w.pieces, 12_345));
    assert.deepEqual([w.after, w.last], [12_245, 12_445], "the piece in the middle of 200");
    assert.equal(w.pieces.length, 200, "a window is shown whole, past the watch's limit");
    assert.equal(w.newer, true);
    assert.equal(w.more, true);
    assert.equal(words(w.pieces), wordsOf(all, 12_246, 12_445));
    // The live tail is kept as it was, and is what a new line resumes from.
    assert.deepEqual([r.run().parkedTail!.after, r.run().parkedTail!.last], [49_800, 50_000]);
    assert.equal(r.threads.tails()[T], 50_000);
  } finally {
    r.engine.stop();
  }
});

test("live pieces keep coming into the parked tail; the latest is back at once with every one of them", async () => {
  const r = rig();
  const all = store(5_000);
  try {
    opened(r, all);
    r.engine.jumpTo(T, 1_000);
    r.read(serve(all, r.pages().at(-1)!));
    await r.settle();
    const window = [r.run().after, r.run().last];
    // Live: one by one, and a frame of several.
    for (let seq = 5_001; seq <= 5_010; seq++) {
      all.push(text(seq, seq));
      r.read({ t: "piece", thread: T, p: text(seq, seq) });
    }
    for (let seq = 5_011; seq <= 5_020; seq++) all.push(text(seq, seq));
    r.read({ t: "pieces", thread: T, after: 5_010, pieces: all.slice(5_010, 5_020), live: true });
    await r.settle();
    assert.deepEqual([r.run().after, r.run().last], window, "the window on screen is left as it was");
    assert.equal(r.run().parkedTail!.last, 5_020);
    assert.equal(liveLast(r.run()), 5_020);
    assert.equal(r.threads.tails()[T], 5_020, "a new line resumes the live tail where it is");

    assert.equal(r.engine.jumpToLatest(T), true);
    await r.settle();
    const w = r.view();
    assert.equal(w.detached, undefined);
    assert.equal(w.jumped, undefined);
    assert.deepEqual([r.run().after, r.run().last], [4_800, 5_020]);
    assert.equal(words(r.run().pieces), wordsOf(all, 4_801, 5_020));
    // And live again, as before.
    all.push(text(5_021, 5_021));
    r.read({ t: "piece", thread: T, p: text(5_021, 5_021) });
    assert.equal(r.run().last, 5_021);
  } finally {
    r.engine.stop();
  }
});

test("a window reads on newer to the live tail and joins it, text of a block running on across every page", async () => {
  const r = rig();
  // Ten pieces to a block: a block's text runs across the window's ends and the pages' ends.
  const all = store(5_000, 10);
  try {
    opened(r, all);
    await r.settle();
    assert.equal(r.engine.jumpTo(T, 4_305), "jumping");
    r.read(serve(all, r.pages().at(-1)!));
    await r.settle();
    assert.deepEqual([r.run().after, r.run().last], [4_205, 4_405]);

    // Newer, up to the parked tail and no further; live pieces keep coming meanwhile.
    assert.equal(r.engine.moreNewer(T), "paging");
    assert.equal(r.engine.moreNewer(T), "paging", "asked once");
    const newer = r.pages().at(-1)!;
    assert.deepEqual([newer.after, newer.limit], [4_405, 395]);
    assert.equal(r.view().loadingNewer, true);
    for (let seq = 5_001; seq <= 5_015; seq++) {
      const p = text(seq, Math.floor((seq - 1) / 10) + 1);
      all.push(p);
      r.read({ t: "piece", thread: T, p });
    }
    r.read(serve(all, newer));
    await r.settle();
    const w = r.view();
    assert.equal(w.detached, undefined, "read on to the live tail, it is the live tail");
    assert.deepEqual([r.run().after, r.run().last], [4_205, 5_015]);
    assert.equal(words(r.run().pieces), wordsOf(all, 4_206, 5_015));
    // One piece to a block: every block's text joined, however it came.
    const blocks = r.run().pieces.map((p) => p.block);
    assert.equal(new Set(blocks).size, blocks.length, "a block held twice");
    for (let i = 1; i < r.run().pieces.length; i++) {
      const [a, b] = [r.run().pieces[i - 1]!, r.run().pieces[i]!];
      assert.equal((b.first ?? b.seq), a.seq + 1, "a gap or a piece twice");
    }
    // Live pieces go on.
    const p = text(5_016, 502);
    all.push(p);
    r.read({ t: "piece", thread: T, p });
    assert.equal(r.run().last, 5_016);
  } finally {
    r.engine.stop();
  }
});

test("a window reads back older when asked, and is not read back by itself", async () => {
  const r = rig();
  const all = store(5_000);
  try {
    opened(r, all);
    r.engine.handle({ op: "sub", sub: 2, what: { thread: T, limit: 5_000 } });
    r.engine.jumpTo(T, 2_000);
    const count = r.pages().length;
    r.read(serve(all, r.pages().at(-1)!));
    await r.settle();
    await r.settle();
    assert.equal(r.pages().length, count, "a window short of a watch's limit asks for nothing by itself");
    r.engine.handle({ op: "more", sub: 1, count: 200 });
    await r.settle();
    assert.equal(r.pages().length, count + 1);
    const older = r.pages().at(-1)!;
    assert.equal(older.before, 1_901);
    r.read(serve(all, older));
    await r.settle();
    assert.equal(r.run().detached, true, "still a window");
    assert.deepEqual([r.run().after, r.run().last], [1_500, 2_100]);
    assert.equal(words(r.run().pieces), wordsOf(all, 1_501, 2_100));
    assert.equal(r.view().jumped, 2_000);
  } finally {
    r.engine.stop();
  }
});

test("only the latest jump lands: an earlier answer, or one after the latest, is let go", async () => {
  const r = rig();
  const all = store(5_000);
  try {
    opened(r, all);
    r.engine.jumpTo(T, 1_000);
    const first = r.pages().at(-1)!;
    r.engine.jumpTo(T, 3_000);
    const second = r.pages().at(-1)!;
    // The later answer first, then the earlier: the earlier never lands over it.
    r.read(serve(all, second));
    r.read(serve(all, first));
    await r.settle();
    assert.ok(holds(r.run().pieces, 3_000));
    assert.ok(!holds(r.run().pieces, 1_000));
    assert.equal(r.view().jumped, 3_000);

    // The other way round: the earlier answer comes first and is let go, the later lands.
    r.engine.jumpTo(T, 500);
    const a = r.pages().at(-1)!;
    r.engine.jumpTo(T, 2_500);
    const b = r.pages().at(-1)!;
    r.read(serve(all, a));
    await r.settle();
    assert.ok(holds(r.run().pieces, 3_000), "the stale answer changed nothing");
    assert.equal(r.view().jumping, 2_500);
    r.read(serve(all, b));
    await r.settle();
    assert.ok(holds(r.run().pieces, 2_500));

    // Back to the latest while a jump is on its way: it never lands.
    r.engine.jumpTo(T, 100);
    const late = r.pages().at(-1)!;
    r.engine.jumpToLatest(T);
    r.read(serve(all, late));
    await r.settle();
    assert.equal(r.run().detached, false);
    assert.deepEqual([r.run().after, r.run().last], [4_800, 5_000]);
    assert.equal(r.view().jumping, undefined);

    // A newer page asked for a window a jump has since replaced is let go too.
    r.engine.jumpTo(T, 1_000);
    r.read(serve(all, r.pages().at(-1)!));
    await r.settle();
    r.engine.moreNewer(T);
    const stale = r.pages().at(-1)!;
    r.engine.jumpTo(T, 2_000);
    r.read(serve(all, r.pages().at(-1)!));
    r.read(serve(all, stale));
    await r.settle();
    assert.deepEqual([r.run().after, r.run().last], [1_900, 2_100]);
  } finally {
    r.engine.stop();
  }
});

test("a jump near what is held is read on to contiguously, and one held already asks for nothing", async () => {
  const r = rig();
  const all = store(5_000);
  try {
    opened(r, all);
    await r.settle();
    const count = r.pages().length;
    assert.equal(r.engine.jumpTo(T, 4_900), "held");
    assert.equal(r.pages().length, count);
    assert.equal(r.view().jumped, 4_900);

    // 300 before the run: older pages, not a window.
    assert.equal(r.engine.jumpTo(T, 4_500), "paging");
    const older = r.pages().at(-1)!;
    assert.deepEqual([older.before, older.limit, older.around], [4_801, 400, undefined]);
    r.read(serve(all, older));
    await r.settle();
    assert.equal(r.run().detached, false);
    assert.deepEqual([r.run().after, r.run().last], [4_400, 5_000]);
    assert.equal(r.view().jumped, 4_500);

    // From a window: near its end, read on newer; near the parked tail, back to it and read back.
    r.engine.jumpTo(T, 1_000);
    r.read(serve(all, r.pages().at(-1)!));
    await r.settle();
    assert.equal(r.engine.jumpTo(T, 1_300), "paging");
    const newer = r.pages().at(-1)!;
    assert.deepEqual([newer.after, newer.limit], [1_100, 300]);
    r.read(serve(all, newer));
    await r.settle();
    assert.equal(r.run().detached, true);
    assert.ok(holds(r.run().pieces, 1_300));
    assert.equal(r.view().jumped, 1_300);
    assert.equal(r.engine.jumpTo(T, 4_200), "paging");
    assert.equal(r.run().detached, false, "back at the live tail, read back from it");
    const back = r.pages().at(-1)!;
    assert.equal(back.before, 4_401);
    r.read(serve(all, back));
    await r.settle();
    assert.ok(holds(r.run().pieces, 4_200));
    // In the parked tail: back to it, nothing asked for.
    r.engine.jumpTo(T, 1_000);
    r.read(serve(all, r.pages().at(-1)!));
    await r.settle();
    const pages = r.pages().length;
    assert.equal(r.engine.jumpTo(T, 4_950), "held");
    assert.equal(r.pages().length, pages);
    assert.equal(r.run().detached, false);
  } finally {
    r.engine.stop();
  }
});

test("a hub that does not read windows is asked for none", async () => {
  const r = rig(false);
  const all = store(5_000);
  try {
    opened(r, all);
    await r.settle();
    const count = r.pages().length;
    assert.equal(r.engine.jumpTo(T, 1_000), "unsupported");
    assert.equal(r.pages().length, count);
    await r.settle();
    assert.ok(r.view().jumpFailed, "the window says why");
    assert.equal(r.view().jumping, undefined);
    // A near jump is read back as any older page.
    assert.equal(r.engine.jumpTo(T, 4_700), "paging");
    assert.equal(r.pages().at(-1)!.before, 4_801);
  } finally {
    r.engine.stop();
  }
});

test("a jump still on its way when the line drops is asked again on the next", async () => {
  const r = rig();
  const all = store(5_000);
  try {
    opened(r, all);
    r.engine.jumpTo(T, 1_000);
    const lost = r.pages().at(-1)!;
    const inside = r.engine as unknown as { greet(): ClientFrame[]; resendJumps(): void };
    const greeting = inside.greet();
    assert.equal(greeting.filter((f) => f.t === "page").length, 0, "not before the welcome says the hub still reads windows");
    // The welcome says it does.
    inside.resendJumps();
    const again = r.pages().at(-1)!;
    assert.equal(again.around, 1_000);
    assert.notEqual(again.req, lost.req);
    r.read(serve(all, lost));
    await r.settle();
    assert.equal(r.run().detached, false, "the old line's answer is not waited for");
    r.read(serve(all, again));
    await r.settle();
    assert.equal(r.view().jumped, 1_000);

    // Dropped again, and the hub came back without windows: the jump says so, and nothing is asked.
    r.engine.jumpTo(T, 3_000);
    inside.greet();
    const count = r.pages().length;
    r.engine.windows = false;
    inside.resendJumps();
    await r.settle();
    assert.equal(r.pages().length, count);
    assert.ok(r.view().jumpFailed);
  } finally {
    r.engine.stop();
  }
});

// ------------------------------------------------------------------ the run itself

const big = (seq: number, block = seq) => text(seq, block, "x".repeat(20_000));
const frame = (after: number, pieces: Piece[], extra: Partial<Pieces> = {}): Pieces => ({ t: "pieces", thread: T, after, pieces, ...extra });

test("a run on screen stays within 4 MB, window and parked tail together, however often it jumps", () => {
  const threads = new Threads();
  threads.show(T, true);
  const within = (what: string) => {
    const run = threads.run(T)!;
    const total = run.bytes + (run.detached ? run.parkedTail!.bytes : 0);
    assert.ok(total <= BOUNDS.onScreen, `${what}: ${total} bytes held`);
    assert.ok(threads.memory() <= BOUNDS.onScreen, `${what}: memory ${threads.memory()}`);
  };
  let last = 2_000;
  const tail: Piece[] = [];
  for (let seq = 1_801; seq <= last; seq++) tail.push(big(seq));
  threads.takePieces(frame(1_800, tail, { live: true }));
  within("the live tail");
  for (let jump = 0; jump < 40; jump++) {
    // A window of 200 large pieces: 8 MB as sent.
    const at = 100 + jump * 37;
    const window: Piece[] = [];
    for (let seq = at - 100; seq < at + 100; seq++) window.push(big(seq + 1));
    threads.takeWindow(frame(at - 100, window, { window: true, has_older: true, has_newer: true }));
    within(`jump ${jump}`);
    assert.ok(threads.run(T)!.detached);
    // Live pieces into the parked tail.
    for (let n = 0; n < 30; n++) threads.takePiece(T, big(++last));
    within(`live after jump ${jump}`);
    // Older and newer pages from the window.
    const run = threads.run(T)!;
    const older: Piece[] = [];
    for (let seq = Math.max(1, run.after - 50); seq <= run.after; seq++) older.push(big(seq));
    if (older.length) threads.takeOlder(frame(older[0]!.seq - 1, older));
    within(`older after jump ${jump}`);
    const now = threads.run(T)!;
    if (now.detached) {
      const newer: Piece[] = [];
      for (let seq = now.last + 1; seq <= Math.min(now.last + 50, now.parkedTail!.after); seq++) newer.push(big(seq));
      threads.takeNewer(frame(now.last, newer));
      within(`newer after jump ${jump}`);
    }
    // The window keeps no gap: its first piece follows `after`.
    const kept = threads.run(T)!;
    if (kept.detached && kept.pieces.length) assert.equal(kept.pieces[0]!.first ?? kept.pieces[0]!.seq, kept.after + 1);
  }
  threads.jumpToLatest(T);
  within("the latest");
  assert.equal(threads.run(T)!.last, last, "no live piece lost");
});

test("taking back a block's words holds across windows and pages, both ways", () => {
  const threads = new Threads();
  threads.show(T, true);
  threads.takePieces(frame(900, [text(901, 90), text(1_000, 99)].map((p, i) => ({ ...p, ...(i ? { first: 902 } : {}) })), { live: true }));
  // A window whose block 7 has words, then a newer page that takes them back.
  threads.takeWindow(frame(60, [text(61, 7, "gone "), text(62, 8, "stays ")], { window: true, has_older: true, has_newer: true }));
  assert.equal(words(threads.run(T)!.pieces), "gone stays ");
  threads.takeNewer(frame(62, [{ seq: 63, at: 63, block: 7, retract: true }, text(64, 9, "after ")]));
  assert.equal(words(threads.run(T)!.pieces), "stays after ");
  // A window with a block's words taken back; the older page brings that block's words: they go too.
  threads.takeWindow(frame(300, [{ seq: 301, at: 301, block: 30, retract: true }, text(302, 31, "kept ")], { window: true, has_older: true, has_newer: true }));
  threads.takeOlder(frame(298, [text(299, 30, "taken "), text(300, 29, "older ")]));
  assert.equal(words(threads.run(T)!.pieces), "older kept ");
  // Text of one block across a newer page joins.
  threads.takeNewer(frame(302, [text(303, 31, "more ")]));
  assert.equal(threads.run(T)!.pieces.filter((p) => p.block === 31).length, 1);
  assert.equal(words(threads.run(T)!.pieces), "older kept more ");
});

test("off the screen, and on the device, a thread is its live tail", () => {
  const threads = new Threads();
  threads.show(T, true);
  threads.takePieces(frame(10, [text(11, 11), text(12, 12)], { live: true }));
  threads.takeWindow(frame(2, [text(3, 3)], { window: true, has_older: true, has_newer: true }));
  threads.takePiece(T, text(13, 13));
  const disk = threads.forDisk(threads.run(T)!);
  assert.deepEqual([disk.after, disk.last, disk.detached, disk.parkedTail], [10, 13, undefined, undefined]);
  threads.show(T, false);
  const run = threads.run(T)!;
  assert.deepEqual([run.after, run.last, run.detached], [10, 13, false]);
  // Loaded from a device that saved a window (an older build would not): never a window.
  const loaded = new Threads();
  loaded.load([{ ...run, thread: "thr_06F74686572000000000000000", detached: true, parkedTail: { after: 0, last: 0, pieces: [], bytes: 0 } }]);
  assert.equal(loaded.run("thr_06F74686572000000000000000")!.detached, undefined);
});

// ------------------------------------------------------------------ Review 1 (#18128)

test("the piece jumped to is in the view at the live tail, held, read back to, or read on into (P1-1)", async () => {
  // Held: the live run holds 400, the watch shows its last 200 joined; the piece is in the first half.
  {
    const r = rig();
    const all = store(5_000);
    try {
      opened(r, all, 400, 200);
      await r.settle();
      assert.ok(!holds(r.view(200).pieces, 4_650), "out of view before the jump");
      assert.equal(r.engine.jumpTo(T, 4_650), "held");
      assert.ok(holds(r.view(200).pieces, 4_650));
      assert.equal(r.view(200).jumped, 4_650);
      // Live pieces keep coming: the view still starts no later than it.
      for (let seq = 5_001; seq <= 5_300; seq++) r.read({ t: "piece", thread: T, p: text(seq, seq) });
      assert.ok(holds(r.view(200).pieces, 4_650));
    } finally {
      r.engine.stop();
    }
  }
  // Read back to.
  {
    const r = rig();
    const all = store(5_000);
    try {
      opened(r, all, 200, 200);
      await r.settle();
      assert.equal(r.engine.jumpTo(T, 4_500), "paging");
      r.read(serve(all, r.pages().at(-1)!));
      await r.settle();
      assert.equal(r.run().detached, false);
      assert.ok(holds(r.view(200).pieces, 4_500));
      assert.equal(r.view(200).jumped, 4_500);
    } finally {
      r.engine.stop();
    }
  }
  // Read on into the live tail: the view keeps the whole window that was on screen.
  {
    const r = rig();
    const all = store(5_000);
    try {
      opened(r, all, 200, 200);
      await r.settle();
      r.engine.jumpTo(T, 4_000);
      r.read(serve(all, r.pages().at(-1)!));
      await r.settle();
      assert.deepEqual([r.run().after, r.run().last], [3_900, 4_100]);
      r.engine.moreNewer(T);
      r.read(serve(all, r.pages().at(-1)!));
      await r.settle();
      assert.deepEqual([r.run().after, r.run().last], [3_900, 4_500]);
      assert.equal(r.engine.moreNewer(T), "paging");
      r.read(serve(all, r.pages().at(-1)!));
      await r.settle();
      assert.equal(r.run().detached, false, "joined the live tail");
      const w = r.view(200);
      assert.ok(holds(w.pieces, 4_500), "the piece the reader was on");
      assert.ok(holds(w.pieces, 3_901), "the window's first");
      assert.equal(w.pieces[w.pieces.length - 1]!.seq, 5_000);
      // Back to the latest: the view is the watch's last 200 again.
      r.engine.jumpToLatest(T);
      assert.equal(r.view(200).pieces.length, 200);
    } finally {
      r.engine.stop();
    }
  }
});

test("a near jump whose page misses a run that moved meanwhile steps again from where it is (P2-1)", async () => {
  const r = rig();
  const all = store(5_000);
  try {
    // The open brings 50: short of the watch, so a page is asked for at once.
    opened(r, all, 50, 200);
    await r.settle();
    const fill = r.pages().at(-1)!;
    assert.equal(fill.before, 4_951);
    assert.equal(r.engine.jumpTo(T, 4_800), "paging");
    const jump = r.pages().at(-1)!;
    assert.deepEqual([jump.before, jump.limit], [4_951, 250]);
    // The fill's page comes first and moves the run; the jump's page no longer fits it.
    r.read(serve(all, fill));
    r.read(serve(all, jump));
    await r.settle();
    const w = r.view(200);
    assert.equal(w.jumped, 4_800);
    assert.equal(w.jumping, undefined);
    assert.equal(w.jumpFailed, undefined);
    assert.ok(holds(w.pieces, 4_800));
  } finally {
    r.engine.stop();
  }
});

test("a jump that cannot be made says so, and one asked for before its thread came is made when it does (P2-2)", async () => {
  // Offline.
  {
    const r = rig();
    const all = store(5_000);
    try {
      opened(r, all);
      await r.settle();
      r.line.up = false;
      assert.equal(r.engine.jumpTo(T, 1_000), "offline");
      assert.equal(r.view().jumpFailed, "offline");
      r.line.up = true;
      assert.equal(r.engine.jumpTo(T, 1_000), "jumping");
      assert.equal(r.view().jumpFailed, undefined, "a later jump clears it");
    } finally {
      r.engine.stop();
    }
  }
  // Watched, then jumped into at once (a linked thread previewed at a match).
  {
    const r = rig();
    const all = store(5_000);
    try {
      r.engine.handle({ op: "sub", sub: 1, what: { thread: T, limit: 200 } });
      assert.equal(r.engine.jumpTo(T, 1_000), "pending");
      assert.equal(r.pages().length, 0);
      assert.equal(r.view().jumping, 1_000);
      r.read({ t: "pieces", thread: T, after: 4_800, pieces: join(all.slice(4_800)), live: true });
      await r.settle();
      const page = r.pages().at(-1)!;
      assert.equal(page.around, 1_000);
      r.read(serve(all, page));
      await r.settle();
      assert.equal(r.view(200).jumped, 1_000);
      assert.ok(holds(r.view(200).pieces, 1_000));
      // One asked for and then taken back is not made.
      r.engine.handle({ op: "sub", sub: 2, what: { thread: "thr_06F74686572000000000000000", limit: 200 } });
      assert.equal(r.engine.jumpTo("thr_06F74686572000000000000000", 10), "pending");
      r.engine.jumpToLatest("thr_06F74686572000000000000000");
      const count = r.pages().length;
      r.read({ t: "pieces", thread: "thr_06F74686572000000000000000", after: 0, pieces: join(store(5)), live: true });
      await r.settle();
      assert.equal(r.pages().length, count);
    } finally {
      r.engine.stop();
    }
  }
  // Not on screen: nothing.
  {
    const r = rig();
    try {
      assert.equal(r.engine.jumpTo(T, 1_000), "unknown");
    } finally {
      r.engine.stop();
    }
  }
});

test("live pieces coming into the parked tail never take the older pages a window just read (P2-3)", () => {
  const threads = new Threads();
  threads.show(T, true);
  const tail: Piece[] = [];
  for (let seq = 5_001; seq <= 5_100; seq++) tail.push(big(seq));
  threads.takePieces(frame(5_000, tail, { live: true }));
  const window: Piece[] = [];
  for (let seq = 1_001; seq <= 1_050; seq++) window.push(big(seq));
  threads.takeWindow(frame(1_000, window, { window: true, has_older: true, has_newer: true }));
  const older: Piece[] = [];
  for (let seq = 961; seq <= 1_000; seq++) older.push(big(seq));
  threads.takeOlder(frame(960, older, { has_older: true }));
  const read = { after: threads.run(T)!.after, first: threads.run(T)!.pieces[0]!.seq, count: threads.run(T)!.pieces.length };
  assert.equal(read.after, 960, "the older page was kept (the window gave way at its newer end)");
  let last = threads.run(T)!.parkedTail!.last;
  for (let n = 0; n < 200; n++) threads.takePiece(T, big(++last));
  const run = threads.run(T)!;
  assert.deepEqual({ after: run.after, first: run.pieces[0]!.seq, count: run.pieces.length }, read);
  assert.ok(run.bytes + run.parkedTail!.bytes <= BOUNDS.onScreen);
  assert.equal(run.parkedTail!.last, last);
});

test("a jump lands only on a piece it holds (m2), and an exact hub's older pages say when the start is reached (m3)", async () => {
  const r = rig();
  const all = store(5_000);
  try {
    opened(r, all, 200, 200);
    await r.settle();
    // Past the last piece, at the live tail.
    assert.equal(r.engine.jumpTo(T, 9_999), "missing");
    assert.equal(r.view(200).jumped, undefined);
    assert.ok(r.view(200).jumpFailed);
    // A window around a piece the thread does not have yet (it reads the last there are).
    r.engine.jumpTo(T, 1_000);
    r.read(serve(all, r.pages().at(-1)!));
    await r.settle();
    assert.equal(r.engine.jumpTo(T, 9_000), "missing");
    assert.equal(r.run().detached, false, "past the parked tail: the live tail");
    assert.equal(r.view(200).jumped, undefined);

    // An exact hub: an older page that reaches the start says nothing is left.
    r.threads.exactOlder = true;
    r.engine.jumpTo(T, 150);
    r.read(serve(all, r.pages().at(-1)!));
    await r.settle();
    assert.deepEqual([r.run().after, r.view(200).more], [50, true]);
    r.engine.handle({ op: "more", sub: 1, count: 200 });
    await r.settle();
    const older = r.pages().at(-1)!;
    assert.equal(older.before, 51);
    r.read(serve(all, older));
    await r.settle();
    assert.deepEqual([r.run().after, r.view(200).more], [0, false]);
    const count = r.pages().length;
    r.engine.handle({ op: "more", sub: 1, count: 200 });
    await r.settle();
    assert.equal(r.pages().length, count, "nothing more is asked for");
  } finally {
    r.engine.stop();
  }
});

// ------------------------------------------------------------------ Review 2 (#18237)

test("a jump past what the device kept, before the open's pieces come, waits for them (R2-1)", async () => {
  const r = rig();
  const all = store(5_300);
  try {
    // What the device kept of the thread: 4801..5000, not live.
    r.threads.load([{ thread: T, after: 4_800, last: 5_000, pieces: join(all.slice(4_800, 5_000)), bytes: 0, live: false, touched: 0 }]);
    r.engine.handle({ op: "sub", sub: 1, what: { thread: T, limit: 200 } });
    await r.settle();
    assert.equal(r.engine.jumpTo(T, 5_100), "pending");
    assert.equal(r.view(200).jumping, 5_100);
    assert.equal(r.view(200).jumpFailed, undefined);
    // The open brings what came since.
    r.read({ t: "pieces", thread: T, after: 5_000, pieces: join(all.slice(5_000)), live: true });
    await r.settle();
    const w = r.view(200);
    assert.equal(w.jumped, 5_100);
    assert.equal(w.jumping, undefined);
    assert.ok(holds(w.pieces, 5_100));
    // Live, and past the last: there is no such piece yet.
    assert.equal(r.engine.jumpTo(T, 9_999), "missing");
    assert.ok(r.view(200).jumpFailed);
  } finally {
    r.engine.stop();
  }
});

test("a jump parked by a line that dropped twice before a welcome is asked once the welcome comes (R2-2)", async () => {
  const r = rig();
  const all = store(5_000);
  try {
    opened(r, all);
    r.engine.jumpTo(T, 1_000);
    const inside = r.engine as unknown as { greet(): ClientFrame[]; resendJumps(): void };
    inside.greet();
    inside.greet();
    const count = r.pages().length;
    inside.resendJumps();
    assert.equal(r.pages().length, count + 1, "asked once");
    const again = r.pages().at(-1)!;
    assert.equal(again.around, 1_000);
    r.read(serve(all, again));
    await r.settle();
    assert.equal(r.view().jumped, 1_000);
  } finally {
    r.engine.stop();
  }
});

test("the view keeps the last piece jumped to while the next jump is on its way (n3), and lets it go once trimmed past (n1)", async () => {
  const r = rig();
  const all = store(5_000);
  try {
    opened(r, all, 400, 200);
    await r.settle();
    assert.equal(r.engine.jumpTo(T, 4_650), "held");
    r.engine.jumpTo(T, 1_000);
    assert.equal(r.view(200).jumping, 1_000);
    assert.ok(holds(r.view(200).pieces, 4_650), "no collapse while the window is on its way");
    r.engine.jumpToLatest(T);
    assert.equal(r.engine.jumpTo(T, 4_650), "held");
    // Live pieces trim the run past the anchor: the view is the watch's last 200 again.
    const one = 48 + "w4650 ".length * 2 + 32;
    r.threads.bounds = { ...r.threads.bounds, onScreen: one * 300 };
    r.read({ t: "piece", thread: T, p: text(5_001, 5_001) });
    assert.ok(r.run().after >= 4_650, `trimmed to ${r.run().after}`);
    const w = r.view(200);
    assert.equal(w.pieces.length, 200);
    assert.equal(w.jumped, undefined);
  } finally {
    r.engine.stop();
  }
});
