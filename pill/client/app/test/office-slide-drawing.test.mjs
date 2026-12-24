// The presentation editor's pictures (`slideDrawing.ts`, used by `PresentationEditor.tsx` as it is): the engine draws
// from the copy it has open, which trails the session's view while a newer copy opens. A slide's index in the view
// may then name another slide in that copy (a move), and a picture drawn there is never shown for, or kept under, the
// slide the view holds at that index. Once the newer copy opens, every slide is drawn again from it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadMany } from "./ts.mjs";

const SOLID = import.meta.resolve("solid-js").replace(/server(\.dev)?\.js$/, "solid.js");
const solid = await import(SOLID);
const [SD, P] = await loadMany(["deliverables/office/slideDrawing", "deliverables/office/engineProjection"], {
  "solid-js": `import { createEffect, createSignal, onCleanup, untrack } from ${JSON.stringify(SOLID)};`,
  // A picture's address, readable: the SVG's text.
  "../../md/imageRef": "const svgUrl = (b) => `svg:${new TextDecoder().decode(b)}`;",
});

/** A deck's bytes, in this test: one letter per slide, in order. */
const deckBytes = (letters) => new TextEncoder().encode(letters);
const ID = { A: 256, B: 257, C: 258, D: 259 };
const LETTER = Object.fromEntries(Object.entries(ID).map(([l, id]) => [id, l]));
/** The picture the engine draws of a slide, and its address as the editor keeps it. */
const svgOf = (letter) => `<svg>${letter}</svg>`;
const urlOf = (letter) => `svg:${svgOf(letter)}`;

/** The session's view of a deck in this order: its slides and each one's part hash (the same wherever it sits). */
function viewOf(letters) {
  const slides = [...letters].map((l, i) => ({ slide_id: ID[l], slide_index: i, hidden: false, title: l, shapes: [] }));
  return {
    bytes: deckBytes(letters),
    inspection: { deck: { slides }, targets: { slides: slides.map((s) => ({ slide_id: s.slide_id, slide_index: s.slide_index, hash: `h${LETTER[s.slide_id]}`, shapes: [] })) } },
  };
}

/** A stand-in engine worker: opens the bytes it is handed, draws slide `i` of what it has open, and counts the draws. */
function fakeEngine() {
  let open = new Uint8Array();
  const drawn = [];
  const factory = () => {
    const w = {
      onmessage: null,
      onerror: null,
      postMessage(msg) {
        let result;
        if (msg.method === "open") {
          open = new Uint8Array(msg.args[0]);
          result = { kind: "pptx" };
        } else if (msg.method === "pptx.svg") {
          const letter = String.fromCharCode(open[msg.args[0]]);
          drawn.push(letter);
          result = svgOf(letter);
        }
        queueMicrotask(() => w.onmessage?.({ data: { id: msg.id, ok: true, result } }));
      },
      terminate() {},
    };
    return w;
  };
  return { factory, drawn };
}

const settle = async () => {
  for (let i = 0; i < 30; i++) {
    solid.flush();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setTimeout(r, 0));
  }
  solid.flush();
};

test("a slide's picture is never drawn from, or kept for, another slide while the engine's copy trails a move", async () => {
  const { factory, drawn } = fakeEngine();
  // The draw copy step, held on demand: the engine keeps the older copy open while the newer one is made.
  let hold = null;
  const draw = (bytes) => (hold ? new Promise((r) => hold.push(() => r(bytes))) : Promise.resolve(bytes));

  const [view, setView] = solid.createSignal(viewOf("ABCD"), { ownedWrite: true });
  const [active, setActive] = solid.createSignal(0, { ownedWrite: true });
  const seenThumbs = [];
  const seenUrls = [];
  let d;
  const dispose = solid.createRoot((done) => {
    const projection = P.createEngineProjection(factory, draw);
    d = SD.createSlideDrawing({
      projection,
      view,
      slides: () => view().inspection.deck.slides,
      active,
      base: () => "base",
      name: () => "deck.pptx",
      compact: () => false,
      thumbWaitMs: 0,
    });
    solid.createEffect(
      () => d.thumbs(),
      (t) => void seenThumbs.push(t),
    );
    solid.createEffect(
      () => d.slideUrl(),
      (u) => void seenUrls.push(u),
    );
    return done;
  });

  /** Every picture the filmstrip ever held is of its own slide. */
  const ownPicturesOnly = (when) => {
    for (const t of seenThumbs) for (const [id, url] of Object.entries(t)) assert.equal(url, urlOf(LETTER[id]), `${when}: slide ${LETTER[id]} holds ${url}`);
  };

  // 1. The deck opens; the slide in view and the filmstrip are drawn.
  await settle();
  assert.equal(d.slideUrl(), urlOf("A"));
  assert.deepEqual(d.thumbs(), { [ID.A]: urlOf("A"), [ID.B]: urlOf("B"), [ID.C]: urlOf("C"), [ID.D]: urlOf("D") });
  ownPicturesOnly("opened");

  // 2. A moves to the end; the engine's newer copy is held back, so it still has A B C D open.
  hold = [];
  setView(viewOf("BCDA"));
  // 3. The slide in view follows A to its new place, then the owner moves to B, before the newer copy opens.
  setActive(3);
  await settle();
  setActive(0);
  await settle();
  assert.equal(hold.length, 1, "the newer copy is still being made");
  // 4. Nothing the older copy drew at a moved index is kept for the slide the view holds there.
  ownPicturesOnly("while the older copy is open");
  assert.ok(!seenUrls.includes(urlOf("D")), "D was never in view: its picture is never shown as the slide in view");
  assert.equal(d.thumbs()[ID.A], urlOf("A"), "A keeps its own picture, not D's");
  assert.equal(d.thumbs()[ID.B], urlOf("B"), "B keeps its own picture, not A's");

  // 5. The newer copy opens: every slide is drawn again from it, each its own picture.
  drawn.length = 0;
  hold.splice(0).forEach((go) => go());
  hold = null;
  await settle();
  ownPicturesOnly("after the newer copy opened");
  assert.equal(d.slideUrl(), urlOf("B"), "the slide in view is B, drawn from the newer copy");
  assert.deepEqual(d.thumbs(), { [ID.A]: urlOf("A"), [ID.B]: urlOf("B"), [ID.C]: urlOf("C"), [ID.D]: urlOf("D") });
  assert.ok(drawn.includes("A") && drawn.includes("B"), "the slides that moved are drawn again (their numbers)");
  dispose();
});

test("the presentation editor draws its pictures through slideDrawing", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/deliverables/office/PresentationEditor.tsx", import.meta.url), "utf8");
  assert.match(src, /import \{ createSlideDrawing \} from "\.\/slideDrawing";/);
  assert.match(src, /const \{ slideUrl, drawFailed, thumbs \} = createSlideDrawing\(\{/);
  // The editor's own draws are its slideshow's alone: the slide in view and the filmstrip are slideDrawing's.
  assert.equal((src.match(/c\.call\("pptx\.svg"/g) ?? []).length, 1, "one engine draw in the editor: the slideshow's");
  assert.doesNotMatch(src, /keepThumb|drawThumbs/, "the filmstrip's drawing is slideDrawing's");
});
