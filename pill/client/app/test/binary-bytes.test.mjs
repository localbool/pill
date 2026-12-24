// A file's bytes as they are on a line whose welcome said `binary_bytes` (attach/transfer.ts):
//   - `uploadFile` with `binary` sends each piece as its bytes (`data` a Uint8Array, never base64 made in the page),
//     each piece `BINARY_ENVELOPE` short of the usual, so a piece and its command fill whole 256 KiB fragments through
//     a relay, six on their way where five went in base64;
//   - `readKeptPieces` takes an answer's `bytes` as they came (or `bytes_b64` from a line that has none), and through a
//     wide relay on such a line reads `RELAY_READ_BYTES_BINARY` a piece, eight on their way (a narrow one as before).

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const T = await load("attach/transfer");
const KiB = 1024;
const MiB = 1024 * KiB;
const FRAGMENT = 256 * KiB;

function file(n) {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + 7) & 255;
  return b;
}

/** A hub that keeps pieces: each answered once `answerAfter` more have been sent, so pipelining shows. */
function hub() {
  const sent = [];
  const pieces = [];
  let inFlight = 0;
  let most = 0;
  const send = async (name, args) => {
    assert.equal(name, "attachment.upload");
    sent.push(args);
    inFlight++;
    most = Math.max(most, inFlight);
    await new Promise((r) => setTimeout(r, 2));
    inFlight--;
    const data = args.data instanceof Uint8Array ? args.data : new Uint8Array(Buffer.from(args.data, "base64"));
    pieces.push(data);
    if (args.upload_id !== undefined && !args.done) return { ok: true, output: { kind: "done" } };
    return { ok: true, output: { id: "att_1", name: args.name, mime: args.mime } };
  };
  return { send, sent, pieces, most: () => most };
}

test("through a relay on a binary line a file goes up as its own bytes, each piece and its command two whole fragments", async () => {
  const bytes = file(5 * MiB + 123);
  const h = hub();
  const kept = await T.uploadFile(h.send, new Blob([bytes]), "a.bin", "application/octet-stream", { relay: true, pipelined: true, binary: () => true });
  assert.equal(kept.id, "att_1");
  assert.ok(h.sent.every((a) => a.data instanceof Uint8Array), "never base64");
  const piece = T.pieceBytes(true, true);
  assert.equal(piece, T.RELAY_CHUNK_BYTES - T.BINARY_ENVELOPE);
  assert.equal(Math.ceil((piece + T.BINARY_ENVELOPE) / FRAGMENT), 2, "two whole fragments, not two and a sliver");
  assert.ok(h.sent.slice(0, -1).every((a) => a.data.length === piece), String(h.sent.map((a) => a.data.length)));
  assert.ok(h.most() <= T.RELAY_UPLOAD_PIECES_AHEAD_BINARY && h.most() > T.RELAY_UPLOAD_PIECES_AHEAD - 1, `in flight at most ${h.most()}`);
  const back = new Uint8Array(await new Blob(h.pieces).arrayBuffer());
  assert.deepEqual(back, bytes, "the same bytes, in order");
});

test("without `binary` an upload goes in base64 exactly as before", async () => {
  const h = hub();
  await T.uploadFile(h.send, new Blob([file(MiB + 5)]), "b.bin", "application/octet-stream", { relay: true });
  assert.ok(h.sent.every((a) => typeof a.data === "string"));
  assert.equal(T.pieceBytes(true), T.RELAY_CHUNK_BYTES);
  assert.equal(T.pieceBytes(false), T.CHUNK_BYTES);
});

test("a read takes the answer's bytes as they came, and base64 from a line without them", async () => {
  const size = 3 * MiB + 9;
  const bytes = file(size);
  const lengths = [];
  let binary = true;
  const read = async (args) => {
    lengths.push(args.length);
    const piece = bytes.subarray(args.offset, Math.min(size, args.offset + args.length));
    const head = { media_type: "application/pdf", name: "c.pdf", size, offset: args.offset, eof: args.offset + piece.length >= size };
    return binary ? { ...head, bytes: piece } : { ...head, bytes_b64: Buffer.from(piece).toString("base64") };
  };
  const got = await T.readKeptPieces(read, { attachment: "att_1" }, { relay: true, wide: true, binary: true });
  assert.deepEqual(new Uint8Array(await got.blob.arrayBuffer()), bytes);
  assert.ok(lengths.every((n) => n === T.RELAY_READ_BYTES_BINARY), String(lengths));
  assert.equal(Math.ceil((T.RELAY_READ_BYTES_BINARY + T.BINARY_ENVELOPE) / FRAGMENT), 2, "each answer two whole fragments");
  assert.equal(lengths.length, Math.ceil(size / T.RELAY_READ_BYTES_BINARY), "half the reads of 256 KiB ones");

  binary = false;
  lengths.length = 0;
  const old = await T.readKeptPieces(read, { attachment: "att_1" }, { relay: true, wide: true });
  assert.deepEqual(new Uint8Array(await old.blob.arrayBuffer()), bytes);
  assert.ok(lengths.every((n) => n === T.RELAY_READ_BYTES), "as before without it");

  // Through a narrow (version 1) relay a binary line keeps 256 KiB reads: its answers cross 16 KiB fragments.
  binary = true;
  lengths.length = 0;
  await T.readKeptPieces(read, { attachment: "att_1" }, { relay: true, wide: false, binary: true });
  assert.ok(lengths.every((n) => n === T.RELAY_READ_BYTES), String(lengths));
});
