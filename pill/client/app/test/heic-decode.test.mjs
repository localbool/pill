// A phone's photo decoded in the page by the real libheif (`libheif-js`, WebAssembly), as a browser with no HEIC of its
// own (Chrome, Firefox) shows one a hub or node made no preview of: a tiled photo (as every iPhone takes) comes out
// whole, as a JPEG; a damaged one, an empty one or one too large to decode (by its bytes, or by the size its header
// says, checked before any pixel is decoded) as nothing, never thrown; several asked at once decoded one at a time.
// libheif is loaded only when a photo is first decoded, and only from a chunk of its own, in a module worker started
// then: ended once idle, or at once where a decode never answers or the worker fails, the next photo starting another.
// Where no worker can be started (as here, in Node), decoded on the page, given the same time.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const HERE = dirname(fileURLToPath(import.meta.url));
const FILES = resolve(HERE, "../src/files");
const source = (file) => readFileSync(join(FILES, file), "utf8");
const SPEC = "libheif-js/libheif-wasm/libheif-bundle.mjs";
/** A 2400×60 HEIC made of tiles, shared with the hub's preview tests. */
const TILED = readFileSync(resolve(HERE, "../../../crates/files/tests/fixtures/grid-2400x60.heic"));
/** A 960x640 HEIC, and the same with its header saying 20000x20000 (400 MP): what a hostile or huge photo says. */
const DUSK = readFileSync(resolve(HERE, "fixtures/dusk-960x640.heic"));
const HUGE = (() => {
  const b = Buffer.from(DUSK);
  for (let i = b.indexOf("ispe"); i >= 0; i = b.indexOf("ispe", i + 1)) {
    b.writeUInt32BE(20000, i + 8);
    b.writeUInt32BE(20000, i + 12);
  }
  return b;
})();

// What the page draws with, as a browser has it: pixels put on a canvas, and the canvas made a file of a type.
const drawn = [];
globalThis.ImageData = class {
  constructor(data, width, height) {
    if (data.length !== width * height * 4) throw new RangeError("pixels do not fill the picture");
    Object.assign(this, { data, width, height });
  }
};
globalThis.OffscreenCanvas = class {
  constructor(width, height) {
    Object.assign(this, { width, height });
  }
  getContext() {
    return { putImageData: (image) => (this.image = image) };
  }
  async convertToBlob({ type }) {
    drawn.push({ type, width: this.image.width, height: this.image.height, data: this.image.data });
    return new Blob([`${type} of ${this.image.width}x${this.image.height}`], { type });
  }
};

/**
 * `heicDecode.ts` and `heicCore.ts`, compiled side by side, a fresh copy each time (nothing held from another): libheif
 * named by `lib`, the app's own copy unless said.
 */
async function decoder(lib = import.meta.resolve(SPEC)) {
  const js = (file) => ts.transpileModule(source(file), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  const out = mkdtempSync(join(tmpdir(), "pill-heic-decode-"));
  writeFileSync(join(out, "heicCore.mjs"), js("heicCore.ts").replace(`import("${SPEC}")`, `import(${JSON.stringify(lib)})`));
  writeFileSync(join(out, "heicDecode.mjs"), js("heicDecode.ts").replaceAll(`"./heicCore"`, `"./heicCore.mjs"`));
  return import(pathToFileURL(join(out, "heicDecode.mjs")).href);
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * A stand-in for the browser's `Worker`, put in place while `run` runs: each one started noted, with what it was asked
 * and whether it was ended. Each answers as the next of `plan` says, then as "answer": "answer" with a JPEG, "pixels"
 * with RGBA for the page to encode, "fail" as a worker whose script failed, "hang" never (a decode stuck in libheif).
 */
async function withWorkers(plan, run) {
  const started = [];
  globalThis.Worker = class {
    constructor(url, options) {
      Object.assign(this, { url: String(url), options, mode: plan.shift() ?? "answer", posted: [], terminated: false, onmessage: null, onerror: null, onmessageerror: null });
      started.push(this);
    }
    postMessage(message, transfer = []) {
      this.posted.push({ message, transfer });
      const later = (fn) => setTimeout(() => !this.terminated && fn(), 5);
      if (this.mode === "answer") later(() => this.onmessage?.({ data: { id: message.id, blob: new Blob(["jpeg"], { type: "image/jpeg" }) } }));
      if (this.mode === "pixels") later(() => this.onmessage?.({ data: { id: message.id, pixels: new Uint8ClampedArray(2 * 3 * 4).fill(255).buffer, width: 2, height: 3, alpha: false } }));
      if (this.mode === "fail") later(() => this.onerror?.({ message: "the worker's script failed" }));
    }
    terminate() {
      this.terminated = true;
    }
  };
  try {
    await run(started);
  } finally {
    delete globalThis.Worker;
  }
}

// Node has no `Worker` of its own: the decodes below run on the page's path, with the real libheif.
assert.equal(typeof globalThis.Worker, "undefined");
const D = await decoder();

test("a tiled HEIC is decoded whole, as a JPEG the browser draws", async () => {
  drawn.length = 0;
  const jpeg = await D.decodeHeic(new Blob([TILED], { type: "image/heic" }));
  assert.ok(jpeg, "decoded");
  assert.equal(jpeg.type, "image/jpeg");
  assert.deepEqual(drawn.map((d) => [d.type, d.width, d.height]), [["image/jpeg", 2400, 60]], "every tile, not the first alone");
  const { data } = drawn[0];
  assert.equal(data.length, 2400 * 60 * 4);
  // Opaque through and through, and not left blank.
  assert.ok(data.every((v, i) => i % 4 !== 3 || v === 255), "opaque");
  assert.ok(data.some((v, i) => i % 4 !== 3 && v !== 0), "pixels drawn");
  // Its bytes as given (a Uint8Array) decode the same.
  assert.equal((await D.decodeHeic(new Uint8Array(TILED)))?.type, "image/jpeg");
});

test("a damaged, cut or empty HEIC is decoded to nothing, never thrown", async () => {
  drawn.length = 0;
  for (const bytes of [new TextEncoder().encode("not a photo at all"), TILED.subarray(0, 600), new Uint8Array(0)]) {
    assert.equal(await D.decodeHeic(new Blob([bytes])), null, `${bytes.length} bytes`);
  }
  assert.equal(drawn.length, 0, "nothing drawn");
  // And libheif, once loaded, still decodes a good one after them.
  assert.equal((await D.decodeHeic(TILED))?.type, "image/jpeg");
});

test("libheif is loaded by one dynamic import, in a module worker started only when a photo needs it", () => {
  const core = source("heicCore.ts");
  const page = source("heicDecode.ts");
  const worker = source("heic.worker.ts");
  assert.equal(core.split(`import("${SPEC}")`).length, 2, "libheif is loaded by one dynamic import alone");
  for (const text of [core, page, worker]) assert.doesNotMatch(text, /^import\s[^;]*libheif/m, "never imported at a module's load");
  assert.equal(page.split("new Worker(").length, 2, "one place starts the worker");
  assert.ok(page.includes(`new Worker(new URL("./heic.worker.ts", import.meta.url), { type: "module", name: "pill-heic-decode" })`), "a module worker, a chunk of its own");
  assert.match(worker, /^import \{[^}]*\} from "\.\/heicCore";$/m, "the worker decodes with the same core");
});

test("the app pins libheif-js exactly, and every notice says what ships, where its source is and under what license", () => {
  const pkg = JSON.parse(readFileSync(resolve(HERE, "../package.json"), "utf8"));
  assert.match(pkg.dependencies["libheif-js"], /^\d+\.\d+\.\d+$/, "an exact version");
  const lock = JSON.parse(readFileSync(resolve(HERE, "../package-lock.json"), "utf8"));
  const locked = lock.packages["node_modules/libheif-js"];
  assert.equal(locked.version, pkg.dependencies["libheif-js"]);
  assert.equal(locked.license, "LGPL-3.0");
  // Every notice says it, alike: the package, the version shipped, how it was built and from what, and its license.
  const version = locked.version.replaceAll(".", "\\.");
  for (const file of ["THIRD_PARTY_NOTICES.md", "NOTICE", "pill/docs/licenses.md"]) {
    const text = readFileSync(resolve(HERE, "../../../..", file), "utf8").replace(/\s+/g, " ");
    assert.match(text, new RegExp(`libheif-js\\W{0,3} ${version}`), `${file} names the version shipped`);
    assert.match(text, /LGPL-3\.0/, file);
    assert.match(text, /unmodified/i, file);
    // Its Corresponding Source, at the exact commits it was built from.
    assert.match(text, /github\.com\/catdad-experiments\/libheif-js/, file);
    assert.match(text, /libheif-js\W{1,5}tag\W{1,5}1\.23\.7\W{1,5}(commit\W{1,3})?58e82602/, `${file}: libheif-js at 1.23.7`);
    assert.match(text, /catdad-experiments\/libheif-emscripten/, file);
    assert.match(text, /libheif-emscripten\W{1,5}release\W{1,5}v1\.23\.7\W{1,5}commit\W{1,3}6feffc96/, `${file}: libheif-emscripten at v1.23.7`);
    assert.match(text, /submodule at\W{1,3}12a259a5/, file);
    assert.match(text, /run-ci\.sh/, file);
    assert.match(text, /build-emscripten\.sh/, file);
    assert.match(text, /USE_WASM=1 USE_UNSAFE_EVAL=0 USE_TYPESCRIPT=1/, file);
    assert.match(text, /Emscripten 3\.1\.61/, file);
    assert.match(text, /strukturag\/libheif\W{1,5}tag\W{1,5}v1\.23\.7\W{1,5}(commit\W{1,3})?12a259a5/, `${file}: libheif at v1.23.7`);
    assert.match(text, /libde265\W{1,5}1\.0\.15 HEVC decoder/, `${file}: the HEVC decoder built in`);
    assert.match(text, /strukturag\/libde265\W{1,5}tag\W{1,5}v1\.0\.15\W{1,5}(commit\W{1,3})?17bb8d9f/, `${file}: libde265 at v1.0.15`);
    // No AV1 or JPEG 2000 decoder ships: where dav1d or OpenJPEG is named at all, it is to say so.
    assert.match(text, /No AV1 decoder \(such as dav1d\) and no JPEG 2000 decoder \(such as OpenJPEG\) is built in/, file);
    const named = text.split(/(?<=\.) /).filter((sentence) => /dav1d|openjpeg/i.test(sentence));
    assert.ok(named.length > 0 && named.every((sentence) => /^No AV1 decoder/.test(sentence)), `${file} says dav1d or OpenJPEG ships: ${JSON.stringify(named)}`);
    assert.doesNotMatch(text, /(dav1d|OpenJPEG)[^.]{0,40}BSD-2-Clause/i, file);
    // As built, not as published: bundled by the app's build, its WebAssembly byte for byte.
    assert.doesNotMatch(text, /(carried|shipped)[^.]{0,40}as published/i, `${file} says it is carried as published`);
    assert.match(text, /byte-identical/, file);
  }
  // NOTICE no longer says no LGPL code ships without saying which does.
  const notice = readFileSync(resolve(HERE, "../../../../NOTICE"), "utf8").replace(/\s+/g, " ");
  assert.match(notice, /The web client's HEIC decoder, libheif-js under LGPL-3\.0/);
  // The inventory cites LGPL-3.0 as it is met (§4(d)(0), with §4(a) and §4(b)), and keeps the audit's counts its own.
  const inventory = readFileSync(resolve(HERE, "../../../../pill/docs/licenses.md"), "utf8").replace(/\s+/g, " ");
  assert.match(inventory, /§4\(a\) and §4\(b\)/);
  assert.match(inventory, /§4\(d\)\(0\)/);
  assert.doesNotMatch(inventory, /§4\(d\)\(1\)/);
  assert.match(inventory, /136 packages, 65 shipped \(2026-12-07\), \+ `libheif-js` \(2026-12-15\)/);
  assert.doesNotMatch(inventory, /137 packages|66 packages|66 shipped/);
  assert.match(inventory, /elkjs/, "the package the audit did not name is named");
});

test("a photo too large to decode, by its bytes or by the size its header says, is nothing, decoded not at all", async () => {
  drawn.length = 0;
  assert.ok(D.PIXELS_MOST <= 50_000_000 && D.BYTES_MOST === 32 << 20);
  assert.equal(await D.decodeHeic(HUGE), null, "400 MP said: refused from its header");
  assert.equal(await D.decodeHeic(new Uint8Array(D.BYTES_MOST + 1)), null, "past the most bytes: never read");
  assert.equal(drawn.length, 0, "no pixels made for either");
  // The same photo with its true size decodes.
  assert.equal((await D.decodeHeic(DUSK))?.type, "image/jpeg");
  assert.deepEqual(drawn.map((d) => [d.width, d.height]), [[960, 640]]);
});

test("photos asked for at once are decoded one at a time, each its own", async () => {
  drawn.length = 0;
  const got = await Promise.all([D.decodeHeic(DUSK), D.decodeHeic(TILED), D.decodeHeic(new TextEncoder().encode("not a photo")), D.decodeHeic(DUSK)]);
  assert.deepEqual(got.map((b) => b?.type ?? null), ["image/jpeg", "image/jpeg", null, "image/jpeg"]);
  assert.deepEqual(drawn.map((d) => [d.width, d.height]), [[960, 640], [2400, 60], [960, 640]], "in the order asked");
});

test("the decode worker starts with the first photo, decodes each in turn, and is ended once idle; the next starts afresh", async () => {
  const H = await decoder();
  H.HEIC_TIMING.idleMs = 60;
  H.HEIC_TIMING.decodeMs = 2_000;
  await withWorkers([], async (started) => {
    assert.equal(started.length, 0, "none started before a photo is asked for");
    const caller = new Uint8Array(DUSK);
    const got = await Promise.all([H.decodeHeic(new Blob([DUSK])), H.decodeHeic(caller), H.decodeHeic(TILED)]);
    assert.deepEqual(got.map((b) => b?.type), ["image/jpeg", "image/jpeg", "image/jpeg"]);
    assert.equal(started.length, 1, "one worker for all three");
    const [first] = started;
    assert.match(first.url, /\/heic\.worker\.ts$/);
    assert.deepEqual(first.options, { type: "module", name: "pill-heic-decode" });
    assert.equal(new Set(first.posted.map((p) => p.message.id)).size, 3, "each its own");
    // A Blob's bytes, read here, are handed over; a caller's own are copied, left as they were.
    assert.deepEqual(first.posted.map((p) => p.transfer.length), [1, 0, 0]);
    assert.equal(caller.byteLength, DUSK.byteLength, "the caller's bytes still there");
    // Asked again before it is idle long enough: the same worker, kept on.
    await sleep(40);
    assert.equal(first.terminated, false, "kept while photos come");
    assert.equal((await H.decodeHeic(DUSK))?.type, "image/jpeg");
    await sleep(40);
    assert.deepEqual([started.length, first.terminated], [1, false], "its idle time starts again from the last photo");
    await sleep(100);
    assert.equal(first.terminated, true, "ended once idle, its memory with it");
    assert.equal(first.onmessage, null);
    assert.equal((await H.decodeHeic(DUSK))?.type, "image/jpeg");
    assert.deepEqual([started.length, started[1].terminated], [2, false], "the next photo starts a fresh one");
    await sleep(100);
    assert.equal(started[1].terminated, true);
  });
});

test("a worker that never answers, or fails, is ended at once, and the photos after it decoded by a fresh one", async () => {
  const H = await decoder();
  H.HEIC_TIMING.idleMs = 30;
  H.HEIC_TIMING.decodeMs = 80;
  drawn.length = 0;
  await withWorkers(["hang", "answer", "fail", "answer", "pixels"], async (started) => {
    // A decode stuck in libheif: given up in time, its worker ended; the photo asked for behind it is not held up.
    const t0 = Date.now();
    const [stuck, after] = await Promise.all([H.decodeHeic(DUSK), H.decodeHeic(DUSK)]);
    assert.equal(stuck, null, "given up");
    assert.ok(Date.now() - t0 < 1_000, "in its time, not the page's lifetime");
    assert.equal(started[0].terminated, true, "the stuck worker is ended");
    assert.equal(after?.type, "image/jpeg", "the next photo is decoded");
    assert.equal(started.length, 2, "by a fresh worker");
    await sleep(60);
    assert.equal(started[1].terminated, true, "ended once idle");
    // A worker whose script fails (refused, or crashed): ended, nothing decoded, and the next starts another.
    assert.equal(await H.decodeHeic(DUSK), null);
    assert.deepEqual([started.length, started[2].terminated], [3, true]);
    assert.equal((await H.decodeHeic(DUSK))?.type, "image/jpeg");
    assert.equal(started.length, 4);
    await sleep(60);
    // A worker that cannot encode hands over its pixels: encoded on the page.
    assert.equal((await H.decodeHeic(DUSK))?.type, "image/jpeg");
    assert.deepEqual(drawn.map((d) => [d.type, d.width, d.height]), [["image/jpeg", 2, 3]]);
  });
});

test("on the page (no worker to be had), a decode that never ends is given up in time, and libheif made afresh", async () => {
  // A libheif whose picture never comes out: `display` never calls back. Each time it is made, noted.
  const dir = mkdtempSync(join(tmpdir(), "pill-heic-stuck-"));
  const stuck = join(dir, "libheif-stuck.mjs");
  writeFileSync(
    stuck,
    `export default () => {
      globalThis.__heicMade = (globalThis.__heicMade ?? 0) + 1;
      const image = { get_width: () => 2, get_height: () => 2, is_primary: () => true, has_alpha_channel: () => false, display() {}, free() {} };
      return { HeifDecoder: class { decode() { return [image]; } } };
    };\n`,
  );
  const H = await decoder(pathToFileURL(stuck).href);
  H.HEIC_TIMING.decodeMs = 80;
  globalThis.__heicMade = 0;
  const t0 = Date.now();
  assert.equal(await H.decodeHeic(DUSK), null, "given up");
  assert.ok(Date.now() - t0 < 1_000);
  assert.equal(await H.decodeHeic(DUSK), null, "the next is not held up behind it");
  assert.equal(globalThis.__heicMade, 2, "libheif made afresh after the one that never ended");
});

test("a decode whose open was stopped while it waited its turn is dropped, never decoded; one stopped in the worker answers at once", async () => {
  const H = await decoder();
  H.HEIC_TIMING.idleMs = 60;
  H.HEIC_TIMING.decodeMs = 2_000;
  await withWorkers([], async (started) => {
    // Stopped before it is asked for: nothing, and no worker started for it.
    const gone = new AbortController();
    gone.abort();
    assert.equal(await H.decodeHeic(DUSK, { signal: gone.signal }), null);
    assert.equal(started.length, 0, "no worker for a photo no one waits on");

    // Three asked at once; the second's open is stopped (a newer open, the member moved on) while the first decodes.
    const stale = new AbortController();
    const first = H.decodeHeic(DUSK);
    const second = H.decodeHeic(new Uint8Array(DUSK), { signal: stale.signal });
    const third = H.decodeHeic(TILED);
    stale.abort();
    const t0 = Date.now();
    assert.equal(await second, null, "answered at once");
    assert.ok(Date.now() - t0 < 50, "never held up behind the first");
    assert.deepEqual([(await first)?.type, (await third)?.type], ["image/jpeg", "image/jpeg"]);
    assert.equal(started.length, 1);
    assert.equal(started[0].posted.length, 2, "the stopped one was never handed to the worker");

    // Stopped while the worker decodes it: answered null at once; the worker goes on (libheif kept) for the next.
    const late = new AbortController();
    const inFlight = H.decodeHeic(new Uint8Array(DUSK), { signal: late.signal });
    const after = H.decodeHeic(DUSK);
    await sleep(1);
    assert.equal(started[0].posted.length, 3, "already in the worker");
    late.abort();
    assert.equal(await inFlight, null, "its picture let go");
    assert.equal((await after)?.type, "image/jpeg", "the next decoded");
    assert.deepEqual([started.length, started[0].terminated], [1, false], "the same worker, not ended");
    await sleep(100);
    assert.equal(started[0].terminated, true, "ended once idle, as ever");
  });
});
