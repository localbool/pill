import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";

import { Digest, KiB, MiB, parseSize, payload, sha256Hex, sizeLabel, verify } from "../lib/payload.mjs";

test("payloads are deterministic per seed, differ across seeds, and do not compress", () => {
  const a = payload(256 * KiB, "x");
  assert.equal(a.length, 256 * KiB);
  assert.deepEqual(payload(256 * KiB, "x"), a);
  assert.notDeepEqual(payload(256 * KiB, "y"), a);
  assert.ok(deflateSync(a).length > a.length * 0.99, "incompressible");
  // A shorter payload of the same seed is the longer one's start (CTR keystream): sizes agree on their bytes.
  assert.deepEqual(payload(1000, "x"), a.subarray(0, 1000));
});

test("the running digest equals one over the whole", () => {
  const a = payload(3 * MiB + 17, "d");
  const d = new Digest();
  for (let i = 0; i < a.length; i += 65_537) d.update(a.subarray(i, i + 65_537));
  assert.equal(d.size, a.length);
  assert.equal(d.hex(), sha256Hex(a));
});

test("integrity: pass only for the same size and the same SHA-256", () => {
  const a = payload(4096, "v");
  const want = { sha256: sha256Hex(a), size: a.length };
  assert.equal(verify(want, { sha256: sha256Hex(a), size: a.length }).pass, true);
  const flipped = Uint8Array.from(a);
  flipped[100] ^= 1;
  const bad = verify(want, { sha256: sha256Hex(flipped), size: a.length });
  assert.equal(bad.pass, false);
  assert.equal(bad.shaOk, false);
  assert.equal(verify(want, { sha256: sha256Hex(a.subarray(0, 4095)), size: 4095 }).sizeOk, false);
  assert.equal(verify(want, { sha256: null, size: a.length }).pass, false);
});

test("sizes as the CLI says them", () => {
  assert.equal(parseSize("256k"), 256 * KiB);
  assert.equal(parseSize("2m"), 2 * MiB);
  assert.equal(parseSize("50MiB"), 50 * MiB);
  assert.equal(parseSize("1g"), 1024 * MiB);
  assert.equal(parseSize("1234"), 1234);
  assert.throws(() => parseSize("big"));
  assert.equal(sizeLabel(256 * KiB), "256 KiB");
  assert.equal(sizeLabel(50 * MiB), "50 MiB");
  assert.equal(sizeLabel(1000), "1000 B");
});
