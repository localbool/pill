// Model tests (anomalyco/tear, `tear test`) of the composer's live state machines, each against the real code:
//
//   - `at-once-echo` (default): the At once stepper's optimistic echo queue (`settings/atOnce.ts`, `AtOnceEcho`, the
//     one `kit/AtOnceStepper.tsx` runs) under a caller that saves to the hub (the Roles page): steps, clears and typed
//     numbers told while earlier saves are still out; the hub applying them in order, merging two into one, refusing
//     one, failing one; a value set elsewhere; the same row drawn again.
//       - converges: with nothing out, the field shows the caller's value.
//       - no-flicker: a save of ours coming back, in order and with nothing set elsewhere or refused since the last
//         step, never moves the field (it would end a press under way on the value it started from).
//       - settles: with nothing out, nothing told waits for its echo (a value left waiting would swallow a later change).
//     Planted bug (`--plant-bug`): `echo-matches-newest`, an echo matched against the newest told value instead of
//     the oldest (+ − + from 2: the first 3 takes the last, and the 2 after it resets the field).
//
//   - `composer-recall`: Up, Down and Escape through the member's own messages (`thread/composerHistory.ts`:
//     `collectThreadHistory`, `historyKey`, `historyMoved`, `prependOlder`, `mayEnter`) while messages arrive, older
//     pages load and the member types and moves the caret.
//       - draft-restored: leaving the history (Escape, Down past the newest) gives back the words being written.
//       - shows-snapshot: while browsing, the field holds the snapshot's message at `index`, whatever arrived since.
//       - history-clean: the history never holds a blank message or the same message twice in a row.
//     Planted bug: `down-drops-draft`, Down past the newest giving back an empty field.
//
//   - `queue-reorder`: the queued strip's moves (`thread/queuedOrder.ts`: `slotAt`, `stepTo`, `reorder`, `hubPlace`,
//     `movable`) told to a hub that applies them to the whole queue, rows hidden from the strip (drawn as sent)
//     keeping their places, while messages queue and leave.
//       - place-in-queue: the place told the hub (`hubPlace`) is always one in the queue with the row taken out.
//       - lands-as-shown: a move the strip makes, applied to the queue it was made against, gives the strip's order.
//       - hidden-keep-order: rows the strip does not show keep their order among themselves.
//     Planted bug: `hub-place-off-by-one`, the place told one short of the row it follows.
//
//   bash pill/scripts/tear-run.sh test pill/client/app/test/composer-stepper.tear.ts --runs 200
//   bash pill/scripts/tear-run.sh test pill/client/app/test/composer-stepper.tear.ts --plant-bug

import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";

import { load } from "./ts.mjs";

const AT = (await load("settings/atOnce")) as typeof import("../src/settings/atOnce");
const H = (await load("thread/composerHistory")) as typeof import("../src/thread/composerHistory");
const Q = (await load("thread/queuedOrder")) as typeof import("../src/thread/queuedOrder");

type Echo = InstanceType<typeof AT.AtOnceEcho>;

// ─────────────────────────────────────────────────────────────────────────────────────── at-once-echo

const ECHO_BUG = "echo-matches-newest";

/** The planted bug: an echo taken against the newest value told, not the oldest. */
class EchoMatchesNewest extends AT.AtOnceEcho {
  override heard(v: number | null): void {
    const self = this as unknown as { told: Array<{ v: number | null }>; heardValue: number | null; show: (v: number | null) => void };
    if (v === self.heardValue) return;
    self.heardValue = v;
    let at = -1;
    for (let i = self.told.length - 1; i >= 0; i--) if (self.told[i]!.v === v) (at = i), (i = -1);
    if (at >= 0) {
      self.told = self.told.slice(at + 1);
      return;
    }
    self.told = [];
    self.show(v);
  }
}

/** A save out at the hub: its value, and the answer it waits for. */
interface Save {
  id: number;
  v: number | null;
  applied: boolean;
  answer: (taken: unknown) => void;
  fail: (err: unknown) => void;
}

interface Stepper {
  echo: Echo;
  /** What the field shows (`shown`). */
  shown: number | null;
  /** The caller's value: the hub's, as sync draws it. */
  caller: number | null;
  /** Saves told and not answered yet, oldest first (applied or not). */
  out: Save[];
  next: number;
}

type EchoAct =
  | { op: "step"; by: 1 | -1 }
  | { op: "clear" }
  | { op: "type"; v: number }
  | { op: "apply" }
  | { op: "merge" }
  | { op: "answer" }
  | { op: "refuse" }
  | { op: "fail" }
  | { op: "elsewhere"; v: number | null }
  | { op: "redraw" };

interface EchoSnap {
  shown: number | null;
  caller: number | null;
  pending: (number | null)[];
  out: { v: number | null; applied: boolean }[];
}

/**
 * `quiet`: nothing but our own saves came back since the member's last step. `cleanFrom`: saves numbered below it were
 * out when something else happened (a value set elsewhere, a refusal, a failure): their coming back may move the field.
 */
interface EchoState {
  quiet: boolean;
  cleanFrom: number;
}

interface EchoReply {
  /** The save whose value came back (the newer of a merged pair), if any. */
  id: number | null;
  /** The number the next save gets: every save out now is below it. */
  nextId: number;
  before: number | null;
  after: number | null;
}

const echoHost = host<Stepper, EchoAct, EchoReply, EchoSnap>({
  open(ctx) {
    const app = { shown: 2, caller: 2, out: [], next: 0 } as unknown as Stepper;
    const Make = ctx.bug === ECHO_BUG ? EchoMatchesNewest : AT.AtOnceEcho;
    app.echo = new Make(
      () => app.caller,
      (v) => (app.shown = v),
    );
    return app;
  },
  act(app, a) {
    const before = app.shown;
    let id: number | null = null;
    /** The field's own step, then told (`AtOnceStepper`'s `change`, then `tell`). */
    const tell = (n: number | null) => {
      app.shown = n;
      app.echo.tell(n, (v) => new Promise((answer, fail) => app.out.push({ id: app.next++, v, applied: false, answer, fail })));
    };
    /** The hub's value drawn as the caller's: the stepper's effect on it. */
    const draw = (v: number | null) => {
      app.caller = v;
      app.echo.heard(v);
    };
    switch (a.op) {
      case "step":
        tell(app.shown === null ? (a.by > 0 ? 1 : null) : AT.steppedFrom(app.shown, a.by));
        break;
      case "clear":
        tell(null);
        break;
      case "type":
        tell(AT.keptNumber(String(a.v)));
        break;
      case "apply": {
        const s = app.out.find((x) => !x.applied);
        if (s) {
          s.applied = true;
          id = s.id;
          draw(s.v);
        }
        break;
      }
      case "merge": {
        // The hub takes the two oldest saves as one: the newer's value alone comes back.
        const open = app.out.filter((x) => !x.applied);
        if (open.length >= 2) {
          open[0]!.applied = true;
          open[1]!.applied = true;
          id = open[1]!.id;
          draw(open[1]!.v);
        }
        break;
      }
      case "answer": {
        const at = app.out.findIndex((x) => x.applied);
        if (at >= 0) app.out.splice(at, 1)[0]!.answer(true);
        break;
      }
      case "refuse": {
        const at = app.out.findIndex((x) => !x.applied);
        if (at >= 0) app.out.splice(at, 1)[0]!.answer(false);
        break;
      }
      case "fail": {
        const at = app.out.findIndex((x) => !x.applied);
        if (at >= 0) app.out.splice(at, 1)[0]!.fail(new Error("the line dropped"));
        break;
      }
      case "elsewhere":
        draw(a.v);
        break;
      case "redraw":
        draw(app.caller);
        break;
    }
    return { id, nextId: app.next, before, after: app.shown };
  },
  observe: (app) => ({
    shown: app.shown,
    caller: app.caller,
    pending: [...app.echo.pending],
    out: app.out.map((s) => ({ v: s.v, applied: s.applied })),
  }),
});

export default test<EchoAct, EchoState, { stepper: typeof echoHost }>({
  id: "at-once-echo",
  description: "The At once stepper never resets a press on its own echoes and always lands on the caller's value",
  maxSteps: 16,
  bug: ECHO_BUG,
  hosts: { stepper: echoHost },
  // Floors under what --runs 200 reaches on every seed (labels collected in `check`): a path that stops being reached
  // fails the run. Each is the lowest share across seeds 1..12, less 3 binomial SD at that share
  // (job_01MA6HVBJ1C14AWF3HF1SVGWBT); mean (min..max): one out 100% (100..100), two or more out 99.4% (98.5..100).
  // tear 0.4.0 matches a `cover` key against labels collected without a category, so a covered label is collected
  // bare (`w.collect(label)`) in `check`.
  cover: {
    "one out": 95,
    "two or more out": 95,
  },
  state: () => ({ quiet: true, cleanFrom: 0 }),
  choices(w): Choice<EchoAct>[] {
    const s = w.snapshots.stepper;
    const open = s.out.filter((x) => !x.applied).length;
    const out: Choice<EchoAct>[] = [
      choice<EchoAct>({ op: "step", by: 1 }, 4),
      choice<EchoAct>({ op: "step", by: -1 }, 4),
      choice<EchoAct>({ op: "clear" }, 1),
      choice<EchoAct>({ op: "type", v: 3 }, 1),
      choice<EchoAct>({ op: "elsewhere", v: 5 }, 1),
      choice<EchoAct>({ op: "redraw" }, 1),
    ];
    if (open) out.push(choice<EchoAct>({ op: "apply" }, 6), choice<EchoAct>({ op: "refuse" }, 1), choice<EchoAct>({ op: "fail" }, 1));
    if (open >= 2) out.push(choice<EchoAct>({ op: "merge" }, 1));
    if (s.out.some((x) => x.applied)) out.push(choice<EchoAct>({ op: "answer" }, 4));
    return out;
  },
  act(w, a) {
    if (a.op === "step" || a.op === "clear" || a.op === "type") w.state.quiet = true;
    w.hosts.stepper.send(a);
  },
  reply(w, sent, reply) {
    const a = sent.action as EchoAct;
    const r = reply as EchoReply;
    // Anything but our own saves coming back in order: what is out now may rightly move the field when it lands.
    if (a.op === "elsewhere" || a.op === "refuse" || a.op === "fail") {
      w.state.quiet = false;
      w.state.cleanFrom = r.nextId;
      return;
    }
    if ((a.op !== "apply" && a.op !== "merge") || r.id === null) return;
    if (r.id < w.state.cleanFrom) {
      // A save from before something else moved the field moves it again, and the field takes the hub's value as it
      // stands (its told values let go): what is out now may move it too when it lands.
      w.state.quiet = false;
      w.state.cleanFrom = r.nextId;
      return;
    }
    if (!w.state.quiet) return;
    assert(r.before === r.after, "no-flicker", `our own save ${r.id} coming back moved the field from ${r.before} to ${r.after}`);
  },
  check(w) {
    const s = w.snapshots.stepper;
    if (s.out.length === 0) expect(s.shown, "converges").toEqual(s.caller);
    if (s.out.length === 0) expect(s.pending, "settles").toEqual([]);
    w.collect(s.out.length >= 2 ? "two or more out" : s.out.length ? "one out" : "none out");
  },
});

// ───────────────────────────────────────────────────────────────────────────────────── composer-recall

const RECALL_BUG = "down-drops-draft";
const ME = "mem_me";
const WORDS = ["hi", "ship it", "hi", "  ", "again", "ok"] as const;
const DRAFTS = ["", "half a thought", "x"] as const;

type Caret = import("../src/thread/composerHistory").Caret;
type HistoryState = import("../src/thread/composerHistory").HistoryState;

interface Recall {
  /** The member's messages in the transcript, oldest first, numbered as pieces. */
  said: Array<{ seq: number; text: string }>;
  /** The older page the hub would give next (oldest first): messages before the transcript's first. */
  older: string[];
  state: HistoryState;
  field: string;
  /** Where the caret stands: at the field's start or its end (the field is one line). */
  caretAtEnd: boolean;
  /** The words being written when the history was entered (the model's own record, to check against). */
  draftAtEntry: string | null;
  bug: boolean;
}

type RecallAct =
  | { op: "type"; draft: string; atStart: boolean }
  | { op: "key"; key: "ArrowUp" | "ArrowDown" | "Escape" }
  | { op: "home" }
  | { op: "arrive"; text: string }
  | { op: "older" };

interface RecallSnap {
  history: string[];
  field: string;
  browsing: boolean;
  index: number;
  snapshot: string[];
  draftAtEntry: string | null;
}

const caretOf = (app: Recall): Caret => {
  const empty = app.field.length === 0;
  const atEnd = empty || app.caretAtEnd;
  const atStart = empty || !app.caretAtEnd;
  return { collapsed: true, empty, atStart, atFirstLine: true, atLastLine: true, atEnd };
};

const historyOf = (app: Recall) =>
  H.collectThreadHistoryPage({
    thread: "thr_1",
    member: ME,
    turns: app.said.map((m) => ({ kind: "me", key: `m${m.seq}`, text: m.text, from: { kind: "member", member: ME } }) as never),
  });

interface RecallReply {
  left: boolean;
  loaded: string | null;
  /** Leaving the history: the words being written when it was entered. */
  draft: string | null;
}

const recallHost = host<Recall, RecallAct, RecallReply | null, RecallSnap>({
  open(ctx) {
    return {
      said: [
        { seq: 10, text: "first" },
        { seq: 11, text: "second" },
      ],
      older: ["oldest", "older"],
      state: H.IDLE,
      field: "",
      caretAtEnd: true,
      draftAtEntry: null,
      bug: ctx.bug === RECALL_BUG,
    };
  },
  act(app, a) {
    switch (a.op) {
      case "type":
        app.field = a.draft;
        app.caretAtEnd = !a.atStart;
        app.state = H.historyMoved(app.state);
        return null;
      case "home":
        app.caretAtEnd = false;
        app.state = H.historyMoved(app.state);
        return null;
      case "arrive":
        app.said.push({ seq: (app.said.at(-1)?.seq ?? 0) + 1, text: a.text });
        return null;
      case "older": {
        // Up at the oldest asked for an older page: the hub's answer lands.
        if (!H.browsing(app.state) || app.state.index !== 0 || !app.older.length) return null;
        const page = app.older.splice(0);
        const step = H.prependOlder(app.state, page, 1);
        app.state = step.state;
        if (step.load) (app.field = step.load.text), (app.caretAtEnd = true);
        return null;
      }
      case "key": {
        const was = H.browsing(app.state);
        if (H.historyBlocked({ key: a.key }, { listing: false, editing: false, thread: true })) return null;
        const page = historyOf(app);
        if (!was && a.key === "ArrowUp" && page.items.length && H.mayEnter(caretOf(app))) app.draftAtEntry = app.field;
        let step = H.historyKey(app.state, a.key, caretOf(app), { history: page.items, draft: app.field, tagPicks: [], oldestSeq: page.oldestSeq });
        // The planted bug: Down past the newest gives back nothing of the draft.
        if (app.bug && a.key === "ArrowDown" && was && !H.browsing(step.state) && step.load) step = { ...step, load: { text: "", tagPicks: [] } };
        app.state = step.state;
        if (step.load) (app.field = step.load.text), (app.caretAtEnd = true);
        const left = was && !H.browsing(app.state);
        const draft = left ? app.draftAtEntry : null;
        if (left) app.draftAtEntry = null;
        return { left, loaded: step.load ? step.load.text : null, draft };
      }
    }
  },
  observe: (app) => ({
    history: historyOf(app).items,
    field: app.field,
    browsing: H.browsing(app.state),
    index: app.state.index,
    snapshot: [...app.state.snapshot],
    draftAtEntry: app.draftAtEntry,
  }),
});

export const composerRecall = test<RecallAct, undefined, { composer: typeof recallHost }>({
  id: "composer-recall",
  description: "Up/Down/Escape through the member's own messages never lose the draft or show a shifted message",
  maxSteps: 14,
  bug: RECALL_BUG,
  hosts: { composer: recallHost },
  // Floors under what --runs 200 reaches on every seed (labels collected in `check`): a path that stops being reached
  // fails the run. Each is the lowest share across seeds 1..12, less 3 binomial SD at that share
  // (job_01MA6HVBJ1C14AWF3HF1SVGWBT); mean (min..max): browsing 89% (85.5..92.5). tear 0.4.0 matches a `cover` key
  // against labels collected without a category, so a covered label is collected bare (`w.collect(label)`) in
  // `check`.
  cover: {
    browsing: 77,
  },
  choices(w): Choice<RecallAct>[] {
    const s = w.snapshots.composer;
    const out: Choice<RecallAct>[] = [
      choice<RecallAct>({ op: "key", key: "ArrowUp" }, 5),
      choice<RecallAct>({ op: "key", key: "ArrowDown" }, 4),
      choice<RecallAct>({ op: "key", key: "Escape" }, 1),
      choice<RecallAct>({ op: "home" }, 1),
      ...WORDS.map((text) => choice<RecallAct>({ op: "arrive", text }, 1)),
    ];
    if (!s.browsing) for (const draft of DRAFTS) out.push(choice<RecallAct>({ op: "type", draft, atStart: false }, 1), choice<RecallAct>({ op: "type", draft, atStart: true }, 2));
    if (s.browsing && s.index === 0) out.push(choice<RecallAct>({ op: "older" }, 2));
    return out;
  },
  act(w, a) {
    w.hosts.composer.send(a);
  },
  reply(w, sent, reply) {
    const r = reply as RecallReply | null;
    if (!r || !r.left) return;
    expect(r.loaded, "draft-restored").toEqual(r.draft ?? "");
  },
  check(w) {
    const s = w.snapshots.composer;
    if (s.browsing) {
      assert(s.index >= 0 && s.index < s.snapshot.length, "index-in-snapshot", `index ${s.index} of ${s.snapshot.length}`);
      expect(s.field, "shows-snapshot").toEqual(s.snapshot[s.index]);
    }
    assert(
      s.history.every((m, i) => m.trim() !== "" && (i === 0 || s.history[i - 1] !== m)),
      "history-clean",
      `history ${JSON.stringify(s.history)}`,
    );
    w.collect(s.browsing ? "browsing" : "writing");
  },
});

// ─────────────────────────────────────────────────────────────────────────────────────── queue-reorder

const QUEUE_BUG = "hub-place-off-by-one";

interface Queue {
  /** The hub's queue, in order. */
  all: string[];
  /** Rows the strip does not draw (drawn as sent already). */
  hidden: Set<string>;
  next: number;
  /** Ids queued and not taken since: what `all` must always be a permutation of. */
  live: Set<string>;
  bug: boolean;
}

type QueueAct =
  | { op: "queue" }
  | { op: "take" }
  | { op: "hide"; at: number }
  | { op: "drag"; from: number; top: number }
  | { op: "key"; from: number; step: -1 | 1 };

interface QueueSnap {
  all: string[];
  shown: string[];
  live: string[];
}

const shownOf = (q: Queue) => q.all.filter((id) => !q.hidden.has(id));

/** The hub's `thread.queued_move`: the message taken out of the whole queue and put back at `to`. */
const hubMove = (all: string[], id: string, to: number) => {
  const rest = all.filter((x) => x !== id);
  rest.splice(Math.max(0, Math.min(to, rest.length)), 0, id);
  return rest;
};

const ROW = 40;

interface QueueReply {
  /** The place told the hub, and how long the queue was. */
  place: number | null;
  queued: number;
  expected: string[];
  landed: string[];
  /** The rows the strip does not draw, in the hub's order, before and after the move. */
  hiddenBefore: string[];
  hiddenAfter: string[];
}

const hiddenOf = (q: Queue) => q.all.filter((id) => q.hidden.has(id));

const queueHost = host<Queue, QueueAct, QueueReply | null, QueueSnap>({
  open: (ctx) => ({ all: ["q0", "q1", "q2"], hidden: new Set<string>(), next: 3, live: new Set(["q0", "q1", "q2"]), bug: ctx.bug === QUEUE_BUG }),
  act(q, a) {
    switch (a.op) {
      case "queue": {
        const id = `q${q.next++}`;
        q.all.push(id);
        q.live.add(id);
        return null;
      }
      case "take": {
        const id = q.all.shift();
        if (id) (q.live.delete(id), q.hidden.delete(id));
        return null;
      }
      case "hide": {
        const id = q.all[a.at];
        if (id) q.hidden.add(id);
        return null;
      }
      case "drag":
      case "key": {
        const shown = shownOf(q);
        const from = a.from;
        const row = shown[from];
        if (!row || !Q.movable({ id: row }, null)) return null;
        const to = a.op === "drag" ? Q.slotAt(Q.clampTop(a.top, ROW, shown.length), ROW, shown.length) : Q.stepTo(from, a.step, shown.length);
        if (to === null) return null;
        const expected = Q.reorder(shown, row, to);
        const hiddenBefore = hiddenOf(q);
        const queued = q.all.length;
        let place = Q.hubPlace(q.all, shown, row, to);
        if (place === null) return { place, queued, expected, landed: shown, hiddenBefore, hiddenAfter: hiddenBefore };
        if (q.bug && place > 0) place -= 1;
        q.all = hubMove(q.all, row, place);
        return { place, queued, expected, landed: shownOf(q), hiddenBefore, hiddenAfter: hiddenOf(q) };
      }
    }
  },
  observe: (q) => ({ all: [...q.all], shown: shownOf(q), live: [...q.live].sort() }),
});

export const queueReorder = test<QueueAct, undefined, { queue: typeof queueHost }>({
  id: "queue-reorder",
  description: "A queued message moved in the strip lands where the strip put it, the hidden rows and the rest kept",
  maxSteps: 14,
  bug: QUEUE_BUG,
  hosts: { queue: queueHost },
  // Floors under what --runs 200 reaches on every seed (labels collected in `check`): a path that stops being reached
  // fails the run. Each is the lowest share across seeds 1..12, less 3 binomial SD at that share
  // (job_01MA6HVBJ1C14AWF3HF1SVGWBT); mean (min..max): rows hidden 73.7% (66.5..76.5). tear 0.4.0 matches a `cover`
  // key against labels collected without a category, so a covered label is collected bare (`w.collect(label)`) in
  // `check`.
  cover: {
    "rows hidden": 56,
  },
  choices(w): Choice<QueueAct>[] {
    const s = w.snapshots.queue;
    const n = s.shown.length;
    const out: Choice<QueueAct>[] = [choice<QueueAct>({ op: "queue" }, 2), choice<QueueAct>({ op: "take" }, 1)];
    for (let at = 0; at < s.all.length; at++) out.push(choice<QueueAct>({ op: "hide", at }, 1));
    for (let from = 0; from < n; from++) {
      for (const top of [-ROW, 0, ROW * 0.4, ROW * 0.6, ROW * 1.5, ROW * 2, ROW * 9]) out.push(choice<QueueAct>({ op: "drag", from, top }, 1));
      out.push(choice<QueueAct>({ op: "key", from, step: -1 }, 1), choice<QueueAct>({ op: "key", from, step: 1 }, 1));
    }
    return out;
  },
  act(w, a) {
    w.hosts.queue.send(a);
  },
  reply(w, sent, reply) {
    const r = reply as QueueReply | null;
    if (!r) return;
    if (r.place !== null) assert(Number.isInteger(r.place) && r.place >= 0 && r.place <= r.queued - 1, "place-in-queue", `place ${r.place} told for a queue of ${r.queued}`);
    expect(r.landed, "lands-as-shown").toEqual(r.expected);
    expect(r.hiddenAfter, "hidden-keep-order").toEqual(r.hiddenBefore);
  },
  check(w) {
    const s = w.snapshots.queue;
    // The model's own bookkeeping (its `hubMove`), not the code's: a broken harness would show here first.
    expect([...s.all].sort(), "model-sane").toEqual(s.live);
    w.collect(s.all.length > s.shown.length ? "rows hidden" : "all shown");
  },
});
