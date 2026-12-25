// The feed's frames as bytes (`client/sync/src/wire.ts` is the app's; the format is `pill/crates/proto/src/client.rs`):
// a version byte, a flags byte, then JSON, deflated when bit 0 is set, or with a file's bytes after it when bit 1 is.
// A frame is kept whole here, unknown fields and kinds too: what a newer hub says reaches the agent as it was said.

import { inflateRawSync } from "node:zlib";

import { FLAG_BINARY, FLAG_DEFLATE, VERSION } from "../../client/sync/src/frames.js";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Obj = { [key: string]: any };
export type Frame = Obj & { t: string };

/** How far a message may inflate, as the app allows (`MAX_INFLATED`). */
const INFLATED_MOST = 16 * 1024 * 1024;

const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** `raw`: a file's bytes for an `attachment.upload`, sent as they are on a line that takes them (`binary`), else as base64. */
export function encode(frame: Obj, raw?: Uint8Array, binary = false): Uint8Array {
  const said = raw && !binary ? { ...frame, args: { ...frame.args, data: Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString("base64") } } : frame;
  const json = Buffer.from(JSON.stringify(said), "utf8");
  if (!raw || !binary) return Buffer.concat([Buffer.from([VERSION, 0]), json]);
  const head = Buffer.alloc(6);
  head[0] = VERSION;
  head[1] = FLAG_BINARY;
  head.writeUInt32BE(json.length, 2);
  return Buffer.concat([head, json, raw]);
}

/** A hub's message. The bytes after a binary one are the `bytes` of its answer or piece. */
export function decode(message: ArrayBuffer | string): Frame {
  if (typeof message === "string") throw new Error("a text message on a line of binary ones");
  const bytes = Buffer.from(message);
  if (bytes.length < 2 || bytes[0] !== VERSION) throw new Error("a message this version of pill-agent does not read");
  const flags = bytes[1]!;
  let json = bytes.subarray(2);
  let tail: Buffer | null = null;
  if (flags === FLAG_BINARY) {
    const length = bytes.length >= 6 ? bytes.readUInt32BE(2) : Infinity;
    if (6 + length > bytes.length) throw new Error("a binary message cut short");
    json = bytes.subarray(6, 6 + length);
    tail = bytes.subarray(6 + length);
  } else if (flags === FLAG_DEFLATE) {
    json = inflateRawSync(json, { maxOutputLength: INFLATED_MOST });
  } else if (flags !== 0) {
    throw new Error("a message this version of pill-agent does not read");
  }
  const frame: unknown = JSON.parse(json.toString("utf8"));
  if (!isObject(frame) || typeof frame.t !== "string") throw new Error("a message that is no frame");
  if (tail) {
    const into = frame.t === "read_got" ? frame.answer : frame.t === "files" ? frame.piece : null;
    if (!isObject(into)) throw new Error("bytes after a frame that carries none");
    into.bytes = tail;
  }
  return frame as Frame;
}
