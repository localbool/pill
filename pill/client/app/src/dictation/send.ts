// A recording the browser's recorder made, sent once the member stops. One
// that fits a piece goes whole, in one message, as it always did. A longer
// one goes in pieces of at most 256 KB, each once the last is taken, so its
// length never meets what one message may carry (25 MiB; through a pill.link
// relay, about half a MiB): to a hub that takes it as it was recorded
// (`dictation_chunked_audio`), or, decoded here, as PCM to an older one that
// takes only that. A hub that said it takes no pieces gets one message, and
// only there may a recording be too long. No hub there to say is not such a
// hub: it is waited for (`knownTakes`), then the recording is not sent, and
// kept for a retry.
//
// Pure: the hub, the browser's decoder and the line's bounds are handed in
// (`record.ts` hands in the real ones), so tests drive it without a page.

import { leBytes, sendInPieces, toInt16, NOT_CONNECTED, PIECE_MOST } from "./pcm";
import type { Heard, PieceHub, Recorded } from "./pcm";
import { RATE, checkSize, mono, resample, toUpload } from "./wav";
import type { Decode } from "./wav";

/**
 * How a hub takes a recording: in pieces as it was recorded or as PCM (`recorded`), in pieces as PCM alone, or whole.
 * `unknown`: none has said (no line, no welcome yet, no answer), so nothing is taken for granted of it.
 */
export type HubTakes = "recorded" | "pcm" | "whole" | "unknown";

/**
 * How the hub takes a recording, by what it said: its welcome came (`welcomed`), with `dictation_chunked_audio` in it
 * (`recordings`), and its dictation status said whether it takes PCM in pieces (`streams`; null: no answer). Only one
 * that welcomed this device and answered takes it whole.
 */
export function takesOf(said: { welcomed: boolean; recordings: boolean; streams: boolean | null }): HubTakes {
  if (said.recordings) return "recorded";
  if (!said.welcomed || said.streams === null) return "unknown";
  return said.streams ? "pcm" : "whole";
}

/** `ask` again until the hub has said how it takes a recording, for at most `most` ms (or until `stopped`): else `unknown`. */
export async function knownTakes(ask: () => Promise<HubTakes>, most: number, opts: { every?: number; stopped?: () => boolean } = {}): Promise<HubTakes> {
  const until = Date.now() + most;
  for (;;) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<HubTakes>((r) => (timer = setTimeout(() => r("unknown"), Math.max(0, until - Date.now()))));
    const takes = await Promise.race([ask().catch((): HubTakes => "unknown"), late]);
    clearTimeout(timer);
    const left = until - Date.now();
    if (takes !== "unknown" || left <= 0 || opts.stopped?.()) return takes;
    await new Promise<void>((r) => setTimeout(r, Math.min(opts.every ?? 250, left)));
  }
}

/**
 * The largest recording decoded here to go as a WAV where the hub takes it as it was recorded too: decoded, a minute of
 * 32 kb/s speech is nine times its size, so a longer one goes as it is and is read on the hub's disk.
 */
export const DECODE_MOST = 2 << 20;

export interface SendDeps {
  /** Whether it goes as a WAV where it can: a local model, chat audio (`wantsWav`). */
  asWav: boolean;
  /** The browser's decoder; null where it has none. */
  decode: Decode | null;
  /** The most audio one message carries on the line now (`audioMost`): read once the hub has said how it takes one. */
  readonly most: number;
  takes(): Promise<HubTakes>;
  hub: PieceHub;
  /** One message. */
  whole(bytes: Uint8Array, mime: string): Promise<Heard>;
  /** A new recording's id. */
  id(): string;
  /** Whether it was cancelled: nothing more goes then. */
  stopped?: () => boolean;
  /** Aborted once cancelled: as `stopped`, and a hub writing it down already is told to stop. */
  signal?: AbortSignal;
}

/** A recording's type without its parameters, and the name it goes by. */
export function fileOf(mime: string): Recorded {
  const bare = mime.split(";")[0]!.trim();
  return { mime: bare, filename: `speech.${bare.split("/")[1] ?? "webm"}` };
}

export async function sendRecorded(blob: Blob, mime: string, deps: SendDeps): Promise<Heard> {
  const none: Heard = { ok: true, text: "" };
  if (!blob.size) return none;
  const { signal } = deps;
  const stopped = () => signal?.aborted === true || deps.stopped?.() === true;
  const takes = await deps.takes();
  if (stopped()) return none;
  if (takes === "unknown") throw new Error(NOT_CONNECTED);
  const most = deps.most;
  const bytesOf = async (part: Blob) => new Uint8Array(await part.arrayBuffer());
  // One that fits a message: a 16 kHz mono WAV where that is wanted, fits too, and the browser can decode what it
  // recorded (nothing to convert on the hub), else as it was recorded.
  if (blob.size <= most) {
    const decode = deps.asWav && (takes !== "recorded" || blob.size <= DECODE_MOST) ? deps.decode : null;
    const up = await toUpload(await bytesOf(blob), mime, decode, most);
    if (up.empty || stopped()) return none;
    if (takes !== "recorded" || up.bytes.length <= PIECE_MOST) return deps.whole(up.bytes, up.mime);
    return sendInPieces(deps.hub, deps.id(), up.bytes.length, (from, to) => up.bytes.subarray(from, to), { recorded: fileOf(up.mime), stopped, signal });
  }
  // Read a piece at a time: a long one is never in memory twice.
  if (takes === "recorded") return sendInPieces(deps.hub, deps.id(), blob.size, (from, to) => bytesOf(blob.slice(from, to)), { recorded: fileOf(mime), stopped, signal });
  const bytes = await bytesOf(blob);
  if (takes === "pcm" && deps.decode) {
    const pcm = await asPcm(bytes, deps.decode);
    if (stopped()) return none;
    if (pcm) return pcm.length ? sendInPieces(deps.hub, deps.id(), pcm.length, (from, to) => pcm.subarray(from, to), { stopped, signal }) : none;
  }
  if (stopped()) return none;
  // It fits nothing this hub takes: refused in the hub's own words, before anything goes.
  checkSize({ bytes, mime }, most);
  return deps.whole(bytes, mime);
}

/** A recording decoded to the PCM a hub takes in pieces; null where the browser cannot. */
async function asPcm(bytes: Uint8Array, decode: Decode): Promise<Uint8Array | null> {
  try {
    const { channels, sampleRate } = await decode(bytes.slice().buffer);
    if (!channels.length || !sampleRate) return null;
    return leBytes(toInt16(resample(mono(channels), sampleRate, RATE)));
  } catch {
    return null;
  }
}
