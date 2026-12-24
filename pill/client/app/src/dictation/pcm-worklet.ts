// The audio worklet that hears the mic for a streamed recording: each block
// it is given (128 frames at the context's own rate, 44.1 or 48 kHz) is
// made mono and 16 kHz 16-bit (`Downsampler`), and every tenth of a second
// what it has goes to the page, which streams it to the hub (`pcm.ts`).
// Told "flush", it sends what is left, says "flushed", and stops.
//
// Loaded with `audioWorklet.addModule` from the URL Vite gives it
// (`?worker&url`): a file of its own under `/assets/`, never a `blob:` or
// `data:` address, so the app's `script-src 'self'` lets it run.

import { Downsampler, PCM_RATE, downmix } from "./pcm";

// What an AudioWorkletGlobalScope has: the DOM library does not say.
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: new (options?: unknown) => unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}

/** The processor's name, as the page asks for it. */
const NAME = "pill-pcm16";
/** A tenth of a second of 16 kHz samples: how much waits before it goes to the page. */
const POST_EVERY = PCM_RATE / 10;

class PcmProcessor extends AudioWorkletProcessor {
  private readonly down = new Downsampler(sampleRate, PCM_RATE);
  private waiting: Int16Array[] = [];
  private count = 0;
  private live = true;

  constructor(options?: unknown) {
    super(options);
    this.port.onmessage = (e: MessageEvent) => {
      if (e.data !== "flush" || !this.live) return;
      this.live = false;
      this.keep(this.down.flush());
      this.post();
      this.port.postMessage("flushed");
    };
  }

  process(inputs: Float32Array[][]): boolean {
    if (!this.live) return false;
    const channels = inputs[0];
    if (channels && channels.length && channels[0]!.length) {
      this.keep(this.down.push(downmix(channels)));
      if (this.count >= POST_EVERY) this.post();
    }
    return true;
  }

  private keep(samples: Int16Array) {
    if (!samples.length) return;
    this.waiting.push(samples);
    this.count += samples.length;
  }

  /** What waits goes to the page, its buffer handed over. */
  private post() {
    if (!this.count) return;
    const out = new Int16Array(this.count);
    let at = 0;
    for (const part of this.waiting) {
      out.set(part, at);
      at += part.length;
    }
    this.waiting = [];
    this.count = 0;
    this.port.postMessage(out, [out.buffer]);
  }
}

registerProcessor(NAME, PcmProcessor);
