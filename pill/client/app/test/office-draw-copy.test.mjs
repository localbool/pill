// The deck's draw copy (`engineProjection.ts`, itm_01MA2W52P9QZD8NP70ZNJ7PMT3): the presentation editor opens the
// drawing engine on `crates/office`'s `render_copy` (placeholders the engine would misplace given whole boxes), never on
// the session's bytes as they are, and falls back to those bytes when there is no copy to make or it cannot be made.
// A copy made for older bytes never lands over newer ones. The boxes themselves are checked against the engine's
// drawing by `office-render-align.mjs`. Rapid edits make one copy at a time, for the newest bytes only (latest-only
// coalescing on the shared WASM worker), and a draw copy crosses to the engine as it is, never sliced again; any view
// over the session's own buffer is copied first.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);
const P = await load("deliverables/office/engineProjection", {
  "solid-js": `import { createSignal, onCleanup } from ${JSON.stringify(SOLID)};`,
});

/** A stand-in engine worker: answers each `open` at once with the bytes it was given. */
function fakeEngine() {
  const opened = [];
  const buffers = [];
  const factory = () => {
    const w = {
      onmessage: null,
      onerror: null,
      postMessage(msg) {
        if (msg.method === "open") {
          opened.push(new Uint8Array(msg.args[0]));
          buffers.push(msg.args[0]);
        }
        queueMicrotask(() => w.onmessage?.({ data: { id: msg.id, ok: true, result: { kind: "pptx" } } }));
      },
      terminate() {},
    };
    return w;
  };
  return { opened, buffers, factory };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

test("pptxDrawCopy: the copy when one is made, the bytes as they are when none is or it fails", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const copy = new Uint8Array([9, 9]);
  const asked = [];
  const wasm = (answer) => ({
    renderCopy: (b) => {
      asked.push(b);
      return answer();
    },
  });
  assert.equal(await P.pptxDrawCopy(wasm(() => Promise.resolve(copy)))(bytes), copy);
  assert.equal(await P.pptxDrawCopy(wasm(() => Promise.resolve(null)))(bytes), bytes);
  assert.equal(await P.pptxDrawCopy(wasm(() => Promise.reject(new Error("refused"))))(bytes), bytes);
  assert.ok(asked.every((b) => b === bytes));
});

test("the engine opens the draw copy, and a copy for older bytes never lands after newer ones", async () => {
  const { opened, factory } = fakeEngine();
  const waits = [];
  const draw = (bytes) =>
    new Promise((r) => {
      waits.push(() => r(Uint8Array.from([...bytes, 0xd])));
    });
  let p;
  const dispose = solid.createRoot((d) => {
    p = P.createEngineProjection(factory, draw);
    return d;
  });
  const older = new Uint8Array([1]);
  const newer = new Uint8Array([2]);
  const first = p.open(older, "a.pptx");
  const second = p.open(newer, "a.pptx");
  // The newer bytes' copy is made first; the older one's lands later.
  waits[1]();
  assert.deepEqual(await second, { kind: "pptx" });
  waits[0]();
  assert.equal(await first, null);
  await settle();
  solid.flush();
  assert.deepEqual(opened.map((b) => [...b]), [[2, 0xd]], "only the newer bytes' copy is opened");
  assert.equal(p.version(), 1);
  // What it has open is said as the bytes handed to it, never its drawing copy: what a slide's filmstrip key is read for.
  assert.equal(p.opened(), newer);
  assert.equal(p.error(), null);
  dispose();
});

test("without a draw step the engine opens the bytes as they are (the sheet and document editors)", async () => {
  const { opened, factory } = fakeEngine();
  let p;
  const dispose = solid.createRoot((d) => {
    p = P.createEngineProjection(factory);
    return d;
  });
  await p.open(new Uint8Array([4, 5]), "a.xlsx");
  assert.deepEqual(opened.map((b) => [...b]), [[4, 5]]);
  dispose();
});

test("the presentation editor draws from the copy; the sheet and document editors do not", () => {
  const src = (f) => readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), `../src/deliverables/office/${f}`), "utf8");
  assert.match(src("PresentationEditor.tsx"), /createEngineProjection\(undefined, pptxDrawCopy\(\)\)/);
  for (const f of ["SpreadsheetEditor.tsx", "DocumentEditor.tsx"]) assert.doesNotMatch(src(f), /pptxDrawCopy/, f);
});

test("pptxDrawCopy coalesces: one copy at a time, made for the newest bytes only", async () => {
  const asked = [];
  const answers = [];
  const wasm = {
    renderCopy: (b) => {
      asked.push(b);
      return new Promise((resolve, reject) => answers.push({ resolve, reject }));
    },
  };
  const draw = P.pptxDrawCopy(wasm);
  const b = [1, 2, 3, 4, 5].map((n) => new Uint8Array([n]));
  const got = b.slice(0, 4).map((x) => draw(x));
  assert.deepEqual(asked, [b[0]], "only the first bytes reach the worker while their copy is made");
  // Bytes 2 and 3 were replaced while waiting: answered as they are, no copy made for them.
  assert.equal(await got[1], b[1]);
  assert.equal(await got[2], b[2]);
  const c0 = new Uint8Array([10]);
  answers[0].resolve(c0);
  assert.equal(await got[0], c0);
  await settle();
  assert.deepEqual(asked, [b[0], b[3]], "the newest waiting bytes are copied next, and nothing else");
  // A refusal still lets the next waiting bytes through, and answers the bytes as they are.
  const late = draw(b[4]);
  answers[1].reject(new Error("refused"));
  assert.equal(await got[3], b[3]);
  await settle();
  assert.deepEqual(asked, [b[0], b[3], b[4]]);
  answers[2].resolve(null);
  assert.equal(await late, b[4]);
  // Idle again: the next bytes go straight through.
  draw(new Uint8Array([6]));
  assert.equal(asked.length, 4);
  // A renderCopy that throws at once is a refusal like any other, and does not wedge the queue.
  const throws = P.pptxDrawCopy({
    renderCopy: () => {
      throw new Error("closed");
    },
  });
  const x = new Uint8Array([7]);
  assert.equal(await throws(x), x);
  const y = new Uint8Array([8]);
  assert.equal(await throws(y), y);
});

test("a draw copy crosses to the engine as it is; the view's own bytes and partial views are copied first", async () => {
  const { buffers, opened, factory } = fakeEngine();
  let made = null;
  let mode = "copy";
  const draw = (bytes) => {
    if (mode === "same") return Promise.resolve(bytes);
    if (mode === "view") return Promise.resolve(new Uint8Array([0, ...bytes, 0]).subarray(1, 1 + bytes.length));
    made = Uint8Array.from([...bytes, 0xd]);
    return Promise.resolve(made);
  };
  let p;
  const dispose = solid.createRoot((d) => {
    p = P.createEngineProjection(factory, draw);
    return d;
  });
  await p.open(new Uint8Array([1]), "a.pptx");
  assert.equal(buffers[0], made.buffer, "the copy's own buffer, not a slice of it");
  mode = "same";
  const own = new Uint8Array([2]);
  await p.open(own, "a.pptx");
  assert.notEqual(buffers[1], own.buffer, "the session's bytes are never handed over");
  mode = "view";
  await p.open(new Uint8Array([3]), "a.pptx");
  assert.equal(buffers[2].byteLength, 1, "a view into a larger buffer is sliced to its own bytes");
  assert.deepEqual(opened.map((b) => [...b]), [[1, 0xd], [2], [3]]);
  dispose();
});

test("a separate view over the session's own buffer is sliced, never handed over (the buffer is the session's)", async () => {
  const { buffers, opened, factory } = fakeEngine();
  // A draw step that answers with a new Uint8Array over the same whole buffer: a different object than `bytes`,
  // offset 0, its full length. Handing its buffer over would let the engine's worker take (detach) the session's.
  const draw = (bytes) => Promise.resolve(new Uint8Array(bytes.buffer));
  let p;
  const dispose = solid.createRoot((d) => {
    p = P.createEngineProjection(factory, draw);
    return d;
  });
  const own = new Uint8Array([4, 5]);
  await p.open(own, "a.pptx");
  assert.notEqual(buffers[0], own.buffer, "a view over the session's buffer is copied, not handed over");
  assert.equal(own.buffer.byteLength, 2, "the session's buffer is never detached");
  assert.deepEqual([...own], [4, 5]);
  assert.deepEqual(opened.map((b) => [...b]), [[4, 5]]);
  dispose();
});
