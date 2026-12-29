// What a client said on a made-up line, read as the hub reads it (`pill-sync`'s `codec.rs`): deflated or not.

import { FLAG_DEFLATE } from "../src/frames.js";
import type { ClientFrame } from "../src/frames.js";
import { inflate } from "../src/wire.js";

const decoder = new TextDecoder();

/** The frame a message holds, or `null` for one that carries a file's bytes (`FLAG_BINARY`). */
export function saidOf(data: Uint8Array): ClientFrame | null {
  if (data[1] !== 0 && data[1] !== FLAG_DEFLATE) return null;
  const body = data.subarray(2);
  return JSON.parse(decoder.decode(data[1] === FLAG_DEFLATE ? inflate(body) : body)) as ClientFrame;
}
