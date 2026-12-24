// Model tests (anomalyco/tear, `tear test`) of a deliverable beside a thread, each against the real store:
//
//   - `beside-file` (default): the file beside a thread (`thread/besideStore.ts`: `openBeside`, `leaveBeside`,
//     `closeBeside`, `setBesideView`, `setBesideCheck`) while the file beside runs its close steps (an Office save,
//     DL-2A R-5) that answer slowly, out of order, say stay, or throw; and Compare's other side set anew or cleared
//     (`deliverables/viewGuards.ts`, `replaceBefore`), which lets go of the copy it drew.
//       - no-stale-land: a file put beside (or taken away) by an older open or leave never lands over a newer one that
//         already landed (a slow save's answer reopening a file the member closed or replaced since).
//       - stay-keeps: an open or a leave whose close steps say stay, or throw, changes nothing.
//       - open-true-shows: an open that says it put the file beside has it beside.
//       - released-once: every address Compare drew and let go of is released exactly once, and the one drawn never.
//     Planted bug (`--plant-bug`): `leave-ignores-check`, a leave that takes the file away whatever its close steps say.
//
//   - `deliverable-replies`: the replies waiting on a deliverable's notes (`deliverables/replyQueue.ts`: `queueReply`,
//     `clearReplies`, and a send's `takeBatchReplies` with its `done`, as the tray's Send, an ask's answer and a new
//     thread's carry each take them) while sends are out: replies written, rewritten and dropped mid-send, a batch
//     refused, and a second Send while the first is out.
//       - no-dup: no reply is ever posted twice.
//       - no-lost: with nothing being sent, every reply the member last wrote on a note is posted or still waits.
//       - refused-stays: a refused reply stays queued.
//       - never-after-withdrawn: words the member dropped, cleared or wrote over before their turn are never posted.
//     Planted bug: `send-ignores-taken`, a send that reads the replies without taking them, so a second Send while the
//     first is out carries them again.
//
//   bash pill/scripts/tear-run.sh test pill/client/app/test/beside-deliverables.tear.ts --runs 200
//   bash pill/scripts/tear-run.sh test pill/client/app/test/beside-deliverables.tear.ts --plant-bug

import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";

import { load } from "./ts.mjs";

// The guards are pure; the machines' health (`files/explorer`) is no part of `replaceBefore`.
const { replaceBefore } = (await load("deliverables/viewGuards", { "../files/explorer": "const nodeOnline = () => true;" })) as typeof import("../src/deliverables/viewGuards");

type BesideStore = typeof import("../src/thread/besideStore.ts");
type ReplyQueue = typeof import("../src/deliverables/replyQueue.ts");

/** A trial's own copy of a store (its signals are module state): a fresh import, never the last trial's. */
let fresh = 0;
const freshBeside = () => import(`../src/thread/besideStore.ts?trial=${++fresh}`) as Promise<BesideStore>;
const freshReplies = () => import(`../src/deliverables/replyQueue.ts?trial=${++fresh}`) as Promise<ReplyQueue>;

/** Lets every continuation that is not waiting on the model run. */
const drain = async () => {
  for (let i = 0; i < 16; i++) await Promise.resolve();
};

// ──────────────────────────────────────────────────────────────────────────────────────────── beside-file

const BESIDE_BUG = "leave-ignores-check";
const T = "thr_1";
const FILES = ["d1", "d2", "d3"] as const;

type Beside = import("../src/thread/besideStore.ts").Beside;

/** A close step out: one call of the check, answered by the model. */
interface Pending {
  id: number;
  answer: (go: boolean) => void;
  fail: (err: unknown) => void;
}

/** An open or a leave in flight: the order it was asked in, and what it put beside (an open's own object). */
interface Op {
  seq: number;
  kind: "open" | "leave";
  put: Beside | null;
  done: boolean;
  result: boolean | null;
}

interface BesideApp {
  B: BesideStore;
  checks: Pending[];
  nextCheck: number;
  ops: Op[];
  seq: number;
  /** The newest intent whose change has landed (an open or leave answering, or a close at once). */
  landed: number;
  /** Compare's other side, as `DeliverableView` keeps it, and every address released. */
  other: { fileUrl: string } | null;
  urls: number;
  drawn: string[];
  released: string[];
  bug: boolean;
}

type BesideAct =
  | { op: "open"; file: string; view?: "expanded" | "compare" }
  | { op: "leave" }
  | { op: "close" }
  | { op: "view"; view: "expanded" | "compare" | null }
  | { op: "arm" }
  | { op: "disarm" }
  | { op: "answer"; at: number; how: "go" | "stay" | "throw" }
  | { op: "compare"; how: "new" | "same" | "clear" };

interface BesideReply {
  /** An op that answered in this step, and whether its change landed. */
  op: { seq: number; kind: "open" | "leave"; result: boolean } | null;
  changed: boolean;
  /** The newest intent landed before this step. */
  landedBefore: number;
  /** An open that said true: whether its own file is beside now. */
  shownOwn: boolean | null;
}

interface BesideSnap {
  file: string | null;
  view: string | null;
  checks: number;
  inFlight: number;
  drawn: string[];
  released: string[];
  other: string | null;
}

const besideHost = host<BesideApp, BesideAct, BesideReply, BesideSnap>({
  async open(ctx) {
    return {
      B: await freshBeside(),
      checks: [],
      nextCheck: 0,
      ops: [],
      seq: 0,
      landed: 0,
      other: null,
      urls: 0,
      drawn: [],
      released: [],
      bug: ctx.bug === BESIDE_BUG,
    };
  },
  async act(app, a) {
    const { B } = app;
    const before = B.besideOf(T);
    const landedBefore = app.landed;
    const settled = new Set(app.ops.filter((o) => o.done));
    const track = (kind: Op["kind"], put: Beside | null, p: Promise<boolean>) => {
      const op: Op = { seq: ++app.seq, kind, put, done: false, result: null };
      app.ops.push(op);
      void p.then((r) => ((op.done = true), (op.result = r)));
    };
    switch (a.op) {
      case "open": {
        const b: Beside = { target: { kind: "deliverable", id: a.file } as Beside["target"], ...(a.view ? { view: a.view } : {}) };
        track("open", b, B.openBeside(T, b));
        break;
      }
      case "leave":
        // The planted bug: the file goes whatever its close steps say.
        if (app.bug) track("leave", null, B.mayLeaveBeside(T).then(() => (B.closeBeside(T), true)));
        else track("leave", null, B.leaveBeside(T));
        break;
      case "close":
        B.closeBeside(T);
        app.landed = ++app.seq;
        break;
      case "view":
        B.setBesideView(T, a.view ?? undefined);
        break;
      case "arm":
        B.setBesideCheck(T, () => new Promise<boolean>((answer, fail) => app.checks.push({ id: app.nextCheck++, answer, fail })));
        break;
      case "disarm":
        B.setBesideCheck(T, null);
        break;
      case "answer": {
        const c = app.checks.splice(a.at, 1)[0];
        if (!c) break;
        if (a.how === "throw") c.fail(new Error("the save failed"));
        else c.answer(a.how === "go");
        break;
      }
      case "compare": {
        const was = app.other;
        const next = a.how === "clear" ? null : a.how === "same" && was ? { fileUrl: was.fileUrl } : { fileUrl: `blob:u${app.urls++}` };
        if (next && !app.drawn.includes(next.fileUrl)) app.drawn.push(next.fileUrl);
        replaceBefore({ read: () => app.other, write: (n) => (app.other = n), release: (url) => app.released.push(url) }, next);
        break;
      }
    }
    await drain();
    const answered = app.ops.filter((o) => o.done && !settled.has(o));
    const op = answered[0] ? { seq: answered[0].seq, kind: answered[0].kind, result: !!answered[0].result } : null;
    const now = B.besideOf(T);
    const changed = now !== before;
    if (op && changed) app.landed = Math.max(app.landed, op.seq);
    const own = answered[0];
    const shownOwn = own && own.kind === "open" && own.result ? now === own.put : null;
    app.ops = app.ops.filter((o) => !o.done);
    return { op, changed, landedBefore, shownOwn };
  },
  observe: (app) => {
    const b = app.B.besideOf(T);
    return {
      file: b ? (b.target as { id: string }).id : null,
      view: b?.view ?? null,
      checks: app.checks.length,
      inFlight: app.ops.length,
      drawn: [...app.drawn],
      released: [...app.released],
      other: app.other?.fileUrl ?? null,
    };
  },
});

export default test<BesideAct, undefined, { beside: typeof besideHost }>({
  id: "beside-file",
  description: "The file beside a thread follows the member's newest choice, whatever order its close steps answer in",
  maxSteps: 16,
  bug: BESIDE_BUG,
  hosts: { beside: besideHost },
  // Floors under what --runs 200 reaches on every seed (labels collected in `check`): a path that stops being reached
  // fails the run. Each is the lowest share across seeds 1..12, less 3 binomial SD at that share
  // (job_01MA6HVBJ1C14AWF3HF1SVGWBT); mean (min..max): a close step out 72% (65..78.5), opens racing 44.9%
  // (39.5..51), compare released 36% (28..42). tear 0.4.0 matches a `cover` key against labels collected without a
  // category, so a covered label is collected bare (`w.collect(label)`) in `check`.
  cover: {
    "a close step out": 54,
    "opens racing": 29,
    "compare released": 18,
  },
  choices(w): Choice<BesideAct>[] {
    const s = w.snapshots.beside;
    const out: Choice<BesideAct>[] = [
      ...FILES.map((file) => choice<BesideAct>({ op: "open", file }, 3)),
      choice<BesideAct>({ op: "open", file: "d1", view: "expanded" }, 1),
      choice<BesideAct>({ op: "leave" }, 3),
      choice<BesideAct>({ op: "close" }, 2),
      choice<BesideAct>({ op: "view", view: "compare" }, 1),
      choice<BesideAct>({ op: "view", view: null }, 1),
      choice<BesideAct>({ op: "arm" }, 3),
      choice<BesideAct>({ op: "disarm" }, 1),
      choice<BesideAct>({ op: "compare", how: "new" }, 1),
      choice<BesideAct>({ op: "compare", how: "same" }, 1),
      choice<BesideAct>({ op: "compare", how: "clear" }, 1),
    ];
    for (let at = 0; at < s.checks; at++) {
      out.push(choice<BesideAct>({ op: "answer", at, how: "go" }, 4), choice<BesideAct>({ op: "answer", at, how: "stay" }, 2), choice<BesideAct>({ op: "answer", at, how: "throw" }, 1));
    }
    return out;
  },
  act(w, a) {
    w.hosts.beside.send(a);
  },
  reply(w, sent, reply) {
    const r = reply as BesideReply;
    if (!r.op) return;
    if (!r.op.result) assert(!r.changed, "stay-keeps", `a ${r.op.kind} whose close steps said stay changed the file beside`);
    if (r.changed) assert(r.op.seq > r.landedBefore, "no-stale-land", `${r.op.kind} #${r.op.seq} landed over #${r.landedBefore}, asked after it`);
    if (r.shownOwn !== null) assert(r.shownOwn, "open-true-shows", `open #${r.op.seq} said true and its file is not beside`);
  },
  check(w) {
    const s = w.snapshots.beside;
    const gone = s.drawn.filter((u) => u !== s.other);
    expect([...s.released].sort(), "released-once").toEqual(gone.sort());
    w.collect(s.checks ? "a close step out" : "none out");
    w.collect(s.inFlight > 1 ? "opens racing" : "one at a time");
    if (s.released.length) w.collect("compare released");
  },
});

// ───────────────────────────────────────────────────────────────────────────────────── deliverable-replies

const REPLY_BUG = "send-ignores-taken";
const D = "dlv_1";
const NOTES = ["n1", "n2"] as const;

/** A batch out at the hub (`replies` on `deliverable.note_send_batch`, or an ask's answer), answered by the model. */
interface Send {
  replies: { note: string; reply: string }[];
  answer: () => void;
  fail: () => void;
}

interface Replies {
  R: ReplyQueue;
  out: Send[];
  /** Every reply the hub took, in order. */
  posted: string[];
  /** What the member last wrote on each note: a reply, or null (dropped, or cleared). */
  last: Record<string, string | null>;
  /** Replies refused by the hub, by words. */
  refused: string[];
  /**
   * Words the member dropped, cleared or wrote over while they were not on their way, and how many replies the hub
   * had taken then: never to be posted after that (a reply posted before it was withdrawn is no fault).
   */
  withdrawn: Withdrawn[];
  flushing: number;
  words: number;
  bug: boolean;
}

interface Withdrawn {
  words: string;
  /** `posted.length` when the words were withdrawn. */
  at: number;
}

type ReplyAct =
  | { op: "write"; note: string }
  | { op: "drop"; note: string }
  | { op: "clear" }
  | { op: "send" }
  | { op: "take" }
  | { op: "refuse" };

interface ReplySnap {
  queued: Record<string, string>;
  posted: string[];
  last: Record<string, string | null>;
  refused: string[];
  withdrawn: Withdrawn[];
  out: number;
  flushing: number;
}

const repliesHost = host<Replies, ReplyAct, null, ReplySnap>({
  async open(ctx) {
    return { R: await freshReplies(), out: [], posted: [], last: {}, refused: [], withdrawn: [], flushing: 0, words: 0, bug: ctx.bug === REPLY_BUG };
  },
  async act(app, a) {
    const { R } = app;
    /** The words waiting on `note` stop being the member's: withdrawn, unless they are already on their way. */
    const withdraw = (note: string) => {
      const words = R.queuedReplies(D).get(note);
      if (words !== undefined && !app.out.some((s) => s.replies.some((r) => r.note === note && r.reply === words))) app.withdrawn.push({ words, at: app.posted.length });
    };
    if (a.op === "write" || a.op === "drop") withdraw(a.note);
    if (a.op === "clear") for (const n of NOTES) withdraw(n);
    switch (a.op) {
      case "write": {
        const words = `${a.note} reply ${app.words++}`;
        R.queueReply(D, a.note, words);
        app.last[a.note] = words;
        break;
      }
      case "drop":
        R.queueReply(D, a.note, null);
        app.last[a.note] = null;
        break;
      case "clear":
        R.clearReplies(D);
        for (const n of NOTES) app.last[n] = null;
        break;
      case "send": {
        // One send, as the app's: the replies that wait go in its one batch, out at the hub until it answers. A batch
        // with no replies still goes (the drafts or the answer it carries), and still holds the line.
        app.flushing++;
        const settled = () => app.flushing--;
        if (app.bug) {
          // The planted bug: the replies read, never taken, so a second send meanwhile carries them again.
          const replies = R.batchReplies(D).map((r) => ({ note: r.note, reply: r.body }));
          app.out.push({
            replies,
            answer: () => {
              for (const r of replies) {
                app.posted.push(r.reply);
                if (R.queuedReplies(D).get(r.note) === r.reply) R.queueReply(D, r.note, null);
              }
              settled();
            },
            fail: () => (app.refused.push(...replies.map((r) => r.reply)), settled()),
          });
          break;
        }
        const taken = R.takeBatchReplies(D);
        const replies = taken.replies.map((r) => ({ note: r.note, reply: r.body }));
        // As every sender does: the batch let go in a `finally`, its replies sent only once the hub took it.
        app.out.push({
          replies,
          answer: () => {
            try {
              for (const r of replies) app.posted.push(r.reply);
            } finally {
              taken.done(true);
              settled();
            }
          },
          fail: () => {
            try {
              app.refused.push(...replies.map((r) => r.reply));
            } finally {
              taken.done(false);
              settled();
            }
          },
        });
        break;
      }
      case "take":
        app.out.shift()?.answer();
        break;
      case "refuse":
        app.out.shift()?.fail();
        break;
    }
    await drain();
    return null;
  },
  observe: (app) => ({
    queued: Object.fromEntries(app.R.queuedReplies(D)),
    posted: [...app.posted],
    last: { ...app.last },
    refused: [...app.refused],
    withdrawn: app.withdrawn.map((x) => ({ ...x })),
    out: app.out.length,
    flushing: app.flushing,
  }),
});

export const deliverableReplies = test<ReplyAct, undefined, { replies: typeof repliesHost }>({
  id: "deliverable-replies",
  description: "Replies on a deliverable's notes are posted once each and never lost to an edit or a second Send",
  maxSteps: 16,
  bug: REPLY_BUG,
  hosts: { replies: repliesHost },
  // Floors under what --runs 200 reaches on every seed (labels collected in `check`): a path that stops being reached
  // fails the run. Each is the lowest share across seeds 1..12, less 3 binomial SD at that share, held on seeds 13..24
  // (`tear-cover-calibrate.mjs`, job_01MAEQZ7TEZB2KJ0Y2XAPJ9VPA, the batch-send model of #36396 m-D); min..max: one
  // send 95.5..100, a reply withdrawn 95.5..99, a reply posted 73..82.5, two sends 49.5..60.5, a reply refused 14..21.5.
  // tear 0.4.0 matches a `cover` key against labels collected without a category, so a covered label is collected bare
  // (`w.collect(label)`) in `check`.
  cover: {
    "a reply withdrawn": 91,
    "one send": 91,
    "a reply posted": 63,
    "two sends": 38,
    "a reply refused": 6,
  },
  choices(w): Choice<ReplyAct>[] {
    const s = w.snapshots.replies;
    const out: Choice<ReplyAct>[] = [
      ...NOTES.map((note) => choice<ReplyAct>({ op: "write", note }, 3)),
      ...NOTES.map((note) => choice<ReplyAct>({ op: "drop", note }, 1)),
      choice<ReplyAct>({ op: "clear" }, 1),
      choice<ReplyAct>({ op: "send" }, 3),
    ];
    if (s.out) out.push(choice<ReplyAct>({ op: "take" }, 6), choice<ReplyAct>({ op: "refuse" }, 1));
    return out;
  },
  act(w, a) {
    w.hosts.replies.send(a);
  },
  check(w) {
    const s = w.snapshots.replies;
    const dup = s.posted.find((r, i) => s.posted.indexOf(r) !== i);
    assert(dup === undefined, "no-dup", `${dup} was posted twice`);
    // Only a post after the words were withdrawn counts: one the hub took before (then written over) is no fault.
    const late = s.withdrawn.find((x) => s.posted.slice(x.at).includes(x.words));
    assert(late === undefined, "never-after-withdrawn", `${late?.words} was posted after the member dropped, cleared or rewrote it`);
    for (const r of s.refused) if (!s.posted.includes(r) && Object.values(s.last).includes(r)) assert(Object.values(s.queued).includes(r), "refused-stays", `refused ${r} left the queue`);
    if (s.flushing === 0) {
      for (const [note, words] of Object.entries(s.last)) {
        if (words === null) continue;
        assert(s.posted.includes(words) || s.queued[note] === words, "no-lost", `${words}, the last written on ${note}, was neither posted nor kept`);
      }
    }
    w.collect(s.flushing > 1 ? "two sends" : s.flushing ? "one send" : "idle");
    if (s.posted.length) w.collect("a reply posted");
    if (s.refused.length) w.collect("a reply refused");
    if (s.withdrawn.length) w.collect("a reply withdrawn");
  },
});
