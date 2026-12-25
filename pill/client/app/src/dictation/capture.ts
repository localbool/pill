// A recording streamed as it is heard: the mic's stream through the
// `pill-pcm16` audio worklet (`pcm-worklet.ts`) to the hub (`PcmUpload`).
// Every step of starting it is bounded: a worklet that does not load in
// time, a context that does not start, or anything that throws leaves
// nothing running, and the session records with the browser's recorder
// instead.
//
// The browser's audio objects and the hub are handed in (`record.ts` hands
// in the real ones), so tests drive it without a page.

import { meterOn } from "./meter";
import type { AnalyserLike, Meter } from "./meter";
import { PCM_MOST, PCM_RATE, PcmUpload, leBytes, streamId } from "./pcm";
import type { EndedBy, StreamHub } from "./pcm";
import type { Capture, CaptureEnd, StreamLike } from "./session";

/** The processor's name, as `pcm-worklet.ts` registers it. */
export const WORKLET = "pill-pcm16";
/** How long the worklet's module is given to load: a fetch that stalls records with the recorder instead. */
export const ADD_MODULE_WAIT_MS = 1_500;
/** How long an audio context is given to start. */
export const RESUME_WAIT_MS = 1_000;
/** How long the worklet is given to hand over what it still holds once the member stops. */
export const FLUSH_WAIT_MS = 500;

/** `p`, or `otherwise` once `ms` have passed. */
export function within<T>(p: Promise<T>, ms: number, otherwise: T): Promise<T> {
  return Promise.race([p, new Promise<T>((r) => setTimeout(() => r(otherwise), ms))]);
}

export interface AudioNodeLike {
  connect(to: unknown): unknown;
  disconnect(): void;
}
export interface WorkletNodeLike extends AudioNodeLike {
  port: { onmessage: ((e: { data: unknown }) => void) | null; postMessage(message: unknown): void };
}
/** As much of an `AudioContext` as a capture uses. */
export interface AudioContextLike {
  readonly state: string;
  readonly destination: unknown;
  readonly audioWorklet: { addModule(url: string): Promise<void> };
  createMediaStreamSource(stream: StreamLike): AudioNodeLike;
  /** An analyser for the level meter (`meter.ts`): left out where the browser has none, and the meter is then none. */
  createAnalyser?(): AnalyserLike;
  resume(): Promise<void>;
  close(): Promise<void>;
}

export interface CaptureDeps {
  /** A new audio context. */
  context(): AudioContextLike;
  /** The `pill-pcm16` node in `audio`, once its module is loaded. */
  node(audio: AudioContextLike): WorkletNodeLike;
  /** Where the worklet's module is: a file of the app's own (`script-src 'self'`). */
  worklet: string;
  /** The hub the recording streams to. */
  hub(): StreamHub;
  /** The recording's id. */
  id?(): string;
  /** The most PCM the hub takes of one recording (`PCM_MOST`). */
  most?: number;
  waits?: { addModule?: number; resume?: number; flush?: number };
}

/**
 * What `stream` hears, streamed to the hub as it is heard; null where it cannot start, nothing left running then and
 * nothing sent to the hub. `finish(release)` hands over what the worklet still holds before the microphone is let go
 * (`release`), so the last of what was said is kept; `cancel` lets everything go at once.
 */
export async function startCapture(stream: StreamLike, deps: CaptureDeps): Promise<Capture | null> {
  const waits = { addModule: ADD_MODULE_WAIT_MS, resume: RESUME_WAIT_MS, flush: FLUSH_WAIT_MS, ...deps.waits };
  let audio: AudioContextLike;
  try {
    audio = deps.context();
  } catch {
    return null;
  }
  const shut = () => {
    try {
      void audio.close().catch(() => {});
    } catch {
      // Closed already.
    }
  };
  let source: AudioNodeLike | null = null;
  let node: WorkletNodeLike | null = null;
  let upload: PcmUpload;
  // Why it ended by itself, and who is told: whichever comes last says so.
  let end: CaptureEnd | null = null;
  let watcher: ((end: CaptureEnd) => void) | null = null;
  const ended = (by: EndedBy) => {
    end = by === "full" ? { why: "full", seconds: Math.round((deps.most ?? PCM_MOST) / (PCM_RATE * 2)) } : { why: "lost" };
    watcher?.(end);
  };
  try {
    const loaded = await within(
      audio.audioWorklet.addModule(deps.worklet).then(() => true),
      waits.addModule,
      false,
    );
    if (!loaded) throw new Error("the audio worklet did not load in time");
    source = audio.createMediaStreamSource(stream);
    node = deps.node(audio);
    source.connect(node);
    // One silent output to the speakers: every browser renders a node the destination pulls.
    node.connect(audio.destination);
    if (audio.state !== "running") await within(audio.resume(), waits.resume, undefined);
    if (audio.state !== "running") throw new Error("the audio context did not start");
    // Last: nothing is begun on the hub for a capture that did not start.
    upload = new PcmUpload(deps.hub(), (deps.id ?? streamId)(), { ended, ...(deps.most ? { most: deps.most } : {}) });
  } catch {
    try {
      source?.disconnect();
      node?.disconnect();
    } catch {
      // Not connected.
    }
    shut();
    return null;
  }
  const graph = { source: source!, node: node! };
  // How loud it is, read on this same context and source: never a second context on the microphone.
  const meter: Meter | null = meterOn(audio, graph.source);
  const port = graph.node.port;
  let flushed: (() => void) | null = null;
  port.onmessage = (e) => {
    if (e.data instanceof Int16Array) upload.push(leBytes(e.data));
    else if (e.data === "flushed") flushed?.();
  };
  let down = false;
  const teardown = () => {
    if (down) return;
    down = true;
    port.onmessage = null;
    meter?.close();
    try {
      graph.source.disconnect();
      graph.node.disconnect();
    } catch {
      // Already let go.
    }
    shut();
  };
  return {
    ...(meter ? { meter } : {}),
    watch: (fn) => {
      watcher = fn;
      if (end) fn(end);
    },
    finish: async (release) => {
      try {
        // What the worklet still holds comes first, the microphone still open: the last tenth of a second.
        if (!down) await within(new Promise<void>((r) => ((flushed = r), port.postMessage("flush"))), waits.flush, undefined);
      } finally {
        release?.();
        teardown();
      }
      return upload.finish();
    },
    // A finish the hub refused (or never answered) sent again from the samples still kept here.
    retry: () => upload.retryWhole(),
    canRetry: () => upload.retained,
    release: () => upload.release(),
    cancel: () => {
      teardown();
      upload.cancel();
    },
  };
}
