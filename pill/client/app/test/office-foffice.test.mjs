// PO-2C: a `.docx` as Word prints it (Pages), painted by F-Office (`@f-office/core` 0.14.0) in a worker of its own.
//
// With no page, so CI runs it on every change: the protocol and its resolution bounds; the worker's host (one request
// at a time, superseded opens never laid out, a trap ends the worker); the font pack (the build's hashed addresses on
// this origin only, never redirected, each file fetched once, a failure or a 5xx not kept, only F-Office's true twins
// mapped, a family a layout did not draw walking its tried list); the client's turns, recycling, crash isolation and
// hard disposal (with fake workers); the sources (what Edit/Text and Pages may and must never do, the worker's frees,
// the lazy import, no font CDN anywhere); the pack on disk (checksums, licences, sources, lossless WOFF2); and, once
// built, the split (F-Office, its fonts and its WebAssembly out of the app's first chunks); and, with the package
// installed, the pack in F-Office 0.14.0 itself (each twin taken as the one that matches its family's metrics, a document
// fetching only what its text is set in). The real app in Chromium and WebKit is office-foffice-browser.test.mjs.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gzipSync } from "node:zlib";
import { loadMany } from "./ts.mjs";
import { zipOf } from "./zip.mjs";
import { asEnglish } from "./i18n-english.mjs";
import { saidAtOnce } from "./said-late.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, "..");
const OFFICE = resolve(APP, "src/deliverables/office");
const FONTS = resolve(OFFICE, "fonts");
const J = JSON.stringify;

const [P, F, C, S] = await loadMany(["deliverables/office/fofficeProtocol", "deliverables/office/officeFonts", "deliverables/office/fofficeClient", "deliverables/office/symbolFonts"]);

const code = (rel) =>
  saidAtOnce(asEnglish(readFileSync(resolve(OFFICE, rel), "utf8"), { tr: "" }))
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

// ------------------------------------------------------------------------------------------------- protocol

describe("the Pages protocol", () => {
  test("a page is painted at the pixels it is shown with, Retina at most twice, never past 4096 x 4096", () => {
    const letter = { widthPt: 612, heightPt: 792 };
    assert.equal(P.pageDpi(letter, 816, 1), 96, "a Letter page at its own width");
    assert.equal(P.pageDpi(letter, 816, 2), 192);
    assert.equal(P.pageDpi(letter, 816, 3), 192, "Retina at most twice");
    assert.equal(P.pageDpi(letter, 374, 3), Math.round(96 * 2 * (374 / 816)), "a phone's narrower page is painted smaller");
    assert.equal(P.pageDpi(letter, 0, Number.NaN), 96, "nothing known: 96");
    assert.equal(P.clampDpi(1000, letter), P.FOFFICE_MAX_DPI);
    assert.equal(P.clampDpi(1, letter), P.FOFFICE_MIN_DPI);
    const poster = { widthPt: 72 * 40, heightPt: 72 * 60 };
    const dpi = P.clampDpi(192, poster);
    assert.ok(40 * dpi * 60 * dpi <= P.FOFFICE_MAX_PIXELS || dpi === P.FOFFICE_MIN_DPI, "a huge page stays under the canvas limit (or at the floor)");
  });

  test("requests are checked: open takes bytes, render a document, page and resolution; nothing else passes", () => {
    const ok = P.checkFofficeRequest({ id: 1, op: "open", bytes: new ArrayBuffer(4), mobile: true });
    assert.equal(ok.ok, true);
    assert.equal(ok.req.mobile, true);
    assert.deepEqual(P.checkFofficeRequest({ id: 2, op: "render", doc: 1, page: 0, dpi: 96 }), { ok: true, req: { id: 2, op: "render", doc: 1, page: 0, dpi: 96 } });
    for (const bad of [null, 3, { op: "open" }, { id: 1.5, op: "close" }]) assert.equal(P.checkFofficeRequest(bad).ok, false, J(bad));
    assert.equal(P.checkFofficeRequest({ id: 3, op: "open", bytes: "x" }).ok, false);
    assert.equal(P.checkFofficeRequest({ id: 4, op: "render", doc: 1, page: -1, dpi: 96 }).ok, false);
    assert.equal(P.checkFofficeRequest({ id: 5, op: "callTool" }).error.includes("callTool"), true, "no other engine call is reachable");
    assert.deepEqual(P.FOFFICE_OPS, ["open", "render", "close", "dispose"]);
  });

  test("a gap is text left out or boxed, never page-border art", () => {
    assert.deepEqual(
      P.fontGaps([
        "font Arial is drawn with Arimo CF 7.06.1, which has its layout",
        "text in font Arial is not drawn: the fonts have no face of Arial",
        "font Liberation Sans is missing 55 glyphs in Arabic",
        "font Calibri has no face of the style bold",
        "page border art 'apples' is not drawn: no art pictures were added",
      ]),
      ["text in font Arial is not drawn: the fonts have no face of Arial", "font Liberation Sans is missing 55 glyphs in Arabic"],
    );
  });
});

// ------------------------------------------------------------------------------------------------- the worker's host

/** A worker scope that keeps what it is told, and a fake F-Office. */
function fakeHost({ open, render } = {}) {
  const scope = {
    posted: [],
    closed: false,
    onmessage: null,
    postMessage(m, transfer) {
      scope.posted.push({ m, transfer });
    },
    close() {
      scope.closed = true;
    },
  };
  const engine = {
    opened: 0,
    forgot: 0,
    disposed: 0,
    async open(bytes) {
      engine.opened += 1;
      if (open) return open(bytes);
      return { doc: engine.opened, pageCount: 1, pages: [{ widthPt: 612, heightPt: 792 }], fonts: [], wasmBytes: 1, fontGaps: [] };
    },
    render(doc, page) {
      if (render) return render(doc, page);
      const pixels = new ArrayBuffer(16);
      return { result: { doc, page, width: 2, height: 2, pixels }, transfer: [pixels] };
    },
    close() {},
    dispose() {
      engine.disposed += 1;
    },
    forget() {
      engine.forgot += 1;
    },
  };
  P.serveFoffice(scope, engine);
  const send = (m) => scope.onmessage({ data: m });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const reply = (id) => scope.posted.find((p) => p.m.id === id)?.m;
  return { scope, engine, send, settle, reply };
}

describe("the worker's host", () => {
  test("answers in order; pixels are transferred; an open with a newer one waiting is never laid out", async () => {
    const h = fakeHost();
    h.send({ id: 1, op: "open", bytes: new ArrayBuffer(1), mobile: false });
    h.send({ id: 2, op: "open", bytes: new ArrayBuffer(1), mobile: false });
    h.send({ id: 3, op: "render", doc: 1, page: 0, dpi: 96 });
    await h.settle();
    assert.equal(h.reply(1).error, P.STALE_DOC, "five quick Undos lay out one document");
    assert.equal(h.reply(2).ok, true);
    assert.equal(h.engine.opened, 1);
    const painted = h.scope.posted.find((p) => p.m.id === 3);
    assert.equal(painted.transfer[0], painted.m.result.pixels);
    assert.deepEqual(h.scope.posted.map((p) => p.m.id), [1, 2, 3]);
  });

  test("a trap (RuntimeError, RangeError) kills the worker: dropped unfreed, said as crashed, closed; later requests crashed too", async () => {
    for (const trap of [new WebAssembly.RuntimeError("unreachable"), new RangeError("Out of memory")]) {
      const h = fakeHost({
        render() {
          throw trap;
        },
      });
      h.send({ id: 1, op: "open", bytes: new ArrayBuffer(1), mobile: false });
      h.send({ id: 2, op: "render", doc: 1, page: 0, dpi: 96 });
      h.send({ id: 3, op: "close" });
      await h.settle();
      assert.equal(h.reply(2).crashed, true, trap.name);
      assert.equal(h.engine.forgot, 1, "what the instance holds is dropped, not freed");
      assert.equal(h.scope.closed, true, "the worker closes itself");
      assert.equal(h.reply(3).crashed, true, "a request after the trap is told the engine stopped");
    }
  });

  test("any other error is a plain failure: the worker goes on; dispose frees and closes; a bad request is refused", async () => {
    let fail = true;
    const h = fakeHost({
      open() {
        if (fail) throw new Error("not a Word document");
        return { doc: 1, pageCount: 1, pages: [], fonts: [], wasmBytes: 1, fontGaps: [] };
      },
    });
    h.send({ id: 1, op: "open", bytes: new ArrayBuffer(1), mobile: false });
    await h.settle();
    assert.deepEqual(h.reply(1), { id: 1, ok: false, error: "not a Word document" });
    fail = false;
    h.send({ id: 2, op: "open", bytes: new ArrayBuffer(1), mobile: false });
    h.send({ id: 3, op: "nope" });
    h.send({ id: 4, op: "dispose" });
    await h.settle();
    assert.equal(h.reply(2).ok, true);
    assert.equal(h.reply(3).ok, false);
    assert.equal(h.engine.disposed, 1);
    assert.equal(h.scope.closed, true);
  });
});

// ------------------------------------------------------------------------------------------------- fonts

/** A WOFF2 file read back: its tables' original lengths and its one Brotli stream, decompressed. */
function readWoff2(b) {
  assert.equal(b.toString("latin1", 0, 4), "wOF2");
  assert.equal(b.readUInt32BE(8), b.length, "length");
  const num = b.readUInt16BE(12);
  const compressed = b.readUInt32BE(20);
  let at = 48;
  const b128 = () => {
    let v = 0;
    for (;;) {
      const x = b[at++];
      v = v * 128 + (x & 0x7f);
      if (!(x & 0x80)) return v;
    }
  };
  const tables = [];
  for (let i = 0; i < num; i++) {
    const flags = b[at++];
    if ((flags & 0x3f) === 63) at += 4;
    const ver = flags >> 6;
    const len = b128();
    tables.push({ len, ver });
  }
  const data = brotliDecompressSync(b.subarray(at, at + compressed));
  return { tables, data };
}

const LICENSES = ["OFL-Carlito.txt", "OFL-CelebornCF.txt", "OFL-Caladea.txt", "OFL-Liberation.txt", "OFL-ArimoCF.txt", "OFL-TinosCF.txt", "OFL-IntosCF.txt", "OFL-IntosDisplayCF.txt", "OFL-NotoSymbolsCF.txt"];

describe("the Office font pack", () => {
  const ORIGIN = "https://hub.example";
  const URLS = Object.fromEntries(F.OFFICE_FONT_FILES.map((f) => [f, `/assets/${f.replace(/\.(\w+)$/, "-h4sh.$1")}`]));

  test("addresses are the build's own, on this origin, for the pack's files only", () => {
    assert.equal(F.officeFontUrl("Carlito-Regular.woff2", ORIGIN, URLS), "https://hub.example/assets/Carlito-Regular-h4sh.woff2");
    assert.throws(() => F.officeFontUrl("../secrets.ttf", ORIGIN, URLS));
    assert.throws(() => F.officeFontUrl("Carlito-Regular.woff2", ORIGIN, { "Carlito-Regular.woff2": "https://cdn.compatifont.com/Carlito.ttf" }));
    assert.throws(() => F.officeFontUrl("Carlito-Regular.woff2", ORIGIN, {}), "a file the build did not name");
    assert.equal(F.sameOrigin("https://cdn.compatifont.com/x.ttf", ORIGIN), false);
    assert.equal(F.sameOrigin("/assets/x.ttf", ORIGIN), true);
    assert.equal(F.sameOrigin("http://hub.example/x", ORIGIN), false, "another scheme is another origin");
    assert.equal(F.OFFICE_MARKS_FONTS, undefined, "no face is kept for a next document, so none is left out of one");
  });

  // #31417: the app shells. WHATWG gives every `capacitor:` / `tauri:` URL the origin `"null"`, so comparing `.origin`
  // refused the shell's own `/assets/*`; and a module worker's `location.origin` may itself be `"null"` there.
  const FOREIGN = [
    "https://cdn.example/font.ttf",
    "//cdn.example/font.ttf",
    "data:font/ttf;base64,AAAA",
    "blob:https://hub.example/0f8fad5b-d9cb-469f-a165-70867728950e",
    "javascript:alert(1)",
    "file:///assets/x.ttf",
    "ftp://localhost/x.ttf",
  ];
  for (const shell of ["capacitor://localhost", "tauri://localhost"]) {
    const scheme = shell.slice(0, shell.indexOf(":"));
    const other = scheme === "capacitor" ? "tauri" : "capacitor";
    test(`${shell}: the shell's own assets, never another's`, () => {
      assert.equal(F.sameOrigin("/assets/ArimoCF-Regular-abc.ttf", shell), true, "a path of the build");
      assert.equal(F.sameOrigin(`${shell}/assets/ArimoCF-Regular-abc.ttf`, shell), true, "the same, written whole");
      assert.equal(F.sameOrigin("assets/foffice-abc.wasm", shell), true, "relative to the root");
      for (const bad of [
        ...FOREIGN,
        `${scheme}://evil/assets/x.ttf`,
        `${scheme}://localhost:1420/assets/x.ttf`,
        `${scheme}://user@localhost/assets/x.ttf`,
        `${other}://localhost/assets/x.ttf`,
        "https://localhost/assets/x.ttf",
        "http://localhost/assets/x.ttf",
      ])
        assert.equal(F.sameOrigin(bad, shell), false, bad);
      const urls = Object.fromEntries(F.OFFICE_FONT_FILES.map((f) => [f, `/assets/${f.replace(/\.(\w+)$/, "-h4sh.$1")}`]));
      assert.equal(F.officeFontUrl("ArimoCF-Regular.ttf", shell, urls), `${shell}/assets/ArimoCF-Regular-h4sh.ttf`);
      for (const bad of ["https://cdn.example/Arimo.ttf", "//cdn.example/Arimo.ttf", `${other}://localhost/assets/Arimo.ttf`, `${scheme}://evil/assets/Arimo.ttf`, "data:font/ttf;base64,AAAA"])
        assert.throws(() => F.officeFontUrl("ArimoCF-Regular.ttf", shell, { "ArimoCF-Regular.ttf": bad }), /this page's origin only/, bad);
    });

    test(`${shell}: a worker whose location.origin is "null" still knows its origin, and fetches only from it`, async () => {
      assert.equal(F.workerOrigin({ origin: "null", href: `${shell}/assets/foffice.worker-x.js` }), shell);
      assert.equal(F.workerOrigin({ origin: shell, href: `${shell}/assets/foffice.worker-x.js` }), shell, "as WebKit may name it");
      assert.equal(F.workerOrigin({ origin: "null", href: `${scheme}://evil/assets/w.js` }), "", "another host is no shell");
      assert.equal(F.workerOrigin({ origin: "null", href: `${scheme}://localhost:9/assets/w.js` }), "", "nor another port");
      const origin = F.workerOrigin({ origin: "null", href: `${shell}/assets/foffice.worker-x.js` });
      const urls = Object.fromEntries(F.OFFICE_FONT_FILES.map((f) => [f, `/assets/${f.replace(/\.(\w+)$/, "-h4sh.$1")}`]));
      const asked = [];
      const src = F.createOfficeFontSource(origin, urls, async (url, init) => {
        asked.push(url);
        assert.equal(init.redirect, "error");
        return { ok: true, arrayBuffer: async () => new Uint8Array([4, 2]).buffer };
      });
      assert.deepEqual([...(await src.bytes("ArimoCF-Regular.ttf"))], [4, 2]);
      assert.deepEqual(asked, [`${shell}/assets/ArimoCF-Regular-h4sh.ttf`]);
      const foreign = F.createOfficeFontSource(origin, { ...urls, "TinosCF-Regular.ttf": "//cdn.example/Tinos.ttf" }, async (url) => {
        asked.push(url);
        return { ok: true, arrayBuffer: async () => new ArrayBuffer(1) };
      });
      assert.equal(await foreign.bytes("TinosCF-Regular.ttf"), null, "another origin is never fetched");
      assert.equal(asked.length, 1);
    });
  }

  test("http(s) origins as before; \"null\", empty and non-origins own nothing", () => {
    for (const origin of ["https://hub.tail", "https://localhost", "http://tauri.localhost", "https://hub.example:8443"]) {
      assert.equal(F.sameOrigin("/assets/x.ttf", origin), true, origin);
      assert.equal(F.sameOrigin(`${origin}/assets/x.ttf`, origin), true, origin);
      for (const bad of [...FOREIGN, "capacitor://localhost/assets/x.ttf", "tauri://localhost/assets/x.ttf", `${origin.startsWith("https") ? "http" : "https"}${origin.slice(origin.indexOf(":"))}/x`]) assert.equal(F.sameOrigin(bad, origin), false, `${bad} on ${origin}`);
      assert.equal(F.sameOrigin(`blob:${origin}/0f8fad5b-d9cb-469f-a165-70867728950e`, origin), false, "a blob of this origin is not a file of the build");
      assert.equal(F.workerOrigin({ origin, href: `${origin}/assets/w.js` }), origin);
      assert.equal(F.workerOrigin({ origin: "null", href: `${origin}/assets/w.js` }), origin, "recovered from the address");
    }
    for (const notOrigin of ["null", "", "capacitor://evil", "capacitor://localhost:80", "capacitor://localhost/", "file:///", "data:,x", "blob:https://hub.example/0f8fad5b-d9cb-469f-a165-70867728950e", "https://hub.example/sub"]) {
      assert.equal(F.sameOrigin("/assets/x.ttf", notOrigin), false, JSON.stringify(notOrigin));
      assert.throws(() => F.officeFontUrl("Carlito-Regular.woff2", notOrigin, URLS), undefined, JSON.stringify(notOrigin));
    }
    for (const loc of [{}, { origin: "null" }, { origin: "null", href: "about:blank" }, { origin: "null", href: "blob:null/0f8fad5b-d9cb-469f-a165-70867728950e" }, { origin: "null", href: "file:///x.js" }, { origin: "null", href: "not a url" }])
      assert.equal(F.workerOrigin(loc), "", JSON.stringify(loc));
    assert.equal(F.sameOrigin("/assets/x.ttf", F.workerOrigin({ origin: "null" })), false, "an unknown origin fetches nothing");
  });

  test("each file is fetched once, from this origin, never through a redirect; a failure or a 5xx is tried again later", async () => {
    const asked = [];
    let mode = "offline";
    const src = F.createOfficeFontSource(ORIGIN, URLS, async (url, init) => {
      asked.push(url);
      assert.equal(init.redirect, "error", "a redirect never leaves the origin");
      if (url.includes("Caladea-Bold") && mode === "offline") throw new TypeError("offline");
      if (url.includes("Caladea-Bold") && mode === "502") return { ok: false, arrayBuffer: async () => new ArrayBuffer(0) };
      return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
    });
    const [a, b] = await Promise.all([src.bytes("Carlito-Regular.woff2"), src.bytes("Carlito-Regular.woff2")]);
    assert.deepEqual([...a], [1, 2, 3]);
    assert.equal(a, b, "one fetch, one copy");
    assert.equal(await src.bytes("Caladea-Bold.woff2"), null);
    mode = "502";
    assert.equal(await src.bytes("Caladea-Bold.woff2"), null, "tried again, and a 502 is not kept either");
    mode = "ok";
    assert.ok(await src.bytes("Caladea-Bold.woff2"), "tried again");
    assert.equal(asked.length, 4);
    for (const u of asked) assert.ok(u.startsWith(`${ORIGIN}/assets/`), u);
    assert.equal(await src.bytes("evil.ttf"), null, "a name not in the pack is never fetched");
    assert.equal(asked.length, 4);
    src.clear();
    assert.equal(src.fetched.length, 0);
  });

  test("an address on another origin is never fetched, and that refusal is not kept: the next ask looks again", async () => {
    // Both locks (`officeFontUrl`, then `sameOrigin`) refuse by throwing inside the fetch, so the refusal lands after
    // `cache.set` and `.catch(forget)` drops the entry; a `return forget()` there would run before the entry exists
    // and leave a null cached for good.
    const urls = { ...URLS, "Carlito-Regular.woff2": "//cdn.compatifont.com/Carlito.woff2" };
    const asked = [];
    const src = F.createOfficeFontSource(ORIGIN, urls, async (url) => {
      asked.push(url);
      return { ok: true, arrayBuffer: async () => new Uint8Array([7]).buffer };
    });
    assert.equal(await src.bytes("Carlito-Regular.woff2"), null);
    assert.equal(await src.bytes("Carlito-Regular.woff2"), null, "still refused");
    assert.deepEqual(asked, [], "never fetched");
    assert.deepEqual(src.fetched, []);
    urls["Carlito-Regular.woff2"] = URLS["Carlito-Regular.woff2"];
    assert.deepEqual([...(await src.bytes("Carlito-Regular.woff2"))], [7], "no null kept: asked again, and fetched");
    assert.deepEqual(asked, [`${ORIGIN}/assets/Carlito-Regular-h4sh.woff2`]);
    const fonts = code("officeFonts.ts");
    assert.match(fonts, /if \(!sameOrigin\(url, origin\)\) throw new Error\(/, "the second lock throws too");
    assert.doesNotMatch(fonts, /\(async \(\) => \{[^}]*return forget\(\);/, "nothing before the first await returns forget()");
  });

  test("only true twins are mapped; a family a layout did not draw walks its tried list past twins already there", () => {
    const need = (family, tried, faces) => ({ family, tried: [family, ...tried], faces });
    // A renderer starts with no font: the first layout says what the document's text needs.
    const base = new Set();
    for (const alias of ["calibri light", "tahoma", "consolas", "segoe ui", "aptos narrow", "aptos mono", "helvetica", "lucida console"]) assert.equal(F.OFFICE_FONT_FAMILIES.has(alias), false, alias);
    // Calibri: text set in it gets Celeborn CF (its bold too when a run is bold); a document that only names it (Word's
    // default font behind paragraph marks, in a document written in Aptos or Arial) gets Carlito, 212 KB, not 2.8 MB.
    const calibriText = ["text in font Calibri is not drawn: the fonts have no face of Calibri, Cambria, Times New Roman, nor one that stands in for them"];
    const calibriNamed = ["font Calibri is not found: the fonts have no face of Calibri, Cambria, Times New Roman, nor one that stands in for them"];
    assert.deepEqual(F.officeFontPlan([need("Calibri", ["Cambria", "Times New Roman"], ["regular", "bold"])], base, calibriText), ["CelebornCF-Regular.ttf", "CelebornCF-Bold.ttf"], "text in Calibri: the twin that matches its metrics");
    assert.deepEqual(F.officeFontPlan([need("Calibri", ["Cambria", "Times New Roman"], ["regular"])], base, calibriText), ["CelebornCF-Regular.ttf"], "no bold run: no bold face");
    assert.deepEqual(F.officeFontPlan([need("Calibri", ["Cambria", "Times New Roman"], ["regular"])], base, calibriNamed), ["Carlito-Regular.woff2"], "named, no text in it: Carlito alone");
    assert.deepEqual(F.officeFontPlan([need("Calibri", ["Cambria", "Times New Roman"], ["regular"])], new Set(["Carlito-Regular.woff2"]), calibriNamed), ["CelebornCF-Regular.ttf"], "Carlito there and still not found: the twin");
    const drawnCalibri = ["font Calibri is drawn with Carlito", "font Calibri has no face of the style bold, and its text in that style is drawn with a synthetic bold or italic"];
    assert.deepEqual(F.officeFontPlan([need("Calibri", ["Cambria", "Times New Roman"], ["bold"])], new Set(["Carlito-Regular.woff2"]), drawnCalibri), [], "drawn with its marks' face: no text set in it, nothing more");
    const drawnCeleborn = ["font Calibri is drawn with Celeborn CF 6.27.1, which matches its metrics", "font Calibri has no face of the style bold, and its text in that style is drawn with a synthetic bold or italic"];
    assert.deepEqual(F.officeFontPlan([need("Calibri", ["Cambria", "Times New Roman"], ["bold"])], new Set(["CelebornCF-Regular.ttf"]), drawnCeleborn), ["CelebornCF-Bold.ttf"], "drawn by the twin, a style missing that the pack has: its own face");
    assert.deepEqual(F.officeFontPlan([need("Calibri", ["Cambria", "Times New Roman"], ["italic", "bold-italic"])], base, calibriText), ["CelebornCF-Regular.ttf", "CelebornCF-Bold.ttf"], "italics slanted from the upright faces");
    assert.deepEqual(F.officeFontPlan([need("Celeborn CF", ["Cambria", "Times New Roman"], ["regular"])], base, ["font Celeborn CF is not found: the fonts have no face of Celeborn CF"]), ["CelebornCF-Regular.ttf"], "the twin by its own name has no marks' face");
    assert.deepEqual(F.officeFontPlan([need("Carlito", ["Cambria", "Times New Roman"], ["regular"])], base), ["Carlito-Regular.woff2"]);
    assert.deepEqual([...F.textlessFamilies([...calibriNamed, ...calibriText, "font Aptos is drawn with Intos CF 2.01.1, which matches its metrics"])], ["calibri"]);
    assert.deepEqual(F.officeFontPlan([need("Cambria", ["Times New Roman"], ["regular", "bold"])], base), ["Caladea-Regular.woff2", "Caladea-Bold.woff2"]);
    assert.deepEqual(F.officeFontPlan([need("Arial", ["Times New Roman"], ["regular"])], base, ["text in font Arial is not drawn: the fonts have no face of Arial"]), ["ArimoCF-Regular.ttf"], "Arial's twin with Arabic");
    assert.deepEqual(F.officeFontPlan([need("Tahoma", ["Times New Roman", "Cambria"], ["regular"])], base), ["TinosCF-Regular.ttf"], "Tahoma (right to left) reaches Times New Roman's twin");
    assert.deepEqual(F.officeFontPlan([need("Calibri Light", ["Cambria", "Times New Roman"], ["regular"])], base), ["Caladea-Regular.woff2"], "Word's own next family");
    assert.deepEqual(F.officeFontPlan([need("Consolas", ["Cambria", "Times New Roman"], ["regular"])], base), ["Caladea-Regular.woff2"], "no twin of its own: Word's next family");
    // Today's Word defaults: Aptos (body, with its bold) and Aptos Display (headings), each its own Compatifont twin.
    assert.deepEqual(F.officeFontPlan([need("Aptos", ["Cambria", "Times New Roman"], ["regular", "bold"])], base), ["IntosCF-Regular.ttf", "IntosCF-Bold.ttf"]);
    assert.deepEqual(F.officeFontPlan([need("Aptos Display", ["Cambria", "Times New Roman"], ["regular"])], base), ["IntosDisplayCF-Regular.ttf"]);
    assert.deepEqual(F.officeFontPlan([need("Aptos Display", ["Cambria", "Times New Roman"], ["bold"])], base), ["IntosDisplayCF-Regular.ttf"], "no bold face in the pack: the nearest");
    const drawnAptos = ["font Aptos is drawn with Intos CF 2.01.1, which matches its metrics", "font Aptos has no face of the style bold, and its text in that style is drawn with a synthetic bold or italic"];
    const withIntos = new Set([...base, "IntosCF-Regular.ttf"]);
    assert.deepEqual(F.officeFontPlan([need("Aptos", ["Cambria", "Times New Roman"], ["bold"])], withIntos, drawnAptos), ["IntosCF-Bold.ttf"], "drawn, a style missing that the pack has: its own face, no walk");
    assert.deepEqual(F.officeFontPlan([need("Aptos", ["Cambria", "Times New Roman"], ["bold"])], new Set([...withIntos, "IntosCF-Bold.ttf"]), drawnAptos), [], "and then an end");
    const drawnDisplay = ["font Aptos Display is drawn with Intos Display CF 2.01.1, which matches its metrics"];
    assert.deepEqual(F.officeFontPlan([need("Aptos Display", ["Cambria", "Times New Roman"], ["bold"])], new Set([...base, "IntosDisplayCF-Regular.ttf"]), drawnDisplay), [], "drawn, no bold face in the pack: synthetic");
    assert.deepEqual(F.officeFontPlan([need("Segoe UI", ["Cambria", "Times New Roman"], ["regular"])], new Set([...base, "Caladea-Regular.woff2"])), ["TinosCF-Regular.ttf"], "a twin already there that did not draw it is walked past");
    const boxed = ["font Tahoma is drawn with Caladea 1.001 as a fallback", "font Caladea is missing 30 glyphs in Arabic"];
    assert.deepEqual(F.officeFontPlan([need("Tahoma", ["Times New Roman", "Cambria"], ["regular"])], new Set([...base, "Caladea-Regular.woff2"]), boxed), ["TinosCF-Regular.ttf"], "drawn as boxes is not drawn");
    assert.deepEqual(F.officeFontPlan([need("Courier New", [], ["bold"])], base), ["LiberationMono-Regular.woff2"], "the nearest face the pack has");
    for (const f of ["Symbol", "Webdings", "Wingdings", "Wingdings 2", "Wingdings 3"])
      assert.deepEqual(F.officeFontPlan([need(f, ["Noto Symbols CF", "Cambria", "Times New Roman"], ["regular"])], base), ["NotoSymbolsCF-Regular.ttf"], `${f}: the one face with its symbols, never a text face`);
    assert.deepEqual(F.officeFontPlan([need("Marlett", [], ["regular"])], base), [], "nothing to stand in: F-Office's own fallback");
    assert.deepEqual(F.officeFontPlan([need("Arial", [], ["regular"]), need("Arial", ["Times New Roman"], ["bold"])], base), ["ArimoCF-Regular.ttf"], "each file once");
    assert.deepEqual(F.officeFontPlan([need("Arial", [], ["regular"])], new Set([...base, "ArimoCF-Regular.ttf"])), [], "asking again after adding comes to an end");
    assert.deepEqual([...F.drawnFamilies(["font Arial is drawn with Arimo CF 7.06.1, which has its layout", "font Tahoma is drawn with Caladea as a fallback", "text in font Tahoma is not drawn"])], ["arial"]);
  });

  test("on disk: every file in SHA256SUMS and matching it, with its licence and its source; WOFF2 files are lossless and whole", () => {
    const sums = readFileSync(join(FONTS, "SHA256SUMS"), "utf8").trim().split("\n").map((l) => l.split(/\s+/));
    const files = readdirSync(FONTS).filter((f) => /\.(ttf|woff2)$/.test(f)).sort();
    assert.deepEqual(sums.map(([, f]) => f).sort(), files);
    assert.deepEqual([...F.OFFICE_FONT_FILES].sort(), files, "the code names exactly the files shipped");
    assert.equal(existsSync(resolve(APP, "public/fonts/office")), false, "nothing left outside the hashed build");
    const sources = readFileSync(join(FONTS, "SOURCES.txt"), "utf8");
    let raw = 0;
    for (const [sum, f] of sums) {
      const b = readFileSync(join(FONTS, f));
      raw += b.length;
      assert.equal(createHash("sha256").update(b).digest("hex"), sum, f);
      assert.ok(sources.includes(f), `${f} in SOURCES.txt`);
      if (f.endsWith(".woff2")) {
        const w = readWoff2(b);
        assert.equal(w.data.length, w.tables.reduce((n, t) => n + t.len, 0), `${f}: every table whole`);
        for (const t of w.tables) assert.ok(t.ver === 0 || t.ver === 3, `${f}: null transforms only`);
      } else {
        assert.equal(b.readUInt32BE(0), 0x00010000, `${f}: a TrueType font`);
      }
    }
    for (const lic of LICENSES) assert.match(readFileSync(join(FONTS, lic), "utf8"), /SIL Open Font License/i, lic);
    // The licences ship beside the app (public/licenses), byte for byte the pack's own, outside public/fonts/office.
    // (licenses.test.mjs holds the folder's other texts.)
    assert.deepEqual(readdirSync(FONTS).filter((f) => f.startsWith("OFL-")).sort(), [...LICENSES].sort());
    for (const lic of LICENSES) assert.ok(readFileSync(resolve(APP, "public/licenses", lic)).equals(readFileSync(join(FONTS, lic))), `public/licenses/${lic} is the pack's`);
    // The Compatifont twins stay the exact files F-Office knows (SOURCES.txt says why): TTFs, by the sha256 F-Office names.
    for (const [f, sum] of [
      ["ArimoCF-Regular.ttf", "54addb14807c8fdc0fa9d8cdcf3a66fec89f326621cefa96d03913ffcf93f032"],
      ["TinosCF-Regular.ttf", "675e7c0d817a649cb422ed07de489f302a494167d5f77b22a9f578e4456a3e76"],
      ["IntosCF-Regular.ttf", "dbf46881a176be9b05b747da4e8567feab1d9f4ce5f9fad305ea2a09fa3417aa"],
      ["IntosCF-Bold.ttf", "8f98ca7086c6535d7ceb79ae9aea3047dcb445be34a02742889271b3ca5751d1"],
      ["IntosDisplayCF-Regular.ttf", "e61ea3feb16b943008ab5487e3d060493b608556729d27b5730c200616108b81"],
      ["CelebornCF-Regular.ttf", "31ea577e816abe33ac68a931c974bba166d1d9e6fe8ae4daf5429bd921b1fd16"],
      ["CelebornCF-Bold.ttf", "f92c62235d82751bb60c60fc36c3c31e1c9af1a3eee588283859be68bee6bb8c"],
      ["NotoSymbolsCF-Regular.ttf", "991574542352b074d60df6aa973468405bf3eeff50f5e1d779ed8bc2d16c176a"],
    ]) {
      assert.ok(sums.some(([s, n]) => s === sum && n === f), `${f} is F-Office's own file`);
      assert.ok(sources.includes(sum), `${f}'s sha256 in SOURCES.txt`);
    }
    // No Compatifont file maps a visible character to a glyph with no outline: F-Office would draw it as an empty space
    // and say nothing (Arimo CF and Tinos CF did up to v0.3.0, compatifont/compatifont#98).
    const hex = (cps) => cps.map((cp) => `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`).join(" ");
    const twins = files.filter((f) => f.endsWith(".ttf"));
    assert.equal(twins.length, 8, `the Compatifont files: ${twins}`);
    for (const file of twins) assert.equal(hex(blankDrawn(fontOf(readFileSync(join(FONTS, file))))), "", `${file}: no visible character drawn as an empty space`);
    for (const file of ["ArimoCF-Regular.ttf", "TinosCF-Regular.ttf"]) {
      const font = fontOf(readFileSync(join(FONTS, file)));
      for (const cp of ONCE_BLANK) {
        const gid = font.cmap.get(cp) ?? 0;
        assert.ok(gid > 0 && font.advance(gid) > 0, `${file}: ${hex([cp])} is mapped, with an advance`);
        assert.ok(font.bytes(gid) > 0, `${file}: ${hex([cp])} (glyph ${gid}) has an outline`);
      }
      assert.equal(font.cmap.has(0xfdfd), false, `${file}: U+FDFD, which it has no drawing for, is not mapped (F-Office says it is missing)`);
    }
    // Every symbol Edit draws (`symbolFonts.ts`) has a drawing in the font it draws them with: none is an empty box.
    const symbols = fontOf(readFileSync(join(FONTS, "NotoSymbolsCF-Regular.ttf")));
    let known = 0;
    for (const font of ["Symbol", "Webdings", "Wingdings", "Wingdings 2", "Wingdings 3"])
      for (let c = 0x21; c <= 0xff; c++) {
        const char = S.symbolChar(font, (0xf000 + c).toString(16));
        if (char === null) continue;
        known += 1;
        const gid = symbols.cmap.get(char.codePointAt(0)) ?? 0;
        assert.ok(gid > 0 && symbols.bytes(gid) > 0, `${font} ${c.toString(16)}: ${hex([char.codePointAt(0)])} is drawn`);
      }
    assert.equal(known, 1055);
    // Calibri Light and Consolas have no twin in F-Office 0.14.0: said, not mapped.
    assert.match(sources, /Calibri Light: its registry pairs Celeborn CF 6\.27\.1 with Calibri 6\.27 only/);
    assert.match(sources, /Consolas: the registry names Consolas only/);
    assert.match(sources, /Rechecked with F-Office 0\.14\.0/);
    // Celeborn CF maps no character it has no drawing for: F-Office says what it lacks (`missing N glyphs`) itself.
    assert.match(sources, /Celeborn CF maps no character it has no drawing for/);
    // Fetched only as a document asks for each (nothing before it opens), so the pack may outgrow a page: the two
    // Celeborn CF faces are 5.7 MB of it, fetched only for text set in Calibri.
    assert.ok(raw <= 12 * 1024 * 1024, `raw ${raw}`);
    console.log(`font pack: ${files.length} files, ${raw} B (${files.map((f) => `${f} ${statSync(join(FONTS, f)).size}`).join(", ")})`);
    const notices = readFileSync(resolve(APP, "../../../THIRD_PARTY_NOTICES.md"), "utf8");
    for (const word of ["`@f-office/core` 0.14.0", "core-0.14.0.tgz", "Carlito", "Celeborn CF", "Lato", "Caladea", "Liberation Mono", "Arimo CF", "Tinos CF", "Intos CF", "Intos Display CF", "Noto Symbols CF", "dingbat-to-unicode", "Mirza", "Inter", "Noto", "Bitstream Vera", "Tavmjong Bah", "DejaVu"]) assert.ok(notices.includes(word), word);
  });
});

// ------------------------------------------------------------------------------------------------- the client

/** A worker that answers each request with `answer(msg)`: `{ ok, result | error }`, `"crash"`, or null for none. */
function fakeWorker(answer) {
  const w = {
    sent: [],
    terminated: false,
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(msg, transfer) {
      w.sent.push({ msg, transfer });
      const a = answer(msg, w);
      if (a === null || a === undefined) return;
      queueMicrotask(() => {
        if (a === "crash") w.onmessage?.({ data: { id: msg.id, ok: false, crashed: true, error: "unreachable" } });
        else w.onmessage?.({ data: { id: msg.id, ...a } });
      });
    },
    terminate() {
      w.terminated = true;
    },
  };
  return w;
}

/** A worker that opens documents (numbered as it goes) and paints any page of the current one. */
function pagesWorker() {
  let doc = 0;
  return fakeWorker((m) => {
    if (m.op === "open") return { ok: true, result: { doc: ++doc, pageCount: 2, pages: [{ widthPt: 612, heightPt: 792 }, { widthPt: 612, heightPt: 792 }], fonts: [], wasmBytes: 1 } };
    if (m.op === "render") return m.doc === doc ? { ok: true, result: { doc: m.doc, page: m.page, width: 2, height: 2, pixels: new ArrayBuffer(16) } } : { ok: false, error: P.STALE_DOC };
    return { ok: true, result: null };
  });
}

describe("the Pages client", () => {
  test("open copies the bytes and transfers the copy; pages of the open document come back", async () => {
    const w = pagesWorker();
    const c = new C.FofficeClient(() => w);
    const mine = new Uint8Array([1, 2, 3]);
    const opened = await c.open(mine);
    assert.equal(opened.pageCount, 2);
    const sent = w.sent[0];
    assert.equal(sent.msg.op, "open");
    assert.equal(sent.transfer[0], sent.msg.bytes);
    assert.equal(mine.length, 3, "the caller's bytes stay usable");
    const page = await c.renderPage(1, 96);
    assert.equal(page.page, 1);
    assert.equal(page.pixels.byteLength, 16);
    c.dispose();
  });

  test("turns: an older open and its pages come back null once a newer open starts", async () => {
    const w = pagesWorker();
    const c = new C.FofficeClient(() => w);
    const first = c.open(new Uint8Array([1]));
    const second = c.open(new Uint8Array([2]));
    assert.equal(await first, null);
    assert.equal((await second).doc, 2);
    const stalePaint = c.renderPage(0, 96);
    const third = c.open(new Uint8Array([3]));
    assert.equal(await stalePaint, null, "a page of an older turn is dropped, never drawn over the newer document");
    assert.equal((await third).doc, 3);
    c.dispose();
  });

  test("a worker is recycled after a few documents: ended, and a fresh one opens the next", async () => {
    const made = [];
    const c = new C.FofficeClient(() => (made.push(pagesWorker()), made.at(-1)), 2);
    await c.open(new Uint8Array([1]));
    await c.open(new Uint8Array([2]));
    assert.equal(made.length, 1);
    await c.open(new Uint8Array([3]));
    assert.equal(made.length, 2);
    assert.equal(made[0].terminated, true);
    assert.equal(c.stats.started, 2);
    assert.equal(c.stats.ended, 1);
    c.dispose();
  });

  test("dispose asks the worker to free everything, ends it at once and rejects what waited as closed", async () => {
    const w = fakeWorker((m) => (m.op === "open" ? null : { ok: true, result: null }));
    const c = new C.FofficeClient(() => w);
    const waiting = c.open(new Uint8Array([1]));
    c.dispose();
    assert.equal(w.sent.at(-1).msg.op, "dispose");
    assert.equal(w.terminated, true, "terminated without waiting for an answer");
    assert.equal(await waiting, null, "an open of a turn that ended comes back null");
    await assert.rejects(c.open(new Uint8Array([2])), (e) => e.kind === "closed");
    assert.equal(c.stats.live, false);
    c.dispose();
  });

  test("a trap, an error event, an unreadable message or no answer in time: typed crashed, worker ended, the next call starts fresh", async () => {
    let mode = "crash";
    const made = [];
    const opened = { ok: true, result: { doc: 1, pageCount: 1, pages: [{ widthPt: 612, heightPt: 792 }], fonts: [], wasmBytes: 0 } };
    const c = new C.FofficeClient(
      () => {
        const w = fakeWorker((m) => (mode === "silent" ? null : mode === "crash" && m.op === "open" ? "crash" : m.op === "open" ? opened : null));
        made.push(w);
        return w;
      },
      4,
      50,
    );
    await assert.rejects(c.open(new Uint8Array([1])), (e) => e instanceof C.FofficeError && e.kind === "crashed");
    assert.equal(made[0].terminated, true);
    mode = "ok";
    assert.equal((await c.open(new Uint8Array([1]))).pageCount, 1, "a fresh worker");
    assert.equal(made.length, 2);
    const p = c.renderPage(0, 96);
    made[1].onerror({ message: "boom" });
    await assert.rejects(p, (e) => e.kind === "crashed" && /boom/.test(e.message));
    mode = "silent";
    await assert.rejects(c.open(new Uint8Array([1])), (e) => e.kind === "crashed" && /in time/.test(e.message));
    mode = "ok";
    const again = c.open(new Uint8Array([1]));
    made.at(-1).onmessageerror({});
    await assert.rejects(again, (e) => e.kind === "crashed");
    c.dispose();
  });

  test("a malformed file is a plain failure: the worker stays", async () => {
    const w = fakeWorker((m) => (m.op === "open" ? { ok: false, error: "not a Word document" } : { ok: true, result: null }));
    const c = new C.FofficeClient(() => w);
    await assert.rejects(c.open(new Uint8Array([1])), (e) => e.kind === "failed" && e.message === "not a Word document");
    assert.equal(w.terminated, false);
    c.dispose();
  });
});

// ------------------------------------------------------------------------------------------------- the sources

describe("the sources", () => {
  test("Edit or Text, and Pages: a two-part switch, never on a card; a draft is staged before Pages; history is the session's", () => {
    const src = code("DocumentEditor.tsx");
    assert.match(src, /role="group" aria-label=\{VIEW_WORDS\.group\}/);
    assert.match(src, /group: "Document view"/);
    assert.equal((src.match(/aria-pressed=\{pagesOn\(\) \?/g) ?? []).length, 2, "each part says whether it is pressed");
    assert.match(src, /const pagesOn = \(\) => !props\.compact && view\(\) === "pages";/);
    assert.match(src, /<Show when=\{!props\.compact\}>\{tools\(\)\}<\/Show>/, "a card has no tool row, so no switch");
    assert.match(src, /async function showPages\(\): Promise<void> \{\s*if \(untrack\(view\) === "pages" \|\| props\.compact\) return;\s*const mine = \+\+viewIntent;\s*if \(cellNow\) commitCell\(\);\s*await commitEdit\(\);\s*await pendingCommit;\s*if \(mine !== viewIntent \|\| editNow \|\| cellNow\) return;/, "Edit pressed meanwhile, or a refused draft back in its box, keeps the text");
    assert.match(src, /function showFlow\(focus = false\): void \{\s*viewIntent \+= 1;/);
    assert.match(src, /onLeave=\{\(\) => showFlow\(true\)\}/, "leaving from Pages' notice puts the focus on Edit or Text");
    assert.match(src, /if \(focus\) queueMicrotask\(\(\) => flowButton\?\.focus\(/);
    assert.match(src, /<PaginatedDocView bytes=\{\(\) => props\.api\.view\(\)\.bytes\}/, "Pages reads the session's bytes: Undo, Redo and saves redraw it");
    assert.match(src, /edit: "Edit",\s*text: "Text",\s*pages: "Pages",\s*toEdit: "Switch to Edit",\s*toText: "Switch to Text"/);
    assert.match(src, /class="dlv-office-pagechip" data-pages=\{`\$\{position\(\)\?\.current\} \/ \$\{position\(\)\?\.total\}`\}>\s*<span>\s*<span class="u-sr">Page <\/span>\s*\{position\(\)\?\.current\}\s*<span aria-hidden="true"> \/ <\/span>\s*<span class="u-sr"> of <\/span>\s*\{position\(\)\?\.total\}/, "a count drawn, words a screen reader says");
    assert.doesNotMatch(src, /pagechip"[^>]*aria-label/);
    assert.doesNotMatch(src, /dlv-office-vh/, "the shared .u-sr, not a copy of it");
    assert.doesNotMatch(code("css/document.css"), /dlv-office-vh/, "no rule left for a class nothing uses");
    // Outline is set apart from Edit | Pages by its own rule; Iter 1.6: both stand at every width (the outline starts
    // put away everywhere), the tool pressed while the outline is shown.
    assert.match(src, /<Show when=\{outline\(\)\.length > 0\}>\s*<ToolSep class="dlv-office-outline-sep" \/>\s*<IconTool icon="i-outline" label="Outline" class="dlv-office-outline-toggle" expanded=\{!outlineHidden\(\)\}/);
    const doc = code("css/document.css");
    // Said under the tool row, so they outweigh an icon tool's and a rule's own display whatever order the sheets load in.
    assert.match(doc, /\.dlv-office-tools \.dlv-office-outline-toggle\{display:inline-flex\}\s*\.dlv-office-tools \.dlv-office-outline-sep\{display:block\}/);
    assert.doesNotMatch(doc, /\.dlv-office-outline-toggle[^{]*\{display:none\}/, "never hidden beside the page");
    // Edit's own contract still holds (office-document.test.mjs).
    assert.match(src, /role="toolbar" aria-label="Document tools"/);
  });

  test("Pages: the client is imported lazily, canvases are zeroed, the worker ended on leaving; a calm notice offers a way back", () => {
    const src = code("PaginatedDocView.tsx");
    assert.match(src, /import\("\.\/fofficeClient"\)/);
    assert.doesNotMatch(src, /^import (?!type)[^;]*from "\.\/fofficeClient"/m, "only a type is imported statically");
    assert.match(src, /c\.width = 0;\s*c\.height = 0;/);
    assert.match(src, /onCleanup\(\(\) => \{\s*alive = false;[\s\S]*zeroCanvas\(c\);[\s\S]*client\?\.dispose\(\);/);
    assert.match(src, /role="alert"/);
    assert.match(src, /role="status" aria-label=\{PAGES_WORDS\.rendering\}/);
    assert.match(src, /rendering: "Rendering pages"/);
    assert.match(src, /new IntersectionObserver\(seen, \{ root: scroller, rootMargin: PAGES_AHEAD \}\)/);
    assert.match(src, /\(e: unknown\) => \{\s*loading = null;\s*throw e;/, "a failed import is not kept: Try again imports again");
    assert.match(src, /if \(opened && opened\.attempt === n && sameBytes\(opened\.bytes, bytes\)\) return;/, "the same bytes again open nothing");
    assert.match(src, /requestAnimationFrame\(\(\) => requestAnimationFrame\(\(\) => t === turn && alive && position\(\)\)\)/, "the chip follows the page in view after new pages");
    assert.match(src, /near\.set\(c, e\.isIntersecting\);/);
    assert.match(src, /if \(near\.get\(canvas\) === false\) return zeroCanvas\(canvas\);/, "a page scrolled away while painted keeps no pixels");
  });

  test("the worker frees as it goes: each page in a finally, the document before the next, all of it on dispose", () => {
    const src = code("foffice.worker.ts");
    assert.match(src, /const px = img\.pixels;[\s\S]*\} catch \(e\) \{\s*trapped = isWasmTrap\(e\);\s*throw e;\s*\} finally \{\s*if \(!trapped\) \{\s*try \{\s*img\.free\?\.\(\);\s*\} catch \{/, "freed in a finally, never after a trap, never over what was thrown");
    assert.match(src, /async open\(bytes: Uint8Array, mobile: boolean\): Promise<FofficeOpened> \{\s*freeDoc\(\);/);
    assert.match(src, /dispose\(\): void \{\s*freeDoc\(\);[\s\S]*r\?\.free\?\.\(\);\s*added\.clear\(\);\s*fonts\.clear\(\);/);
    assert.match(src, /forget\(\): void \{\s*doc = null;\s*renderer = null;/);
    assert.match(src, /officeFontPlan\(missed, added, d\.warnings\(\)\)/);
    // No font before a document opens, and none kept for the next one: each document's renderer is new and empty, the
    // one before freed first (never two at once), given fonts from the bytes the worker has fetched.
    assert.doesNotMatch(src, /OFFICE_BASE_FONTS|OFFICE_MARKS_FONTS|rendererNow|const keep/);
    assert.match(src, /async function freshRenderer\(\): Promise<Renderer> \{\s*await start\(\);\s*const old = renderer;\s*renderer = null;\s*added\.clear\(\);\s*old\?\.free\?\.\(\);\s*renderer = new Renderer\(\);\s*return renderer;\s*\}/, "the old renderer freed before the new, empty one is made");
    assert.match(src, /freeDoc\(\);\s*const r = await freshRenderer\(\);/, "the document before is freed before its renderer");
    assert.equal(src.match(/new Renderer\(/g)?.length, 1, "a renderer is made in one place");
    assert.equal(src.match(/\.addFont\(/g)?.length, 1, "fonts are added by a layout's rounds alone");
    assert.match(src, /const b = await fonts\.bytes\(file\);\s*if \(!b\) continue;\s*r\.addFont\(b\);\s*added\.add\(file\);/, "from the worker's bytes, fetched once each");
    assert.match(src, /openDocx\(bytes, options\)/);
    assert.match(src, /target: "word-win"/);
    assert.match(src, /serveFoffice\(scope, engine\);/);
    assert.match(src, /const origin = workerOrigin\(scope\.location\);/, "the worker's origin, even where WebKit says null (#31417)");
    assert.doesNotMatch(src, /scope\.location\.origin/);
    assert.match(code("fofficeProtocol.ts"), /scope\.postMessage\(\{ id, ok: true, result \}, transfer\)/, "pixels are transferred, not copied");
    assert.match(src, /if \(!sameOrigin\(url, origin\)\) return Promise\.reject[^\n]*\n\s*return ownFetch\(input, \{ \.\.\.initArg, redirect: "error" \}\);/, "this origin only, and no redirect");
    for (const f of ["ArimoCF-Regular.ttf", "Caladea-Bold.woff2", "Caladea-Regular.woff2", "Carlito-Regular.woff2", "CelebornCF-Bold.ttf", "CelebornCF-Regular.ttf", "IntosCF-Bold.ttf", "IntosCF-Regular.ttf", "IntosDisplayCF-Regular.ttf", "LiberationMono-Regular.woff2", "NotoSymbolsCF-Regular.ttf", "TinosCF-Regular.ttf"]) assert.ok(src.includes(`./fonts/${f}?url`) && src.includes(`"${f}": `), `${f}: a hashed file of the build`);
    assert.doesNotMatch(src, /OffscreenCanvas|ImageBitmap|SharedArrayBuffer/);
  });

  test("F-Office is reached from its worker alone, and no source names a font CDN", () => {
    const dir = resolve(APP, "src");
    const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    const files = walk(dir).filter((f) => /\.(ts|tsx)$/.test(f));
    const importers = files.filter((f) => /from "@f-office\/core/.test(asEnglish(readFileSync(f, "utf8"), { tr: "" }))).map((f) => f.slice(dir.length + 1));
    assert.deepEqual(importers, ["deliverables/office/foffice.worker.ts"]);
    for (const f of files) assert.doesNotMatch(asEnglish(readFileSync(f, "utf8"), { tr: "" }), /cdn\.compatifont|compatifont\.com|cdn\.jsdelivr|fonts\.googleapis/i, f);
    const pkg = JSON.parse(readFileSync(resolve(APP, "package.json"), "utf8"));
    assert.equal(pkg.dependencies["@f-office/core"], "0.14.0", "pinned exactly");
    const lock = JSON.parse(readFileSync(resolve(APP, "package-lock.json"), "utf8"));
    const entry = lock.packages["node_modules/@f-office/core"];
    assert.equal(entry.version, "0.14.0");
    assert.equal(entry.license, "MIT");
    assert.equal(entry.integrity, "sha512-6tz4nLf3ZlRCD+3Dy9kcBMgJIO++kXBy50/Cijc1cKgQdUmMPz9Xw5LmPzb/yiKXdfps1hs0qRLLwE4zHr3/+Q==");
    assert.equal(Object.keys(entry.dependencies ?? {}).length, 0, "no transitive dependencies");
  });

  const DIST = resolve(APP, "dist");
  test("built: F-Office, its WebAssembly and its worker are out of the app's first chunks", { skip: existsSync(join(DIST, "index.html")) ? false : "no dist/ (npm run build)" }, () => {
    const html = readFileSync(join(DIST, "index.html"), "utf8");
    const first = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]);
    assert.ok(first.length > 0, "the entry and its preloads");
    const assets = readdirSync(join(DIST, "assets"));
    const wasm = assets.filter((a) => /^f_office_wasm_bg-.*\.wasm$/.test(a));
    const worker = assets.filter((a) => /^foffice\.worker-.*\.js$/.test(a));
    assert.equal(wasm.length, 1, `F-Office's .wasm emitted once: ${wasm}`);
    assert.equal(worker.length, 1, `its worker a chunk of its own: ${worker}`);
    for (const f of first) {
      const text = readFileSync(join(DIST, f), "utf8");
      assert.doesNotMatch(text, /f_office_wasm_bg|wasmMemoryBytes|openDocx/, `${f} holds none of F-Office`);
    }
    const w = readFileSync(join(DIST, "assets", worker[0]), "utf8");
    assert.ok(w.includes(wasm[0]), "the worker names its .wasm");
    // The fonts are hashed files (served immutable), named by the worker alone.
    const fonts = assets.filter((a) => /^(Carlito-Regular|Caladea-Regular|Caladea-Bold|LiberationMono-Regular)-[\w-]+\.woff2$|^(ArimoCF-Regular|TinosCF-Regular|IntosCF-Regular|IntosCF-Bold|IntosDisplayCF-Regular|CelebornCF-Regular|CelebornCF-Bold|NotoSymbolsCF-Regular)-[\w-]+\.ttf$/.test(a));
    assert.equal(fonts.length, F.OFFICE_FONT_FILES.length, `the pack, hashed: ${fonts}`);
    for (const f of fonts) assert.ok(w.includes(f), `the worker names ${f}`);
    for (const f of first) for (const font of fonts) assert.ok(!readFileSync(join(DIST, f), "utf8").includes(font), `${f} names no font`);
    assert.equal(existsSync(join(DIST, "fonts/office")), false, "no unhashed copy");
    for (const lic of LICENSES) assert.ok(readFileSync(join(DIST, "licenses", lic)).equals(readFileSync(join(FONTS, lic))), `dist/licenses/${lic} shipped`);
    const size = (f) => statSync(join(DIST, "assets", f)).size;
    const brFile = join(DIST, "assets", `${wasm[0]}.br`);
    console.log(`F-Office chunks: worker ${worker[0]} ${size(worker[0])} B; wasm ${wasm[0]} raw ${size(wasm[0])} B, gzip ${gzipSync(readFileSync(join(DIST, "assets", wasm[0])), { level: 9 }).length} B, br ${existsSync(brFile) ? statSync(brFile).size : "-"} B`);
  });
});

/** What Arimo CF and Tinos CF up to v0.3.0 mapped to empty glyphs and real documents hold most: ٪ ۔ ؉ ؊ ؍ ؞ ﷺ ﷻ ₿. */
const ONCE_BLANK = [0x066a, 0x06d4, 0x0609, 0x060a, 0x060d, 0x061e, 0xfdfa, 0xfdfb, 0x20bf];

/**
 * The visible code points a font maps to a glyph with no outline and an advance, that no GSUB lookup takes as input (so
 * shaping never swaps them for a drawn glyph): what is drawn as an empty space. Never visible, and left out: controls,
 * format characters, white space, default-ignorables and private use.
 */
function blankDrawn(font) {
  const unseen = /^[\p{Cc}\p{Cf}\p{Co}\p{White_Space}\p{Default_Ignorable_Code_Point}]$/u;
  return [...font.cmap]
    .filter(([cp, gid]) => font.bytes(gid) === 0 && font.advance(gid) > 0 && !font.gsubInputs.has(gid) && !unseen.test(String.fromCodePoint(cp)))
    .map(([cp]) => cp)
    .sort((x, y) => x - y);
}

/**
 * A TrueType font, read with no library: its cmap (3/10 format 12, else 3/1 format 4) as code point to glyph, each
 * glyph's outline size in glyf (loca) and advance (hmtx), and every glyph a GSUB lookup (types 1-8, extensions followed)
 * takes as input: a single, multiple, alternate or reverse lookup's coverage, a ligature's every component, a context's
 * input sequence, classes or coverages (not its backtrack or lookahead).
 */
function fontOf(b) {
  const tables = new Map();
  for (let i = 0, n = b.readUInt16BE(4); i < n; i++) tables.set(b.toString("latin1", 12 + i * 16, 16 + i * 16), b.readUInt32BE(20 + i * 16));
  const u16 = (o) => b.readUInt16BE(o);
  const cmap = new Map();
  const c = tables.get("cmap");
  const subs = [];
  for (let i = 0, n = u16(c + 2); i < n; i++) subs.push([u16(c + 4 + i * 8), u16(c + 6 + i * 8), c + b.readUInt32BE(c + 8 + i * 8)]);
  const at = (subs.find(([p, e, o]) => p === 3 && e === 10 && u16(o) === 12) ?? subs.find(([p, e, o]) => p === 3 && e === 1 && u16(o) === 4))[2];
  if (u16(at) === 12) {
    for (let i = 0, n = b.readUInt32BE(at + 12); i < n; i++) {
      const g = at + 16 + i * 12;
      const start = b.readUInt32BE(g), end = b.readUInt32BE(g + 4), first = b.readUInt32BE(g + 8);
      for (let cp = start; cp <= end; cp++) if (first + cp - start) cmap.set(cp, first + cp - start);
    }
  } else {
    const segs = u16(at + 6) / 2;
    const ends = at + 14, starts = ends + segs * 2 + 2, deltas = starts + segs * 2, offs = deltas + segs * 2;
    for (let i = 0; i < segs; i++) {
      const start = u16(starts + i * 2), end = u16(ends + i * 2), ro = u16(offs + i * 2), delta = b.readInt16BE(deltas + i * 2);
      for (let cp = start; cp <= end && cp !== 0xffff; cp++) {
        const raw = ro === 0 ? cp : u16(offs + i * 2 + ro + (cp - start) * 2);
        const gid = ro !== 0 && raw === 0 ? 0 : (raw + delta) & 0xffff;
        if (gid) cmap.set(cp, gid);
      }
    }
  }
  const long = b.readInt16BE(tables.get("head") + 50) === 1;
  const loca = tables.get("loca");
  const off = (g) => (long ? b.readUInt32BE(loca + g * 4) : u16(loca + g * 2) * 2);
  const metrics = u16(tables.get("hhea") + 34);
  const hmtx = tables.get("hmtx");

  const gsubInputs = new Set();
  const add = (gs) => gs.forEach((g) => gsubInputs.add(g));
  const coverage = (o) => {
    const out = [];
    if (u16(o) === 1) for (let i = 0, n = u16(o + 2); i < n; i++) out.push(u16(o + 4 + i * 2));
    else for (let i = 0, n = u16(o + 2); i < n; i++) for (let g = u16(o + 4 + i * 6); g <= u16(o + 6 + i * 6); g++) out.push(g);
    return out;
  };
  const classed = (o) => {
    const out = [];
    if (u16(o) === 1) for (let i = 0, first = u16(o + 2), n = u16(o + 4); i < n; i++) u16(o + 6 + i * 2) && out.push(first + i);
    else for (let i = 0, n = u16(o + 2); i < n; i++) if (u16(o + 8 + i * 6)) for (let g = u16(o + 4 + i * 6); g <= u16(o + 6 + i * 6); g++) out.push(g);
    return out;
  };
  // A context rule's input sequence after its first glyph (that one is the subtable's coverage).
  const rest = (o, chained) => {
    const at = chained ? o + 2 + u16(o) * 2 : o;
    const n = u16(at);
    for (let k = 1; k < n; k++) gsubInputs.add(u16(at + (chained ? 2 : 4) + (k - 1) * 2));
  };
  const subtable = (type, o) => {
    const format = u16(o);
    if (type === 7) return subtable(u16(o + 2), o + b.readUInt32BE(o + 4));
    if (type <= 3 || type === 8) return add(coverage(o + u16(o + 2)));
    if (type === 4) {
      add(coverage(o + u16(o + 2)));
      for (let i = 0, n = u16(o + 4); i < n; i++) {
        const set = o + u16(o + 6 + i * 2);
        for (let j = 0, m = u16(set); j < m; j++) {
          const lig = set + u16(set + 2 + j * 2);
          for (let k = 1, count = u16(lig + 2); k < count; k++) gsubInputs.add(u16(lig + 4 + (k - 1) * 2));
        }
      }
      return;
    }
    const chained = type === 6;
    if (format === 3) {
      if (!chained) for (let i = 0, n = u16(o + 2); i < n; i++) add(coverage(o + u16(o + 6 + i * 2)));
      else {
        const inputs = o + 4 + u16(o + 2) * 2;
        for (let i = 0, n = u16(inputs); i < n; i++) add(coverage(o + u16(inputs + 2 + i * 2)));
      }
      return;
    }
    add(coverage(o + u16(o + 2)));
    if (format === 2) return add(classed(o + u16(o + (chained ? 6 : 4))));
    const sets = o + 4;
    for (let i = 0, n = u16(sets); i < n; i++) {
      const set = u16(sets + 2 + i * 2);
      if (set) for (let j = 0, m = u16(o + set); j < m; j++) rest(o + set + u16(o + set + 2 + j * 2), chained);
    }
  };
  const gsub = tables.get("GSUB");
  if (gsub) {
    const lookups = gsub + u16(gsub + 8);
    for (let i = 0, n = u16(lookups); i < n; i++) {
      const l = lookups + u16(lookups + 2 + i * 2);
      for (let j = 0, m = u16(l + 4); j < m; j++) subtable(u16(l), l + u16(l + 6 + j * 2));
    }
  }
  return {
    cmap,
    bytes: (g) => off(g + 1) - off(g),
    advance: (g) => u16(hmtx + Math.min(g, metrics - 1) * 4),
    gsubInputs,
  };
}

// ------------------------------------------------------------------------------------------------- in F-Office itself

const FOFFICE_NODE = resolve(APP, "node_modules/@f-office/core/dist/node.js");

/**
 * A one-page .docx of paragraphs, each one run in `font` (bold, or right to left, when asked; no run with no `font`), and
 * a bold paragraph mark with `boldMark`. `defaults`: the document's default font (styles.xml), behind its paragraph
 * marks; with none, F-Office takes Calibri, as Word does.
 */
function docxOf(paragraphs, defaults) {
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const body = paragraphs
    .map(({ font, text, bold, rtl, boldMark }) => {
      const pPr = rtl || boldMark ? `<w:pPr>${rtl ? "<w:bidi/>" : ""}${boldMark ? "<w:rPr><w:b/></w:rPr>" : ""}</w:pPr>` : "";
      const run = font ? `<w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>${bold ? "<w:b/>" : ""}${rtl ? "<w:rtl/>" : ""}</w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r>` : "";
      return `<w:p>${pPr}${run}</w:p>`;
    })
    .join("");
  const part = (name, xml) => ({ name, data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${xml}`, "utf8") });
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const styles = defaults
    ? [
        part("word/_rels/document.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
        part("word/styles.xml", `<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${defaults}" w:hAnsi="${defaults}" w:eastAsia="${defaults}" w:cs="${defaults}"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`),
      ]
    : [];
  return zipOf([
    part("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${defaults ? '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' : ""}</Types>`),
    part("_rels/.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
    part("word/document.xml", `<w:document ${W}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`),
    ...styles,
  ]);
}

/**
 * How a document's first page draws a character: the dark pixels inside its glyph's own box, for each time it stands
 * there, painted at 288 dpi (4 pixels a point). An empty glyph keeps its box and has none.
 */
function glyphInk(d) {
  const DPI = 288;
  const img = d.renderPage(0, DPI);
  const { width, height } = img;
  const px = Uint8Array.from(img.pixels);
  img.free?.();
  const runs = d.textRuns(0);
  const at = (pt) => (pt * DPI) / 72;
  return (char) => {
    const out = [];
    for (const run of runs) {
      for (let i = run.text.indexOf(char); i >= 0; i = run.text.indexOf(char, i + char.length)) {
        const left = run.glyphLefts[i];
        let ink = 0;
        for (let y = Math.max(0, Math.floor(at(run.top))); y < Math.min(height, Math.ceil(at(run.top + run.height))); y++)
          for (let x = Math.max(0, Math.round(at(left))); x < Math.min(width, Math.round(at(left + run.glyphWidths[i]))); x++) {
            const o = (y * width + x) * 4;
            if (px[o + 3] > 127 && px[o] + px[o + 1] + px[o + 2] < 384) ink += 1;
          }
        out.push(ink);
      }
    }
    return out;
  };
}

describe("the pack in F-Office 0.14.0 itself", { skip: existsSync(FOFFICE_NODE) ? false : "no node_modules/@f-office/core (npm ci)" }, () => {
  let core;
  /**
   * A worker, as foffice.worker.ts is one: the pack's files fetched once each and kept as bytes (`createOfficeFontSource`,
   * here from the files on disk), and each document laid out by a new, empty renderer (the one before freed first), given
   * from those bytes what its rounds of layout miss. `fetched`: the files a document fetched (not those the worker had);
   * `added`: all its renderer was given; `inkOf` (asked with `ink`): `glyphInk` of its first page.
   */
  function renderer() {
    const ORIGIN = "https://hub.example";
    const URLS = Object.fromEntries(F.OFFICE_FONT_FILES.map((f) => [f, `/assets/${f}`]));
    const fonts = F.createOfficeFontSource(ORIGIN, URLS, async (url) => {
      const b = readFileSync(join(FONTS, new URL(url).pathname.slice("/assets/".length)));
      return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) };
    });
    let r = null;
    const added = new Set();
    return {
      async open(bytes, { ink = false } = {}) {
        r?.free?.();
        added.clear();
        r = new core.Renderer();
        const from = fonts.fetched.length;
        let d = r.openDocx(new Uint8Array(bytes), { target: "word-win" });
        for (let round = 1; round < 4; round++) {
          let gained = 0;
          for (const f of F.officeFontPlan(d.fontNeeds(), added, d.warnings())) {
            const b = await fonts.bytes(f);
            if (!b) continue;
            r.addFont(b);
            added.add(f);
            gained += 1;
          }
          if (gained === 0) break;
          d.free?.();
          d = r.openDocx(new Uint8Array(bytes), { target: "word-win" });
        }
        const fetched = fonts.fetched.slice(from);
        const warnings = d.warnings();
        const needs = d.fontNeeds();
        const runs = Array.from({ length: d.pageCount() }, (_, p) => d.textRuns(p)).flat();
        const inkOf = ink ? glyphInk(d) : null;
        d.free?.();
        return { fetched, warnings, needs, runs, inkOf, added: [...added].sort() };
      },
      free: () => r?.free?.(),
    };
  }
  const TEXT = "Revenue grew on the quarter, led by the Gulf region, while spend stayed inside the plan everywhere.";
  const CELEBORN = "font Calibri is drawn with Celeborn CF 6.27.1, which matches its metrics";

  test("text in Calibri fetches Celeborn CF, its bold for a bold run, and is drawn with Calibri's own advances", async () => {
    core ??= await import(FOFFICE_NODE);
    await core.init();
    const r = renderer();
    const got = await r.open(docxOf([{ font: "Calibri", text: TEXT }, { font: "Calibri", text: TEXT, bold: true }], "Calibri"));
    r.free();
    assert.deepEqual(got.fetched, ["CelebornCF-Regular.ttf", "CelebornCF-Bold.ttf"], J(got.fetched));
    assert.deepEqual(got.warnings, [CELEBORN], "bold in its own Bold face, not synthetic");
    assert.deepEqual(got.needs, []);
    assert.equal(P.fontGaps(got.warnings).length, 0);
    // Carlito, the plain face Calibri was drawn with before, sets the same text at other advances.
    const plain = new core.Renderer();
    plain.addFont(new Uint8Array(readFileSync(join(FONTS, "Carlito-Regular.woff2"))));
    const d = plain.openDocx(new Uint8Array(docxOf([{ font: "Calibri", text: TEXT }, { font: "Calibri", text: TEXT, bold: true }], "Calibri")), { target: "word-win" });
    assert.ok(d.warnings().includes("font Calibri is drawn with Carlito"), J(d.warnings()));
    const carlito = Array.from({ length: d.pageCount() }, (_, p) => d.textRuns(p)).flat();
    d.free();
    plain.free();
    const widths = (runs) => runs.map((t) => t.width.toFixed(3)).join(" ");
    assert.notEqual(widths(got.runs), widths(carlito), "Celeborn CF's advances are not Carlito's");
  });

  test("a document that names Calibri and sets no text in it fetches Carlito alone; the next one in Calibri still gets Celeborn CF", async () => {
    core ??= await import(FOFFICE_NODE);
    await core.init();
    const r = renderer();
    // No styles.xml: Calibri is the default font, behind the paragraph marks; the text is all Aptos.
    const named = await r.open(docxOf([{ font: "Aptos", text: TEXT }]));
    const calibri = await r.open(docxOf([{ font: "Calibri", text: TEXT }], "Calibri"));
    const again = await r.open(docxOf([{ font: "Aptos", text: TEXT }]));
    r.free();
    assert.deepEqual(named.fetched.sort(), ["Carlito-Regular.woff2", "IntosCF-Regular.ttf"], J(named));
    assert.ok(named.warnings.includes("font Calibri is drawn with Carlito"), J(named.warnings));
    assert.deepEqual(calibri.fetched, ["CelebornCF-Regular.ttf"], "a new, empty renderer: the text asks for its twin");
    assert.deepEqual(calibri.added, ["CelebornCF-Regular.ttf"], "Carlito and Intos CF not kept from the document before");
    assert.ok(calibri.warnings.includes(CELEBORN), J(calibri.warnings));
    assert.deepEqual(again.fetched, [], "each file fetched once per worker");
    assert.deepEqual(again.added, ["Carlito-Regular.woff2", "IntosCF-Regular.ttf"], "given again from the bytes fetched: the marks' face, not Celeborn CF");
    assert.ok(again.warnings.includes("font Calibri is drawn with Carlito"), J(again.warnings));
  });

  test("a document in today's Word defaults never fetches a Calibri face", async () => {
    core ??= await import(FOFFICE_NODE);
    await core.init();
    const r = renderer();
    const got = await r.open(docxOf([{ font: "Aptos", text: TEXT }, { font: "Arial", text: TEXT }], "Aptos"));
    r.free();
    assert.deepEqual(got.fetched.sort(), ["ArimoCF-Regular.ttf", "IntosCF-Regular.ttf"], J(got));
    assert.ok(!got.warnings.some((w) => /Calibri/.test(w)), J(got.warnings));
  });

  test("Aptos and Aptos Display are drawn with the twins that match their metrics; Calibri Light and Consolas walk to Caladea", async () => {
    core ??= await import(FOFFICE_NODE);
    await core.init();
    const r = renderer();
    const got = await r.open(
      docxOf([
        { font: "Aptos Display", text: "Quarterly report to the board" },
        { font: "Aptos", text: TEXT },
        { font: "Aptos", text: TEXT, bold: true },
        { font: "Calibri Light", text: "A heading in Calibri Light" },
        { font: "Consolas", text: "const pages = await client.open(bytes);" },
      ], "Aptos"),
    );
    r.free();
    assert.deepEqual([...got.fetched].sort(), ["Caladea-Regular.woff2", "IntosCF-Bold.ttf", "IntosCF-Regular.ttf", "IntosDisplayCF-Regular.ttf"], J(got));
    for (const line of [
      "font Aptos is drawn with Intos CF 2.01.1, which matches its metrics",
      "font Aptos Display is drawn with Intos Display CF 2.01.1, which matches its metrics",
      "font Calibri Light is drawn with Caladea 1.001 as a fallback",
      "font Consolas is drawn with Caladea 1.001 as a fallback",
    ])
      assert.ok(got.warnings.includes(line), `${line}: ${J(got.warnings)}`);
    assert.ok(!got.warnings.some((w) => /^font Aptos has no face of the style bold/.test(w)), "bold Aptos in its own Bold face, not synthetic");
    assert.ok(!got.warnings.some((w) => /is not drawn/.test(w)), J(got.warnings));
    assert.equal(P.fontGaps(got.warnings).length, 0);
    assert.deepEqual(got.needs, []);
  });

  test("a worker that has Intos CF Regular fetches its Bold for a later document's bold Aptos, and nothing again after", async () => {
    core ??= await import(FOFFICE_NODE);
    await core.init();
    const r = renderer();
    const first = await r.open(docxOf([{ font: "Aptos", text: TEXT }], "Aptos"));
    const second = await r.open(docxOf([{ font: "Aptos", text: TEXT, bold: true }], "Aptos"));
    const third = await r.open(docxOf([{ font: "Aptos", text: TEXT }, { font: "Aptos", text: TEXT, bold: true }], "Aptos"));
    r.free();
    assert.deepEqual(first.fetched, ["IntosCF-Regular.ttf"], J(first));
    assert.deepEqual(second.fetched, ["IntosCF-Bold.ttf"], J(second));
    assert.ok(!second.warnings.some((w) => /no face of the style bold/.test(w)), J(second.warnings));
    assert.deepEqual(third.fetched, [], "each file once per worker");
  });

  test("Arabic and Urdu in Arial and Times New Roman: ٪, ۔ and ₿ are drawn, by the twins F-Office knows, with no font gap", async () => {
    core ??= await import(FOFFICE_NODE);
    await core.init();
    const r = renderer();
    const ARIMO = "font Arial is drawn with Arimo CF 7.06.1, which has its layout";
    const TINOS = "font Times New Roman is drawn with Tinos CF 7.12.1, which has its layout";
    const both = await r.open(docxOf([
      { font: "Arial", text: "نمت الإيرادات ١٨٪ هذا العام", rtl: true },
      { font: "Times New Roman", text: "نسبة ٢٥٪ فقط", rtl: true },
    ], "Arial"));
    assert.deepEqual(both.fetched.sort(), ["ArimoCF-Regular.ttf", "TinosCF-Regular.ttf"], J(both));
    assert.deepEqual([...both.warnings].sort(), [ARIMO, TINOS], "each the exact file F-Office knows, nothing missing");
    for (const [font, line, file] of [["Arial", ARIMO, "ArimoCF-Regular.ttf"], ["Times New Roman", TINOS, "TinosCF-Regular.ttf"]]) {
      const urdu = await r.open(docxOf([{ font, text: "قیمت ١٨٪ بڑھی، ₿ بھی۔ یہ کتاب ہے۔", rtl: true }], font));
      assert.deepEqual(urdu.added, [file]);
      assert.deepEqual(urdu.warnings, [line], `${font}: its twin, nothing missing`);
      assert.equal(P.fontGaps(urdu.warnings).length, 0);
      // Each alone in its paragraph, so the ink in its box is its own (in a sentence a neighbour may reach into it).
      const alone = await r.open(docxOf(["٪", "۔", "₿", "\u00A0"].map((text) => ({ font, text, rtl: true })), font), { ink: true });
      assert.deepEqual(alone.warnings, [line]);
      for (const char of ["٪", "۔", "₿"]) {
        const ink = alone.inkOf(char);
        assert.ok(ink.length === 1 && ink[0] > 0, `${font}: ${char} has ink, not an empty space (${ink} px)`);
      }
      assert.deepEqual(alone.inkOf("\u00A0"), [0], `${font}: a space has none, so the count tells them apart`);
      // What the twin has no drawing for it does not map: F-Office says so, and Pages keeps it as a font gap.
      const bismillah = await r.open(docxOf([{ font, text: "\uFDFD", rtl: true }], font));
      assert.equal(P.fontGaps(bismillah.warnings).length, 1, `${font}: U+FDFD is said, never silently blank: ${J(bismillah.warnings)}`);
    }
    // After Arimo CF and Tinos CF, Calibri text still asks for its twin: no serif stand-in kept from the documents before.
    const latin = await r.open(docxOf([{ font: "Calibri", text: "A 50% rise" }], "Calibri"));
    r.free();
    assert.deepEqual(latin.fetched, ["CelebornCF-Regular.ttf"], J(latin));
    assert.deepEqual(latin.warnings, [CELEBORN], J(latin));
  });

  // From a worker's second document on, a face added for an earlier one (Tinos CF, Caladea, Carlito) is not in its
  // renderer: F-Office would draw the document's own family with it as a fallback and ask for nothing (Review 1, S2-S11).
  const standIn = /^font (Calibri|Aptos) is drawn with (Tinos CF|Caladea|Carlito|Arimo CF)\b|as a fallback/;

  test("Times New Roman, then Calibri with bold: Celeborn CF Regular and Bold, never Tinos CF as a fallback (S2)", async () => {
    core ??= await import(FOFFICE_NODE);
    await core.init();
    const r = renderer();
    const tnr = await r.open(docxOf([{ font: "Times New Roman", text: TEXT }], "Times New Roman"));
    const calibri = await r.open(docxOf([{ font: "Calibri", text: TEXT }, { font: "Calibri", text: TEXT, bold: true }], "Calibri"));
    r.free();
    assert.deepEqual(tnr.fetched, ["TinosCF-Regular.ttf"], J(tnr));
    assert.deepEqual(calibri.fetched, ["CelebornCF-Regular.ttf", "CelebornCF-Bold.ttf"], J(calibri));
    assert.deepEqual(calibri.added, ["CelebornCF-Bold.ttf", "CelebornCF-Regular.ttf"], J(calibri));
    assert.deepEqual(calibri.warnings, [CELEBORN], "its own faces, bold not synthetic");
  });

  test("Word's symbols (Insert Symbol) and a symbol font's bullets are drawn by their own twin, none as an empty box", async () => {
    core ??= await import(FOFFICE_NODE);
    await core.init();
    const X = await import("./docx-fixture.mjs");
    const doc = (body) => X.docxOf(`${body}${X.section(11906, 16838)}`, Buffer.alloc(0));
    const r = renderer();
    const tick = await r.open(doc(X.para(X.words("Shipped ") + X.symbol("Wingdings", "F0FC") + X.words(" on Friday")) + X.para(X.symbol("Wingdings", "F04A")) + X.para(X.symbol("Symbol", "F0B7"))), { ink: true });
    assert.deepEqual(tick.added, ["CelebornCF-Regular.ttf", "NotoSymbolsCF-Regular.ttf"], "the words' twin and the symbols', no other");
    assert.deepEqual(tick.needs, []);
    for (const font of ["Symbol", "Wingdings"]) assert.ok(tick.warnings.includes(`font ${font} is drawn with Noto Symbols CF 1.00.1, which has its layout`), J(tick.warnings));
    assert.equal(P.fontGaps(tick.warnings).length, 0, J(tick.warnings));
    for (const char of ["\u2713", "\u263A", "\u2022"]) assert.ok(tick.inkOf(char).every((ink) => ink > 0) && tick.inkOf(char).length === 1, `${char} has ink`);
    // Every code Edit knows a character for is drawn in Pages too, but the two F-Office 0.14.0 does not map (SOURCES.txt).
    const unmapped = { Symbol: "F0A0", Wingdings: "F07F" };
    for (const [font, code] of Object.entries(unmapped)) {
      const one = await r.open(doc(X.para(X.symbol(font, code))));
      assert.ok(one.warnings.some((w) => /^font Noto Symbols CF is missing 1 glyph/.test(w)), `${font} ${code}: once F-Office draws it, take it out of here: ${J(one.warnings)}`);
    }
    for (const font of ["Symbol", "Webdings", "Wingdings", "Wingdings 2", "Wingdings 3"]) {
      const codes = Array.from({ length: 0xdf }, (_, i) => (0xf021 + i).toString(16).toUpperCase()).filter((c) => S.symbolChar(font, c) !== null && c !== unmapped[font]);
      const all = await r.open(doc(codes.map((c) => X.para(X.words("A") + X.symbol(font, c))).join("")));
      assert.ok(codes.length > 180, `${font}: ${codes.length}`);
      assert.deepEqual(all.warnings.filter((w) => /missing|not drawn|fallback/.test(w)), [], font);
    }
    r.free();
  });

  test("Cambria, then Aptos: Intos CF, never Caladea as a fallback (S3)", async () => {
    core ??= await import(FOFFICE_NODE);
    await core.init();
    const r = renderer();
    const cambria = await r.open(docxOf([{ font: "Cambria", text: TEXT }], "Cambria"));
    const aptos = await r.open(docxOf([{ font: "Aptos", text: TEXT }], "Aptos"));
    r.free();
    assert.deepEqual(cambria.fetched, ["Caladea-Regular.woff2"], J(cambria));
    assert.deepEqual(aptos.fetched, ["IntosCF-Regular.ttf"], J(aptos));
    assert.deepEqual(aptos.added, ["IntosCF-Regular.ttf"], J(aptos));
    assert.ok(aptos.warnings.includes("font Aptos is drawn with Intos CF 2.01.1, which matches its metrics"), J(aptos.warnings));
    assert.ok(!aptos.warnings.some((w) => standIn.test(w)), J(aptos.warnings));
  });

  test("Consolas behind Calibri marks, then Calibri: Celeborn CF, never Caladea as a fallback (S4)", async () => {
    core ??= await import(FOFFICE_NODE);
    await core.init();
    const r = renderer();
    const consolas = await r.open(docxOf([{ font: "Consolas", text: "const pages = await client.open(bytes);" }]));
    const calibri = await r.open(docxOf([{ font: "Calibri", text: TEXT }], "Calibri"));
    r.free();
    assert.ok(consolas.fetched.includes("Carlito-Regular.woff2") && !consolas.fetched.some((f) => f.startsWith("CelebornCF")), J(consolas));
    assert.deepEqual(calibri.fetched, ["CelebornCF-Regular.ttf"], J(calibri));
    assert.deepEqual(calibri.added, ["CelebornCF-Regular.ttf"], J(calibri));
    assert.ok(calibri.warnings.includes(CELEBORN), J(calibri.warnings));
    assert.ok(!calibri.warnings.some((w) => standIn.test(w)), J(calibri.warnings));
  });

  test("Calibri, then a document whose only Calibri is a bold paragraph mark: Carlito alone, never Celeborn CF Bold (S7)", async () => {
    core ??= await import(FOFFICE_NODE);
    await core.init();
    const r = renderer();
    const calibri = await r.open(docxOf([{ font: "Calibri", text: TEXT }], "Calibri"));
    // No styles.xml: Calibri is the default font, behind the paragraph marks, here bold; the text is all Aptos.
    const marks = await r.open(docxOf([{ font: "Aptos", text: TEXT, boldMark: true }, { boldMark: true }]));
    r.free();
    assert.deepEqual(calibri.fetched, ["CelebornCF-Regular.ttf"], J(calibri));
    assert.deepEqual([...marks.fetched].sort(), ["Carlito-Regular.woff2", "IntosCF-Regular.ttf"], `no 2.9 MB Celeborn CF Bold for a mark: ${J(marks)}`);
    assert.deepEqual(marks.added, ["Carlito-Regular.woff2", "IntosCF-Regular.ttf"], "nor Celeborn CF Regular kept from the document before");
    assert.ok(marks.warnings.includes("font Calibri is drawn with Carlito"), J(marks.warnings));
  });

  test("an edit adds Calibri to a Times New Roman document: Celeborn CF fetched, Tinos CF not again, no fallback (S11)", async () => {
    core ??= await import(FOFFICE_NODE);
    await core.init();
    const r = renderer();
    // Calibri behind the paragraph marks (no styles.xml), the text in Times New Roman; then the same with a Calibri paragraph.
    const before = await r.open(docxOf([{ font: "Times New Roman", text: TEXT }]));
    const edited = await r.open(docxOf([{ font: "Times New Roman", text: TEXT }, { font: "Calibri", text: TEXT }]));
    r.free();
    assert.deepEqual([...before.fetched].sort(), ["Carlito-Regular.woff2", "TinosCF-Regular.ttf"], J(before));
    assert.deepEqual(edited.fetched, ["CelebornCF-Regular.ttf"], `Tinos CF given again from its bytes, not fetched: ${J(edited)}`);
    assert.deepEqual(edited.added, ["CelebornCF-Regular.ttf", "TinosCF-Regular.ttf"], J(edited));
    assert.ok(edited.warnings.includes(CELEBORN), J(edited.warnings));
    assert.ok(!edited.warnings.some((w) => standIn.test(w)), J(edited.warnings));
  });
});
