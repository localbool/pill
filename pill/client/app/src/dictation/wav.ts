// What the browser recorded (Chrome's WebM, Safari's and iPhone's M4A,
// Firefox's Ogg), made the WAV local and chat audio models take (16 kHz,
// mono, 16-bit) before it goes to the hub, so the hub needs no converter to
// read it. A recording the browser cannot decode, or one for a cloud
// transcriptions endpoint, goes as it was recorded. Through a pill.link
// relay, a WAV too large for one message goes as recorded too. What is too
// large for one message even so goes in pieces (`send.ts`); only a hub that
// takes none refuses it, before it is sent (`audioMost`, `checkSize`).
//
// Pure but for `browserDecode`: tests hand in their own decoder.

import { NARROW_FRAGMENT, RELAY_IN_FLIGHT, RELAY_IN_FLIGHT_512, RELAY_IN_FLIGHT_WIDE, WIDEST_FRAGMENT, base64Most } from "../../../sync/src/pace.js";

/** The rate speech models take. */
export const RATE = 16000;
/** The most audio one message carries, as the hub says (`DICTATION_AUDIO_MOST`). */
export const AUDIO_MOST = 25 << 20;
/**
 * The most audio one message carries through a pill.link relay: it goes whole, as base64 in one read, and the relay
 * that agreed no wider frames holds at most 1 MiB of a stream before it closes the line (4029). It is held to what fits in flight beside
 * the rest (`RELAY_IN_FLIGHT`), so while it goes the reserve kept for messages typed stays whole. About 18 seconds as
 * a 16 kHz WAV (a longer one goes as the browser recorded it: minutes).
 */
export const RELAY_AUDIO_MOST = base64Most(RELAY_IN_FLIGHT);

/**
 * The most audio one message may carry: less when it may cross a pill.link relay, by the fragment the line's relay
 * agreed (`Status.relayFragment`; 0: not known, or none wider), as the engine paces what it sends (`pace.ts`).
 */
export function audioMost(relay: boolean, fragment = 0): number {
  if (!relay) return AUDIO_MOST;
  if (fragment >= WIDEST_FRAGMENT) return base64Most(RELAY_IN_FLIGHT_512);
  return fragment > NARROW_FRAGMENT ? base64Most(RELAY_IN_FLIGHT_WIDE) : RELAY_AUDIO_MOST;
}

/**
 * Fails before anything is sent when what would go up is over `most`, in the words the hub uses for a recording too
 * long (`plainError` reads them as "That recording is too long").
 */
export function checkSize(up: Upload, most: number): Upload {
  if (!up.empty && up.bytes.length > most) throw new Error(`a recording is at most ${Math.floor(most / 1024)} KB here, and this one is ${Math.ceil(up.bytes.length / 1024)} KB`);
  return up;
}

export interface Decoded {
  sampleRate: number;
  channels: Float32Array[];
}
export type Decode = (bytes: ArrayBuffer) => Promise<Decoded>;

/** What goes to the hub; `empty` when nothing was recorded, so nothing goes. */
export interface Upload {
  bytes: Uint8Array;
  mime: string;
  empty?: boolean;
}

/**
 * Whether what is recorded goes as a WAV, by the dictation row: for a local
 * model (its runner takes WAV alone) and for chat audio (WAV or MP3 alone).
 * A cloud transcriptions endpoint takes what the browser recorded, smaller
 * and at its own rate, so it goes as recorded.
 */
export function wantsWav(row: { transcription?: unknown } | null | undefined): boolean {
  const t = (row?.transcription ?? {}) as { mode?: unknown; wire_format?: unknown };
  return t.mode === "local" || t.wire_format === "chat_input_audio";
}

/**
 * Whether Settings says the hub needs ffmpeg: it has none, what writes speech
 * down is on and takes WAV alone (a local model, or chat audio), and a channel
 * could send a voice note (OGG, CAF, M4A), which only ffmpeg makes a WAV of.
 * App recordings reach the hub as WAV. Turned off, the format chosen before is
 * kept, but voice notes go to the transcription role as they came.
 */
export function ffmpegNote(row: { transcription?: unknown } | null | undefined, ffmpeg: boolean | undefined, channels: number): boolean {
  const t = (row?.transcription ?? {}) as { mode?: unknown; wire_format?: unknown };
  const takesWav = t.mode === "local" || (t.mode === "api" && t.wire_format === "chat_input_audio");
  return ffmpeg === false && channels > 0 && takesWav;
}

/** Whether a MIME type (its parameters ignored) is WAV. */
export function isWavType(mime: string): boolean {
  return ["audio/wav", "audio/x-wav", "audio/wave"].includes(mime.split(";")[0]!.trim().toLowerCase());
}

/** The channels averaged into one. */
export function mono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0]!;
  const n = Math.min(...channels.map((c) => c.length));
  const out = new Float32Array(n);
  for (const c of channels) for (let i = 0; i < n; i++) out[i] = out[i]! + c[i]! / channels.length;
  return out;
}

/**
 * `x` at `from` Hz, at `to` Hz: each new sample the mean of the old ones it
 * stands for when there are fewer, else read between its two nearest. The
 * hub resamples the same way (`dictation::resample`).
 */
export function resample(x: Float32Array, from: number, to: number): Float32Array {
  if (from === to || !x.length) return x;
  const ratio = from / to;
  const out = new Float32Array(Math.floor(x.length / ratio));
  const last = x.length - 1;
  for (let i = 0; i < out.length; i++) {
    const at = i * ratio;
    if (ratio > 1) {
      const lo = Math.min(Math.max(0, Math.ceil(at - ratio / 2)), last);
      const hi = Math.min(Math.max(lo + 1, Math.ceil(at + ratio / 2)), x.length);
      let sum = 0;
      for (let j = lo; j < hi; j++) sum += x[j]!;
      out[i] = sum / (hi - lo);
    } else {
      const lo = Math.min(Math.floor(at), last);
      const hi = Math.min(lo + 1, last);
      out[i] = x[lo]! + (x[hi]! - x[lo]!) * (at - lo);
    }
  }
  return out;
}

/** A mono 16-bit PCM WAV of `samples` (each in -1..1) at `rate`. */
export function encodeWav(samples: Float32Array, rate: number): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => (out[at + i] = c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Number.isFinite(samples[i]!) ? Math.max(-1, Math.min(1, samples[i]!)) : 0;
    v.setInt16(44 + i * 2, Math.round(s * 32767), true);
  }
  return out;
}

/**
 * What goes to the hub for a recording of type `mime`: a 16 kHz mono WAV
 * when `decode` reads it, else the recording as it was (the hub reads it
 * with ffmpeg, if it has it). Nothing decoded is `empty`. A WAV over
 * `most` goes as it was recorded too: it is the smaller.
 */
export async function toUpload(bytes: Uint8Array, mime: string, decode: Decode | null, most = AUDIO_MOST): Promise<Upload> {
  const raw: Upload = { bytes, mime };
  if (!bytes.length) return { ...raw, empty: true };
  if (!decode || isWavType(mime)) return raw;
  let decoded: Decoded;
  try {
    // A copy: decoding takes the buffer it is given.
    decoded = await decode(bytes.slice().buffer);
  } catch {
    return raw;
  }
  if (!decoded.channels.length || !decoded.sampleRate) return raw;
  const samples = resample(mono(decoded.channels), decoded.sampleRate, RATE);
  if (!samples.length) return { ...raw, empty: true };
  const wav = encodeWav(samples, RATE);
  return wav.length > most ? raw : { bytes: wav, mime: "audio/wav" };
}

type Ctx = { decodeAudioData(b: ArrayBuffer, ok?: (a: AudioBuffer) => void, no?: (e: unknown) => void): Promise<AudioBuffer> | void; close?: () => Promise<void> };

/**
 * The browser's own decoder, or null where it has none. An offline context
 * at 16 kHz resamples as it decodes; where one cannot be made at that rate
 * (older Safari), one at 48 kHz, else a live one, closed after.
 */
export function browserDecode(): Decode | null {
  const g = globalThis as unknown as Record<string, unknown>;
  const Offline = (g.OfflineAudioContext ?? g.webkitOfflineAudioContext) as (new (ch: number, len: number, rate: number) => Ctx) | undefined;
  const Live = (g.AudioContext ?? g.webkitAudioContext) as (new () => Ctx) | undefined;
  if (!Offline && !Live) return null;
  const make = (): { ctx: Ctx; live: boolean } => {
    for (const rate of [RATE, 48000]) {
      try {
        if (Offline) return { ctx: new Offline(1, 1, rate), live: false };
      } catch {
        // That rate is not one this browser makes: the next.
      }
    }
    return { ctx: new Live!(), live: true };
  };
  return async (buffer) => {
    const { ctx, live } = make();
    try {
      // Older Safari answers by callback alone; newer browsers by both.
      const audio = await new Promise<AudioBuffer>((ok, no) => {
        const p = ctx.decodeAudioData(buffer, ok, no);
        if (p && typeof p.then === "function") p.then(ok, no);
      });
      const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
      return { sampleRate: audio.sampleRate, channels };
    } finally {
      if (live) void ctx.close?.().catch(() => {});
    }
  };
}

/** A mono 16-bit WAV at `rate` of `pcm`, its samples little-endian already: the header put before them, as the hub does. */
export function wavOfPcm(pcm: Uint8Array, rate = RATE): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => (out[at + i] = c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + pcm.length, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}
