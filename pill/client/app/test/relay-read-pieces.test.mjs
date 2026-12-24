// Reads over the line through a pill.link relay come in pieces the relay may hold (waves/active #22036): the Cloudflare
// relay keeps at most 1 MiB of one stream and drops the device's whole line (4029) past that.
//
//   - `readKeptPieces` (`attach/transfer.ts`): `relay` (a flag, or asked before each piece) caps every piece, the first
//     too, at `RELAY_READ_BYTES`; with none, `CHUNK_BYTES` as before.
//   - `readKept`, `readWhole`, `readWholeBlob` (`files/threadFile.ts`): `RELAY_READ_BYTES` a piece while the line runs
//     through a relay (`activeRouteKind`), else as before.

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const transfer = await load("attach/transfer");
const { CHUNK_BYTES, RELAY_CHUNK_BYTES, RELAY_READ_BYTES } = transfer;
const MiB = 1024 * 1024;

/** A kept file of `size` bytes read in pieces (`eof`), each read's length noted. */
function kept(size) {
  const lengths = [];
  const read = async (args) => {
    lengths.push(args.length);
    const n = Math.max(0, Math.min(args.length, size - args.offset));
    return { bytes_b64: Buffer.alloc(n, 1).toString("base64"), media_type: "video/mp4", name: "clip.mp4", size, offset: args.offset, eof: args.offset + n >= size };
  };
  return { read, lengths };
}

test("a read through a relay asks 256 KiB a piece, as the hub's feed sends; an upload's piece is as it was", () => {
  assert.equal(RELAY_READ_BYTES, 256 * 1024);
  assert.equal(RELAY_CHUNK_BYTES, 512 * 1024, "uploads keep their own size, paced by the relay's credit");
});

test("readKeptPieces through a relay: every piece at most RELAY_READ_BYTES", async () => {
  const k = kept(2 * MiB + 10);
  const got = await transfer.readKeptPieces(k.read, { attachment: "att_01K" }, { relay: true });
  assert.equal(got.complete, true);
  assert.equal(got.blob.size, 2 * MiB + 10);
  assert.ok(k.lengths.every((n) => n === RELAY_READ_BYTES), String(k.lengths));
  assert.equal(k.lengths.length, 9);
});

test("readKeptPieces with no relay asks CHUNK_BYTES as before", async () => {
  const k = kept(9 * MiB);
  await transfer.readKeptPieces(k.read, { attachment: "att_01K" });
  assert.deepEqual(k.lengths, [CHUNK_BYTES, CHUNK_BYTES, CHUNK_BYTES]);
  const f = kept(9 * MiB);
  await transfer.readKeptPieces(f.read, { attachment: "att_01K" }, { relay: false });
  assert.deepEqual(f.lengths, [CHUNK_BYTES, CHUNK_BYTES, CHUNK_BYTES]);
});

test("readKeptPieces follows a line that moves onto a relay mid-read; a small probe stays small", async () => {
  const k = kept(9 * MiB);
  let relay = false;
  await transfer.readKeptPieces(k.read, { attachment: "att_01K" }, { relay: () => relay, more: () => ((relay = true), true), probeLength: 64 * 1024 });
  assert.equal(k.lengths[0], 64 * 1024, "the probe as asked");
  assert.ok(k.lengths.slice(1).every((n) => n === RELAY_READ_BYTES), String(k.lengths));
});

// ------------------------------------------------------------------------------------------ threadFile

const T = await load("files/threadFile", {
  "../sync": "const the = () => globalThis.__rp.the(), read = (...a) => globalThis.__rp.read(...a), pairedRelay = () => globalThis.__rp.paired === true, lineTakesBytes = () => globalThis.__rp.binary === true;",
  "../review/Review": "const openReview = () => {};",
  "../ui": "const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));",
  "../md/imageRef": "const SVG = 'image/svg+xml', SVG_MOST = 4 << 20, dropUrl = () => {}, fileUrl = () => 'data:';",
  "../route": "const go = () => {}, place = () => ({ project: null, screen: { kind: 'none' } }), onLeave = () => () => {};",
  "../kit/Toast": "const toast = () => {}, dismissToast = () => {};",
  "../thread/besideStore": "const openBeside = () => {};",
  "./heicDecode": "const decodeHeic = () => null;",
});

/**
 * The engine: the line's way (a kind, or a whole status), a machine's file of `size` bytes, and a kept one; each read's
 * length noted. `paired`: the device was paired through a relay (`pairedRelay`).
 */
function engine(kind, size, paired = false) {
  const lengths = [];
  const keptLengths = [];
  globalThis.__rp = {
    paired,
    the: () => ({
      status: kind !== null && typeof kind === "object" ? kind : { activeRouteKind: kind },
      row: () => undefined,
      files: async (ask) => {
        lengths.push(ask.length);
        const n = Math.max(0, Math.min(ask.length, size - ask.offset));
        return { piece: { size, base64: Buffer.alloc(n, 2).toString("base64") } };
      },
    }),
    read: async (name, args) => {
      assert.equal(name, "attachment.file");
      keptLengths.push(args.length);
      const n = Math.max(0, Math.min(args.length, size - args.offset));
      return { bytes_b64: Buffer.alloc(n, 1).toString("base64"), media_type: "video/mp4", name: "clip.mp4", size, offset: args.offset, eof: args.offset + n >= size };
    },
  };
  return { lengths, keptLengths };
}

test("readWholeBlob and readWhole through a relay read RELAY_READ_BYTES a piece", async () => {
  const e = engine("relay", 3 * MiB);
  const got = await T.readWholeBlob(null, "/a/clip.mp4", { node: "nod_01A" });
  assert.equal(got.blob.size, 3 * MiB);
  assert.ok(e.lengths.every((n) => n === RELAY_READ_BYTES), String(e.lengths));
  assert.equal(e.lengths.length, 12);
  e.lengths.length = 0;
  const whole = await T.readWhole(null, "/a/clip.mp4", 32 * MiB, "nod_01A");
  assert.equal(whole.data.length, 3 * MiB);
  assert.ok(e.lengths.every((n) => n === RELAY_READ_BYTES), String(e.lengths));
});

test("readWholeBlob and readWhole on a direct way read 1 MiB a piece as before", async () => {
  for (const kind of ["lan", "tailscale", null]) {
    const e = engine(kind, 3 * MiB);
    await T.readWholeBlob(null, "/a/clip.mp4", { node: "nod_01A" });
    assert.deepEqual(e.lengths, [MiB, MiB, MiB], String(kind));
    e.lengths.length = 0;
    await T.readWhole(null, "/a/clip.mp4", 32 * MiB, "nod_01A");
    assert.deepEqual(e.lengths, [MiB, MiB, MiB], String(kind));
  }
});

test("readKept through a relay asks RELAY_READ_BYTES a piece; on a direct way CHUNK_BYTES", async () => {
  const r = engine("relay", 2 * MiB);
  await T.readKept("thr_01T", "att_01K");
  assert.ok(r.keptLengths.every((n) => n === RELAY_READ_BYTES), String(r.keptLengths));
  const d = engine("lan", 9 * MiB);
  await T.readKept("thr_01T", "att_01K");
  assert.deepEqual(d.keptLengths, [CHUNK_BYTES, CHUNK_BYTES, CHUNK_BYTES]);
});

test("no engine yet: not a relay", async () => {
  globalThis.__rp = { the: () => { throw new Error("not started"); }, read: async () => ({}) };
  // `the()` throwing is read as no relay; the read itself then fails as before.
  await assert.rejects(T.readWholeBlob(null, "/a/b", { node: "nod_01A" }));
});

/** Every read over the line, at its piece size: a kept file, a machine's file whole, and as a Blob. */
async function readsAt(status, paired = false) {
  const e = engine(status, 2 * MiB, paired);
  await T.readKept("thr_01T", "att_01K");
  await T.readWhole(null, "/a/clip.mp4", 32 * MiB, "nod_01A");
  await T.readWholeBlob(null, "/a/clip.mp4", { node: "nod_01A" });
  return { kept: [...new Set(e.keptLengths)], node: [...new Set(e.lengths)] };
}

test("the app's single line through pill.link (sync.viaRelay, no activeRouteKind) reads RELAY_READ_BYTES a piece", async () => {
  // Review 1 P1-1 (#22418): `Pill.start` runs one `Line`, so `activeRouteKind` is never set on a phone on pill.link.
  assert.deepEqual(await readsAt({ sync: { viaRelay: true } }), { kept: [RELAY_READ_BYTES], node: [RELAY_READ_BYTES] });
  assert.deepEqual(await readsAt({ sync: { viaRelay: false } }), { kept: [CHUNK_BYTES], node: [MiB] }, "a direct line: as before");
  assert.deepEqual(await readsAt({ activeRouteKind: "tailscale", sync: { viaRelay: true } }), { kept: [CHUNK_BYTES], node: [MiB] }, "a way raced wins");
});

test("a device paired through pill.link reads RELAY_READ_BYTES on its single line; a way raced off the relay wins", async () => {
  assert.deepEqual(await readsAt({}, true), { kept: [RELAY_READ_BYTES], node: [RELAY_READ_BYTES] });
  assert.deepEqual(await readsAt({ activeRouteKind: "lan" }, true), { kept: [CHUNK_BYTES], node: [MiB] });
});
