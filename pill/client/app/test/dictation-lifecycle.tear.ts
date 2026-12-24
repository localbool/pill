// A model test (anomalyco/tear, `tear test`) of one recording at a time (`dictation/session.ts`, `createSession`), the
// real module with its browser and hub handed in, all answered by the model: the microphone granted, refused or late,
// a capture that starts (streamed), says it cannot (null) or throws (the recorder records then), the recorder's last
// piece and its stop coming late or empty, a recorder that refuses to start (`start` throws), one that ends by an error
// (its last piece and stop following, or neither: WebKit, on a failed start or a back/forward-cache suspend), the hub's
// answer (`Heard`: words, nothing, a refusal, setup needed, a throw) coming after a cancel, a restart or the member
// moving to another thread, and a manual clock for the warm.
//
// Two threads' composers, `thr_a` and `thr_b`, one on screen at a time (`App.tsx` keys `ThreadPane` by the thread, so
// a switch unmounts the composer and its `VoiceButton`, whose cleanup cancels a recording that is its mic's, as
// `VoiceButton.tsx` does). Each press is the mic's own `toggle` (its words handler, where it is spoken from). A Send in
// the composer takes the recording from its mic (`Composer.tsx`, `VoiceComposerBar`): `send` one being written down
// (`detach`), `instant` one still recording (the tick swiped up, `stopAndDetach`). The session is idle at once, and the
// recording is its handle's alone: a switch, a cancel or a new press never reaches it, only the handle's own Cancel
// (`drop`) and, once it failed with the recording kept, Retry (`retry`) do.
//
// What it holds the code to:
//   - no-cross-thread-leak: words reach only the composer on screen, only the mic whose attempt they were heard for,
//     and every call to the hub (the recorder's send, a capture, a warm) carries where that attempt was spoken from.
//   - attempt-fencing: once an attempt was cancelled (Cancel, a switch, its handle's Cancel), nothing it still waited for
//     lands: no words from it, no hub call made for it.
//   - detached-words: a Send takes a recording only from its own mic and only in its phase, and frees the session at
//     once; its words go to its handle alone, never to a mic, and only its own; a handle is `transcribing` only while
//     its recorder or the hub still owes it something, and never settles before its recorder's last piece is given, also
//     where Done had stopped the recorder before the Send, or an error had ended it. A recorder that ended by an error
//     and gives no stop is owed only the session's own wait (`ERROR_STOP_MS`), and none is left for a cancelled attempt.
//   - no-mic-track-leak: a microphone stream is let go unless it is the attempt's own while it starts, records or is
//     written down, or a detached recording's whose last piece is still to come; a capture is cancelled or finished
//     unless it is the attempt's own; a meter is closed with it.
//   - phase-returns-idle: `starting` only while the attempt waits on the mic or a capture, `recording` only while its
//     recorder or capture records, `working` only while its words are being written down, and never an owner at idle.
//     A press never rejects, whatever the browser refuses.
//   - warm-debounced: a warm for the same place as the last one is never within `WARM_DEBOUNCE_MS` of it, on the
//     session's clock.
//
// Planted bug (`--plant-bug`): `late-heard-lands`, a copy of `session.ts` whose `finish` gives the hub's words without
// looking whether the attempt is still the one (the `my !== gen` check after `await p` taken out).
//
//   bash pill/scripts/tear-run.sh test pill/client/app/test/dictation-lifecycle.tear.ts --runs 200
//   bash pill/scripts/tear-run.sh test pill/client/app/test/dictation-lifecycle.tear.ts --plant-bug

import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as Real from "../src/dictation/session.ts";

type SessionMod = typeof import("../src/dictation/session.ts");
type Heard = import("../src/dictation/session.ts").Heard;
type Capture = import("../src/dictation/session.ts").Capture;
type Ctx = import("../src/dictation/session.ts").DictationContext;
type Handle = import("../src/dictation/session.ts").DictationHandle;

const BUG = "late-heard-lands";

// The planted bug: the module's own source, the attempt check after the hub's answer taken out, imported from a copy.
const SOURCE = readFileSync(fileURLToPath(new URL("../src/dictation/session.ts", import.meta.url)), "utf8");
const FENCE = "const r = await p;\n      if (my !== gen) return;";
if (!SOURCE.includes(FENCE)) throw new Error("session.ts changed: the planted bug's line is not there");
const bugAt = join(mkdtempSync(join(tmpdir(), "tear-dictation-")), "session.ts");
writeFileSync(bugAt, SOURCE.replace(FENCE, "const r = await p;"));
const Buggy = (await import(pathToFileURL(bugAt).href)) as SessionMod;

const THREADS = ["thr_a", "thr_b"] as const;
type Thread = (typeof THREADS)[number];
const micOf = (t: Thread) => `mic-${t}`;
const threadOfMic = (m: string) => m.slice(4) as Thread;

/** One press that began an attempt: whose mic, where it was spoken from. */
interface Attempt {
  id: number;
  mic: string;
  thread: Thread;
}

interface Stream {
  id: number;
  attempt: number;
  live: boolean;
}

/** A call to the hub: the recorder's whole recording, a capture's finish, a warm. */
interface Call {
  id: number;
  kind: "send" | "stream" | "warm";
  attempt: number;
  ctx: Ctx | null;
  at: number;
  answered: boolean;
}

interface Pending<T> {
  id: number;
  attempt: number;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}

interface Rec {
  id: number;
  attempt: number;
  stream: number;
  state: string;
  mimeType: string;
  ondataavailable: ((e: { data: { size: number } }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
  /** Ended by an error: at most once. */
  failed: boolean;
  /** Its `start` threw: it never recorded. */
  refused: boolean;
  start(slice: number): void;
  stop(): void;
}

interface Cap {
  id: number;
  attempt: number;
  stream: number;
  ctx: Ctx | null;
  state: "live" | "finishing" | "done" | "cancelled";
  release: (() => void) | null;
}

/**
 * A recording a Send took from its mic. `freed`: the session was idle, with no owner, as the Send returned. `stopping`:
 * its recorder had been stopped already (Done), its last piece still to come.
 */
interface Sent {
  attempt: number;
  thread: Thread;
  how: "send" | "instant";
  freed: boolean;
  stopping: boolean;
  handle: Handle;
}

interface App {
  S: SessionMod;
  session: ReturnType<SessionMod["createSession"]>;
  now: number;
  screen: Thread;
  attempts: Attempt[];
  /** Attempts cancelled while current (Cancel, a switch). */
  fenced: number[];
  streams: Stream[];
  mics: Pending<{ getTracks(): { stop(): void }[] }>[];
  caps: Pending<Capture | null>[];
  captures: Cap[];
  recorders: Rec[];
  /** Recorders stopped whose last piece and stop are still to come. */
  flushes: number[];
  /** What the session waits to run (`after`): the end of a recorder that failed. */
  waits: { id: number; attempt: number; due: number; fn: () => void }[];
  /** The attempt whose recorder is failing now. */
  failing: number;
  hub: (Pending<Heard> & { call: number })[];
  calls: Call[];
  delivered: { mic: string; text: string; screen: Thread }[];
  meters: { attempt: number; open: boolean }[];
  phase: string;
  owner: string | null;
  next: number;
  /** Whether the attempt's capture may start (else it says at once it cannot: a hub that takes recordings whole). */
  wantCapture: boolean;
  /** Whether the attempt's recorder, where it comes to one, refuses to start. */
  refuseStart: boolean;
  /** Why a press rejected, if one did. */
  rejected: string | null;
  /** The attempt whose recording is being sent whole now (its recorder's stop given, or its handle's Retry). */
  sending: number;
  sent: Sent[];
  /** A Send that took a recording it should not have, or took none where it should have. */
  mistaken: string | null;
  captureCtx: Map<Capture, { attempt: number; stream: number; ctx: Ctx | null }>;
  /** How many hub calls had been made when each fenced attempt was cancelled. */
  fencedAt: Record<number, number>;
}

type Act =
  // `refuseStart`: the recorder's `start` throws, where the press comes to one.
  | { op: "press"; withCapture: boolean; refuseStart?: boolean }
  | { op: "cancel" }
  | { op: "switch" }
  | { op: "grant"; at: number }
  | { op: "deny"; at: number }
  | { op: "capture"; at: number; how: "ok" | "null" | "throw" }
  | { op: "flush"; at: number; size: number }
  // The recorder ends by an error; `last`: its last piece and its stop are still to come, else they never do.
  | { op: "fail"; id: number; last: boolean }
  | { op: "heard"; at: number; how: "words" | "empty" | "error" | "setup" | "throw" }
  // `other`: asked for the mic of the thread not on screen, whose recording this never is.
  | { op: "send"; other?: boolean }
  | { op: "instant"; other?: boolean }
  | { op: "retry"; at: number }
  | { op: "drop"; at: number }
  | { op: "later"; ms: number };

interface Snap {
  phase: string;
  owner: string | null;
  screen: Thread;
  current: Attempt | null;
  fenced: number[];
  fencedAt: Record<number, number>;
  attempts: Attempt[];
  streams: Stream[];
  mics: { id: number; attempt: number }[];
  caps: { id: number; attempt: number }[];
  captures: { id: number; attempt: number; state: string }[];
  recorders: { id: number; attempt: number; state: string; failed: boolean; refused: boolean }[];
  flushes: { id: number; attempt: number }[];
  waits: { attempt: number }[];
  sent: { attempt: number; thread: Thread; how: "send" | "instant"; freed: boolean; stopping: boolean; state: string; text: string | null; canRetry: boolean }[];
  mistaken: string | null;
  rejected: string | null;
  hub: { id: number; attempt: number; call: number }[];
  calls: Call[];
  delivered: { mic: string; text: string; screen: Thread }[];
  meters: { attempt: number; open: boolean }[];
  now: number;
}

const drain = async () => {
  for (let i = 0; i < 16; i++) await Promise.resolve();
};

const ctxOf = (c: Ctx | undefined): Ctx | null => (c ? { ...c } : null);

/** The attempt now: the newest, unless it ended, was cancelled or was taken by a Send. */
const currentOf = (app: { attempts: Attempt[]; fenced: number[]; sent: { attempt: number }[] }, phase: string) => {
  const a = app.attempts.at(-1);
  return a && phase !== "idle" && !app.fenced.includes(a.id) && !app.sent.some((x) => x.attempt === a.id) ? a : null;
};

/** The attempt is cancelled: what it still waits for must land on nothing, and nothing more is asked for it. */
const fence = (app: App, id: number) => {
  app.fenced.push(id);
  app.fencedAt[id] = app.calls.length;
};

/** A call to the hub, recorded with the attempt it is for, where it was spoken from and when. */
const callHub = (app: App, kind: Call["kind"], attempt: number, c: Ctx | undefined) => {
  const call: Call = { id: app.next++, kind, attempt, ctx: ctxOf(c), at: app.now, answered: false };
  app.calls.push(call);
  return call;
};

/** The hub's answer to `call`, given when the model says (`heard`). */
const askHub = (app: App, call: Call) =>
  new Promise<Heard>((resolve, reject) => app.hub.push({ id: app.next++, attempt: call.attempt, call: call.id, resolve, reject }));

/** The recorder's last piece and its stop, given to whoever hears it. */
const flush = (app: App, id: number, size: number) => {
  app.flushes = app.flushes.filter((x) => x !== id);
  const r = app.recorders.find((x) => x.id === id)!;
  app.sending = r.attempt;
  r.ondataavailable?.({ data: { size } });
  r.onstop?.();
  app.sending = -1;
};

const dictationHost = host<App, Act, null, Snap>({
  open(ctx) {
    const app = {
      now: 0,
      screen: "thr_a",
      attempts: [],
      fenced: [],
      fencedAt: {},
      streams: [],
      mics: [],
      caps: [],
      captures: [],
      recorders: [],
      flushes: [],
      waits: [],
      failing: -1,
      hub: [],
      calls: [],
      delivered: [],
      meters: [],
      phase: "idle",
      owner: null,
      next: 0,
      wantCapture: true,
      refuseStart: false,
      rejected: null,
      sending: -1,
      sent: [],
      mistaken: null,
      captureCtx: new Map(),
    } as unknown as App;
    app.S = ctx.bug === BUG ? Buggy : (Real as SessionMod);
    const streamOf = (s: unknown) => (s as { _s: Stream })._s;
    const hubCall = (kind: Call["kind"], attempt: number, c: Ctx | undefined) => callHub(app, kind, attempt, c);
    const ask = (call: Call) => askHub(app, call);
    app.session = app.S.createSession(
      {
        can: () => true,
        getStream: () =>
          new Promise((resolve, reject) => {
            // Asked for by the attempt that just began (the press that set `starting`).
            app.mics.push({ id: app.next++, attempt: app.attempts.at(-1)!.id, resolve, reject });
          }),
        type: () => "audio/webm",
        recorder: (stream, type) => {
          const r: Rec = {
            id: app.next++,
            attempt: streamOf(stream).attempt,
            stream: streamOf(stream).id,
            state: "inactive",
            mimeType: type,
            ondataavailable: null,
            onstop: null,
            onerror: null,
            failed: false,
            refused: false,
            start() {
              // As a browser's: still `inactive` once it has thrown.
              if (app.refuseStart) {
                r.refused = true;
                throw new Error("NotSupportedError");
              }
              r.state = "recording";
            },
            stop() {
              if (r.state === "inactive") return;
              r.state = "inactive";
              app.flushes.push(r.id);
            },
          };
          app.recorders.push(r);
          return r;
        },
        send: (_chunks, _type, c) => {
          // The recording whole: the attempt is the one whose recorder just stopped, or whose handle is sent again.
          return ask(hubCall("send", app.sending, c));
        },
        capture: (stream, c) =>
          new Promise<Capture | null>((resolve, reject) => {
            const { attempt, id: sid } = streamOf(stream);
            if (!app.wantCapture) return resolve(null);
            app.caps.push({
              id: app.next++,
              attempt,
              resolve: (v) => {
                if (v) app.captureCtx.set(v, { attempt, stream: sid, ctx: ctxOf(c) });
                resolve(v);
              },
              reject,
            });
          }),
        warm: (c) => void hubCall("warm", app.attempts.at(-1)?.id ?? -1, c),
        meter: () => {
          const m = { attempt: app.attempts.at(-1)!.id, open: true };
          app.meters.push(m);
          return { level: () => 0, close: () => void (m.open = false) };
        },
        now: () => app.now,
        after: (ms, fn) => {
          const id = app.next++;
          app.waits.push({ id, attempt: app.failing, due: app.now + ms, fn });
          return () => void (app.waits = app.waits.filter((x) => x.id !== id));
        },
      },
      {
        phase: (p) => void (app.phase = p),
        owner: (o) => void (app.owner = o),
        since: () => {},
        said: () => {},
      },
    );
    return app;
  },
  async act(app, a) {
    const s = app.session;
    switch (a.op) {
      case "press": {
        const mic = micOf(app.screen);
        const thread = app.screen;
        const was = s.phase();
        if (was === "idle") {
          // Only a press that begins an attempt says whether its capture may start and how its recorder does: one that
          // begins nothing leaves both as drawn for the attempt under way.
          app.wantCapture = a.withCapture;
          app.refuseStart = !!a.refuseStart;
          app.attempts.push({ id: app.next++, mic, thread });
        }
        s.toggle(mic, true, (text) => app.delivered.push({ mic, text, screen: app.screen }), () => {}, { thread }).catch((e: unknown) => void (app.rejected = String(e)));
        // A press that began nothing (a mic busy elsewhere, not idle) leaves no attempt behind.
        if (was === "idle" && s.phase() === "idle") app.attempts.pop();
        break;
      }
      case "cancel": {
        const cur = currentOf(app, s.phase());
        s.cancel();
        if (cur) fence(app, cur.id);
        break;
      }
      case "switch": {
        // The composer on screen goes (`ThreadPane` keyed by its thread): its mic's cleanup cancels a recording that is
        // its own, as `VoiceButton` does; the other thread's composer comes.
        const mic = micOf(app.screen);
        if (s.owner() === mic) {
          const cur = currentOf(app, s.phase());
          s.cancel();
          if (cur) fence(app, cur.id);
        }
        app.screen = app.screen === "thr_a" ? "thr_b" : "thr_a";
        break;
      }
      case "grant": {
        const m = app.mics.splice(a.at, 1)[0];
        if (!m) break;
        const st: Stream = { id: app.next++, attempt: m.attempt, live: true };
        app.streams.push(st);
        const track = { stop: () => void (st.live = false) };
        m.resolve({ getTracks: () => [track], _s: st } as unknown as { getTracks(): { stop(): void }[] });
        break;
      }
      case "deny":
        app.mics.splice(a.at, 1)[0]?.reject(new Error("NotAllowedError"));
        break;
      case "capture": {
        const c = app.caps.splice(a.at, 1)[0];
        if (!c) break;
        if (a.how === "throw") c.reject(new Error("no audio worklet"));
        else if (a.how === "null") c.resolve(null);
        else {
          const cap: Cap = { id: app.next++, attempt: c.attempt, stream: -1, ctx: null, state: "live", release: null };
          app.captures.push(cap);
          const capture: Capture = {
            finish: (release) => {
              cap.state = "finishing";
              cap.release = release ?? null;
              const meta = app.captureCtx.get(capture)!;
              return askHub(app, callHub(app, "stream", meta.attempt, meta.ctx ?? undefined));
            },
            cancel: () => void (cap.state = "cancelled"),
            // Sent whole from the samples it keeps: the microphone was let go with the first answer.
            retry: () => {
              const meta = app.captureCtx.get(capture)!;
              return askHub(app, callHub(app, "stream", meta.attempt, meta.ctx ?? undefined));
            },
          };
          c.resolve(capture);
          const meta = app.captureCtx.get(capture)!;
          cap.stream = meta.stream;
          cap.ctx = meta.ctx;
        }
        break;
      }
      case "flush": {
        const id = app.flushes[a.at];
        if (id !== undefined) flush(app, id, a.size);
        break;
      }
      case "fail": {
        const r = app.recorders.find((x) => x.id === a.id);
        if (!r) break;
        r.failed = true;
        r.state = "inactive";
        app.flushes = app.flushes.filter((x) => x !== r.id);
        if (a.last) app.flushes.push(r.id);
        app.failing = r.attempt;
        r.onerror?.();
        app.failing = -1;
        break;
      }
      case "send":
      case "instant": {
        const mic = micOf(a.other ? (app.screen === "thr_a" ? "thr_b" : "thr_a") : app.screen);
        const cur = currentOf(app, s.phase());
        const due = s.owner() === mic && s.phase() === (a.op === "send" ? "working" : "recording");
        const stopping = !!cur && app.flushes.some((id) => app.recorders.find((r) => r.id === id)!.attempt === cur.id);
        const handle = a.op === "send" ? s.detach(mic) : s.stopAndDetach(mic);
        if (!!handle !== due) app.mistaken = `${a.op} on ${mic} ${handle ? "took a recording that was not its to take" : "left its recording with the mic"}`;
        if (handle && cur) app.sent.push({ attempt: cur.id, thread: cur.thread, how: a.op, freed: s.phase() === "idle" && s.owner() === null, stopping, handle });
        break;
      }
      case "retry": {
        const x = app.sent[a.at];
        if (!x) break;
        app.sending = x.attempt;
        x.handle.retry();
        app.sending = -1;
        break;
      }
      case "drop": {
        const x = app.sent[a.at];
        if (!x) break;
        x.handle.cancel();
        fence(app, x.attempt);
        break;
      }
      case "heard": {
        const h = app.hub.splice(a.at, 1)[0];
        if (!h) break;
        const call = app.calls.find((c) => c.id === h.call)!;
        call.answered = true;
        // A capture lets the microphone go once it has what the mic still held, before its words come back.
        const cap = app.captures.find((c) => c.state === "finishing" && c.attempt === h.attempt);
        if (cap && call.kind === "stream") {
          cap.release?.();
          cap.state = "done";
        }
        if (a.how === "throw") h.reject(new Error("timed out"));
        else
          h.resolve(
            a.how === "words"
              ? { ok: true, text: ` heard ${call.id} ` }
              : a.how === "empty"
                ? { ok: true, text: "  " }
                : a.how === "setup"
                  ? { ok: false, needs_setup: true }
                  : { ok: false, error: "the provider answered 429" },
          );
        break;
      }
      case "later":
        // A browser gives what follows an error in the error's own task or soon after: before any time passes here.
        for (const id of [...app.flushes]) if (app.recorders.find((x) => x.id === id)!.failed) flush(app, id, 3);
        app.now += a.ms;
        for (const x of app.waits.filter((w) => w.due <= app.now)) {
          app.waits = app.waits.filter((w) => w.id !== x.id);
          app.sending = x.attempt;
          x.fn();
          app.sending = -1;
        }
        break;
    }
    await drain();
    app.phase = s.phase();
    app.owner = s.owner();
    return null;
  },
  observe(app) {
    return {
      phase: app.session.phase(),
      owner: app.session.owner(),
      screen: app.screen,
      current: currentOf(app, app.session.phase()),
      fenced: [...app.fenced],
      fencedAt: { ...app.fencedAt },
      attempts: app.attempts.map((x) => ({ ...x })),
      streams: app.streams.map((x) => ({ ...x })),
      mics: app.mics.map((m) => ({ id: m.id, attempt: m.attempt })),
      caps: app.caps.map((m) => ({ id: m.id, attempt: m.attempt })),
      captures: app.captures.map((c) => ({ id: c.id, attempt: c.attempt, state: c.state })),
      recorders: app.recorders.map((r) => ({ id: r.id, attempt: r.attempt, state: r.state, failed: r.failed, refused: r.refused })),
      waits: app.waits.map((x) => ({ attempt: x.attempt })),
      flushes: app.flushes.map((id) => ({ id, attempt: app.recorders.find((x) => x.id === id)!.attempt })),
      sent: app.sent.map(({ handle: h, ...x }) => ({ ...x, state: h.state(), text: h.text(), canRetry: h.canRetry() })),
      mistaken: app.mistaken,
      rejected: app.rejected,
      hub: app.hub.map((h) => ({ id: h.id, attempt: h.attempt, call: h.call })),
      calls: app.calls.map((c) => ({ ...c, ctx: c.ctx ? { ...c.ctx } : null })),
      delivered: app.delivered.map((d) => ({ ...d })),
      meters: app.meters.map((m) => ({ ...m })),
      now: app.now,
    };
  },
});

export default test<Act, undefined, { mic: typeof dictationHost }>({
  id: "dictation-lifecycle",
  description: "One recording at a time: words reach only the attempt and thread they were heard for, and the mic is let go",
  maxSteps: 30,
  bug: BUG,
  hosts: { mic: dictationHost },
  allowPending: true,
  // Floors under what --runs 200 reaches on every seed (labels collected bare in `check`, as tear 0.4.0 matches a
  // `cover` key): the lowest share across seeds 1..12 less 3 binomial SD at that share, rounded down, held on seeds
  // 13..24 (job_01MAHCVYMFFVF7W2PGY6KXM72V); min..max: an attempt cancelled 98..100%, both threads 85.5..91.5%,
  // recorded whole 52..62.5%, sent while recording 48..57%, a new recording beside a sent one 40..51%, streamed
  // 34.5..45.5%, a recorder that refused to start 26..38%, sent words written down 23.5..33%, recorded after one
  // refused to start 16.5..26%, words given 16..25%, a late answer out 14..23%, sent as its recorder stops 13..20%, a
  // recorder ended by an error alone 11.5..23%, sent while written down 11.5..21.5%, sent, its recorder ended by an
  // error alone 6.5..14%.
  cover: {
    "an attempt cancelled": 95,
    "both threads": 78,
    "recorded whole": 41,
    "sent while recording": 37,
    "a new recording beside a sent one": 29,
    streamed: 24,
    "a recorder that refused to start": 16,
    "sent words written down": 14,
    "recorded after one refused to start": 8,
    "words given": 8,
    "a late answer out": 6,
    "sent as its recorder stops": 5,
    "a recorder ended by an error alone": 4,
    "sent while written down": 4,
    "sent, its recorder ended by an error alone": 1,
  },
  choices(w): Choice<Act>[] {
    const s = w.snapshots.mic;
    // Weighted toward a recording that runs its course (pressed, granted, started, stopped, written down), with a
    // cancel, a switch or a restart cutting in at every stage.
    const mine = s.owner === micOf(s.screen);
    const out: Choice<Act>[] = [
      choice<Act>({ op: "press", withCapture: true }, s.phase === "idle" ? 6 : mine && s.phase === "recording" ? 8 : 1),
      choice<Act>({ op: "press", withCapture: false }, s.phase === "idle" ? 4 : 1),
      ...(s.phase === "idle" ? [choice<Act>({ op: "press", withCapture: false, refuseStart: true }, 1), choice<Act>({ op: "press", withCapture: true, refuseStart: true }, 1)] : []),
      choice<Act>({ op: "cancel" }, s.phase === "idle" ? 1 : 2),
      choice<Act>({ op: "switch" }, s.phase === "idle" ? 1 : 2),
      choice<Act>({ op: "later", ms: 1_000 }, s.waits.length ? 4 : 1),
      choice<Act>({ op: "later", ms: Real.WARM_DEBOUNCE_MS }, 1),
    ];
    s.mics.forEach((_, at) => out.push(choice<Act>({ op: "grant", at }, 8), choice<Act>({ op: "deny", at }, 1)));
    s.caps.forEach((_, at) => out.push(choice<Act>({ op: "capture", at, how: "ok" }, 4), choice<Act>({ op: "capture", at, how: "null" }, 3), choice<Act>({ op: "capture", at, how: "throw" }, 1)));
    // Each Send in its own phase, and now and then in another, where it takes nothing.
    if (s.phase !== "idle") out.push(choice<Act>({ op: "send" }, s.phase === "working" ? 4 : 1), choice<Act>({ op: "instant" }, s.phase === "recording" ? (s.waits.length ? 10 : 3) : 1));
    if (s.phase === "working") out.push(choice<Act>({ op: "send", other: true }, 1));
    if (s.phase === "recording") out.push(choice<Act>({ op: "instant", other: true }, 1));
    s.sent.forEach((x, at) => {
      if (x.canRetry) out.push(choice<Act>({ op: "retry", at }, 4));
      if (x.state === "transcribing" || x.state === "error") out.push(choice<Act>({ op: "drop", at }, 1));
    });
    for (let at = 0; at < s.flushes.length; at++) out.push(choice<Act>({ op: "flush", at, size: 3 }, 8), choice<Act>({ op: "flush", at, size: 0 }, 1));
    // An error while it records, or once stopped with its last piece still to come.
    for (const r of s.recorders)
      if (!r.failed && (r.state === "recording" || s.flushes.some((f) => f.id === r.id))) out.push(choice<Act>({ op: "fail", id: r.id, last: false }, 1), choice<Act>({ op: "fail", id: r.id, last: true }, 1));
    s.hub.forEach((_, at) => {
      out.push(choice<Act>({ op: "heard", at, how: "words" }, 6), choice<Act>({ op: "heard", at, how: "empty" }, 1), choice<Act>({ op: "heard", at, how: "error" }, 1));
      out.push(choice<Act>({ op: "heard", at, how: "setup" }, 1), choice<Act>({ op: "heard", at, how: "throw" }, 1));
    });
    return out;
  },
  act(w, a) {
    w.hosts.mic.send(a);
  },
  check(w) {
    const s = w.snapshots.mic;
    const attempt = (id: number) => s.attempts.find((x) => x.id === id);
    // Words: to the composer on screen, the mic whose attempt they were heard for, from a call spoken from its thread.
    for (const d of s.delivered) {
      const id = Number(/heard (\d+)/.exec(d.text)?.[1] ?? -1);
      const call = s.calls.find((c) => c.id === id);
      assert(!!call, "no-cross-thread-leak", `${d.mic} was given words no hub call gave: ${d.text}`);
      assert(!s.fenced.includes(call!.attempt), "attempt-fencing", `words from cancelled attempt #${call!.attempt} landed (${d.text})`);
      assert(!s.sent.some((x) => x.attempt === call!.attempt), "detached-words", `words of sent attempt #${call!.attempt} were given to ${d.mic} too`);
      const from = attempt(call!.attempt);
      assert(d.mic === micOf(d.screen), "no-cross-thread-leak", `${d.mic}'s words landed while ${d.screen} was on screen`);
      assert(from?.mic === d.mic, "no-cross-thread-leak", `${d.mic} was given words heard for ${from?.mic ?? "no attempt"}`);
      assert(call!.ctx?.thread === threadOfMic(d.mic), "no-cross-thread-leak", `${d.mic} was given words spoken from ${call!.ctx?.thread}`);
    }
    for (const c of s.calls) {
      const from = attempt(c.attempt);
      assert(!!from && c.ctx?.thread === from.thread, "no-cross-thread-leak", `${c.kind} #${c.id} for attempt #${c.attempt} spoken from ${c.ctx?.thread}`);
    }
    // A Send: the recording taken from its mic alone, the session free at once, its words its handle's and its own.
    assert(!s.mistaken, "detached-words", s.mistaken ?? "");
    for (const x of s.sent) {
      const who = `sent attempt #${x.attempt} (${x.how})`;
      assert(x.freed, "detached-words", `${who} left the session busy`);
      const dropped = s.fenced.includes(x.attempt);
      assert(dropped === (x.state === "cancelled"), "attempt-fencing", `${who} is ${x.state}, ${dropped ? "" : "never "}cancelled at its handle`);
      assert((x.text !== null) === (x.state === "done"), "detached-words", `${who} is ${x.state} with ${x.text === null ? "no words" : "words"}`);
      if (x.text !== null) {
        const call = s.calls.find((c) => c.id === Number(/^heard (\d+)$/.exec(x.text!)?.[1] ?? -1));
        assert(call?.attempt === x.attempt, "detached-words", `${who} was given words heard for attempt #${call?.attempt ?? "none"}`);
        assert(call!.ctx?.thread === x.thread, "no-cross-thread-leak", `${who} was given words spoken from ${call!.ctx?.thread}`);
      }
      if (s.flushes.some((f) => f.attempt === x.attempt)) assert(x.state === "transcribing" || dropped, "detached-words", `${who} is ${x.state} with its recorder's last piece still to come`);
      if (x.state === "transcribing") assert(s.hub.some((h) => h.attempt === x.attempt) || s.flushes.some((f) => f.attempt === x.attempt) || s.waits.some((f) => f.attempt === x.attempt), "detached-words", `${who} is transcribing with nothing being written down`);
    }

    // Nothing is sent to the hub for an attempt after it was cancelled (a call made before the cancel is no fault: its
    // answer is what must land on nothing).
    s.calls.forEach((c, i) => {
      const at = s.fencedAt[c.attempt];
      assert(at === undefined || i < at, "attempt-fencing", `${c.kind} #${c.id} asked for attempt #${c.attempt} after it was cancelled`);
    });

    for (const x of s.waits) assert(!s.fenced.includes(x.attempt), "attempt-fencing", `the end of cancelled attempt #${x.attempt}'s recorder is still waited for`);

    // The mic: let go unless it is the attempt's own while it is going, or a sent recording's still handing over its last
    // piece (a recorder yet to stop or just failed, a capture finishing).
    const cur = s.current;
    const handingOver = (id: number) =>
      s.sent.some((x) => x.attempt === id && x.state === "transcribing") && (s.flushes.some((f) => f.attempt === id) || s.waits.some((f) => f.attempt === id) || s.captures.some((c) => c.attempt === id && c.state === "finishing"));
    for (const st of s.streams) {
      if (!st.live || handingOver(st.attempt)) continue;
      assert(!!cur && st.attempt === cur.id && s.phase !== "idle", "no-mic-track-leak", `stream #${st.id} of attempt #${st.attempt} is still live (phase ${s.phase}, attempt now ${cur?.id ?? "none"})`);
    }
    expect(s.streams.filter((x) => x.live && !handingOver(x.attempt)).length <= 1, "no-mic-track-leak:one").toEqual(true);
    for (const c of s.captures) {
      if (c.state !== "live") continue;
      assert(!!cur && c.attempt === cur.id && s.phase === "recording", "no-mic-track-leak", `capture #${c.id} of attempt #${c.attempt} left running (phase ${s.phase})`);
    }
    for (const m of s.meters) if (m.open) assert(!!cur && m.attempt === cur.id && s.phase === "recording", "no-mic-track-leak", `a meter of attempt #${m.attempt} left open (phase ${s.phase})`);

    // The phase says what the attempt waits on, and a press the browser refuses says so instead of rejecting.
    assert(!s.rejected, "phase-returns-idle", `a press rejected: ${s.rejected}`);
    if (s.phase === "idle") expect(s.owner, "phase-returns-idle:owner").toEqual(null);
    else {
      assert(!!cur, "phase-returns-idle", `phase ${s.phase} with no attempt going`);
      expect(s.owner, "phase-returns-idle:owner").toEqual(cur!.mic);
      const mine = (x: { attempt: number }) => x.attempt === cur!.id;
      if (s.phase === "starting") assert(s.mics.some(mine) || s.caps.some(mine), "phase-returns-idle", "starting with neither the mic nor a capture asked");
      if (s.phase === "recording")
        assert(s.recorders.some((r) => mine(r) && r.state === "recording") || s.flushes.some(mine) || s.waits.some(mine) || s.captures.some((c) => mine(c) && c.state === "live"), "phase-returns-idle", "recording with nothing recording");
      if (s.phase === "working") assert(s.hub.some(mine), "phase-returns-idle", "working with nothing being written down");
    }

    // Warms: a second warm for the same place as the last is never within the debounce.
    const warms = s.calls.filter((c) => c.kind === "warm");
    for (let i = 1; i < warms.length; i++) {
      const [a, b] = [warms[i - 1]!, warms[i]!];
      if (a.ctx?.thread === b.ctx?.thread) assert(b.at - a.at >= Real.WARM_DEBOUNCE_MS, "warm-debounced", `two warms for ${b.ctx?.thread} ${b.at - a.at} ms apart`);
    }

    if (s.delivered.length) w.collect("words given");
    if (s.fenced.length) w.collect("an attempt cancelled");
    if (s.fenced.length && s.hub.some((h) => s.fenced.includes(h.attempt))) w.collect("a late answer out");
    if (s.calls.some((c) => c.kind === "stream")) w.collect("streamed");
    if (s.calls.some((c) => c.kind === "send")) w.collect("recorded whole");
    if (s.sent.some((x) => x.how === "send")) w.collect("sent while written down");
    if (s.sent.some((x) => x.how === "instant")) w.collect("sent while recording");
    if (s.sent.some((x) => x.stopping)) w.collect("sent as its recorder stops");
    // Its recorder ended by an error with no stop, the wait after it still going.
    const failing = s.waits.filter((x) => !s.flushes.some((f) => f.attempt === x.attempt));
    if (failing.length) w.collect("a recorder ended by an error alone");
    if (failing.some((x) => s.sent.some((y) => y.attempt === x.attempt))) w.collect("sent, its recorder ended by an error alone");
    if (s.sent.some((x) => x.state === "done")) w.collect("sent words written down");
    if (s.sent.some((x) => x.state === "transcribing") && s.phase !== "idle") w.collect("a new recording beside a sent one");
    if (s.recorders.some((r) => r.refused)) w.collect("a recorder that refused to start");
    if (s.recorders.some((r) => r.refused && s.recorders.some((x) => x.id > r.id && !x.refused))) w.collect("recorded after one refused to start");
    if (new Set(s.attempts.map((a) => a.thread)).size > 1) w.collect("both threads");
  },
});
