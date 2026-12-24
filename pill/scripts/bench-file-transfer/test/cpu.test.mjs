import { test } from "node:test";
import assert from "node:assert/strict";

import { categorize, classify } from "../lib/cpu.mjs";

const frame = (functionName, url = "") => ({ functionName, url, scriptId: "0", lineNumber: 0, columnNumber: 0 });

test("frames are put in crypto, base64, framing, gc, or left to their caller", () => {
  assert.equal(classify(frame("chachaBlock", "file:///x/dist/src/pill_link/chacha20poly1305.js")), "crypto");
  assert.equal(classify(frame("seal", "file:///x/dist/src/pill_link/tunnel.js")), "crypto");
  assert.equal(classify(frame("sealMessage", "file:///x/dist/src/pill_link/tunnel.js")), "framing");
  assert.equal(classify(frame("encode", "file:///x/dist/src/wire.js")), "framing");
  assert.equal(classify(frame("base64OfBytes", "file:///b/.build/app/src/attach/transfer.js")), "base64");
  assert.equal(classify(frame("uploadFile", "file:///b/.build/app/src/attach/transfer.js")), null);
  assert.equal(classify(frame("btoa")), "base64");
  assert.equal(classify(frame("(garbage collector)")), "gc");
  assert.equal(classify(frame("(idle)")), "idle");
  assert.equal(classify(frame("fromCharCode")), null);
  assert.equal(classify(frame("handle", "file:///x/dist/src/engine.js")), null);
});

test("a sample's time goes to the nearest frame on its stack with a category; idle is not counted", () => {
  // root → uploadFile → base64OfBytes → fromCharCode (builtin: base64's)
  //      → seal (tunnel) → chachaBlock
  //      → engine.handle → JSON.parse (other)
  //      → (idle), (garbage collector)
  const T = "file:///x/dist/src/pill_link/tunnel.js";
  const nodes = [
    { id: 1, callFrame: frame("(root)"), children: [2, 5, 7, 9, 10] },
    { id: 2, callFrame: frame("uploadFile", "file:///b/.build/app/src/attach/transfer.js"), children: [3] },
    { id: 3, callFrame: frame("base64OfBytes", "file:///b/.build/app/src/attach/transfer.js"), children: [4] },
    { id: 4, callFrame: frame("fromCharCode"), children: [] },
    { id: 5, callFrame: frame("seal", T), children: [6] },
    { id: 6, callFrame: frame("chachaBlock", "file:///x/dist/src/pill_link/chacha20poly1305.js"), children: [] },
    { id: 7, callFrame: frame("handle", "file:///x/dist/src/engine.js"), children: [8] },
    { id: 8, callFrame: frame("parse"), children: [] },
    { id: 9, callFrame: frame("(idle)"), children: [] },
    { id: 10, callFrame: frame("(garbage collector)"), children: [] },
  ];
  // Each sample's time is the next delta (1 ms each here, in µs).
  const samples = [4, 4, 6, 5, 8, 9, 9, 10, 2];
  const timeDeltas = [0, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000];
  const c = categorize({ nodes, samples, timeDeltas });
  assert.equal(c.base64_ms, 2);
  assert.equal(c.crypto_ms, 2);
  assert.equal(c.other_ms, 2);
  assert.equal(c.gc_ms, 1);
  assert.equal(c.framing_ms, 0);
  assert.equal(c.sampled_ms, 7);
});
