// A long thread put on screen comes in two: its newest turns at once (`Window.hydrating`, with `more` and not `loading`:
// nothing was asked of the hub), the whole window a moment later (`Engine.firstPaint`). What waits for a thread to be
// read waits for the whole of it: the reader's place put back (a turn above the newest ones was not found, and the scroll
// alone put back), older pieces read in on their own, a run looked for by its address, the hub's first page of the
// member's messages, the end of the thread's opening, and the count the background tray starts from. "Loading earlier…"
// is said of neither. No page: the pure parts, and `toReading` as Thread.tsx has it, its surroundings handed in.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { SYNC_FRAMES, load } from "./ts.mjs";

const { autoMore, newPager } = await load("thread/autoMore");
const { OPEN_MS, OPEN_WHOLE_MS } = await load("thread/follow");
const B = await load("thread/blocks", SYNC_FRAMES);
const THREAD = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/thread/Thread.tsx"), "utf8");

const first = { after: 160, pieces: Array.from({ length: 40 }), more: true, live: true, loading: false, hydrating: true };
const whole = { after: 20, pieces: Array.from({ length: 180 }), more: true, live: true, loading: false };

/** An expression or function of Thread.tsx, from `head` to `tail`, run with `deps` for what it reads around it. */
function taken(head, tail, deps) {
  const from = THREAD.indexOf(head);
  assert.ok(from >= 0 && THREAD.indexOf(head, from + 1) < 0, `Thread.tsx has one ${head}`);
  const code = THREAD.slice(from + head.length, THREAD.indexOf(tail, from) + tail.length).replace(/;\s*$/, "");
  const js = ts.transpileModule(`const out = ${code};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(deps), `${js}; return out;`)(...Object.values(deps));
}

/** `toReading` over windows that come one a frame, each with its turns' keys: where the reader was put. */
async function putBack(frames, reading) {
  let at = 0;
  const did = { walked: null, noted: [], end: false };
  const now = () => frames[Math.min(at, frames.length - 1)];
  const scroller = { isConnected: true, scrollTop: 0, querySelector: () => null };
  const frame = async () => void at++;
  const until = async (done, live) => {
    while (live() && at < 20) {
      if (done()) return true;
      await frame();
    }
    return done();
  };
  const toReading = taken("const toReading = ", "\n  };\n", {
    scroller,
    until,
    frame,
    untrack: (f) => f(),
    window: () => now().window,
    turns: () => now().keys.map((key) => ({ key })),
    follow: { stuck: false, noteTop: (top) => did.noted.push(top) },
    own: () => false,
    list: { scrolled() {} },
    toTheEnd: () => void (did.end = true),
    walkTo: async (i, key) => ((did.walked = [i, key]), null),
    READING_SETTLE_MS: 0,
    READING_STILL_FRAMES: 0,
  });
  await toReading(reading);
  return { ...did, at };
}

test("Back to a thread no longer kept: the reader's place waits for the whole window, and its turn is found", async () => {
  const reading = { key: "t30", offset: -40, top: 5200 };
  const did = await putBack([{ window: undefined, keys: [] }, { window: first, keys: ["t170", "t190"] }, { window: whole, keys: ["t30", "t90", "t170", "t190"] }], reading);
  assert.deepEqual(did.walked, [0, "t30"], "walked to the turn read, in the whole window");
  assert.equal(did.at, 2, "once it is in");
  // A window that comes whole, as one still kept does, is not waited on.
  const kept = await putBack([{ window: whole, keys: ["t30", "t170"] }], reading);
  assert.deepEqual([kept.walked, kept.at], [[0, "t30"], 0]);
  // A turn the whole window lacks still takes the scroll as it was.
  const gone = await putBack([{ window: first, keys: ["t170"] }, { window: whole, keys: ["t90", "t170"] }], reading);
  assert.deepEqual([gone.walked, gone.noted, gone.end], [null, [5200], false]);
});

test("older pieces are not asked for on their own until the window is whole, and none of the pages it may ask is spent", () => {
  const p = newPager();
  assert.equal(autoMore(p, 0, first, 0), false);
  assert.deepEqual(p, newPager());
  assert.equal(autoMore(p, 0, whole, 0), true);
});

test("the background tray starts from the whole window's count", () => {
  const ready = (window) => B.trayReadyOf({ window, row: {}, jobs: true, threads: true });
  assert.deepEqual([ready(first), ready(whole)], [false, true]);
});

test("\"Loading earlier…\" is said of neither window, only of older pieces asked for", () => {
  const says = (w) => taken("const loading = ", "\n  };\n", { window: () => w })();
  assert.deepEqual([says(first), says(whole), says({ ...whole, loading: true })], [false, false, true]);
});

test("a run looked for by its address and the hub's first page wait for the whole window", () => {
  const look = (w) => taken("const runLook = createMemo(", "\n  }", { window: () => w, runParam: () => "r", addressed: () => true, runNow: () => null })();
  assert.deepEqual([look(first), look(whole), look({ ...whole, more: false })], ["", "more:20", "none"]);
  assert.match(THREAD, /const wanted = painted\(\) && !parked\(\) && messageable\(\) && startUnloaded\(w\) && !w!\.hydrating && status\(\)\?\.line !== "offline";/);
});

test("a thread opens OPEN_MS after its first turns, the whole window in by then, and no sooner than OPEN_WHOLE_MS after it", () => {
  /** When (ms) the thread has opened, its window told as `[at, window]`. */
  const opensAt = (told) => {
    let at = 0;
    const opened = [];
    let read, then;
    let w;
    // One block, so what it keeps between two windows (`turnsIn`) is kept here too.
    const code = THREAD.slice(THREAD.indexOf("  let turnsIn: number | undefined;"));
    const js = ts.transpileModule(code.slice(0, code.indexOf("\n  );\n") + 6), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    new Function("window", "createEffect", "follow", "performance", "OPEN_MS", "OPEN_WHOLE_MS", js)(
      () => w,
      (a, b) => ((read = a), (then = b)),
      { opened: (ms) => opened.push(at + ms) },
      { now: () => at },
      OPEN_MS,
      OPEN_WHOLE_MS,
    );
    let was;
    for (const [when, window] of told) {
      (at = when), (w = window);
      const has = read();
      if (has !== was) then((was = has));
    }
    return opened;
  };
  const loading = { ...whole, loading: true };
  assert.deepEqual(opensAt([[0, undefined], [100, whole]]), [1100], "come whole: from then");
  assert.deepEqual(opensAt([[0, undefined], [100, first]]), [], "never before the whole of it is in");
  assert.deepEqual(opensAt([[0, undefined], [100, first], [400, whole]]), [1100], "from its first turns, not from the whole");
  assert.deepEqual(opensAt([[0, undefined], [100, first], [900, whole]]), [1400], "a moment is left once the whole is in, however late");
  assert.deepEqual(opensAt([[0, whole], [5000, loading], [5200, whole]]), [1000, 6200], "loaded anew, it is counted anew");
});
