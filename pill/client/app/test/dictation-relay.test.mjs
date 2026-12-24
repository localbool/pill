// Dictation through a pill.link relay (dictation/wav.ts, record.ts): a recording goes whole, as base64 in one read,
// so through a relay it is held to what fits in flight (`RELAY_IN_FLIGHT`, `@pill/sync` `pace.ts`), leaving the
// reserve for messages typed whole while it goes. A WAV
// too large for that goes as the browser recorded it (smaller); one still too large is refused before it is sent,
// and the member reads "That recording is too long", as for a refusal by the engine itself. Off a relay, nothing
// changes: up to the hub's own 25 MiB.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const W = await load("dictation/wav");
const { createSession, plainError } = await load("dictation/session");
const P = await load("../../sync/src/pace");

const KiB = 1024;
const tone = (rate, seconds) => Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / rate));
/** A decoder that hears `seconds` of a 48 kHz tone in whatever it is given. */
const hears = (seconds) => async () => ({ sampleRate: 48000, channels: [tone(48000, seconds)] });

test("through a relay, one recording carries at most what fits in flight, the reserve kept whole; off it, the hub's 25 MiB", () => {
  assert.equal(W.audioMost(false), W.AUDIO_MOST);
  assert.equal(W.audioMost(true), W.RELAY_AUDIO_MOST);
  assert.equal(W.RELAY_AUDIO_MOST, P.base64Most(P.RELAY_IN_FLIGHT));
  assert.equal(W.RELAY_AUDIO_MOST, 583_068);
  assert.ok(P.base64Cost(W.RELAY_AUDIO_MOST) <= P.RELAY_IN_FLIGHT, "fits in flight");
  assert.ok(P.base64Cost(W.RELAY_AUDIO_MOST + 1) > P.RELAY_IN_FLIGHT, "the most that does");
  // Held at the cap, it leaves the whole reserve for small frames (192 KiB).
  assert.ok(P.RELAY_MESSAGE_MOST - P.base64Cost(W.RELAY_AUDIO_MOST) >= P.RELAY_MESSAGE_MOST - P.RELAY_IN_FLIGHT);
  // About 18 seconds of a 16 kHz mono 16-bit WAV; 10 seconds fit.
  const seconds = (W.RELAY_AUDIO_MOST - 44) / (W.RATE * 2);
  assert.ok(seconds > 17 && seconds < 19, `${seconds} s`);
  assert.ok(44 + 10 * W.RATE * 2 <= W.RELAY_AUDIO_MOST);
});

test("a WAV too large for the relay goes as recorded; one still too large is refused in the hub's words, never sent", async () => {
  const most = W.audioMost(true);
  // A short one: a WAV, as ever.
  const short = W.checkSize(await W.toUpload(new Uint8Array(4 * KiB).fill(1), "audio/webm;codecs=opus", hears(5), most), most);
  assert.equal(short.mime, "audio/wav");
  assert.ok(short.bytes.length <= most);
  // Half a minute: the WAV would be about 960 KB; the recording itself (about 120 KB of Opus) goes.
  const recorded = new Uint8Array(120 * KiB).fill(2);
  const long = W.checkSize(await W.toUpload(recorded, "audio/webm;codecs=opus", hears(30), most), most);
  assert.equal(long.mime, "audio/webm;codecs=opus");
  assert.equal(long.bytes.length, recorded.length);
  // Off a relay, the same half minute goes as a WAV.
  const direct = W.checkSize(await W.toUpload(recorded, "audio/webm;codecs=opus", hears(30), W.audioMost(false)), W.audioMost(false));
  assert.equal(direct.mime, "audio/wav");
  // A recording that is itself too large: refused before anything is sent.
  const huge = new Uint8Array(most + 1);
  assert.throws(() => W.checkSize({ bytes: huge, mime: "audio/webm" }, most), (e) => plainError(e) === "That recording is too long");
  // Nothing heard is never refused.
  assert.deepEqual(W.checkSize({ bytes: new Uint8Array(0), mime: "audio/webm", empty: true }, most).empty, true);
});

test("the engine's own refusal of a message too large for the relay reads as a recording too long", () => {
  const reason = `It is ${P.TOO_LARGE_FOR_RELAY}: about 1.2 MB, and at most 960 KB goes at once.`;
  assert.equal(plainError(new Error(reason)), "That recording is too long");
  assert.equal(plainError(reason), "That recording is too long");
});

test("a recording refused as too long is said where the mic was, and the mic is let go", async () => {
  const said = [];
  let phase = "idle";
  const stream = { live: true, getTracks: () => [{ stop: () => (stream.live = false) }] };
  const deps = {
    can: () => true,
    getStream: async () => stream,
    type: () => "audio/webm",
    recorder: () => ({
      state: "inactive",
      mimeType: "audio/webm",
      ondataavailable: null,
      onstop: null,
      start() {
        this.state = "recording";
      },
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: { size: 5 } });
        this.onstop?.();
      },
    }),
    // What record.ts does with a recording over the relay's most.
    send: async () => W.checkSize({ bytes: new Uint8Array(W.RELAY_AUDIO_MOST + 1), mime: "audio/webm" }, W.RELAY_AUDIO_MOST),
    now: () => 0,
  };
  const view = { phase: (p) => (phase = p), owner: () => {}, since: () => {}, said: (s) => s && said.push(s) };
  const session = createSession(deps, view);
  const words = [];
  await session.toggle("mic-a", true, (w) => words.push(w), () => {});
  assert.equal(phase, "recording");
  session.stop();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(phase, "idle");
  assert.deepEqual(said, [{ owner: "mic-a", why: "That recording is too long" }]);
  assert.deepEqual(words, []);
  assert.equal(stream.live, false);
});
