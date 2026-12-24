// How loud the member speaks, as a recording goes: a level in [0, 1] the composer's waveform draws (`VoiceComposerBar`)
// and a mic's small bars follow. Read from an analyser on the microphone's audio, never from what goes to the hub.
//
// A streamed recording (`capture.ts`) already has an audio context and the microphone's source in it: the analyser is
// put on that same source (one context per microphone: Safari on iPhone glitches the audio with two on one stream).
// A recording made by the browser's recorder has neither: a small context of its own is opened for the meter alone,
// and closed with it. Either way the meter is closed the moment the recording stops or is cancelled, and nothing of it
// runs while no one records: no timer, no frame. Where the browser has no audio context or analyser, there is no meter
// and the waveform lies flat; nothing throws.
//
// A level read by no one costs nothing: the analyser is only read when the waveform draws a frame, and only while it
// records. A stand-in (`standIn`) gives the waveform a level of its own (the tests and the screenshots), so it is the
// same at every run.

/** As much of an `AnalyserNode` as the meter reads. */
export interface AnalyserLike {
  fftSize: number;
  smoothingTimeConstant: number;
  getFloatTimeDomainData?(into: Float32Array): void;
  getByteTimeDomainData(into: Uint8Array): void;
  disconnect(): void;
}

/** A source on the microphone: the analyser is connected to it. */
export interface SourceLike {
  connect(to: unknown): unknown;
  disconnect(): void;
}

/** What a context gives the meter. */
export interface MeterContextLike {
  createAnalyser?(): AnalyserLike;
  createMediaStreamSource?(stream: unknown): SourceLike;
  close?(): Promise<void>;
  /** Whether it runs: a context made outside a press starts suspended in some browsers (WebKit), reading silence. */
  readonly state?: string;
  resume?(): Promise<void>;
}

/** A level as the speaker is heard now, and its letting go. */
export interface Meter {
  /** The level now, in [0, 1]. */
  level(): number;
  /** Lets go of the analyser (and the context it opened, if any); a level read after is 0. Twice is once. */
  close(): void;
}

/** The analyser's window: 256 samples, a few milliseconds of speech at any rate. */
export const FFT_SIZE = 256;
/** How much of the last window an analyser keeps (its own smoothing, for its frequency data). */
export const SMOOTHING = 0.72;
/** Below this RMS it is the room, not a voice: the bar lies flat. */
export const NOISE_FLOOR = 0.008;
/** An RMS this loud fills the bar: a voice speaking up close, never a shout needed. */
export const FULL_RMS = 0.22;
/** The curve: quiet speech lifted, loud speech held under the top. */
export const CURVE = 0.65;

/** The RMS of samples around 0 (floats in [-1, 1]). */
export function rmsOfFloats(xs: ArrayLike<number>): number {
  if (!xs.length) return 0;
  let sum = 0;
  for (let i = 0; i < xs.length; i++) sum += xs[i]! * xs[i]!;
  return Math.sqrt(sum / xs.length);
}

/** The RMS of a byte waveform (128 is silence), as `getByteTimeDomainData` gives it. */
export function rmsOfBytes(xs: ArrayLike<number>): number {
  if (!xs.length) return 0;
  let sum = 0;
  for (let i = 0; i < xs.length; i++) {
    const v = (xs[i]! - 128) / 128;
    sum += v * v;
  }
  return Math.sqrt(sum / xs.length);
}

/** An RMS as a level in [0, 1]: the room's noise taken off, scaled to a voice, and curved so speech moves the bar. */
export function amplitudeOf(rms: number): number {
  if (!Number.isFinite(rms) || rms <= NOISE_FLOOR) return 0;
  const clamped = Math.min(1, (rms - NOISE_FLOOR) / (FULL_RMS - NOISE_FLOOR));
  return Math.pow(clamped, CURVE);
}

/** A meter reading `analyser`; `closed` lets go of whatever else was opened for it. */
export function analyserMeter(analyser: AnalyserLike, closed?: () => void): Meter {
  const floats = typeof analyser.getFloatTimeDomainData === "function" ? new Float32Array(analyser.fftSize) : null;
  const bytes = floats ? null : new Uint8Array(analyser.fftSize);
  let open = true;
  return {
    level: () => {
      if (!open) return 0;
      try {
        if (floats) {
          analyser.getFloatTimeDomainData!(floats);
          return amplitudeOf(rmsOfFloats(floats));
        }
        analyser.getByteTimeDomainData(bytes!);
        return amplitudeOf(rmsOfBytes(bytes!));
      } catch {
        return 0;
      }
    },
    close: () => {
      if (!open) return;
      open = false;
      try {
        analyser.disconnect();
      } catch {
        // Not connected.
      }
      closed?.();
    },
  };
}

/** An analyser made in `audio`, set as the meter reads it; null where the context makes none. */
function analyserIn(audio: MeterContextLike): AnalyserLike | null {
  if (typeof audio.createAnalyser !== "function") return null;
  const a = audio.createAnalyser();
  a.fftSize = FFT_SIZE;
  a.smoothingTimeConstant = SMOOTHING;
  return a;
}

/**
 * A meter on a source already in a context (a streamed recording's): the analyser joins that source, and closing it
 * disconnects the analyser alone, never the source or the context, which the capture lets go of itself. Null where
 * the context makes no analyser.
 */
export function meterOn(audio: MeterContextLike, source: SourceLike): Meter | null {
  try {
    const a = analyserIn(audio);
    if (!a) return null;
    source.connect(a);
    return analyserMeter(a);
  } catch {
    return null;
  }
}

/**
 * A meter of its own on `stream` (a recording made by the browser's recorder): a context opened for it, closed with
 * it. Null where there is no context (`make` throws or gives none) or it makes no analyser: nothing is left open then.
 */
export function openMeter(stream: unknown, make: () => MeterContextLike | null): Meter | null {
  let audio: MeterContextLike | null = null;
  const shut = () => {
    try {
      void audio?.close?.().catch(() => {});
    } catch {
      // Closed already.
    }
  };
  try {
    audio = make();
    if (!audio || typeof audio.createMediaStreamSource !== "function") return (shut(), null);
    const a = analyserIn(audio);
    if (!a) return (shut(), null);
    const source = audio.createMediaStreamSource(stream);
    source.connect(a);
    // Made after the microphone was granted, not in the press itself: started if it was left suspended, never waited on.
    if (audio.state !== undefined && audio.state !== "running") {
      try {
        void audio.resume?.().catch(() => {});
      } catch {
        // Left suspended: the wave lies flat, the recording goes on.
      }
    }
    return analyserMeter(a, () => {
      try {
        source.disconnect();
      } catch {
        // Not connected.
      }
      shut();
    });
  } catch {
    shut();
    return null;
  }
}

// ---------------------------------------------------------------- the waveform's levels, as it scrolls

/** How often a new level comes in from the right, in milliseconds. */
export const SAMPLE_MS = 45;

/**
 * The levels a waveform shows, newest last: one comes in every `SAMPLE_MS` while it records, and the oldest go out at
 * the left once there are more than it has room for. Each new one is eased toward the last, so a bar never jumps from
 * silence to the top in one step.
 */
export class Wave {
  private levels: number[] = [];
  constructor(private most = 256) {}

  /** Room for `n` bars: older levels past that go. */
  room(n: number): void {
    this.most = Math.max(1, Math.floor(n));
    if (this.levels.length > this.most) this.levels.splice(0, this.levels.length - this.most);
  }

  /** A new level, eased from the last. */
  push(level: number): void {
    const v = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0));
    const last = this.levels[this.levels.length - 1] ?? 0;
    this.levels.push(last * 0.35 + v * 0.65);
    if (this.levels.length > this.most) this.levels.splice(0, this.levels.length - this.most);
  }

  /** The levels, oldest first. */
  all(): readonly number[] {
    return this.levels;
  }

  clear(): void {
    this.levels = [];
  }
}

/** A voice's level at time `t` (ms), the same at every run: words and the pauses between them. For stand-ins. */
export function demoLevel(t: number): number {
  const s = t / 1000;
  // Syllables (a few a second), riding words (a second or so each) with short pauses between.
  const syllable = 0.55 + 0.45 * Math.sin(s * 2 * Math.PI * 4.3) * Math.sin(s * 2 * Math.PI * 1.7 + 0.6);
  const word = Math.max(0, Math.sin(s * 2 * Math.PI * 0.55 + 0.4));
  const breath = 0.18 * Math.sin(s * 2 * Math.PI * 7.9 + 1.1);
  return Math.max(0, Math.min(1, word * (syllable + breath)));
}

/** The levels a wave would hold after `n` samples of `level`, newest last: a waveform drawn already full. */
export function filledWave(n: number, level: (t: number) => number = demoLevel, end = 6_000): number[] {
  const w = new Wave(n);
  for (let i = n - 1; i >= 0; i--) w.push(level(end - i * SAMPLE_MS));
  return [...w.all()];
}

/**
 * The heights of `count` bars of a calm, still meter (reduced motion): one level spread over a gentle hump, highest in
 * the middle, never scrolling.
 */
export function stillBars(level: number, count: number): number[] {
  const v = Math.max(0, Math.min(1, level));
  return Array.from({ length: Math.max(0, count) }, (_, i) => {
    const x = count > 1 ? i / (count - 1) : 0.5;
    const hump = 0.35 + 0.65 * Math.sin(Math.PI * x);
    const ripple = 0.85 + 0.15 * Math.sin(i * 1.7);
    return v * hump * ripple;
  });
}

// ---------------------------------------------------------------- the waveform drawn

/** A bar's width, the gap between bars, and the quiet baseline tick's height, in CSS pixels. */
export const BAR_W = 2.5;
export const BAR_GAP = 3;
export const TICK_H = 3;
/** How many bars fit across `width` CSS pixels. */
export const barsFor = (width: number): number => Math.max(0, Math.floor((width + BAR_GAP) / (BAR_W + BAR_GAP)));

/**
 * Draws `levels` (newest last) right-aligned across the canvas: each a rounded bar centred on the middle, at least the
 * baseline tick tall. `quiet`: the colour of the tick a silent bar is drawn as.
 */
export function drawWave(g: CanvasRenderingContext2D, width: number, height: number, levels: readonly number[], ink: string, quiet: string): void {
  g.clearRect(0, 0, width, height);
  const n = barsFor(width);
  const step = BAR_W + BAR_GAP;
  const mid = height / 2;
  const most = Math.max(TICK_H, height - 4);
  const shown = levels.slice(Math.max(0, levels.length - n));
  // Room the newest bars have not filled yet: baseline ticks, so the bar reads as listening from the first frame.
  const pad = n - shown.length;
  const right = width - (width - (n * step - BAR_GAP)) / 2;
  for (let i = 0; i < n; i++) {
    const v = i < pad ? 0 : shown[i - pad]!;
    const h = Math.max(TICK_H, v * most);
    const x = right - (n - i) * step + BAR_GAP;
    const loud = h > TICK_H + 0.5;
    g.fillStyle = loud ? ink : quiet;
    const y = mid - h / 2;
    if (typeof g.roundRect === "function") {
      g.beginPath();
      g.roundRect(x, y, BAR_W, h, BAR_W / 2);
      g.fill();
    } else g.fillRect(x, y, BAR_W, h);
  }
}
