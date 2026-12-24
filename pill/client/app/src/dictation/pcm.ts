// What the mic hears, streamed to the hub while the member speaks: 16 kHz,
// 16-bit, mono, little-endian PCM, in half-second pieces, so once they stop
// only the last piece is left to send and the hub has the whole recording.
// The hub makes the WAV itself (a 44-byte header before the samples), so a
// recording of minutes goes through a pill.link relay, and no converter is
// needed on the hub's machine.
//
// Every sample is kept here until the hub has written the recording down:
// if a piece is refused or the line drops, nothing more is streamed, the
// hub is told to forget what it has, and the whole recording goes in one
// message when the member stops, as a recording always did. No words lost.
//
// Pure, importing only the numbers the hub holds to (`@pill/sync`'s
// `dictation.ts`, which imports nothing): the audio worklet
// (`pcm-worklet.ts`) bundles the resampler, and tests drive the upload with
// a hub of their own.

import { DICTATION_CHUNK_MOST, DICTATION_PCM_RATE } from "../../../sync/src/dictation.js";

/** The rate speech models take, and the one a streamed recording is in. */
export const PCM_RATE = DICTATION_PCM_RATE;
/** Half a second of PCM: what one piece carries while the member speaks. */
export const PIECE_BYTES = PCM_RATE; // 8,000 samples, 2 bytes each
/** The most one piece carries, as the hub says (`DICTATION_CHUNK_MOST`): pieces that waited go together, up to this. */
export const PIECE_MOST = DICTATION_CHUNK_MOST;
/** The longest a recording is, as the hub reads any WAV (`WAV_SECONDS`). */
export const PCM_SECONDS = 600;
/** The most PCM kept of one recording: what is heard past it is dropped, as the hub would. */
export const PCM_MOST = PCM_SECONDS * PCM_RATE * 2;

/**
 * `x` at `from` Hz, a block at a time, at `to` Hz: each new sample the mean of the old ones it stands for when there
 * are fewer (a box filter, as `wav.ts`'s `resample` and the hub's own), else read between its two nearest. What a
 * block cannot finish yet waits for the next; `flush` finishes the rest at the end, so the samples given out over a
 * recording are the ones `resample` gives of it whole.
 */
export class Downsampler {
  readonly ratio: number;
  /** Samples kept from earlier blocks: the next output reads from them. */
  private carry = new Float32Array(0);
  /** Where `carry[0]` is in the whole recording. */
  private start = 0;
  /** The next output sample's place. */
  private next = 0;

  constructor(
    readonly from: number,
    readonly to = PCM_RATE,
  ) {
    this.ratio = from > 0 && to > 0 ? from / to : 1;
  }

  /** One block in; the samples it completes out, as 16-bit. */
  push(block: Float32Array): Int16Array {
    return this.run(block, false);
  }

  /** The end: the samples still owed, their windows cut where the recording ends. */
  flush(): Int16Array {
    return this.run(new Float32Array(0), true);
  }

  private run(block: Float32Array, end: boolean): Int16Array {
    const x = this.carry.length ? concat(this.carry, block) : block;
    const base = this.start;
    const size = base + x.length;
    const r = this.ratio;
    const out: number[] = [];
    if (r === 1) {
      for (const s of block) out.push(s);
      this.next = size;
      this.start = size;
      this.carry = new Float32Array(0);
      return toInt16(out);
    }
    // At the end, as many as `resample` gives of the whole: floor(length / ratio).
    const owed = end ? Math.floor(size / r) : Infinity;
    const last = size - 1;
    while (this.next < owed) {
      const at = this.next * r;
      let v: number;
      if (r > 1) {
        const lo = Math.min(Math.max(0, Math.ceil(at - r / 2)), Math.max(0, last));
        let hi = Math.ceil(at + r / 2);
        if (hi > size) {
          if (!end) break;
          hi = size;
        }
        hi = Math.max(lo + 1, hi);
        if (lo >= size) break;
        let sum = 0;
        for (let j = lo; j < hi; j++) sum += x[j - base]!;
        v = sum / (hi - lo);
      } else {
        const lo = Math.floor(at);
        let hi = lo + 1;
        if (hi >= size) {
          if (!end) break;
          hi = last;
        }
        if (lo > last) break;
        v = x[lo - base]! + (x[hi - base]! - x[lo - base]!) * (at - lo);
      }
      out.push(v);
      this.next++;
    }
    // Kept: from where the next sample reads.
    const at = this.next * r;
    const from = r > 1 ? Math.max(0, Math.ceil(at - r / 2)) : Math.floor(at);
    const drop = Math.min(Math.max(0, from - base), x.length);
    this.carry = x.slice(drop);
    this.start = base + drop;
    return toInt16(out);
  }
}

function concat(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** Samples in -1..1 as 16-bit, as `encodeWav` writes them. */
export function toInt16(samples: ArrayLike<number>): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!;
    out[i] = Number.isFinite(s) ? Math.round(Math.max(-1, Math.min(1, s)) * 32767) : 0;
  }
  return out;
}

/** The channels averaged into one, over the shortest. */
export function downmix(channels: ArrayLike<Float32Array>): Float32Array {
  if (channels.length === 1) return channels[0]!;
  let n = Infinity;
  for (let c = 0; c < channels.length; c++) n = Math.min(n, channels[c]!.length);
  const out = new Float32Array(Number.isFinite(n) ? n : 0);
  for (let c = 0; c < channels.length; c++) for (let i = 0; i < out.length; i++) out[i] = out[i]! + channels[c]![i]! / channels.length;
  return out;
}

const LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** 16-bit samples as their little-endian bytes, as a WAV holds them, on any machine. */
export function leBytes(samples: Int16Array): Uint8Array {
  if (LITTLE) return new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  const out = new Uint8Array(samples.length * 2);
  const v = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) v.setInt16(i * 2, samples[i]!, true);
  return out;
}

/** Bytes as base64, a piece at a time, so a long one never overflows the call stack. */
export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** What the hub heard. */
export interface Heard {
  ok: boolean;
  text?: string;
  error?: string | null;
  needs_setup?: boolean;
  cleanup_warning?: string | null;
}

/** The hub, as a streamed recording needs it. */
export interface StreamHub {
  begin(id: string): Promise<void>;
  /** One piece; the next is sent only once this one is answered. */
  chunk(id: string, seq: number, pcmBase64: string): Promise<void>;
  end(id: string): Promise<Heard>;
  /** Fire and forget: it never throws. */
  abort(id: string): void;
  /** The whole recording in one message, as a recording always went: the streaming failed. */
  whole(pcm: Uint8Array): Promise<Heard>;
}

export interface UploadOptions {
  /** How much PCM waits before a piece goes (`PIECE_BYTES`). */
  pieceBytes?: number;
  /** The most one piece carries (`PIECE_MOST`). */
  pieceMost?: number;
  /** The most PCM kept (`PCM_MOST`). */
  keepMost?: number;
}

/** How a recording went up: streamed, sent whole when streaming failed, or nothing. */
export type Went = "streamed" | "whole" | "nothing";

/**
 * One recording streamed as it is heard: `push` what the mic gave, `finish` when the member stops. One piece is in
 * flight at a time, so they reach the hub in turn; what waited meanwhile goes in the next, up to `pieceMost`. Every
 * sample is kept until the hub has written it down: a begin or a piece that fails stops the streaming (the hub is told
 * to forget it), and `finish` sends the recording whole instead. So does an end the hub never answers.
 */
export class PcmUpload {
  private buf: Uint8Array = new Uint8Array(0);
  private len = 0;
  /** How much the hub has taken. */
  private sent = 0;
  private seq = 0;
  private ready = false;
  private failed = false;
  private cancelled = false;
  private ending = false;
  private settled = false;
  private inflight: Promise<void> | null = null;
  private readonly begun: Promise<void>;
  private readonly pieceBytes: number;
  private readonly pieceMost: number;
  private readonly keepMost: number;
  /** How it went, once `finish` is done. */
  went: Went | null = null;

  constructor(
    private readonly hub: StreamHub,
    readonly id: string,
    opts: UploadOptions = {},
  ) {
    this.pieceBytes = even(Math.max(2, opts.pieceBytes ?? PIECE_BYTES));
    this.pieceMost = even(Math.max(this.pieceBytes, opts.pieceMost ?? PIECE_MOST));
    this.keepMost = even(opts.keepMost ?? PCM_MOST);
    let begun: Promise<void>;
    try {
      begun = hub.begin(id);
    } catch (err) {
      begun = Promise.reject(err);
    }
    this.begun = begun.then(
      () => {
        this.ready = true;
        this.pump();
      },
      () => this.fail(),
    );
  }

  /** Whether pieces still go to the hub as they are heard. */
  get streaming(): boolean {
    return !this.failed && !this.cancelled;
  }

  /** How much PCM is kept now. */
  get kept(): number {
    return this.len;
  }

  /** What the mic gave, little-endian 16-bit: kept, and streamed as pieces fill. Past `keepMost`, dropped. */
  push(pcm: Uint8Array) {
    if (this.cancelled || this.settled || !pcm.length) return;
    const room = this.keepMost - this.len;
    const n = even(Math.min(room, pcm.length));
    if (n <= 0) return;
    this.grow(this.len + n);
    this.buf.set(pcm.subarray(0, n), this.len);
    this.len += n;
    this.pump();
  }

  private grow(need: number) {
    if (need <= this.buf.length) return;
    const next = new Uint8Array(Math.min(Math.max(need, this.buf.length * 2, 64 * 1024), Math.max(need, this.keepMost)));
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  /** Sends the next piece, if one is due and none is in flight. */
  private pump() {
    if (!this.ready || this.failed || this.cancelled || this.inflight) return;
    const n = even(Math.min(this.len - this.sent, this.pieceMost));
    if (n <= 0 || (n < this.pieceBytes && !this.ending)) return;
    const seq = this.seq++;
    // A copy: the buffer may grow while it goes.
    const piece = toBase64(this.buf.slice(this.sent, this.sent + n));
    let going: Promise<void>;
    try {
      going = this.hub.chunk(this.id, seq, piece);
    } catch (err) {
      going = Promise.reject(err);
    }
    this.inflight = going.then(
      () => {
        this.sent += n;
      },
      () => this.fail(),
    );
    void this.inflight.then(() => {
      this.inflight = null;
      this.pump();
    });
  }

  /** Streaming stopped: the hub forgets what it has; every sample is still kept here. */
  private fail() {
    if (this.failed) return;
    this.failed = true;
    if (!this.cancelled) this.hub.abort(this.id);
  }

  /** The member stopped: the rest goes, and the hub writes it down; sent whole if streaming failed. */
  async finish(): Promise<Heard> {
    this.ending = true;
    await this.begun;
    while (this.streaming && (this.inflight || this.sent < this.len)) {
      this.pump();
      const waiting = this.inflight;
      if (!waiting) break;
      // Its own `then` runs first: it clears it and sends the next, if any.
      await waiting;
    }
    if (this.cancelled) return this.done("nothing", { ok: true, text: "" });
    if (!this.len) {
      if (!this.failed) this.hub.abort(this.id);
      return this.done("nothing", { ok: true, text: "" });
    }
    if (!this.failed && this.sent === this.len) {
      try {
        const heard = await this.hub.end(this.id);
        if (this.cancelled) return this.done("nothing", { ok: true, text: "" });
        return this.done("streamed", heard);
      } catch {
        // No answer (the line dropped, the hub forgot it): sent whole.
        this.failed = true;
      }
    }
    if (this.cancelled) return this.done("nothing", { ok: true, text: "" });
    return this.sendWhole();
  }

  /**
   * The recording sent whole again, from what is still kept (`retryWhole`): a finish that failed (the provider busy, a
   * timeout, the line dropped) keeps every sample here until it is written down, cancelled, or `release`d.
   */
  async retryWhole(): Promise<Heard> {
    if (this.cancelled || !this.len) return this.done("nothing", { ok: true, text: "" });
    return this.sendWhole();
  }

  /** Whether samples are still kept for `retryWhole`. */
  get retained(): boolean {
    return !this.cancelled && this.len > 0;
  }

  private async sendWhole(): Promise<Heard> {
    const pcm = this.buf.subarray(0, this.len);
    let heard: Heard;
    try {
      heard = await this.hub.whole(pcm);
    } catch (err) {
      // Kept for a retry: nothing written down yet.
      this.went = "whole";
      this.settled = true;
      throw err;
    }
    return this.done("whole", heard);
  }

  /**
   * How it went. The samples are let go once the hub wrote them down (or nothing was there, or it was cancelled); a
   * refusal keeps them, so `retryWhole` sends them again with no word lost, until `release`.
   */
  private done(went: Went, heard: Heard): Heard {
    this.went = went;
    this.settled = true;
    if (heard.ok || this.cancelled || went === "nothing") this.release();
    return heard;
  }

  /**
   * Stops and keeps nothing: what is in flight lands on nothing, and the hub forgets the recording. While the begin is
   * unanswered, the abort waits for it: reads of one line are answered in no set order, so an abort sent beside its
   * begin could be read first, find nothing, and leave the begin to hold a stream for 90 seconds.
   */
  cancel() {
    if (this.cancelled) return;
    const told = this.failed || this.settled;
    this.cancelled = true;
    this.release();
    if (told) return;
    if (this.ready) return this.hub.abort(this.id);
    // `begun` never rejects; a begin refused holds nothing on the hub, so nothing to call off.
    void this.begun.then(() => {
      if (!this.failed) this.hub.abort(this.id);
    });
  }

  /** What is kept let go: no retry from here on. */
  release() {
    this.buf = new Uint8Array(0);
    this.len = 0;
    this.sent = 0;
  }
}

function even(n: number): number {
  return n - (n % 2);
}

/** A recording's id: one the hub takes (letters, digits, `-`), different every time. */
export function streamId(random: () => string = () => globalThis.crypto.randomUUID()): string {
  return random().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || `rec-${Date.now()}`;
}

/** Whether the hub's dictation status says it takes streamed recordings: an older hub says nothing, so it does not. */
export function hubTakesStreams(status: unknown): boolean {
  const s = status as { streaming_pcm?: unknown; status?: { streaming_pcm?: unknown } } | null | undefined;
  return (s?.status ?? s)?.streaming_pcm === true;
}

/**
 * Whether a recording is streamed as it is heard: only as a WAV (a local model, chat audio; a cloud transcriptions
 * endpoint takes the recording as the browser recorded it), with an audio worklet in the browser, to a hub that says
 * it takes it. Else the browser's recorder records it, and it goes whole.
 */
export function mayStream(o: { wav: boolean; worklet: boolean; hub: boolean }): boolean {
  return o.wav && o.worklet && o.hub;
}
