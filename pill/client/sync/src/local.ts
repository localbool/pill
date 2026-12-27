// An engine and its page face in one place, joined by a message channel:
// what the worker does, without a worker. For tests, and for a shell that
// has no workers.

import { Pill } from "./client.js";
import type { Port, Retention } from "./client.js";
import { Engine } from "./engine.js";
import type { EngineOptions } from "./engine.js";
import type { ToWorker } from "./protocol.js";

export interface Local {
  pill: Pill;
  engine: Engine;
  /** Stops the engine, saves, and closes the channel. */
  close(): Promise<void>;
}

/** `retention`: how long the page keeps what it let go of (`Pill`), its own by default. */
export async function startLocal(opts: Omit<EngineOptions, "post">, retention?: Partial<Retention>): Promise<Local> {
  const channel = new MessageChannel();
  const engine = new Engine({ ...opts, post: (m) => channel.port1.postMessage(m) });
  channel.port1.onmessage = (event: MessageEvent) => engine.handle(event.data as ToWorker);
  const pill = new Pill(channel.port2 as unknown as Port, retention);
  await engine.start();
  await pill.until((s) => s.ready);
  return {
    pill,
    engine,
    async close() {
      engine.stop();
      await engine.saveNow();
      channel.port1.close();
      channel.port2.close();
    },
  };
}
