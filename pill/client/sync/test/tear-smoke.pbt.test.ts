// Property tests (anomalyco/tear, `@anomaly/tear/pbt` under `node:test`) of the sync client's pure byte math and
// framing: the relay budget (`pace.ts`) and a frame on the line (`wire.ts`). Each rule holds for every input drawn;
// a failure shrinks to a minimal one and prints a `PBT_REPLAY=tpbt2_…` command that reruns it alone
// (`.tear-failures/` keeps it for the next run). No hub, no stand-in, no browser: `npm run test:pbt`.

import assert from "node:assert/strict";

import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { deflateSync } from "fflate";

import { readClient, readHub, writeFrame } from "../src/frames.js";
import type { ClientFrame } from "../src/frames.js";
import { base64Cost, base64Most, relayCost } from "../src/pace.js";
import { LineError, base64Of, encode, inflate } from "../src/wire.js";

const KiB = 1024;
const MiB = 1024 * KiB;
const decoder = new TextDecoder();

// Sizes around the 16 KiB fragment, where an off-by-one in what a message costs the relay would live.
const size = gen.oneOf(gen.int({ min: 0, max: 64 }), gen.int({ min: 16 * KiB - 3, max: 16 * KiB + 3 }), gen.int({ min: 0, max: 2 * MiB }));

propTest(
  "relayCost: never less than the bytes, grows with them, and two messages cost at least one of both",
  property(size, size, (a, b) => {
    assert.ok(relayCost(a) >= a, `relayCost(${a}) = ${relayCost(a)} < ${a}`);
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    assert.ok(relayCost(lo) <= relayCost(hi), `relayCost(${lo}) > relayCost(${hi})`);
    assert.ok(relayCost(a + b) <= relayCost(a) + relayCost(b), `relayCost(${a} + ${b}) > relayCost(${a}) + relayCost(${b})`);
  }),
);

propTest(
  "base64Most(most): the most bytes whose base64 cost fits, and one byte more does not",
  property(gen.int({ min: base64Cost(0), max: 5 * MiB }), (most, cx) => {
    cx.collect(most < 64 * KiB ? "under 64 KiB" : "64 KiB+");
    const n = base64Most(most);
    assert.ok(base64Cost(n) <= most, `base64Cost(${n}) = ${base64Cost(n)} > ${most}`);
    assert.ok(base64Cost(n + 1) > most, `base64Cost(${n + 1}) = ${base64Cost(n + 1)} still fits ${most}`);
  }),
);

propTest(
  "inflate: raw DEFLATE round-trips, and a body past `most` is refused with LineError",
  property(gen.bytes({ maxLength: 4 * KiB }), gen.int({ min: 0, max: 9 }), (bytes, level) => {
    const deflated = deflateSync(bytes, { level: level as 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 });
    assert.deepEqual(inflate(deflated), bytes);
    if (bytes.length > 0) assert.throws(() => inflate(deflated, bytes.length - 1), LineError);
  }),
);

propTest(
  "encode: a command's bytes go as they are on a binary line, and as base64 on any other",
  property(gen.bytes({ maxLength: 512 }), gen.string({ maxLength: 12 }), (data, name) => {
    const frame = { t: "cmd", id: "c1", name: "attachment.upload", args: { name, data } } as unknown as ClientFrame;

    const bin = encode(frame, true);
    assert.equal(bin[0], 1, "version");
    assert.equal(bin[1], 0x02, "FLAG_BINARY");
    const jsonLength = new DataView(bin.buffer, bin.byteOffset).getUint32(2);
    assert.equal(6 + jsonLength + data.length, bin.length, "header + JSON + bytes, nothing else");
    const head = JSON.parse(decoder.decode(bin.subarray(6, 6 + jsonLength))) as { args: Record<string, unknown> };
    assert.deepEqual(head.args, { name }, "the JSON carries every argument but the bytes");
    assert.deepEqual(bin.subarray(6 + jsonLength), data, "the bytes, as they are");

    const text = encode(frame, false);
    assert.deepEqual([text[0], text[1]], [1, 0], "a plain frame");
    const plain = JSON.parse(decoder.decode(text.subarray(2))) as { args: { name: string; data: string } };
    assert.equal(plain.args.data, base64Of(data), "the bytes as base64");
    assert.equal(plain.args.name, name);
    assert.deepEqual(new Uint8Array(Buffer.from(plain.args.data, "base64")), data, "base64 decodes to the bytes");
  }),
);

propTest(
  "readClient/readHub: a frame written reads back as itself, and fields the reader does not know are dropped",
  property(gen.int({ min: 0, max: 2 ** 31 }), gen.string({ maxLength: 16 }), gen.string({ maxLength: 8 }), (n, thread, extra) => {
    for (const frame of [{ t: "ping", n }, { t: "open", thread, have: n }, { t: "close", thread }] as ClientFrame[]) {
      assert.deepEqual(readClient(JSON.parse(writeFrame(frame))), frame, `${frame.t} round-trips`);
      assert.deepEqual(readClient({ ...frame, extra }), frame, `${frame.t} drops an unknown field`);
    }
    assert.deepEqual(readHub({ t: "pong", n, extra }), { t: "pong", n }, "pong drops an unknown field");
    assert.deepEqual(readHub({ t: `x-${extra}`, n }), { t: "unknown" }, "an unknown kind reads as unknown");
  }),
);
