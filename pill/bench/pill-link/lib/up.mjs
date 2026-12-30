// What a command cost on its way up, against what it says.

/** What sealing costs a frame of the tunnel: a kind byte and a tag. */
const SEAL = 17;
/** The version and the flags every message starts with (client/sync/src/wire.ts). */
const HEAD = 2;

/** A client's frame as a message with nothing packed: from its JSON, not from `encode`, which may deflate it. */
export const plainBytes = (frame) => HEAD + Buffer.byteLength(JSON.stringify(frame));

/** Bytes that left the device in `frames` frames of the tunnel, less their seals, over `frame`'s plain ones. */
export const upRatio = ({ sentBytes, frames, frame }) => (sentBytes - frames * SEAL) / plainBytes(frame);
