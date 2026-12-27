// A thread watched at its live tail keeps the first piece of the view it drew: live pieces add to the view's foot and
// never take its first piece away (the turn read would go from under the reader, and a view at its end would move as
// every piece came). `more` and older pages move the view's start back; the run's bound on screen, a run read afresh,
// and a jump to the latest start it again from the run's last pieces. Driven without a hub: the line's sends are kept,
// the hub's frames read in by hand, and the windows the engine posts to the page read back, each whole (`hydrateAfter`: a
// first window cut to its newest pieces is `switching.test.ts`'s).

import { test } from "node:test";
import assert from "node:assert/strict";

import { Engine } from "../src/engine.js";
import { BOUNDS, Threads } from "../src/threads.js";
import type { ClientFrame, HubFrame, Page, Piece } from "../src/frames.js";
import type { Window } from "../src/protocol.js";

const SIZE = { wire: 0, json: 0, heard: 0, readMs: 0 };
const T = "thr_01MAANCH0R0000000000000000";

/** A piece of its own block: no two join, so one stored piece is one joined piece. */
const piece = (seq: number): Piece => ({ seq, at: seq, block: seq, entry: { kind: "text", text: `p${seq}` } as never });
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => piece(from + i));

function rig(bounds = BOUNDS) {
  const sent: ClientFrame[] = [];
  const windows: Window[] = [];
  const post = (m: unknown) => {
    const msg = m as { op?: string; values?: Array<{ sub: number; value: unknown }> };
    if (msg.op !== "values") return;
    for (const v of msg.values ?? []) if (v.sub === 1 && v.value && typeof v.value === "object" && "pieces" in (v.value as object)) windows.push(v.value as Window);
  };
  const engine = new Engine({ url: "ws://127.0.0.1:1/", token: "t", post, offline: true, locks: null, saveEvery: 60_000, bounds, hydrateAfter: 0 });
  // `down`: the line drops what is sent (`send` says false), as a line gone between its drop and its close does.
  const line = { down: false };
  (engine.line as unknown as { send(f: ClientFrame): boolean }).send = (f) => {
    if (line.down) return false;
    sent.push(f);
    return true;
  };
  engine.ready = true;
  engine.windows = true;
  const read = (f: HubFrame) => (engine as unknown as { frame(f: HubFrame, s: typeof SIZE): void }).frame(f, SIZE);
  const pages = () => sent.filter((f): f is Page => f.t === "page");
  const settle = async () => {
    await Promise.resolve();
    await Promise.resolve();
    engine.flush();
  };
  const threads = (engine as unknown as { threads: Threads }).threads;
  const run = () => threads.run(T)!;
  const last = () => {
    const w = windows[windows.length - 1];
    assert.ok(w, "a window was posted");
    return w;
  };
  /** Live pieces, one by one, each told to the page. */
  const live = async (from: number, to: number) => {
    for (let seq = from; seq <= to; seq++) {
      read({ t: "piece", thread: T, p: piece(seq) });
      await settle();
    }
  };
  return { engine, sent, read, pages, settle, threads, run, last, live, windows, line };
}

/** Watched for `limit` joined pieces, opened live with stored pieces `after+1 ..= after+count`. */
async function opened(r: ReturnType<typeof rig>, after: number, count: number, limit = 200) {
  r.engine.handle({ op: "sub", sub: 1, what: { thread: T, limit } });
  r.read({ t: "pieces", thread: T, after, pieces: range(after + 1, after + count), live: true });
  await r.settle();
}

test("live pieces on a thread of 250 pieces never take the view's first piece away: it grows at its foot", async () => {
  const r = rig();
  try {
    await opened(r, 0, 250);
    const w0 = r.last();
    assert.equal(w0.pieces.length, 200, "the watch's last 200");
    assert.equal(w0.after, 50);
    assert.equal(w0.pieces[0]!.seq, 51);
    const before = r.pages().length;

    await r.live(251, 300);
    const afters = r.windows.slice(-50).map((w) => w.after);
    assert.deepEqual([...new Set(afters)], [50], "every window drawn as they came starts where the first did");
    const w = r.last();
    assert.equal(w.pieces[0]!.seq, 51, "its first piece kept");
    assert.equal(w.pieces.length, 250, "the live pieces added at its foot");
    assert.equal(w.last, 300);
    assert.equal(w.more, true);
    assert.equal(r.pages().length, before, "no page asked for by live pieces");
  } finally {
    r.engine.stop();
  }
});

test("`more` moves the view's start back by the page read in, once; live pieces after it keep that start", async () => {
  const r = rig();
  try {
    await opened(r, 1_000, 250);
    assert.equal(r.pages().length, 0, "held as many as the watch asks: no page");
    assert.equal(r.last().after, 1_050);
    await r.live(1_251, 1_280);
    assert.equal(r.last().after, 1_050, "anchored as live pieces came");

    r.engine.handle({ op: "more", sub: 1, count: 200 });
    await r.settle();
    assert.equal(r.pages().length, 1, "one page asked for");
    const page = r.pages()[0]!;
    assert.equal(page.before, 1_001);
    r.read({ t: "pieces", req: page.req, thread: T, after: 800, pieces: range(801, 1_000), has_older: true });
    await r.settle();
    const w = r.last();
    // The view showed 230 (from 1051): `more` asks for 200 before it, 430 in all (from 851).
    assert.equal(w.after, 850, "the view starts back by the 200 asked for, counted from what it showed");
    assert.equal(w.pieces.length, 430);
    assert.equal(r.pages().length, 1, "and no page after it: the run holds the watch's limit");

    await r.live(1_281, 1_320);
    assert.equal(r.last().after, 850, "live pieces keep that start");
    assert.equal(r.last().pieces.length, 470);
    assert.equal(r.pages().length, 1, "fill never pages for pieces the view grew by");
  } finally {
    r.engine.stop();
  }
});

test("a run short of the watch's limit is filled as it was: the page read in moves the view's start back, never forward", async () => {
  const r = rig();
  try {
    await opened(r, 1_000, 50);
    assert.equal(r.pages().length, 1, "short of 200: one page asked for");
    const page = r.pages()[0]!;
    r.read({ t: "pieces", req: page.req, thread: T, after: 600, pieces: range(601, 1_000), has_older: true });
    await r.settle();
    const w = r.last();
    // 450 held: the watch's last 200 (from 851), before where the live view started (1001): back, never forward.
    assert.equal(w.pieces.length, 200);
    assert.equal(w.after, 850);
    assert.equal(r.pages().length, 1, "no page after it");
    await r.live(1_051, 1_060);
    assert.equal(r.last().after, 850, "kept from there");
    assert.equal(r.last().pieces.length, 210);
  } finally {
    r.engine.stop();
  }
});

test("trimmed past the view's first piece (the run's bound on screen), the view is the whole run, and starts again there", async () => {
  // A piece of these is about 88 bytes as the run counts them: a bound of about 300.
  const r = rig({ ...BOUNDS, onScreen: 88 * 300 });
  try {
    await opened(r, 1_000, 250);
    assert.equal(r.last().after, 1_050);
    await r.live(1_251, 1_400);
    const run = r.run();
    assert.ok(run.after > 1_050, `the run trimmed past the view's first piece: ${run.after}`);
    const w = r.last();
    assert.equal(w.after, run.after, "the view is the whole run");
    assert.equal(w.pieces.length, run.pieces.length);
    assert.equal(w.pieces[0]!.seq, run.pieces[0]!.seq);
    assert.equal(w.last, 1_400);
    // And on from there: never short of the run, never past its foot.
    await r.live(1_401, 1_420);
    assert.equal(r.last().after, r.run().after);
    assert.equal(r.last().last, 1_420);
  } finally {
    r.engine.stop();
  }
});

test("the latest asked for: the watch's last pieces again; a run read afresh starts the view again too", async () => {
  const r = rig();
  try {
    await opened(r, 0, 250);
    await r.live(251, 300);
    assert.equal(r.last().after, 50);
    assert.equal(r.engine.jumpToLatest(T), false, "no window was jumped to");
    await r.settle();
    assert.equal(r.last().after, 100, "the last 200 again");
    assert.equal(r.last().pieces.length, 200);
    await r.live(301, 310);
    assert.equal(r.last().after, 100, "and kept from there");

    // A catch-up that does not follow on from the run: the run read afresh, from the hub's last pieces.
    r.read({ t: "pieces", thread: T, after: 5_000, pieces: range(5_001, 5_250), live: true });
    await r.settle();
    assert.equal(r.last().after, 5_050, "the watch's last 200 of the run read afresh");
    await r.live(5_251, 5_260);
    assert.equal(r.last().after, 5_050);
  } finally {
    r.engine.stop();
  }
});

test("a view held at its live tail grows to 200 past its limit with none taken, then is cut back in one step to 100 past it: bounded however long the thread runs", async () => {
  const r = rig();
  try {
    await opened(r, 0, 250);
    assert.equal(r.last().after, 50);
    const seen: Array<{ after: number; n: number }> = [];
    for (let seq = 251; seq <= 1_450; seq++) {
      await r.live(seq, seq);
      const w = r.last();
      seen.push({ after: w.after, n: w.pieces.length });
    }
    const most = Math.max(...seen.map((x) => x.n));
    assert.ok(most <= 400, `never more than 400 pieces posted: ${most}`);
    // The first 200 live pieces are all added at its foot: nothing taken from its front.
    assert.ok(seen.slice(0, 200).every((x) => x.after === 50), "no piece taken while it grows from 200 to 400");
    // After that, its front moves only in steps of 100 or more, never a piece at a time.
    const steps: number[] = [];
    for (let i = 1; i < seen.length; i++) if (seen[i]!.after !== seen[i - 1]!.after) steps.push(seen[i]!.after - seen[i - 1]!.after);
    assert.ok(steps.length >= 9, `cut back again and again over 1,200 live pieces: ${steps.length}`);
    assert.ok(steps.every((d) => d >= 100), `each cut takes 100 or more at once, never a sliding piece: ${JSON.stringify(steps)}`);
    // Each cut leaves 300; the 100 live pieces after it are all added with none taken.
    const cuts = seen.map((x, i) => (i > 0 && x.after !== seen[i - 1]!.after ? i : -1)).filter((i) => i > 0);
    for (const i of cuts) assert.equal(seen[i]!.n, 300, `cut back to 300 at live piece ${i}`);
    for (let k = 1; k < cuts.length; k++) assert.ok(cuts[k]! - cuts[k - 1]! >= 100, `100 pieces with none taken between cuts: ${cuts[k - 1]} -> ${cuts[k]}`);
  } finally {
    r.engine.stop();
  }
});

test("`more` on a view held past its limit moves its front back by what was asked at once, every time (3.5x its limit of live pieces)", async () => {
  const r = rig();
  try {
    await opened(r, 1_000, 250);
    await r.live(1_251, 1_950);
    const before = r.last();
    assert.ok(before.pieces.length > 200 && before.pieces.length <= 400, `held past its limit, bounded: ${before.pieces.length}`);
    const pages = r.pages().length;
    for (let i = 0; i < 2; i++) {
      const was = r.last();
      r.engine.handle({ op: "more", sub: 1, count: 200 });
      await r.settle();
      const w = r.last();
      assert.equal(w.after, was.after - 200, `more #${i + 1}: 200 back at once (${was.after} -> ${w.after})`);
      assert.equal(w.pieces.length, was.pieces.length + 200);
    }
    assert.equal(r.pages().length, pages, "held already: nothing to ask the hub for");
  } finally {
    r.engine.stop();
  }
});

test("`more` with the view's front near the run's start: what is held at once, and one page for the rest", async () => {
  const r = rig();
  try {
    await opened(r, 1_000, 250);
    await r.live(1_251, 1_400);
    assert.equal(r.last().after, 1_050);
    assert.equal(r.last().pieces.length, 350);
    r.engine.handle({ op: "more", sub: 1, count: 200 });
    await r.settle();
    assert.equal(r.last().after, 1_000, "the 50 held before it at once");
    assert.equal(r.pages().length, 1, "and a page asked for the rest");
    const page = r.pages()[0]!;
    assert.equal(page.before, 1_001);
    r.read({ t: "pieces", req: page.req, thread: T, after: 800, pieces: range(801, 1_000), has_older: true });
    await r.settle();
    assert.equal(r.last().after, 850, "200 before where it showed from (1051)");
    assert.equal(r.last().pieces.length, 550);
    assert.equal(r.pages().length, 1);
  } finally {
    r.engine.stop();
  }
});

test("a call at the view's front replaced by its result in place, then trimmed: the view is the run's front again, never past it", async () => {
  // Watched for 20 pieces (a view of 20 to 40). A text piece is 90 bytes as the run counts them, a call 144: a bound of
  // about 34 pieces.
  const r = rig({ ...BOUNDS, onScreen: 90 * 34 });
  const call = (seq: number, state: string): Piece => ({ seq, at: seq, block: "c1" as never, entry: { kind: "action", label: "cargo test", state } as never });
  try {
    r.engine.handle({ op: "sub", sub: 1, what: { thread: T, limit: 20 } });
    // 30 pieces, the call at the view's front (its last 20 start at 1011).
    r.read({ t: "pieces", thread: T, after: 1_000, pieces: [...range(1_001, 1_010), call(1_011, "running"), ...range(1_012, 1_030)], live: true });
    await r.settle();
    assert.equal(r.last().after, 1_010);
    assert.equal(r.last().pieces[0]!.seq, 1_011);
    // Its result: the same place, a later number.
    r.read({ t: "piece", thread: T, p: call(1_031, "done") });
    await r.settle();
    assert.equal(r.run().pieces[10]!.seq, 1_031, "replaced in place");
    assert.equal(r.last().pieces[0]!.seq, 1_031, "still the view's first piece");
    // Live pieces until the run lets go of its front, the call among it.
    await r.live(1_032, 1_060);
    const run = r.run();
    assert.ok(run.after >= 1_011 && !run.pieces.some((p) => p.seq === 1_031), `the run trimmed past the call: after ${run.after}`);
    assert.ok(run.pieces.length <= 40, `a run within the view's most: ${run.pieces.length}`);
    assert.equal(r.last().after, run.after, "the view starts where the run does, never past it");
    assert.equal(r.last().pieces[0]!.seq, run.pieces[0]!.seq);
    assert.equal(r.last().pieces.length, run.pieces.length);
  } finally {
    r.engine.stop();
  }
});

test("a reader scrolled up near the view's front: no cut lets go of the turn read, however many live pieces come; back at the end, cut back at once", async () => {
  const r = rig();
  try {
    await opened(r, 0, 250);
    assert.equal(r.last().after, 50);
    // The turn at the top of what is drawn starts at piece 60.
    r.engine.handle({ op: "reading", sub: 1, seq: 60 });
    await r.settle();
    const seen: Array<{ after: number; n: number }> = [];
    for (let seq = 251; seq <= 1_000; seq++) {
      await r.live(seq, seq);
      const w = r.last();
      seen.push({ after: w.after, n: w.pieces.length });
    }
    assert.ok(
      seen.every((x) => x.after < 60),
      `piece 60 never let go of while read: ${JSON.stringify(seen.filter((x) => x.after >= 60).slice(0, 3))}`,
    );
    assert.equal(r.last().pieces.length, 1_000 - r.last().after, "held whole from the reader's turn on");
    assert.ok(r.last().pieces.some((p) => p.seq === 60), "the reader's piece is in the view");

    // Back at the live end: the view held past its cap for the reader is cut back now, not at the next live piece.
    const posted = r.windows.length;
    r.engine.handle({ op: "reading", sub: 1, seq: null });
    await r.settle();
    assert.ok(r.windows.length > posted, "a window posted for the reader's return");
    assert.equal(r.last().pieces.length, 300, "cut back to 100 past the watch's limit");
    assert.equal(r.last().after, 700);
    await r.live(1_001, 1_050);
    assert.equal(r.last().after, 700, "and kept from there");
  } finally {
    r.engine.stop();
  }
});

test("a reader scrolled up mid-view: the cut stops at the reader's turn, the pieces above it may go", async () => {
  const r = rig();
  try {
    await opened(r, 0, 250);
    r.engine.handle({ op: "reading", sub: 1, seq: 120 });
    await r.settle();
    await r.live(251, 460);
    const w = r.last();
    // Over the cap (401 from piece 51) the cut back to 300 would start after 151; the reader is at 120: it stops there.
    assert.equal(w.after, 119, "cut as far as the reader's turn, no further");
    assert.equal(w.pieces[0]!.seq, 120, "the reader's piece first");
  } finally {
    r.engine.stop();
  }
});

test("seq 0, the whole history held: a reader at the thread's first turn keeps every piece from its start", async () => {
  const r = rig();
  try {
    await opened(r, 0, 150);
    assert.equal(r.last().after, 0, "the whole thread on screen");
    r.engine.handle({ op: "reading", sub: 1, seq: 1 });
    await r.settle();
    await r.live(151, 800);
    assert.equal(r.last().after, 0, "never cut from the thread's start while read there");
    assert.equal(r.last().pieces[0]!.seq, 1);
    assert.equal(r.last().pieces.length, 800);
    r.engine.handle({ op: "reading", sub: 1, seq: null });
    await r.settle();
    assert.equal(r.last().after, 500, "back at the end: cut back to 300");
  } finally {
    r.engine.stop();
  }
});

test("a piece jumped to on a live thread: the view is kept from it until the reader, having been there, is back at the end (bound 200..400 again)", async () => {
  const r = rig();
  try {
    await opened(r, 0, 250);
    assert.equal(r.engine.jumpTo(T, 20), "held");
    await r.settle();
    assert.equal(r.last().jumped, 20);
    assert.equal(r.last().after, 19, "kept from the piece jumped to");
    // A `reading` sent before the reader was walked to it (the old view's place, below it) leaves the anchor be.
    r.engine.handle({ op: "reading", sub: 1, seq: 230 });
    await r.settle();
    await r.live(251, 700);
    assert.equal(r.last().after, 19, "anchored: never cut under the piece jumped to");
    assert.equal(r.last().jumped, 20);
    // The reader at the piece, then back at the live end: the anchor is let go of.
    r.engine.handle({ op: "reading", sub: 1, seq: 20 });
    await r.settle();
    assert.equal(r.last().jumped, 20, "still there while read");
    r.engine.handle({ op: "reading", sub: 1, seq: null });
    await r.settle();
    assert.equal(r.last().jumped, undefined, "let go of");
    assert.equal(r.last().pieces.length, 300, "the watch's bound again: cut back to 300");
    await r.live(701, 900);
    const n = r.last().pieces.length;
    assert.ok(n >= 200 && n <= 400, `bounded as any view at its tail: ${n}`);
  } finally {
    r.engine.stop();
  }
});

test("a piece jumped to on a live thread, the reader scrolled on past it toward the tail: the anchor goes, the reader's turn is kept", async () => {
  const r = rig();
  try {
    await opened(r, 0, 250);
    r.engine.jumpTo(T, 20);
    await r.settle();
    r.engine.handle({ op: "reading", sub: 1, seq: 18 });
    await r.settle();
    await r.live(251, 600);
    assert.equal(r.last().after, 19, "kept from the piece jumped to");
    r.engine.handle({ op: "reading", sub: 1, seq: 300 });
    await r.settle();
    const w = r.last();
    assert.equal(w.jumped, undefined, "the anchor let go of");
    // Cut back to 300 (after 300) would take piece 300 away: the reader's turn holds it at 299.
    assert.equal(w.after, 299, "cut, but not past the reader");
    assert.equal(w.pieces[0]!.seq, 300, "the reader's piece kept");
  } finally {
    r.engine.stop();
  }
});

test("older pieces read in while the reader is up raise the watch's limit; back at the end it keeps to its own limit again (bound 200..400)", async () => {
  const r = rig();
  try {
    await opened(r, 0, 250);
    r.engine.handle({ op: "reading", sub: 1, seq: 60 });
    await r.settle();
    await r.live(251, 700);
    assert.equal(r.last().after, 59, "held from the reader's turn");
    // Show earlier, counted from the view the reader's turn held: the limit is raised past 600.
    r.engine.handle({ op: "more", sub: 1, count: 200 });
    await r.settle();
    assert.equal(r.last().after, 0, "the whole run on screen");
    await r.live(701, 900);
    assert.equal(r.last().after, 0, "kept as live pieces come (a limit the reader raised)");
    r.engine.handle({ op: "reading", sub: 1, seq: null });
    await r.settle();
    assert.equal(r.last().pieces.length, 300, "cut back to the watch's own bound");
    assert.equal(r.last().after, 600);
    await r.live(901, 1_200);
    const n = r.last().pieces.length;
    assert.ok(n >= 200 && n <= 400, `and kept to it: ${n}`);
  } finally {
    r.engine.stop();
  }
});

/** A hub's answer to a page, from a thread whose stored pieces are 1..`last` (one block each). */
function answer(page: Page, last: number): HubFrame {
  const limit = page.limit ?? 400;
  let from: number;
  let to: number;
  if (page.around !== undefined) {
    from = Math.max(1, page.around - Math.floor(limit / 2) + 1);
    to = Math.min(last, from + limit - 1);
  } else if (page.after !== undefined) {
    from = page.after + 1;
    to = Math.min(last, page.after + limit);
  } else {
    to = Math.min(last, (page.before ?? last + 1) - 1);
    from = Math.max(1, to - limit + 1);
  }
  return {
    t: "pieces",
    req: page.req,
    thread: T,
    after: from - 1,
    pieces: range(from, to),
    ...(from > 1 ? { has_older: true } : {}),
    ...(to < last ? { has_newer: true } : {}),
    ...(page.around !== undefined ? { window: true } : {}),
  } as HubFrame;
}

test("a thread closed and opened again, the same piece jumped to: a reader seen at it before never lets the new anchor go early", async () => {
  const r = rig();
  try {
    await opened(r, 0, 250);
    assert.equal(r.engine.jumpTo(T, 20), "held");
    r.engine.handle({ op: "reading", sub: 1, seq: 20 });
    await r.settle();
    // Closed (its last view let go of), then opened again and the same piece jumped to.
    r.engine.handle({ op: "unsub", sub: 1 });
    await r.settle();
    await opened(r, 0, 250);
    assert.equal(r.engine.jumpTo(T, 20), "held");
    await r.settle();
    assert.equal(r.last().jumped, 20);
    // A `reading` from where the old view was (below the piece), before the reader is walked to it: the anchor stays.
    r.engine.handle({ op: "reading", sub: 1, seq: 230 });
    await r.settle();
    await r.live(251, 700);
    assert.equal(r.last().jumped, 20, "the new anchor held: no reader has been seen at it since it was set");
    assert.equal(r.last().after, 19, "never cut under the piece jumped to");
  } finally {
    r.engine.stop();
  }
});

test("a window jumped to and read on newer into the live tail: kept from its first piece while read there, bounded again once the reader is at the end", async () => {
  const r = rig();
  let last = 2_250;
  try {
    await opened(r, 2_000, 250);
    assert.equal(r.engine.jumpTo(T, 1_000), "jumping");
    r.read(answer(r.pages().at(-1)!, last));
    await r.settle();
    assert.equal(r.last().detached, true, "a window away from the live tail");
    for (let i = 0; i < 10 && r.last().detached; i++) {
      assert.equal(r.engine.moreNewer(T), "paging");
      r.read(answer(r.pages().at(-1)!, last));
      await r.settle();
    }
    const joined = r.last();
    assert.equal(joined.detached, undefined, "read on into the live tail");
    const front = joined.after;
    // The reader at the window's first turn, live pieces coming: kept from there, no cut.
    r.engine.handle({ op: "reading", sub: 1, seq: front + 1 });
    await r.settle();
    await r.live(last + 1, last + 300);
    last += 300;
    assert.equal(r.last().after, front, "kept from the window's first piece while read there");
    // Back at the end: let go of, and cut back to the watch's bound.
    r.engine.handle({ op: "reading", sub: 1, seq: null });
    await r.settle();
    assert.equal(r.last().pieces.length, 300, "cut back to the watch's bound");
    assert.equal(r.last().after, last - 300);
  } finally {
    r.engine.stop();
  }
});

test("a jump on its way: the reader back at the end never lets go of the anchor the view is kept from", async () => {
  const r = rig();
  try {
    await opened(r, 2_000, 250);
    assert.equal(r.engine.jumpTo(T, 2_100), "held");
    r.engine.handle({ op: "reading", sub: 1, seq: 2_100 });
    await r.settle();
    // The next match, far back: asked for, not come yet.
    assert.equal(r.engine.jumpTo(T, 1_000), "jumping");
    await r.settle();
    r.engine.handle({ op: "reading", sub: 1, seq: null });
    await r.settle();
    await r.live(2_251, 2_700);
    assert.equal(r.last().jumping, 1_000, "still on its way");
    // Kept from the anchor, never cut back to the bound (300 from 2,401), as it would be once the anchor is let go of.
    assert.equal(r.last().after, 2_050, "the view still kept as the piece jumped to before kept it");
    assert.equal(r.last().pieces.length, 650);
  } finally {
    r.engine.stop();
  }
});

// R2b: a release asked for while a jump is on its way is looked at again when that jump fails. What asks for one in
// flight: `useThread`'s cleanup (`reading(null)` as a pane scrolled up is let go of, or switched to another thread), or a
// reader scrolled on past the anchor (`reading(seq > anchor)`, having been at it). A pane drawn at the end says no `null`
// while the window says `jumping` (Thread.tsx's `reading`): its `null` comes once the jump is over, and R2a takes it.

/** The jump to 2,100 landed and read there, then the next match (1,000, far back) asked for and on its way. */
async function jumpOnItsWay(r: ReturnType<typeof rig>) {
  await opened(r, 2_000, 250);
  assert.equal(r.engine.jumpTo(T, 2_100), "held");
  r.engine.handle({ op: "reading", sub: 1, seq: 2_100 });
  await r.settle();
  assert.equal(r.engine.jumpTo(T, 1_000), "jumping");
  const asked = r.pages().at(-1)!;
  assert.equal(asked.around, 1_000);
  await r.settle();
  return asked;
}

test("a jump on its way, the reader back at the end: the jump refused, the anchor is let go of and the view cut back to its bound", async () => {
  const r = rig();
  try {
    const asked = await jumpOnItsWay(r);
    r.engine.handle({ op: "reading", sub: 1, seq: null });
    await r.settle();
    await r.live(2_251, 2_700);
    assert.equal(r.last().after, 2_050, "kept from the anchor while the jump is on its way");
    r.read({ t: "failed", req: asked.req!, reason: "the hub's reads are full" });
    await r.settle();
    const w = r.last();
    assert.equal(w.jumpFailed, "the hub's reads are full");
    assert.equal(w.jumping, undefined);
    assert.equal(w.pieces.length, 300, "cut back to the watch's bound");
    assert.equal(w.after, 2_400);
    await r.live(2_701, 3_000);
    const n = r.last().pieces.length;
    assert.ok(n >= 200 && n <= 400, `bounded as any view at its tail: ${n}`);
  } finally {
    r.engine.stop();
  }
});

test("a jump on its way, the reader back at the end: a later jump that cannot be asked (offline) lets go of the anchor too", async () => {
  const r = rig();
  try {
    await jumpOnItsWay(r);
    r.engine.handle({ op: "reading", sub: 1, seq: null });
    await r.settle();
    await r.live(2_251, 2_700);
    assert.equal(r.last().after, 2_050);
    // The answer to the jump to 1,000 is stale once another is asked: only this one is on its way, and it is not.
    r.line.down = true;
    assert.equal(r.engine.jumpTo(T, 900), "offline");
    await r.settle();
    const w = r.last();
    assert.equal(w.jumpFailed, "offline");
    assert.equal(w.pieces.length, 300, "cut back to the watch's bound");
    assert.equal(w.after, 2_400);
  } finally {
    r.engine.stop();
  }
});

test("a jump on its way, the reader back at the end and then up at the anchor again: the jump refused, the anchor stays", async () => {
  const r = rig();
  try {
    const asked = await jumpOnItsWay(r);
    r.engine.handle({ op: "reading", sub: 1, seq: null });
    await r.settle();
    // Scrolled back up to the piece jumped to before the jump fails: the reader holds the anchor again.
    r.engine.handle({ op: "reading", sub: 1, seq: 2_100 });
    await r.settle();
    await r.live(2_251, 2_700);
    r.read({ t: "failed", req: asked.req!, reason: "the hub's reads are full" });
    await r.settle();
    const w = r.last();
    assert.equal(w.jumpFailed, "the hub's reads are full");
    // `jumped` went with the next jump asked (`jumpTo`); the anchor it set stays, the reader at it.
    assert.equal(w.after, 2_050, "still kept from the anchor: never cut under the piece jumped to");
    assert.equal(w.pieces.length, 650);
  } finally {
    r.engine.stop();
  }
});

test("a jump landed on a watch no reader has spoken on (a warmer's): a pane drawn at the end says so, and the anchor is let go of", async () => {
  const r = rig();
  try {
    await opened(r, 2_000, 250);
    // Landed while the watch was only kept (its `readSeq` never set): the view is kept from the piece.
    assert.equal(r.engine.jumpTo(T, 2_100), "held");
    await r.settle();
    await r.live(2_251, 2_700);
    assert.equal(r.last().after, 2_050, "kept from the anchor");
    assert.equal(r.last().jumped, 2_100);
    // A pane mounted at the live end tells the watch so: `null` to a watch already at `null`.
    r.engine.handle({ op: "reading", sub: 1, seq: null });
    await r.settle();
    assert.equal(r.last().jumped, undefined, "let go of");
    assert.equal(r.last().pieces.length, 300, "cut back to the watch's bound");
    assert.equal(r.last().after, 2_400);
    // The pane's own jump (Find stepping on a pane already drawn, which said `null` once): kept from the piece, as the
    // pane says nothing more until its reader is walked to it.
    assert.equal(r.engine.jumpTo(T, 2_500), "held");
    await r.settle();
    await r.live(2_701, 3_100);
    assert.equal(r.last().jumped, 2_500);
    // In the view already: it starts where it did (2,401), never cut back past the piece jumped to.
    assert.equal(r.last().after, 2_400, "never cut under the piece jumped to");
    assert.equal(r.last().pieces.length, 700);
  } finally {
    r.engine.stop();
  }
});

test("a jump on its way on a watch no reader has spoken on: a reading(null) in flight (a pane let go of, useThread's cleanup) never lets go of the anchor until the jump fails", async () => {
  const r = rig();
  try {
    await opened(r, 2_000, 250);
    assert.equal(r.engine.jumpTo(T, 2_100), "held");
    assert.equal(r.engine.jumpTo(T, 1_000), "jumping");
    const asked = r.pages().at(-1)!;
    await r.settle();
    r.engine.handle({ op: "reading", sub: 1, seq: null });
    await r.settle();
    await r.live(2_251, 2_700);
    assert.equal(r.last().after, 2_050, "kept while the jump is on its way");
    r.read({ t: "failed", req: asked.req!, reason: "refused" });
    await r.settle();
    assert.equal(r.last().jumpFailed, "refused");
    assert.equal(r.last().pieces.length, 300, "let go of: cut back to the watch's bound");
    assert.equal(r.last().after, 2_400);
  } finally {
    r.engine.stop();
  }
});
