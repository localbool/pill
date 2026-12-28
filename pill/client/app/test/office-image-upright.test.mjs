// Wave 5B Review 1 M1–M2 and Track 5A Review 2 M1 (Docs and Slides share them): a photo turned upright where the
// canvas is capped as on iPhone and iPad (about 16.7 MP), drawn smaller to fit instead of given up on; a quarter-turned
// photo the browser handed back at its stored size turned here; an encode past the byte bound tried once more lower; and
// what Insert › Image says when it cannot do what was asked. No page: `createImageBitmap` and `OffscreenCanvas` stood in
// for, recording what was drawn and on what.

import { describe, test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadMany } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";
import { saidAtOnce } from "./said-late.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const OFFICE = resolve(here, "../src/deliverables/office");
const SRC = (f) => saidAtOnce(asEnglish(readFileSync(resolve(OFFICE, f), "utf8"), { tr: "" }));
const [D] = await loadMany(["deliverables/office/docModel"]);

const MOST = 16_777_216;
const saved = { createImageBitmap: globalThis.createImageBitmap, OffscreenCanvas: globalThis.OffscreenCanvas };
afterEach(() => {
  globalThis.createImageBitmap = saved.createImageBitmap;
  globalThis.OffscreenCanvas = saved.OffscreenCanvas;
});

/**
 * A browser stood in for: `createImageBitmap` gives a bitmap `w` × `h` (as it would after applying, or not, the tag);
 * every canvas made is kept with what was done on it. `capped`: a canvas past WebKit's area gives no context. `sizes`:
 * the bytes each encode gives, in turn.
 */
function fakeBrowser({ w, h, capped = true, sizes = [1_000], failDecode = false }) {
  const log = { canvases: [], closed: 0, options: null, encodes: [] };
  globalThis.createImageBitmap = async (_blob, options) => {
    log.options = options;
    if (failDecode) throw new Error("decode");
    return { width: w, height: h, close: () => log.closed++ };
  };
  globalThis.OffscreenCanvas = class {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.made = [width, height];
      this.calls = [];
      log.canvases.push(this);
    }
    getContext() {
      if (capped && this.width * this.height > MOST) return null;
      const calls = this.calls;
      return {
        set imageSmoothingEnabled(v) {
          calls.push(["smooth", v]);
        },
        set imageSmoothingQuality(v) {
          calls.push(["quality", v]);
        },
        setTransform: (...a) => calls.push(["setTransform", ...a]),
        drawImage: (_b, ...a) => calls.push(["drawImage", ...a]),
      };
    }
    async convertToBlob(o) {
      log.encodes.push(o.quality);
      const n = sizes[Math.min(log.encodes.length - 1, sizes.length - 1)];
      return new Blob([new Uint8Array(n)], { type: o.type });
    }
  };
  return log;
}

describe("the canvas's own size: fit within iOS's area, proportions kept, never grown", () => {
  test("canvasFit", () => {
    assert.equal(D.CANVAS_AREA_MOST, MOST);
    assert.deepEqual(D.canvasFit(600, 300), { width: 600, height: 300 }, "small: as it is");
    assert.deepEqual(D.canvasFit(4096, 4096), { width: 4096, height: 4096 }, "exactly the cap: as it is");
    // A 24 MP iPhone portrait (4284 × 5712 upright) and a 48 MP one.
    for (const [w, h] of [[4284, 5712], [5712, 4284], [8064, 6048], [16_384, 16_384], [16_384, 1]]) {
      const f = D.canvasFit(w, h);
      assert.ok(f.width * f.height <= MOST, `${w}×${h} → ${f.width}×${f.height} within the cap`);
      assert.ok(f.width * f.height > MOST * 0.995 || f.height === 1 || f.width === 1, `${w}×${h}: not shrunk past need`);
      assert.ok(Math.abs(f.width / f.height - w / h) / (w / h) < 0.002 || f.height === 1, `${w}×${h}: proportions kept`);
      assert.ok(f.width >= 1 && f.height >= 1 && Number.isInteger(f.width) && Number.isInteger(f.height));
    }
    assert.deepEqual(D.canvasFit(4284, 5712), { width: 3547, height: 4729 });
  });

  test("orientationTransform: each EXIF tag sends the stored top-left corner where it belongs", () => {
    const at = (o, x, y, w, h) => {
      const [a, b, c, d, e, f] = D.orientationTransform(o, w, h);
      return [a * x + c * y + e, b * x + d * y + f];
    };
    const w = 6, h = 4;
    // Where the stored corners (0,0) and (w,0) land on the upright canvas.
    const want = {
      1: [[0, 0], [w, 0]],
      2: [[w, 0], [0, 0]],
      3: [[w, h], [0, h]],
      4: [[0, h], [w, h]],
      5: [[0, 0], [0, w]],
      6: [[h, 0], [h, w]],
      7: [[h, w], [h, 0]],
      8: [[0, w], [0, 0]],
    };
    for (const [o, [tl, tr]] of Object.entries(want)) {
      assert.deepEqual(at(+o, 0, 0, w, h), tl, `orientation ${o}: top-left`);
      assert.deepEqual(at(+o, w, 0, w, h), tr, `orientation ${o}: top-right`);
    }
    assert.deepEqual(D.orientationTransform(0, w, h), [1, 0, 0, 1, 0, 0], "anything else: as stored");
    assert.deepEqual(D.orientationTransform(9, w, h), [1, 0, 0, 1, 0, 0]);
  });
});

describe("uprightJpeg where the canvas is capped (iPhone, iPad)", () => {
  const photo = new Blob([new Uint8Array(8)], { type: "image/jpeg" });

  test("a 24 MP portrait the browser turned: drawn smaller to fit the cap, upright, never given up on", async () => {
    const log = fakeBrowser({ w: 4284, h: 5712 });
    const out = await D.uprightJpeg(photo, 10 << 20, { width: 5712, height: 4284, orientation: 6 });
    assert.ok(out instanceof Uint8Array && out.byteLength === 1_000);
    assert.deepEqual(log.options, { imageOrientation: "from-image" });
    assert.equal(log.canvases.length, 1);
    const [c] = log.canvases;
    assert.deepEqual(c.made, [3547, 4729], "upright, within 16.7 MP");
    assert.deepEqual([c.width, c.height], [0, 0], "the canvas emptied once encoded: its pixels given back at once");
    assert.deepEqual(c.calls.find((x) => x[0] === "setTransform"), ["setTransform", 1, 0, 0, 1, 0, 0], "the browser turned it: drawn as given");
    assert.deepEqual(c.calls.find((x) => x[0] === "drawImage"), ["drawImage", 0, 0, 3547, 4729]);
    assert.deepEqual(c.calls.slice(0, 2), [["smooth", true], ["quality", "high"]]);
    assert.equal(log.closed, 1, "the bitmap let go");
  });

  test("the browser handed it back as stored (it ignored the tag): turned here, the canvas a quarter-turn of the drawing", async () => {
    for (const orientation of [5, 6, 7, 8]) {
      const log = fakeBrowser({ w: 5712, h: 4284 });
      const out = await D.uprightJpeg(photo, 10 << 20, { width: 5712, height: 4284, orientation });
      assert.ok(out, `orientation ${orientation}`);
      const [c] = log.canvases;
      const draw = D.canvasFit(5712, 4284);
      assert.deepEqual(c.made, [draw.height, draw.width], `orientation ${orientation}: the canvas upright`);
      assert.ok(c.made[0] < c.made[1] && c.made[0] * c.made[1] <= MOST);
      const want = D.orientationTransform(orientation, draw.width, draw.height);
      assert.deepEqual(c.calls.find((x) => x[0] === "setTransform").slice(1), want);
      if (orientation === 6) assert.deepEqual(want, [0, 1, -1, 0, draw.height, 0]);
      assert.deepEqual(c.calls.find((x) => x[0] === "drawImage"), ["drawImage", 0, 0, draw.width, draw.height]);
    }
  });

  test("never turned twice, nor by a guess: a square photo, a half-turn tag, or no stored facts keep the browser's own drawing", async () => {
    for (const stored of [{ width: 3000, height: 3000, orientation: 6 }, { width: 5712, height: 4284, orientation: 3 }, undefined]) {
      const log = fakeBrowser({ w: stored?.width ?? 600, h: stored?.height ?? 300 });
      assert.ok(await D.uprightJpeg(photo, 10 << 20, stored));
      assert.deepEqual(log.canvases[0].calls.find((x) => x[0] === "setTransform").slice(1), [1, 0, 0, 1, 0, 0], JSON.stringify(stored));
    }
  });

  test("past the byte bound: encoded once more at 0.8; still past it, null (the photo goes in as it came)", async () => {
    let log = fakeBrowser({ w: 600, h: 300, sizes: [11 << 20, 4 << 20] });
    let out = await D.uprightJpeg(photo, 10 << 20, { width: 300, height: 600, orientation: 6 });
    assert.equal(out?.byteLength, 4 << 20);
    assert.deepEqual(log.encodes, [0.92, 0.8]);
    log = fakeBrowser({ w: 600, h: 300, sizes: [11 << 20, 11 << 20] });
    out = await D.uprightJpeg(photo, 10 << 20, { width: 300, height: 600, orientation: 6 });
    assert.equal(out, null);
    assert.deepEqual(log.encodes, [0.92, 0.8]);
    log = fakeBrowser({ w: 600, h: 300, sizes: [0] });
    assert.equal(await D.uprightJpeg(photo, 10 << 20), null, "an empty encode is no photo");
  });

  test("null, never a throw, where the browser cannot: no createImageBitmap, a picture that will not decode, no context", async () => {
    globalThis.createImageBitmap = undefined;
    assert.equal(await D.uprightJpeg(photo, 10 << 20), null);
    let log = fakeBrowser({ w: 600, h: 300, failDecode: true });
    assert.equal(await D.uprightJpeg(photo, 10 << 20), null);
    log = fakeBrowser({ w: 0, h: 300 });
    assert.equal(await D.uprightJpeg(photo, 10 << 20), null);
    assert.equal(log.closed, 1);
    // Every canvas refused (a stand-in for a device's tighter limit): null, the bitmap still let go.
    log = fakeBrowser({ w: 600, h: 300 });
    const Real = globalThis.OffscreenCanvas;
    globalThis.OffscreenCanvas = class extends Real {
      getContext() {
        return null;
      }
    };
    assert.equal(await D.uprightJpeg(photo, 10 << 20), null);
    assert.equal(log.closed, 1);
    assert.deepEqual([log.canvases[0].width, log.canvases[0].height], [0, 0], "a refused canvas emptied too");
  });

  test("every canvas made is emptied on every way out: encoded, past the bound, an empty encode, a throwing encode", async () => {
    for (const sizes of [[1_000], [11 << 20, 11 << 20], [0]]) {
      const log = fakeBrowser({ w: 600, h: 300, sizes });
      await D.uprightJpeg(photo, 10 << 20);
      assert.equal(log.canvases.length, 1);
      assert.deepEqual([log.canvases[0].width, log.canvases[0].height], [0, 0], JSON.stringify(sizes));
    }
    const log = fakeBrowser({ w: 600, h: 300 });
    globalThis.OffscreenCanvas.prototype.convertToBlob = async () => {
      throw new Error("encode");
    };
    assert.equal(await D.uprightJpeg(photo, 10 << 20), null);
    assert.deepEqual([log.canvases[0].width, log.canvases[0].height], [0, 0], "a throwing encode");
    assert.equal(log.closed, 1);
  });

  test("a page's canvas (no OffscreenCanvas) is encoded at full size, then emptied", async () => {
    const log = fakeBrowser({ w: 600, h: 300 });
    globalThis.OffscreenCanvas = undefined;
    const made = [];
    const savedDocument = globalThis.document;
    globalThis.document = {
      createElement: () => {
        // Starts at 0 × 0, so only sizing it before the draw gives the encode its full size; `encoded` is its size at
        // each `toBlob`, as `made` is for an OffscreenCanvas, so "emptied after" cannot pass on a canvas never sized.
        const c = {
          width: 0,
          height: 0,
          encoded: [],
          getContext: () => ({ setTransform() {}, drawImage() {} }),
          toBlob(res, type, q) {
            this.encoded.push([this.width, this.height, type, q]);
            res(new Blob([new Uint8Array(500)], { type: "image/jpeg" }));
          },
        };
        made.push(c);
        return c;
      },
    };
    try {
      const out = await D.uprightJpeg(photo, 10 << 20);
      assert.equal(out?.byteLength, 500);
      assert.equal(made.length, 1);
      assert.deepEqual(made[0].encoded, [[600, 300, "image/jpeg", 0.92]], "encoded once, at the bitmap's full size");
      assert.deepEqual([made[0].width, made[0].height], [0, 0], "emptied after");
      assert.equal(log.closed, 1);
    } finally {
      if (savedDocument === undefined) delete globalThis.document;
      else globalThis.document = savedDocument;
    }
  });
});

describe("what Insert › Image says, the same in Docs and Slides", () => {
  const slides = SRC("PresentationEditor.tsx");
  const docs = SRC("DocumentEditor.tsx");
  const sfn = slides.slice(slides.indexOf("async function insertImage(file: File)"), slides.indexOf("/** The slide in view's own background"));
  const dfn = docs.slice(docs.indexOf("async function insertImage(file: File)"), docs.indexOf("/** What a table tool stages"));

  test("one set of words, in the person's own terms", () => {
    assert.deepEqual(D.IMAGE_WORDS, {
      tooBig: "Pick an image under 10 MB",
      kind: "Pick a PNG, JPEG or GIF",
      unreadable: "Couldn't read that file. Pick it again.",
      slideGone: "Image not added: its slide was deleted",
      viewOnly: "Image not added: the file is view only now",
      retry: "Image not added. Try again.",
      sideways: "Couldn't turn this photo upright",
    });
    assert.match(docs, /imageTooBig: IMAGE_WORDS\.tooBig,\s*imageKind: IMAGE_WORDS\.kind,/);
    assert.match(slides, /import \{ IMAGE_WORDS, readyOnceSettled, sidewaysWords, uprightJpeg \} from "\.\/docModel";/);
    // Two-sentence notices end on a full stop, as the host's own bar lines do; one-line ones never.
    for (const [k, v] of Object.entries(D.IMAGE_WORDS)) assert.equal(v.endsWith("."), /\. /.test(v), `${k}: ${v}`);
  });

  test("the sideways line never hides the host's not-kept warning (a large photo past what the journal holds)", () => {
    const notKept = "Edits here aren't kept if the page reloads.";
    assert.equal(D.sidewaysWords(true, notKept), "Couldn't turn this photo upright");
    assert.equal(D.sidewaysWords(false, notKept), "Couldn't turn this photo upright. Edits here aren't kept if the page reloads.");
    for (const src of [slides, docs]) assert.match(src, /import \{ SESSION_WORDS \} from "\.\/refusalWords";/);
  });

  test("a file that will not read is said, never an unhandled rejection (both pickers)", () => {
    for (const src of [slides, docs]) {
      assert.match(src, /if \(file\) insertImage\(file\)\.catch\(\(\) => props\.api\.say\(IMAGE_WORDS\.unreadable\)\);/);
      assert.doesNotMatch(src, /void insertImage\(/);
    }
  });

  test("the photo's stored size and tag go to uprightJpeg; where it cannot straighten it, it goes in and that is said once it has", () => {
    for (const fn of [sfn, dfn]) {
      assert.match(fn, /const orientation = facts\.mime === "image\/jpeg" \? jpegOrientation\(bytes\) : 1;/);
      assert.match(fn, /IMAGE_MOST\.bytes, \{ width: facts\.width, height: facts\.height, orientation \}\);/);
      assert.match(fn, /\} else sideways = true;/);
    }
    const said = "props.api.say(sidewaysWords(props.api.session.state.kept, SESSION_WORDS.notKept));";
    assert.ok(sfn.indexOf(`if (sideways) ${said}`) > sfn.indexOf("if (!ok) return false;"), "Slides: said after the insert landed");
    assert.ok(dfn.indexOf(`if (ok && sideways) ${said}`) > dfn.indexOf("await insertBlock("), "Docs: said after the insert landed");
    for (const fn of [sfn, dfn]) assert.doesNotMatch(fn, /say\(IMAGE_WORDS\.sideways\)/, "never the bare line over the host's warning");
  });

  test("a save or an edit on its way is waited out once, then read again; a file that may not be edited is never waited on", async () => {
    const run = async (readyAt, mayEdit) => {
      let reads = 0;
      let waits = 0;
      const ok = await D.readyOnceSettled(
        () => reads++ >= readyAt,
        () => mayEdit,
        async () => void waits++,
      );
      return { ok, reads, waits };
    };
    assert.deepEqual(await run(0, true), { ok: true, reads: 1, waits: 0 }, "ready: no wait");
    assert.deepEqual(await run(1, true), { ok: true, reads: 2, waits: 1 }, "a save on its way: waited out, then in");
    assert.deepEqual(await run(2, true), { ok: false, reads: 2, waits: 1 }, "still not after one wait: the caller says why");
    assert.deepEqual(await run(1, false), { ok: false, reads: 1, waits: 0 }, "view only: never waited on");
    // Both editors wait on the session's own queue and write its signals through before reading again.
    for (const src of [slides, docs]) {
      assert.match(src, /const settledEdits = async \(\) => \{\s*await props\.api\.session\.idle\(\);\s*flush\(\);\s*\};/);
      assert.match(src, /import \{[^}]*\bflush\b[^}]*\} from "solid-js";/);
    }
  });

  test("Slides: each stop after the reads says why (a save still going is Try again, never view only); a refused stage is already said by the host", () => {
    assert.match(sfn, /if \(!\(await readyOnceSettled\(\(\) => editable\(\) && idle\(\), \(\) => untrack\(props\.api\.mayEdit\), settledEdits\)\)\) \{\s*props\.api\.say\(untrack\(props\.api\.mayEdit\) \? IMAGE_WORDS\.retry : IMAGE_WORDS\.viewOnly\);\s*return false;\s*\}\s*const now = freshSlide\(targetSlideId\);\s*if \(!now\) \{\s*props\.api\.say\(IMAGE_WORDS\.slideGone\);\s*return false;\s*\}\s*const box = slideImageBox\(facts, size\(\)\);\s*if \(!box\) \{\s*props\.api\.say\(IMAGE_WORDS\.retry\);\s*return false;\s*\}/);
    assert.ok(sfn.indexOf("await readyOnceSettled(") > sfn.indexOf("await uprightJpeg("), "after every read");
    // Off at the start, too big, not a picture, view only or try again, slide gone, no box, and the refused stage: no other way out.
    assert.equal((sfn.match(/return false;/g) ?? []).length, 7);
  });

  test("Docs: rechecked after the reads (a save or an edit on its way waited out once), said as view only or try again", () => {
    const recheck = dfn.indexOf("if (!(await readyOnceSettled(() => !untrack(imageOff), () => untrack(props.api.mayEdit), settledEdits))) {\n      props.api.say(untrack(props.api.mayEdit) ? IMAGE_WORDS.retry : IMAGE_WORDS.viewOnly);");
    assert.ok(recheck > dfn.indexOf("await docxTextWidthEmu(") && recheck > dfn.indexOf("await uprightJpeg(") && recheck < dfn.indexOf("await insertBlock("), "after every read, before the insert");
    assert.match(dfn, /if \(!size\) \{\s*props\.api\.say\(IMAGE_WORDS\.retry\);\s*return false;\s*\}/);
  });
});
