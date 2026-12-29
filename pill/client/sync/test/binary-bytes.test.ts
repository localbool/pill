// A file's bytes as they are on the line (`binary_bytes`, `FLAG_BINARY`): an `attachment.upload` piece's after its
// command, an `attachment.file` piece's after the hub's answer, never base64, so a quarter less crosses every way (and
// a pill.link relay is billed for a quarter fewer messages and seconds). Only on a line whose welcome said it; any
// other gets base64 as ever, and the engine makes it from the same bytes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BINARY_BYTES, BINARY_FILES, FEATURES, FLAG_BINARY, FLAG_DEFLATE, VERSION } from "../src/frames.js";
import type { Cmd } from "../src/frames.js";
import { LineError, base64Of, decodeSync, encode, inflate } from "../src/wire.js";
import { startLocal } from "../src/local.js";
import { RealHub } from "./real.js";

const quick = { waitFirst: 20, waitMost: 200, dialMost: 1_000 };
const decoder = new TextDecoder();

function bytes(n: number, seed = 7): Uint8Array {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

test("a command's bytes go after its JSON on a binary line, and in base64 on any other", () => {
  assert.ok(FEATURES.includes(BINARY_BYTES), "the hello says it");
  assert.ok(FEATURES.includes(BINARY_FILES), "and that it reads a file's piece as its bytes");
  const raw = bytes(300_000);
  const frame = { t: "cmd", id: "c1", name: "attachment.upload", args: { upload_id: "ul_1", offset: 0, done: false, data: raw } } as unknown as Cmd;

  const binary = encode(frame, true);
  assert.deepEqual([binary[0], binary[1]], [VERSION, FLAG_BINARY]);
  const len = new DataView(binary.buffer, 2, 4).getUint32(0);
  const json = JSON.parse(decoder.decode(binary.subarray(6, 6 + len)));
  assert.deepEqual(json, { t: "cmd", id: "c1", name: "attachment.upload", args: { upload_id: "ul_1", offset: 0, done: false } }, "no `data` in the JSON");
  assert.deepEqual(binary.subarray(6 + len), raw, "the bytes, as they are");
  assert.equal(binary.length, 6 + len + raw.length);

  const plain = encode(frame);
  assert.equal(plain[1], FLAG_DEFLATE);
  const text = inflate(plain.subarray(2));
  const sent = JSON.parse(decoder.decode(text));
  assert.equal(sent.args.data, Buffer.from(raw).toString("base64"), "base64 of the same bytes");
  assert.ok(text.length > binary.length * 1.3, `${text.length} vs ${binary.length}: base64 is a third more`);
  assert.equal(base64Of(raw), Buffer.from(raw).toString("base64"));

  // Anything else is written as ever, on either line.
  const other = { t: "cmd", id: "c2", name: "thread.rename", args: { thread: "thr_1", title: "x" } } as unknown as Cmd;
  assert.deepEqual(encode(other, true), encode(other));
});

test("a hub's binary answer is a read's answer with its bytes; anything else binary is refused", () => {
  const raw = bytes(70_000, 3);
  const message = (frame: unknown, tail: Uint8Array) => {
    const json = new TextEncoder().encode(JSON.stringify(frame));
    const out = new Uint8Array(6 + json.length + tail.length);
    out[0] = VERSION;
    out[1] = FLAG_BINARY;
    new DataView(out.buffer).setUint32(2, json.length);
    out.set(json, 6);
    out.set(tail, 6 + json.length);
    return out;
  };
  const got = message({ t: "read_got", req: 4, answer: { size: raw.length, offset: 0, eof: true } }, raw);
  // On a line whose welcome did not say `binary_bytes` (or before it), a binary message is refused.
  assert.throws(() => decodeSync(got), LineError);
  const read = decodeSync(got, undefined, true);
  assert.equal(read.frame.t, "read_got");
  const answer = (read.frame as unknown as { answer: { bytes: Uint8Array; size: number } }).answer;
  assert.deepEqual(answer.bytes, raw);
  assert.equal(answer.size, raw.length);
  assert.throws(() => decodeSync(message({ t: "pong", n: 1 }, raw), undefined, true), LineError);
  // A machine's file piece (`files` with `piece`) carries its bytes as `piece.bytes`, with no `base64`.
  const block = bytes(510 * 1024, 5);
  const files = decodeSync(message({ t: "files", req: 5, piece: { id: "f", path: "~/movie.mp4", offset: 0, size: 9_000_000, length: block.length, node: "nod_1" } }, block), undefined, true);
  assert.equal(files.frame.t, "files");
  const piece = (files.frame as unknown as { piece: { bytes: Uint8Array; base64?: string; size: number; node: string } }).piece;
  assert.deepEqual(piece.bytes, block);
  assert.equal(piece.base64, undefined);
  assert.deepEqual([piece.size, piece.node], [9_000_000, "nod_1"]);
  assert.equal(files.wire - files.json - 6, block.length, "the bytes alone after the frame");
  // A folder's page (no piece) carries none.
  assert.throws(() => decodeSync(message({ t: "files", req: 6, page: { path: "~" } }, raw), undefined, true), LineError);
  const cut = message({ t: "read_got", req: 4, answer: {} }, raw);
  new DataView(cut.buffer).setUint32(2, cut.length);
  assert.throws(() => decodeSync(cut, undefined, true), LineError);
});

test("through the real hub: a file goes up as its own bytes in pieces and comes back the same, with no base64", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pill-binary-"));
  const hub = await RealHub.start(dir);
  try {
    const paired = hub.cli(["device", "A test device"]);
    assert.equal(paired.ok, true, JSON.stringify(paired));
    const { pill, close } = await startLocal({ url: hub.url, token: paired.token, ...quick });
    try {
      await pill.until((s) => s.caughtUp && (s.features ?? []).includes(BINARY_BYTES));
      const whole = new Uint8Array([...new TextEncoder().encode("%PDF-1.4\n"), ...bytes(3 * 1024 * 1024 + 4321)]);
      const cut = 1024 * 1024 + 17;
      const answers = [];
      for (let offset = 0; offset < whole.length; offset += cut) {
        const piece = whole.slice(offset, Math.min(whole.length, offset + cut));
        const done = offset + piece.length >= whole.length;
        answers.push(pill.send("attachment.upload", { upload_id: "ul_binary_1", offset, done, ...(done ? { name: "report.pdf" } : {}), data: piece } as never).answer);
      }
      const got = await Promise.all(answers);
      for (const a of got) assert.equal(a.ok, true, JSON.stringify(a));
      const kept = got[got.length - 1]!;
      const output = (kept.ok ? kept.output : {}) as { id?: string; size?: number; mime?: string };
      assert.equal(output.size, whole.length);
      assert.equal(output.mime, "application/pdf");

      const back: Uint8Array[] = [];
      let at = 0;
      while (at < whole.length) {
        const piece = (await pill.read("attachment.file", { attachment: output.id!, offset: at, length: 1024 * 1024 })) as { bytes?: unknown; bytes_b64?: unknown; size?: number };
        assert.ok(piece.bytes instanceof Uint8Array, "the bytes as they are");
        assert.equal(piece.bytes_b64, undefined, "no base64");
        back.push(piece.bytes);
        at += piece.bytes.length;
      }
      const sha = (parts: Uint8Array[]) => parts.reduce((h, p) => h.update(p), createHash("sha256")).digest("hex");
      assert.equal(sha(back), sha([whole]));
    } finally {
      await close();
    }
  } finally {
    await hub.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
