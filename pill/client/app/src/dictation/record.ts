// Speech in, words out: the browser records, the hub writes it down (with
// the dictation set in Settings), and the words go where the mic was.
// One recording at a time, wherever it was started.
//
// Where the hub takes it (its dictation status says `streaming_pcm`) and the
// recording goes as a WAV (a local model, chat audio), what the mic hears is
// streamed to the hub as it is heard, through an audio worklet (`pcm.ts`):
// nothing is left to decode or send whole once the member stops, and a
// recording of minutes crosses a pill.link relay. Anywhere else, the
// browser's recorder records and the recording goes whole, as before.

import { createSignal, untrack } from "solid-js";
import type { Pill, Row } from "@pill/sync";
import type { DictationResult } from "@pill/sync";
import { link, mayCrossRelay, the } from "../sync";
import { WORKLET, startCapture, within } from "./capture";
import type { AudioContextLike, CaptureDeps, WorkletNodeLike } from "./capture";
import { hubTakesStreams, mayStream, streamId, toBase64 } from "./pcm";
import workletUrl from "./pcm-worklet.ts?worker&url";
import { demoLevel, openMeter } from "./meter";
import type { Meter, MeterContextLike } from "./meter";
import { createSession, dictationHandle } from "./session";
import type { Cell, DictationContext, DictationHandle, Heard, Phase, RecorderLike } from "./session";
import { audioMost, browserDecode, checkSize, toUpload, wantsWav, wavOfPcm } from "./wav";

export type { DictationContext, DictationHandle, Phase };
export { plainError } from "./session";

const [phase, setPhase] = createSignal<Phase>("idle", { ownedWrite: true });
const [owner, setOwner] = createSignal<string | null>(null, { ownedWrite: true });
const [since, setSince] = createSignal(0, { ownedWrite: true });
const [said, setSaid] = createSignal<{ owner: string; why: string } | null>(null, { ownedWrite: true });
export { phase, owner, since, said };

/** The level meter of the recording now: read by the waveform as it draws a frame, never watched (`meter.ts`). */
let live: Meter | null = null;
/** A level of its own for the waveform, the same at every run (the tests and the screenshots): `standInLevels`. */
let standIn: ((t: number) => number) | null = null;

/** How loud the member speaks now, in [0, 1]: 0 while nothing records or the browser gives no meter. `t`: now, in ms. */
export function liveLevel(t: number): number {
  if (standIn) return standIn(t);
  return live?.level() ?? 0;
}

/** Whether the levels come from a stand-in now (`standInLevels`). */
export const standingIn = (): boolean => standIn !== null;

/** Sets a stand-in for the levels (`"demo"`: a voice that is the same at every run); null takes it away. Tests only. */
export function standInLevels(fn: ((t: number) => number) | "demo" | null): void {
  standIn = fn === "demo" ? demoLevel : fn;
}

/** Each mic's words handler, by its owner id: what a staged recording gives its words to (`stage`). */
const mics = new Map<string, (text: string) => void>();
/** A mic says where its words go; the returned call takes it back. */
export function registerMic(who: string, onText: (text: string) => void): () => void {
  mics.set(who, onText);
  return () => {
    if (mics.get(who) === onText) mics.delete(who);
  };
}

/** Whether the phase on screen is a staged one (`stage`), not the session's. */
let staged = false;

/**
 * A recording put up by hand for `who` (the tests and the screenshots, as `__pill.showSync` does the sync): its phase,
 * when it began, and, with `text`, the words given to its mic as a recording's are. `null` takes it down; with `said`,
 * the mic then says why nothing came, as a failed recording's does ("No microphone access"). Never while a real
 * recording goes.
 */
export function stage(p: Phase | null, who?: string | null, opts: { since?: number; text?: string; said?: string } = {}): boolean {
  if (session.phase() !== "idle") return false;
  if (p === null || p === "idle") {
    // As a real recording ends: the words given while it is still written down (the composer's field still hidden),
    // then back to idle.
    if (who && opts.text) mics.get(who)?.(opts.text);
    staged = false;
    setPhase("idle");
    setOwner(null);
    if (who && opts.said) setSaid({ owner: who, why: opts.said });
    return true;
  }
  if (!who) return false;
  staged = true;
  setSaid(null);
  setSince(opts.since ?? Date.now());
  setOwner(who);
  setPhase(p);
  return true;
}

/** Settings opened from a mic before dictation was set: says why it opened. */
const [setupHint, setSetupHint] = createSignal(false, { ownedWrite: true });
export { setupHint, setSetupHint };

/** The recorder formats the hub takes, best first. */
const TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];

export function pickType(can: (t: string) => boolean): string {
  return TYPES.find((t) => can(t)) ?? "";
}

/** Whether the dictation row says speech can be written down. */
export function configured(row: Row | null | undefined): boolean {
  const t = (row?.transcription as Row | undefined) ?? {};
  if (t.mode === "local") return !!t.local_model;
  if (t.mode === "api") return !!t.model && !!t.base_url;
  return false;
}

/** Whether this recording goes as a WAV: set by the dictation row as it starts. */
let asWav = true;

/** How long a mic press waits for the hub to say whether it takes a streamed recording: past it, the recorder records. */
const STATUS_WAIT_MS = 1_000;

/** Whether the hub on the line now takes streamed recordings, as it said; a read that failed is asked again next time. */
let streamsAt: { pill: Pill; link: number; streams: Promise<boolean | null> } | null = null;

function hubStreams(): Promise<boolean> {
  let pill: Pill;
  try {
    pill = the();
  } catch {
    return Promise.resolve(false);
  }
  const at = untrack(link);
  if (!streamsAt || streamsAt.pill !== pill || streamsAt.link !== at) {
    const streams = pill.dictationStatus().then(hubTakesStreams, () => null);
    const asked = { pill, link: at, streams };
    streamsAt = asked;
    void streams.then((said) => {
      if (said === null && streamsAt === asked) streamsAt = null;
    });
  }
  return streamsAt.streams.then((said) => said === true);
}

/** A recording sent whole: through a pill.link relay, one too large for one message is refused before it goes. */
async function sendWhole(bytes: Uint8Array, mime: string, ctx: DictationContext | undefined): Promise<DictationResult> {
  const most = audioMost(mayCrossRelay());
  const up = checkSize({ bytes, mime }, most);
  const base = up.mime.split(";")[0]!;
  return the().dictate(toBase64(up.bytes), base, { filename: `speech.${base.split("/")[1] ?? "webm"}`, project: ctx?.project, thread: ctx?.thread });
}

type AudioContextClass = new () => AudioContext;

/** The browser's own audio objects and this hub, for a streamed recording spoken from `ctx` (`capture.ts`). */
function captureDeps(Context: AudioContextClass, ctx: DictationContext | undefined): CaptureDeps {
  return {
    context: () => new Context() as unknown as AudioContextLike,
    node: (audio) => new AudioWorkletNode(audio as unknown as AudioContext, WORKLET, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] }) as unknown as WorkletNodeLike,
    worklet: workletUrl,
    hub: () => {
      const pill = the();
      return {
        begin: (id) => pill.dictationBegin(id, { project: ctx?.project, thread: ctx?.thread }),
        chunk: (id, seq, pcm) => pill.dictationChunk(id, seq, pcm),
        end: (id) => pill.dictationEnd(id),
        abort: (id) => void pill.dictationAbort(id),
        whole: (pcm) => sendWhole(wavOfPcm(pcm), "audio/wav", ctx),
      };
    },
    id: () => streamId(),
  };
}

/** A detached recording's state, read where it is drawn: a value read at once as written, and tracked (`uploadSend.ts` `cell`). */
const signalCell: Cell = <T>(init: T) => {
  let now = init;
  const [version, setVersion] = createSignal(0, { ownedWrite: true });
  return {
    get: () => (version(), now),
    set: (v: T) => {
      now = v;
      setVersion((n) => n + 1);
    },
  };
};

const session = createSession(
  {
    cell: signalCell,
    can: () => typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia,
    getStream: () => navigator.mediaDevices.getUserMedia({ audio: true }),
    type: () => pickType((t) => MediaRecorder.isTypeSupported(t)),
    recorder: (stream, type) => new MediaRecorder(stream as MediaStream, type ? { mimeType: type } : undefined) as unknown as RecorderLike,
    send: async (chunks, type, ctx) => {
      const recorded = type || "audio/webm";
      const blob = new Blob(chunks as Blob[], { type: recorded });
      // A 16 kHz mono WAV, for a local model or chat audio, where the
      // browser can decode what it recorded: nothing to convert on the hub.
      // A cloud transcriptions endpoint gets it as recorded. Through a
      // pill.link relay it goes whole in one message, so a WAV too large for
      // one goes as recorded, and one still too large is never sent.
      const most = audioMost(mayCrossRelay());
      const up = checkSize(await toUpload(new Uint8Array(await blob.arrayBuffer()), recorded, asWav ? browserDecode() : null, most), most);
      if (up.empty) return { ok: true, text: "" };
      return sendWhole(up.bytes, up.mime, ctx);
    },
    // Streamed as it is heard: only for a WAV (a cloud transcriptions endpoint takes the recording as recorded), where
    // the hub says it takes it and the browser has an audio worklet. Anything else records as before.
    capture: async (stream, ctx) => {
      const g = globalThis as unknown as Record<string, unknown>;
      const Context = (g.AudioContext ?? g.webkitAudioContext) as AudioContextClass | undefined;
      const worklet = !!Context && typeof g.AudioWorkletNode === "function";
      if (!mayStream({ wav: asWav, worklet, hub: true })) return null;
      if (!mayStream({ wav: asWav, worklet, hub: await within(hubStreams(), STATUS_WAIT_MS, false) })) return null;
      return startCapture(stream, captureDeps(Context!, ctx));
    },
    // Never awaited: an older hub, or none, is passed over.
    warm: (ctx) => void the().dictationWarm({ project: ctx?.project, thread: ctx?.thread }),
    // The recorder's recording has no audio context of its own: one is opened for its meter alone, closed with it.
    meter: (stream) =>
      openMeter(stream, () => {
        const g = globalThis as unknown as Record<string, unknown>;
        const Context = (g.AudioContext ?? g.webkitAudioContext) as AudioContextClass | undefined;
        return Context ? (new Context() as unknown as MeterContextLike) : null;
      }),
    now: () => Date.now(),
  },
  {
    phase: (p) => ((staged = false), setPhase(p)),
    owner: (o) => setOwner(o),
    since: (t) => setSince(t),
    said: (s) => setSaid(s),
    meter: (m) => (live = m),
  },
);

/**
 * Starts recording for `who`, or stops it if it is recording. `onText` gets
 * the words; `onSetup` opens the settings when there is nothing to write
 * speech down with. `ctx`: where it is spoken from, kept for this recording.
 */
export function toggle(who: string, row: Row | null | undefined, onText: (text: string) => void, onSetup: () => void, ctx?: DictationContext): Promise<void> {
  // A staged recording (`stage`) is stopped as a real one is, and starts nothing.
  if (staged) {
    if (phase() === "recording" && owner() === who) stop();
    return Promise.resolve();
  }
  if (phase() === "idle") {
    asWav = wantsWav(row);
    // Asked while the browser asks for the microphone, so the press waits on neither.
    if (asWav && configured(row)) void hubStreams();
  }
  return session.toggle(who, configured(row), onText, onSetup, ctx);
}

/** A staged recording's attempts, by its handle's id: each settled by hand (`settleStaged`), as the hub would answer. */
const stagedJobs = new Map<string, (heard: Heard) => void>();
let stagedSeq = 0;

/** A staged recording, detached: a handle the tests and the screenshots settle by hand (`settleStaged`). */
function stagedHandle(): DictationHandle {
  const id = `dic_staged_${++stagedSeq}`;
  const attempt = () => new Promise<Heard>((resolve) => stagedJobs.set(id, resolve));
  staged = false;
  setPhase("idle");
  setOwner(null);
  return dictationHandle({ run: attempt, retry: attempt, release: () => void stagedJobs.delete(id) }, signalCell, id);
}

/**
 * `who`'s recording, being written down, taken from its mic (`Session.detach`): its words go to the handle returned,
 * and a new recording may start anywhere at once. Null unless `who` is writing one down.
 */
export function detach(who: string): DictationHandle | null {
  if (staged) return phase() === "working" && owner() === who ? stagedHandle() : null;
  return session.detach(who);
}

/** `who`'s recording, still recording, stopped and taken from its mic as `detach` takes one. */
export function stopAndDetach(who: string): DictationHandle | null {
  if (staged) return phase() === "recording" && owner() === who ? stagedHandle() : null;
  return session.stopAndDetach(who);
}

/** A staged handle's attempt answered as the hub would (`id` left out: the newest waiting). Tests only. */
export function settleStaged(heard: Heard, id?: string): boolean {
  const at = id ?? [...stagedJobs.keys()].at(-1);
  const done = at ? stagedJobs.get(at) : undefined;
  if (!at || !done) return false;
  stagedJobs.delete(at);
  done(heard);
  return true;
}

/** Stops and writes it down. */
export function stop(): void {
  if (staged && phase() === "recording") return void setPhase("working");
  session.stop();
}

/** Stops and keeps nothing: the microphone is let go at once, and words still coming are dropped. */
export function cancel(): void {
  if (staged) {
    staged = false;
    setPhase("idle");
    setOwner(null);
    return;
  }
  session.cancel();
}

/** What a mic said last is put away (a typed edit since, or a send), if it was `who`'s. */
export function clearSaid(who: string): void {
  if (said()?.owner === who) setSaid(null);
}

/** Puts words at a field's cursor (`insert.ts`, kept free of the recorder for screens that only write words in). */
export { insertAt } from "./insert";
