// Property tests (anomalyco/tear, `@anomaly/tear/pbt` under `node:test`) of a deliverable's revisions as the device
// keeps them, the real modules through the app's own TypeScript (`ts.mjs`):
//
//   - `deliverables/returnedEdits.ts`, stateful, across tabs: each tab its own copy of the module (its own signal and
//     its own `storage` listener, as each tab of the app has), one `localStorage` shared by all, and the `storage`
//     events a write sends the other tabs held until the property delivers them (a tab busy, frozen in the back, or
//     back from the back-forward cache), with tabs reloaded and storage left at or near its `MOST` bound by an earlier
//     session, so a few more dismissals let the oldest go. Held to:
//       - dismissal-monotonic: a deliverable's dismissal, once kept, is never taken back nor lowered (a later `seq`
//         only), by any tab's write, whatever that tab last heard; the tray (`heldEditsSummary`) never offers again
//         edits the member dismissed.
//       - lru-cap: storage keeps at most `MOST` (300) deliverables, and every one of the 300 dismissed last is kept.
//       - converges: once every event is delivered, every tab reads what storage keeps.
//   - `deliverables/replyQueue.ts`, stateful, several writers: two deliverables, the member writing, writing the same
//     words again, dropping and clearing while two Sends (the tray's and an ask's carry) are out at once, each with the
//     replies it took (`takeBatchReplies`), and the hub answers them in any order, takes or refuses. Held to: no reply
//     posted twice, none posted after it was withdrawn, none posted on another deliverable, and, once nothing is out,
//     the last words on a note posted or still waiting, and every reply that waits free for the next Send.
//   - `deliverables/surfaceModel.ts`: the revision badge, read-only, the first save state and the mount steps point at
//     a revision that is there, in its true place (head, older, proposed).
//
// `adapters/editSave.ts` is left out: it reads the page (`hostContext`, `localBytes`, timers) and is no pure module.
// `npm run test:pbt`; `PBT_PROFILE=nightly` runs 1,000 cases each.
//
// Coverage floors (`.cover`): tear 0.4.0 decides them as QuickCheck's checkCoverage does (Wilson bounds, z = 6.1094102,
// tolerance 0.9), extending an undecided run in batches of 100. Each floor is at most the Wilson lower bound, over 0.9,
// at 100 runs of three quarters of the lowest share seen across PBT_SEED=1..12 (default profile), so a run decides at
// its first 100 cases (no extension, nothing slower in CI) and only better at the nightly 1,000; the shares (min..max)
// are noted at each property. A label seen in a few percent of cases only (two answers out at once, taken out of order:
// 0..10%) holds no floor and is left uncovered; deliverables-v2-threaded-notes.test.mjs holds fixed cases of it.

import assert from "node:assert/strict";
import { copyFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";

import { load } from "./ts.mjs";

// ─────────────────────────────────────────────────────────────────────────────────────── returnedEdits across tabs

const KEY = "pill.dlv.returned";
const MOST = 300;

/** The module's own address (`__self`), so each tab imports a copy of its own beside it (its imports the same files). */
const first = await load("deliverables/returnedEdits", { "solid-js": 'import { createSignal } from "solid-js"; export const __self = import.meta.url;' });
const compiled = fileURLToPath(first.__self);
const { heldEditsSummary } = await load("deliverables/notes/notesModel");
let copies = 0;

/** One origin's `localStorage`: a write tells every other tab (`storage`), held until delivered. */
class Origin {
  constructor() {
    this.kept = new Map();
    this.tabs = [];
    this.writer = null;
  }
  get length() {
    return this.kept.size;
  }
  key(i) {
    return [...this.kept.keys()][i] ?? null;
  }
  getItem(k) {
    return this.kept.get(k) ?? null;
  }
  setItem(k, v) {
    // A full store (quota, private mode): refused, nothing written.
    if (this.full) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    const old = this.getItem(k);
    this.kept.set(k, String(v));
    if (old === String(v)) return;
    for (const t of this.tabs) if (t !== this.writer) t.events.push({ key: k, oldValue: old, newValue: String(v) });
  }
  removeItem(k) {
    this.kept.delete(k);
  }
  clear() {
    this.kept.clear();
  }
}

/** A tab: a copy of the module of its own, its window's `storage` listener, and the events still to reach it. */
async function openTab() {
  const listeners = [];
  const shows = [];
  globalThis.window = { addEventListener: (type, fn) => (type === "storage" ? listeners.push(fn) : type === "pageshow" && shows.push(fn)), removeEventListener() {} };
  const at = compiled.replace(/\.mjs$/, `__tab${++copies}.mjs`);
  copyFileSync(compiled, at);
  const mod = await import(pathToFileURL(at).href);
  delete globalThis.window;
  const tab = { mod, listeners, shows, events: [] };
  return tab;
}

/** What storage keeps, read as the module's own `parse` would (newest last). */
const storedMarks = (origin) => {
  try {
    const raw = JSON.parse(origin.getItem(KEY) ?? "[]");
    return new Map(raw.map(([d, v]) => [d, typeof v === "string" ? { revision: v, seq: 0 } : v]));
  } catch {
    return new Map();
  }
};

const DLVS = ["d0", "d1", "d2", "d3"];
/** One step across the tabs. */
const tabStep = gen.frequency([
  [5, gen.tuple(gen.constant("mark"), gen.int({ min: 0, max: 2 }), gen.constantFrom(...DLVS), gen.int({ min: 0, max: 6 }))],
  [4, gen.tuple(gen.constant("deliver"), gen.int({ min: 0, max: 2 }), gen.constantFrom("one", "all"), gen.constant(0))],
  [1, gen.tuple(gen.constant("reload"), gen.int({ min: 0, max: 2 }), gen.constant(""), gen.constant(0))],
  // A few more files at once (each its own dismissal).
  [1, gen.tuple(gen.constant("bulk"), gen.int({ min: 0, max: 2 }), gen.constant(""), gen.constant(5))],
]);

propTest(
  "returnedEdits across tabs: a dismissal is never taken back or lowered, storage keeps the newest 300, and every tab converges",
  // `kept`: dismissals an earlier session left in storage (none, or at or near the cap), so a few more go past it.
  property(gen.int({ min: 2, max: 3 }), gen.constantFrom(0, 297, MOST), gen.array(tabStep, { minLength: 1, maxLength: 14 }), async (n, kept, steps, cx) => {
    const origin = new Origin();
    globalThis.localStorage = origin;
    try {
      /** The member's dismissals, by deliverable: the highest seq dismissed, and the order they were last made in. */
      const dismissed = new Map();
      const order = [];
      if (kept) {
        for (let i = 0; i < kept; i++) (order.push(`old${i}`), dismissed.set(`old${i}`, 1));
        origin.kept.set(KEY, JSON.stringify(order.map((d) => [d, { revision: "rev_1", seq: 1 }])));
      }
      for (let i = 0; i < n; i++) origin.tabs.push(await openTab());
      let bulk = 0;
      let missedWrite = false;
      const mark = (tab, d, seq) => {
        // A tab that has not heard every write before its own: the write a stale tab makes.
        if (tab.events.length) missedWrite = true;
        origin.writer = tab;
        tab.mod.markEditsReturned(d, `rev_${seq}`, seq);
        origin.writer = null;
        const at = order.indexOf(d);
        // Let go past the cap since its last dismissal (MOST others dismissed after it): dismissed afresh from here.
        if (at >= 0 && order.length - at > MOST) dismissed.delete(d);
        dismissed.set(d, Math.max(dismissed.get(d) ?? -1, seq));
        if (at >= 0) order.splice(at, 1);
        order.push(d);
      };
      const deliver = (tab) => {
        const e = tab.events.shift();
        if (e) for (const fn of tab.listeners) fn(e);
      };
      for (const [op, t, d, x] of steps) {
        const tab = origin.tabs[t % n];
        if (op === "mark") mark(tab, d, x);
        else if (op === "deliver") {
          if (d === "all") while (tab.events.length) deliver(tab);
          else deliver(tab);
        } else if (op === "reload") origin.tabs[t % n] = await openTab();
        else if (op === "bulk") {
          // The member works through many files in one tab: one dismissal each.
          for (let i = 0; i < x; i++) mark(tab, `b${bulk++}`, 1);
        }

        // Storage: at most MOST kept; every one of the MOST dismissed last kept, at its highest seq.
        const stored = storedMarks(origin);
        assert.ok(stored.size <= MOST, `lru-cap: storage keeps ${stored.size} deliverables`);
        for (const d of order.slice(-MOST)) {
          const s = stored.get(d);
          assert.ok(s, `dismissal-monotonic: ${d}'s dismissal was taken back (among the ${MOST} dismissed last)`);
          assert.equal(s.seq, dismissed.get(d), `dismissal-monotonic: ${d} kept at seq ${s.seq}, dismissed up to ${dismissed.get(d)}`);
        }
        // The tray of a tab that has heard every write offers again none of the edits dismissed.
        for (const tb of origin.tabs) {
          if (tb.events.length) continue;
          for (const d of DLVS) {
            const upTo = dismissed.get(d);
            if (upTo === undefined || !order.slice(-MOST).includes(d)) continue;
            const held = { from: "rev_0", from_seq: 0, to: `rev_${upTo}`, to_seq: upTo, revisions: [`rev_${upTo}`] };
            assert.equal(heldEditsSummary(held, [], tb.mod.returnedRevision(d)), null, `dismissal-monotonic: a tab offers ${d}'s edits up to ${upTo} again`);
          }
        }
      }
      // Every event delivered: every tab reads what storage keeps.
      for (const tab of origin.tabs) while (tab.events.length) deliver(tab);
      const stored = storedMarks(origin);
      for (const tab of origin.tabs) {
        for (const d of new Set([...order.slice(-40), ...DLVS])) {
          assert.deepEqual(tab.mod.returnedRevision(d), stored.get(d) ?? null, `converges: a tab reads ${d} as ${JSON.stringify(tab.mod.returnedRevision(d))}, storage keeps ${JSON.stringify(stored.get(d))}`);
        }
      }
      if (missedWrite) cx.collect("a stale tab wrote");
      if (order.length > MOST) cx.collect("past the cap");
      if (steps.some(([op]) => op === "reload")) cx.collect("a tab reloaded");
    } finally {
      delete globalThis.localStorage;
    }
  })
    // A stale tab wrote 51..58%, past the cap 41..50%, a tab reloaded 38.8..51% (job_01MA6PGAXH84YK15FYZ8B8QKVA).
    .cover("a stale tab wrote", 17)
    .cover("past the cap", 12)
    .cover("a tab reloaded", 11),
);

propTest(
  "returnedEdits with squashed autosaves: a save after a dismissal is offered again, at the same number (a new id in its slot) or higher, and a dismissal hides exactly the run up to it",
  // The hub replaces a held autosave with the next in its slot (`squash`: a new id, the same seq) or gives it the next
  // (`append`); the member dismisses what the tray offers; a tab reloads. A save since the last dismissal is offered,
  // none otherwise, before and after a reload, and the mark is never lowered.
  property(
    gen.array(
      gen.frequency([
        [4, gen.constant("squash")],
        [2, gen.constant("append")],
        [3, gen.constant("dismiss")],
        [1, gen.constant("reload")],
      ]),
      { minLength: 1, maxLength: 16 },
    ),
    async (steps, cx) => {
      const origin = new Origin();
      globalThis.localStorage = origin;
      try {
        let tab = await openTab();
        origin.tabs = [tab];
        const d = "dsq";
        // The run starts after rev_b (seq 1); the member's first held save is rev_h1 at seq 2.
        let n = 1;
        let head = { id: "rev_h1", seq: 2 };
        let savedSinceDismiss = true;
        let squashedOffered = false;
        let lastMarkSeq = -1;
        const held = () => ({ from: "rev_b", from_seq: 1, to: head.id, to_seq: head.seq, revisions: [head.id] });
        for (const op of steps) {
          if (op === "squash" || op === "append") {
            head = { id: `rev_h${++n}`, seq: op === "squash" ? head.seq : head.seq + 1 };
            savedSinceDismiss = true;
          } else if (op === "dismiss") {
            origin.writer = tab;
            tab.mod.markEditsReturned(d, head.id, head.seq);
            origin.writer = null;
            savedSinceDismiss = false;
          } else {
            tab = await openTab();
            origin.tabs = [tab];
          }
          const mark = tab.mod.returnedRevision(d);
          const offered = heldEditsSummary(held(), [], mark);
          if (savedSinceDismiss) {
            assert.ok(offered, `squash-reoffered: a save after the dismissal (${JSON.stringify(mark)}) is hidden at ${JSON.stringify(head)}`);
            assert.equal(offered.toRevision, head.id);
            if (mark && mark.seq === head.seq) squashedOffered = true;
          } else assert.equal(offered, null, `dismissed: ${JSON.stringify(head)} offered again under ${JSON.stringify(mark)}`);
          if (mark) {
            assert.ok(mark.seq >= lastMarkSeq, `dismissal-monotonic: the mark went down to ${mark.seq} from ${lastMarkSeq}`);
            lastMarkSeq = mark.seq;
          }
        }
        if (squashedOffered) cx.collect("a squashed save offered again at the dismissed number");
      } finally {
        delete globalThis.localStorage;
      }
    },
  ),
);

propTest(
  "returnedEdits with a full store: a dismissal storage refused stays for the session, through other tabs' writes and a back-forward restore, and none is lowered",
  property(
    gen.array(
      gen.frequency([
        [5, gen.tuple(gen.constant("mark"), gen.int({ min: 0, max: 1 }), gen.constantFrom(...DLVS), gen.int({ min: 0, max: 6 }))],
        [2, gen.tuple(gen.constant("full"), gen.constant(0), gen.constant(""), gen.int({ min: 0, max: 1 }))],
        [3, gen.tuple(gen.constant("deliver"), gen.int({ min: 0, max: 1 }), gen.constant(""), gen.constant(0))],
        [2, gen.tuple(gen.constant("pageshow"), gen.int({ min: 0, max: 1 }), gen.constant(""), gen.int({ min: 0, max: 1 }))],
      ]),
      { minLength: 1, maxLength: 14 },
    ),
    async (steps, cx) => {
      const origin = new Origin();
      globalThis.localStorage = origin;
      try {
        const tabs = [await openTab(), await openTab()];
        origin.tabs = tabs;
        /** Each tab's own dismissals this session (the highest seq it dismissed), and what each tab last read. */
        const own = [new Map(), new Map()];
        const seen = [new Map(), new Map()];
        let refused = false;
        for (const [op, t, d, x] of steps) {
          const tab = tabs[t];
          if (op === "mark") {
            if (origin.full) refused = true;
            origin.writer = tab;
            tab.mod.markEditsReturned(d, `rev_${x}`, x);
            origin.writer = null;
            own[t].set(d, Math.max(own[t].get(d) ?? -1, x));
          } else if (op === "full") origin.full = x === 1;
          else if (op === "deliver") {
            const e = tab.events.shift();
            if (e) for (const fn of tab.listeners) fn(e);
          } else if (op === "pageshow") for (const fn of tab.shows) fn({ persisted: x === 1 });
          for (const i of [0, 1]) {
            for (const dl of DLVS) {
              const r = tabs[i].mod.returnedRevision(dl);
              // A tab reads at least as far as it dismissed this session, whether storage took it or not.
              const mine = own[i].get(dl);
              if (mine !== undefined) assert.ok(r && r.seq >= mine, `session-kept: tab ${i} reads ${dl} as ${JSON.stringify(r)}, dismissed up to ${mine}`);
              // And never less far than it read before.
              const before = seen[i].get(dl);
              if (before !== undefined) assert.ok(r && r.seq >= before, `dismissal-monotonic: tab ${i} read ${dl} at ${before}, now ${JSON.stringify(r)}`);
              if (r) seen[i].set(dl, r.seq);
            }
          }
        }
        if (refused) cx.collect("a store refused");
        if (steps.some(([op, , , x]) => op === "pageshow" && x === 1)) cx.collect("restored from the back-forward cache");
      } finally {
        delete globalThis.localStorage;
      }
    },
  )
    .cover("a store refused", 5)
    .cover("restored from the back-forward cache", 5),
);

// ─────────────────────────────────────────────────────────────────────────────────────── replyQueue, many writers

const R = await load("deliverables/replyQueue");
const settle = async () => {
  for (let i = 0; i < 24; i++) await Promise.resolve();
};
let trial = 0;

const NOTES = ["n1", "n2"];
const replyStep = gen.frequency([
  [4, gen.tuple(gen.constant("write"), gen.int({ min: 0, max: 1 }), gen.int({ min: 0, max: 1 }), gen.constant(0))],
  [1, gen.tuple(gen.constantFrom("again", "drop"), gen.int({ min: 0, max: 1 }), gen.int({ min: 0, max: 1 }), gen.constant(0))],
  [1, gen.tuple(gen.constant("clear"), gen.int({ min: 0, max: 1 }), gen.constant(0), gen.constant(0))],
  [5, gen.tuple(gen.constant("send"), gen.int({ min: 0, max: 1 }), gen.constant(0), gen.constant(0))],
  [3, gen.tuple(gen.constant("take"), gen.constant(0), gen.constant(0), gen.int({ min: 0, max: 3 }))],
  [2, gen.tuple(gen.constant("refuse"), gen.constant(0), gen.constant(0), gen.int({ min: 0, max: 3 }))],
]);

propTest(
  "replyQueue, many writers: two deliverables, two Sends at once answered in any order; no reply lost, doubled, posted after it was withdrawn or on another file",
  property(gen.array(replyStep, { minLength: 1, maxLength: 24 }), async (steps, cx) => {
    const t = ++trial;
    const D = [`dlv_${t}_a`, `dlv_${t}_b`];
    /** Batches out at the hub, any of which it answers next. */
    const out = [];
    /** Every reply the hub took: its deliverable, note and words. */
    const posted = [];
    const refused = [];
    /** What the member last wrote on each note (null: dropped or cleared). */
    const last = new Map();
    /** Words withdrawn while not on their way, and how many posts there were then. */
    const withdrawn = [];
    let words = 0;
    const key = (d, n) => `${d}/${n}`;
    const withdraw = (d, n) => {
      const w = R.queuedReplies(d).get(n);
      if (w !== undefined && !out.some((s) => s.d === d && s.taken.replies.some((r) => r.note === n && r.body === w))) withdrawn.push({ d, words: w, at: posted.length });
    };
    let concurrent = false;
    let outOfOrder = false;
    for (const [op, a, b, c] of steps) {
      const d = D[a];
      const n = NOTES[b];
      switch (op) {
        case "write": {
          withdraw(d, n);
          const w = `${key(d, n)} reply ${words++}`;
          R.queueReply(d, n, w);
          last.set(key(d, n), w);
          break;
        }
        case "again": {
          // The same words written again (an edit that changed nothing): never a second post, never lost.
          const w = R.queuedReplies(d).get(n);
          if (w !== undefined) R.queueReply(d, n, w);
          break;
        }
        case "drop":
          withdraw(d, n);
          R.queueReply(d, n, null);
          last.set(key(d, n), null);
          break;
        case "clear":
          for (const x of NOTES) withdraw(d, x), last.set(key(d, x), null);
          R.clearReplies(d);
          break;
        case "send": {
          // As every sender does: the replies that wait, taken for its one batch. One that takes none is not sent here.
          if (out.length) concurrent = true;
          const taken = R.takeBatchReplies(d);
          if (taken.replies.length) out.push({ d, taken });
          break;
        }
        case "take":
        case "refuse": {
          if (!out.length) break;
          const at = c % out.length;
          if (at !== 0) outOfOrder = true;
          const s = out.splice(at, 1)[0];
          if (op === "take") posted.push(...s.taken.replies.map((r) => ({ d: s.d, note: r.note, reply: r.body })));
          else refused.push(...s.taken.replies.map((r) => r.body));
          s.taken.done(op === "take");
          break;
        }
      }
      await settle();
      const dup = posted.find((p, i) => posted.findIndex((q) => q.reply === p.reply && q.d === p.d) !== i);
      assert.equal(dup, undefined, `no-dup: ${JSON.stringify(dup)} posted twice`);
      const late = withdrawn.find((x) => posted.slice(x.at).some((p) => p.d === x.d && p.reply === x.words));
      assert.equal(late, undefined, `never-after-withdrawn: ${JSON.stringify(late)}`);
      for (const p of posted) assert.ok(p.reply.startsWith(`${key(p.d, p.note)} `), `isolated: ${JSON.stringify(p)} posted where it was not written`);
      if (!out.length) {
        // Nothing out at the hub: no reply is still held by a Send, and the last words on every note were posted or wait.
        for (const x of D) assert.deepEqual(R.batchReplies(x).map((r) => r.note), [...R.queuedReplies(x).keys()], `let-go: a reply on ${x} is still held with nothing out`);
        for (const [k, w] of last) {
          if (w === null) continue;
          const [dd, nn] = k.split("/");
          assert.ok(posted.some((p) => p.d === dd && p.reply === w) || R.queuedReplies(dd).get(nn) === w, `no-lost: ${w}, the last written on ${k}, was neither posted nor kept`);
        }
      }
    }
    if (concurrent) cx.collect("two Sends at once");
    if (outOfOrder) cx.collect("answered out of order");
    if (refused.length) cx.collect("a reply refused");
    if (withdrawn.length) cx.collect("a reply withdrawn");
  })
    // A reply withdrawn 23..41%, two Sends at once 17..37%, a reply refused 10..17%.
    .cover("a reply withdrawn", 5)
    .cover("two Sends at once", 3)
    .cover("a reply refused", 1),
);

// ─────────────────────────────────────────────────────────────────────────────────────── surfaceModel revisions

const S = await load("deliverables/surfaceModel");
const STATES = ["committed", "proposed", "rejected", "superseded"];
const SAVE = ["saved", "saving", "unsaved", "conflict", "readonly", "proposed"];

/** A deliverable's revisions (numbered up from 1), its head (a committed one, or none said), and the one in view. */
const revisions = gen
  .tuple(gen.array(gen.constantFrom(...STATES), { minLength: 0, maxLength: 5 }), gen.int({ min: -1, max: 5 }), gen.int({ min: -1, max: 5 }), gen.bool(), gen.bool())
  .map(([states, headAt, viewAt, readOnly, archived]) => {
    const revs = states.map((state, i) => ({ id: `rev_${i + 1}`, seq: i + 1, state }));
    const committed = revs.filter((r) => r.state === "committed");
    const head = headAt < 0 || !committed.length ? undefined : committed[headAt % committed.length];
    const view = viewAt < 0 || !revs.length ? null : revs[viewAt % revs.length];
    return { revs, head, view, readOnly, archived, deliverable: { id: "dlv_1", archived, ...(head ? { head_revision: head.id } : {}) } };
  });

propTest(
  "surfaceModel: the badge, read-only, first save state and mount steps point at the revision in view, in its true place",
  property(revisions, gen.constantFrom(...SAVE), gen.constantFrom("code", "pdf"), (r, state, adapter, cx) => {
    const { revs, head, view, readOnly, archived, deliverable } = r;
    const latest = head?.seq ?? (revs.length ? revs.at(-1).seq : undefined);
    const label = S.revisionLabel(view, deliverable, latest);
    const ro = S.effectiveReadOnly(readOnly, view, deliverable);
    if (!view) {
      assert.equal(label, "", "no revision, no badge");
      assert.equal(ro, readOnly || archived, "no revision: read-only only when told or archived");
      cx.collect("no revision");
      return;
    }
    const isHead = !head || head.id === view.id;
    // The badge names the revision in view by its own number, and says latest only of a later one.
    const num = Number(/rev (\d+)/i.exec(label)?.[1]);
    assert.equal(num, view.seq, `the badge "${label}" names rev ${view.seq}`);
    if (view.state === "proposed") assert.equal(label, `Proposed rev ${view.seq}`);
    else if (isHead) assert.equal(label, `Rev ${view.seq}`, "the head reads as itself");
    else {
      assert.match(label, /^Viewing rev \d+/, "an older revision is never read as the head");
      const l = /latest is (\d+)/.exec(label);
      if (l) assert.ok(Number(l[1]) > view.seq && Number(l[1]) === latest, `latest ${l[1]} is a later revision`);
    }
    // Editable only on the committed head, unless told read-only or archived.
    assert.equal(ro, readOnly || archived || view.state !== "committed" || !isHead, `read-only on ${view.state} ${isHead ? "head" : "older"}`);
    assert.equal(S.initialSaveState(readOnly, view), view.state === "proposed" ? "proposed" : readOnly ? "readonly" : "saved");
    // Mounts: one key per adapter, file and revision; a new key remounts unless edits would be dropped.
    const keys = new Set(revs.map((x) => S.mountKey(adapter, deliverable.id, x.id)));
    assert.equal(keys.size, revs.length, "one mount key per revision");
    const here = S.mountKey(adapter, deliverable.id, view.id);
    assert.equal(S.mountStep(here, here, state), "keep");
    for (const other of revs) {
      if (other.id === view.id) continue;
      assert.equal(S.mountStep(here, S.mountKey(adapter, deliverable.id, other.id), state), S.isDirty(state) ? "hold" : "remount", "another revision: remount, or hold unsaved edits");
    }
    cx.collect(view.state === "proposed" ? "proposed in view" : isHead ? "head in view" : "older in view");
  })
    // Head in view 27..41%, no revision 21..43%, proposed in view 12..21%, older in view 9..27%.
    .cover("head in view", 6)
    .cover("no revision", 4)
    .cover("proposed in view", 1)
    .cover("older in view", 1),
);
