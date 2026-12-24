// The chip and pin probe's own checks, with no browser (deliverables-chip-probe.mjs; waves/active #38404, #44277), run
// by CI's browser-free step (tools/list-unit-tests.mjs):
//
//   - rewriteMediaForCoarse: the app's CSS as a finger's engine reads it (webkit-qa/chip-geometry.mjs builds with it),
//     every pointer and hover feature answered wherever it stands, comments and strings read as CSS reads them, and
//     no pointer or hover query left in any of the app's stylesheets;
//   - the finger's matchMedia (fingerMatches, and FINGER_MEDIA_SOURCE as a page runs it): a boolean where a finger
//     decides, the engine asked only what is left (a width);
//   - faceProfile on pills drawn as an engine paints them: a 28px pill's round ends, a 22-by-14 corner told from
//     them, a ground that changes across the shot;
//   - the touch CSS the chips and the pins rest on (deliverables.css, adapters.css), where a finger reads it;
//   - the words the Notes field's chip reads for each of the probe's picks (WORDS), as describeSelector says them.
//
//   node --test test/deliverables-chip-probe.test.mjs

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { loadMany } from "./ts.mjs";
import { FINGER_MEDIA_SOURCE, PICKS, ROUND_END, WORDS, faceProfile, fingerMatches, fingerMediaList, holdsFace, near, rewriteMediaForCoarse } from "./deliverables-chip-probe.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, "../src");
const J = JSON.stringify;

/** A pin's finger reach (adapters.css): under a finger, and in a phone's window wherever any pointer is a finger (M4). */
const REACH_MEDIA = "@media (pointer:coarse),(any-pointer:coarse) and (max-width:600px){";
/** Every `@media (pointer:coarse){…}` block's body in a stylesheet (and a pin reach's own), in order, by its braces. */
function coarseBlocks(css) {
  const out = [];
  const opens = [];
  for (const open of ["@media (pointer:coarse){", REACH_MEDIA]) for (let at = css.indexOf(open); at >= 0; at = css.indexOf(open, at + 1)) opens.push(at);
  for (const at of opens.sort((a, b) => a - b)) {
    let i = css.indexOf("{", at), depth = 0;
    const from = i + 1;
    for (; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) break;
    }
    out.push(css.slice(from, i));
  }
  return out;
}

describe("a finger's CSS, a chip's face read from pixels, and the touch CSS (no browser)", () => {
  const media = (q) => rewriteMediaForCoarse(`@media ${q}{.a{b:c}}`).replace(/^@media (.*)\{\.a\{b:c\}\}$/, "$1");

  test("rewriteMediaForCoarse answers every pointer and hover feature as a finger's, wherever it stands", () => {
    const cases = [
      // Plain features.
      ["(pointer:coarse)", "all"], ["(pointer: coarse)", "all"], ["(pointer:fine)", "not all"], ["(pointer:none)", "not all"],
      ["(hover:hover)", "not all"], ["(hover: none)", "all"], ["(any-pointer:coarse)", "all"], ["(any-pointer:fine)", "not all"],
      ["(any-hover:none)", "all"], ["(any-hover:hover)", "not all"], ["(pointer)", "all"], ["(hover)", "not all"],
      // Joined: a false one ends an `and`, a true one drops out of it; what else it asks stays for the engine.
      ["(hover:hover) and (pointer:fine)", "not all"], ["(hover: hover) and (pointer: fine)", "not all"],
      ["(any-hover:hover) and (pointer:coarse)", "not all"], ["(hover:hover) and (min-width:600px)", "not all"],
      ["(pointer:coarse) and (max-width:600px)", "(max-width:600px)"], ["(forced-colors: active) and (pointer:coarse)", "(forced-colors: active)"],
      ["(pointer:fine) or (max-width:3px)", "(max-width:3px)"], ["(pointer:coarse) or (max-width:3px)", "all"],
      ["((pointer:coarse) or (max-width:2px)) and (min-width:1px)", "(min-width:1px)"],
      // Negated: never `not all and (pointer:fine)`, which is true under a mouse.
      ["not (pointer:coarse)", "not all"], ["not all and (pointer:coarse)", "not all"], ["not (pointer:fine)", "all"],
      ["not ((pointer:fine) and (min-width:1px))", "all"], ["not ((pointer:coarse) and (min-width:1px))", "not (min-width:1px)"],
      ["not screen and (max-width:9px) and (pointer:coarse)", "not screen and (max-width:9px)"], ["only screen and (pointer:coarse)", "only screen"],
      ["screen and (pointer:fine)", "not all"], ["not all and (pointer:fine)", "all"],
      // A list: each query its own; one true makes the list true, the false ones drop out.
      ["(max-width:600px),(pointer:coarse)", "all"], ["(any-hover:none),(pointer:coarse)", "all"], ["(max-width:600px), (hover:hover)", "(max-width:600px)"],
      ["(hover: hover) and (pointer: fine), (any-hover: hover) and (any-pointer: fine)", "not all"],
      // Nothing of a pointer's: untouched.
      ["(prefers-reduced-motion:reduce)", "(prefers-reduced-motion:reduce)"], ["(max-width: 599px)", "(max-width: 599px)"],
    ];
    for (const [q, want] of cases) assert.equal(media(q), want, `@media ${q}`);
  });

  test("rewriteMediaForCoarse leaves comments and the rules themselves as written, and counts what it answered", () => {
    const counts = { coarse: 0, hover: 0, fine: 0 };
    const css = "/* @media (pointer:coarse) is named here */.x{a:b}\n@media (pointer:coarse){.y{c:d}}\n@media (hover:hover) and (pointer:fine){.z:hover{e:f}}\n@media (max-width:1px){.w{g:h}}";
    assert.equal(
      rewriteMediaForCoarse(css, counts),
      "/* @media (pointer:coarse) is named here */.x{a:b}\n@media all{.y{c:d}}\n@media not all{.z:hover{e:f}}\n@media (max-width:1px){.w{g:h}}",
    );
    assert.deepEqual(counts, { coarse: 1, hover: 1, fine: 1 });
  });

  test("rewriteMediaForCoarse reads comments and strings as CSS does: inside a rule's list, and a /* inside a string", () => {
    // A comment inside the list is no part of it; the rule is still answered.
    assert.equal(rewriteMediaForCoarse("@media (pointer:coarse) /* x */ {.a{b:c}}"), "@media all{.a{b:c}}");
    assert.equal(rewriteMediaForCoarse("@media /* a finger */ (hover:hover){.a:hover{b:c}}"), "@media not all{.a:hover{b:c}}");
    // A `/*` in a string opens no comment: the rules after it are read (and the string kept as written).
    assert.equal(
      rewriteMediaForCoarse('.q::before{content:"/*"}@media (pointer:coarse){.b{c:d}}.r::after{content:\'*/\'}@media (pointer:fine){.e{f:g}}'),
      '.q::before{content:"/*"}@media all{.b{c:d}}.r::after{content:\'*/\'}@media not all{.e{f:g}}',
    );
    // An `@media` in a string or a comment is no rule; a list with no block (`;`) and other at-rules are left alone.
    assert.equal(rewriteMediaForCoarse('.s::before{content:"@media (pointer:coarse){"}'), '.s::before{content:"@media (pointer:coarse){"}');
    assert.equal(rewriteMediaForCoarse("@import url(x.css) (pointer:coarse);@media-x (pointer:coarse){}"), "@import url(x.css) (pointer:coarse);@media-x (pointer:coarse){}");
    assert.equal(rewriteMediaForCoarse("@MEDIA (POINTER: COARSE) AND (MIN-WIDTH: 1PX){.a{}}"), "@media (MIN-WIDTH: 1PX){.a{}}");
  });

  test("a finger's matchMedia (webkit-qa's): a boolean where a finger decides, the engine asked only what is left", () => {
    const asked = [];
    // The engine: 800px wide, a mouse that hovers (as a desktop engine says, under the finger's answers).
    const own = (q) => (asked.push(q), /max-width:\s*600px/.test(q) ? false : /min-width:\s*600px/.test(q) ? true : /pointer:\s*fine|hover:\s*hover/.test(q));
    const cases = [
      ["(pointer: coarse)", true], ["(pointer: fine)", false], ["(hover: hover)", false], ["(any-hover: none)", true],
      ["not (pointer:coarse)", false], ["not all and (pointer:coarse)", false], ["not (pointer:fine)", true],
      ["(max-width: 600px) and (pointer: coarse)", false], ["(min-width: 600px) and (pointer: coarse)", true],
      ["(max-width: 600px), (pointer: coarse)", true], ["(hover: hover) and (pointer: fine)", false],
      ["(min-width: 600px)", true], ["(prefers-reduced-motion: reduce)", false],
    ];
    for (const [q, want] of cases) assert.equal(fingerMatches(q, own), want, q);
    // What the engine was asked: only what a finger leaves, never a pointer or a hover.
    assert.deepEqual(asked, ["(max-width: 600px)", "(min-width: 600px)", "(min-width: 600px)", "(prefers-reduced-motion: reduce)"]);
    // The same evaluator as the page runs it (FINGER_MEDIA_SOURCE, read alone: nothing from this module).
    const page = new Function(`return (${FINGER_MEDIA_SOURCE})();`)();
    for (const [q, want] of cases) assert.equal(page.answer(q, own), want, `in the page: ${q}`);
    assert.equal(page.mediaList("(pointer:coarse) and (max-width:600px)"), "(max-width:600px)");
    assert.equal(fingerMediaList("(hover:hover) and (pointer:fine)"), "not all");
  });

  test("rewriteMediaForCoarse over every stylesheet of the app (src/**/*.css): no pointer or hover feature is left to the engine", () => {
    const files = readdirSync(SRC, { recursive: true }).filter((f) => String(f).endsWith(".css"));
    assert.ok(files.length > 50, `the app's stylesheets: ${files.length}`);
    for (const f of files) {
      const out = rewriteMediaForCoarse(readFileSync(resolve(SRC, f), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
      const left = [...out.matchAll(/@media\b([^{;]*)\{/g)].map((m) => m[1]).filter((q) => /\b(any-)?(pointer|hover)\b/.test(q));
      assert.deepEqual(left, [], `${f}: every pointer and hover query answered`);
    }
  });

  /** A shot of a pill drawn as an engine paints it (each device pixel covered by area): `rx` across, `ry` down. */
  function pillShot({ faceW = 80, faceH = 28, rx = 14, ry = 14, dsf = 2, ground = () => [24, 24, 24], face = [70, 70, 70] }) {
    const w = faceW + 4, top = 4, hh = faceH + 8;
    const [W, H] = [Math.round(w * dsf), Math.round(hh * dsf)];
    const inside = (x, y) => {
      if (x < 2 || x > 2 + faceW || y < top || y > top + faceH) return false;
      const cx = Math.min(Math.max(x, 2 + rx), 2 + faceW - rx), cy = Math.min(Math.max(y, top + ry), top + faceH - ry);
      return ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
    };
    const raw = Buffer.alloc(H * (W * 3 + 1));
    for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
      let cover = 0;
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) cover += inside((px + (sx + 0.5) / 4) / dsf, (py + (sy + 0.5) / 4) / dsf) ? 1 : 0;
      const g = ground(px / dsf, py / dsf), a = cover / 16, o = py * (W * 3 + 1) + 1 + px * 3;
      for (let k = 0; k < 3; k++) raw[o + k] = Math.round(g[k] * (1 - a) + face[k] * a);
    }
    const chunk = (kind, data) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      return Buffer.concat([len, Buffer.from(kind, "latin1"), data, Buffer.alloc(4)]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(W, 0), ihdr.writeUInt32BE(H, 4), (ihdr[8] = 8), (ihdr[9] = 2);
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
    return { png, at: { w, faceW, top, h: faceH } };
  }

  test("faceProfile reads a 28px pill's round ends, and tells a 22-by-14 corner from them", () => {
    for (const dsf of [1, 2, 3]) {
      const round = pillShot({ dsf });
      const f = faceProfile(round.png, round.at);
      holdsFace(f, `a round pill at ${dsf}x`);
      assert.ok(near(f.lacks.start, ROUND_END, 6) && near(f.lacks.end, ROUND_END, 6), `a round pill at ${dsf}x lacks ${ROUND_END}px² each end: ${J(f)}`);
      const flat = pillShot({ dsf, rx: 22, ry: 14 });
      const g = faceProfile(flat.png, flat.at);
      assert.ok(g.lacks.start > 120 && g.lacks.end > 120, `a 22-by-14 corner's end lacks ≈132px²: ${J(g)}`);
      assert.throws(() => holdsFace(g, "22 by 14"), /half circle/, "a 22-by-14 corner is no 14px half circle");
    }
  });

  test("faceProfile reads each column against its own ground: a ground that changes across the shot (right to left) never reads as face", () => {
    // The ground is darker on the chip's inline-end side (a panel's edge beside it, right to left), the face between.
    const split = (x) => (x < 30 ? [24, 24, 24] : [10, 10, 14]);
    for (const dsf of [2, 3]) {
      const s = pillShot({ dsf, ground: split });
      holdsFace(faceProfile(s.png, s.at), `a pill on a split ground at ${dsf}x`);
    }
  });

  test("the touch CSS the chips and the pins rest on, pinned where a finger reads it", () => {
    const css = readFileSync(resolve(SRC, "deliverables/deliverables.css"), "utf8");
    const touch = css.slice(css.indexOf("/* ---------------------------------------------------------------------------------------------------- touch */"));
    assert.match(touch, /\.dlv-chip-x,[^{]*\{min-height:44px;min-width:44px\}/, "every × stays 44 by 44 under a finger");
    assert.match(touch, /\.dlv-chip>\.dlv-chip-x\{width:44px;height:44px;[^}]*margin-block:-8px/, "a chip's × is laid inside its pill");
    assert.match(touch, /\.dlv-compose-at\{row-gap:8px\}/, "a wrapped hint starts below the ×'s square");
    assert.doesNotMatch(css, /(^|[^>-])\.dlv-chip-x\{[^}]*margin/m, "no margin on every ×, the edits line's included");
    // WebKit takes a press up to 2px above a textarea's box as the textarea's: 10px between a chip's row and the words
    // keeps the ×'s square (8px past the face) 2px clear of that reach, a phone's sheet included.
    const block = coarseBlocks(touch)[0] ?? "";
    assert.match(block, /(^|\s)\.dlv-notes-field\{row-gap:10px\}/, "the Notes field's rows stand 10px apart under a finger");
    assert.ok(block.includes(".dlv[data-placement=mobile] .dlv-notes-field{row-gap:10px;"), "a phone's Notes field's rows stand 10px apart too");

    // A note's pin: a 44 by 44 press on its number and on a small box, under a finger only, its paint untouched.
    const ad = readFileSync(resolve(SRC, "deliverables/adapters/adapters.css"), "utf8");
    const coarse = coarseBlocks(ad).join("\n");
    // M4: the reach is a finger's wherever pins paint 22px for one: a touch laptop's narrow window (a phone's, route.ts
    // `phone`, a mouse its primary pointer) keeps it too. The whole reach is in that one block.
    const reachBlock = coarseBlocks(ad.slice(ad.indexOf(REACH_MEDIA)))[0] ?? "";
    for (const rule of [".dla-marks{isolation:isolate}", ".dla-marks .dla-pin::before{", '.dla-marks .dla-pin[data-shape="box"]::after{', ".dla-3d-pin>.dla-pin-n::after{"]) assert.ok(reachBlock.includes(rule), `the reach's own block holds ${rule}`);
    // Every press under every pin's paint, in the marks' own layer (over the page and the picture): a close neighbour's
    // reach never takes a tap on a painted number or box (Review 1 P2-1).
    assert.ok(coarse.includes(".dla-marks{isolation:isolate}"), "the marks are a layer of their own");
    assert.ok(coarse.includes('.dla-marks .dla-pin::before{content:"";position:absolute;inset:0 auto auto 0;z-index:-1;inline-size:calc(44px / var(--dla-zoom,1));block-size:calc(44px / var(--dla-zoom,1));transform:translate(-50%,-50%)}'), "a pin's number is a 44 by 44 press (on screen), centred on its anchor, under every pin's paint");
    assert.ok(coarse.includes('.dla-marks .dla-pin[data-shape="box"]::before{transform:translate(calc(-50% + 2.2px / var(--dla-zoom,1)),calc(-50% - 2.2px / var(--dla-zoom,1)))}'), "a box's number press follows its number off the corner");
    // Right to left a pin lays its number as left to right does (`direction:ltr`): its press needs no branch of its own.
    const bare = ad.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(bare, /\.dla-pin[^{]*\[dir=rtl\]/, "no right-to-left branch of a pin's press");
    assert.match(ad, /\n\.dla-pin\{position:absolute;display:grid;place-items:start;direction:ltr;/, "a pin lays its number from its left corner in either direction");
    // A resolved note fades its paint, never the pin as a layer (which would lift its reach over a neighbour's paint).
    assert.doesNotMatch(bare, /\.dla-pin\[data-resolved\]\{[^}]*opacity/, "no opacity on a resolved pin itself");
    assert.ok(ad.includes("\n.dla-pin[data-resolved] .dla-pin-n{opacity:.55}"), "a resolved pin's number fades");
    assert.ok(ad.includes('\n.dla-pin[data-resolved][data-shape="box"]{border-color:color-mix(in srgb,var(--u-text) 55%,transparent);background:color-mix(in srgb,var(--u-text) 5.5%,transparent)}'), "a resolved box fades");
    assert.ok(ad.includes('\n.dla-pdf-page .dla-pin[data-resolved][data-shape="box"]{border-color:color-mix(in srgb,var(--dla-mark) 55%,transparent);background:color-mix(in srgb,var(--dla-mark) 5.5%,transparent)}'), "a resolved box on a PDF's paper fades");
    assert.ok(coarse.includes('.dla-marks .dla-pin[data-shape="box"]::after{content:"";position:absolute;inset:50% auto auto 50%;z-index:-1;inline-size:max(100%,calc(44px / var(--dla-zoom,1)));block-size:max(100%,calc(44px / var(--dla-zoom,1)));transform:translate(-50%,-50%)}'), "a small box is a 44 by 44 press (on screen), centred on it, under every pin's paint");
    // A model's pins have no marks layer (beside the model's canvas): their number keeps its own reach, no z-index.
    assert.ok(coarse.includes(".dla-3d-pin>.dla-pin-n{position:relative}"), "a model pin's number holds its press");
    assert.ok(coarse.includes('.dla-3d-pin>.dla-pin-n::after{content:"";position:absolute;inset:50% auto auto 50%;inline-size:44px;block-size:44px;transform:translate(-50%,-50%)}'), "a model pin's number is a 44 by 44 press");
    // No reach of a pin's number inside the number itself where marks are (its transform would trap the z-index).
    assert.doesNotMatch(coarse, /(^|[\s}])\.dla-pin>\.dla-pin-n::after/, "no number reach the marks' pins would paint over a neighbour with");
    const outside = coarseBlocks(ad).reduce((t, b) => t.replace(b, ""), ad);
    assert.doesNotMatch(outside, /\.dla-(?:3d-)?pin[^{,]*::(?:before|after)/, "under a mouse a pin presses only what it paints");
    assert.doesNotMatch(outside, /\.dla-marks\{[^}]*isolation/, "under a mouse the marks are as they were");
    // A press reaches; it never paints: no fill, border or shadow of its own.
    for (const rule of coarse.match(/\.dla-(?:3d-)?pin[^{]*::(?:before|after)\{[^}]*\}/g) ?? []) assert.doesNotMatch(rule, /background|border|box-shadow|outline/, `${rule}: paints nothing`);
    // On a phone a pin's number paints 22px as elsewhere (deliverables-touch.test.mjs): only a line's, a quote's and a
    // track's number keep the 44px floor.
    assert.ok(ad.includes('.dla[data-placement="mobile"] :where(:not(.dla-pin))>.dla-pin-n{min-height:44px;min-width:44px}'), "the phone's floor leaves a pin's number out");
    assert.match(ad, /\n\.dla-pin-n\{[^}]*min-width:22px;height:22px;/, "a pin's number is 22px");
  });

  test("#44546 N3: a press on a pin's invisible reach is the view's (a drag boxes, a pinch pinches), a tap there opens the note", async () => {
    const [reach] = await loadMany(["deliverables/adapters/pinReach"]);
    const box = { left: 100, top: 50, right: 160, bottom: 70 };
    // On the pin's button outside its painted box: its reach. Inside (its border and its ground): the box's own.
    assert.equal(reach.outsidePaint(box, 90, 60), true);
    assert.equal(reach.outsidePaint(box, 130, 75), true);
    assert.equal(reach.outsidePaint(box, 130, 60), false);
    assert.equal(reach.outsidePaint(box, 100, 50), false);
    // A point's or the page's pin paints no box: any press on the button itself is its reach.
    assert.equal(reach.outsidePaint({ left: 40, top: 40, right: 40, bottom: 40 }, 40, 40), true);
    // The event's own: on the number (a child) never; on the button, by where it lands.
    const pin = { getBoundingClientRect: () => box };
    const ev = (target, x, y) => ({ currentTarget: pin, target, clientX: x, clientY: y });
    assert.equal(reach.pressOnReach(ev({}, 90, 60)), false, "a press on the painted number is the pin's");
    assert.equal(reach.pressOnReach(ev(pin, 90, 60)), true, "on the reach");
    assert.equal(reach.pressOnReach(ev(pin, 130, 60)), false, "on the painted box");
    // A tap: moved no more than REACH_TAP.
    assert.equal(reach.REACH_TAP, 10);
    assert.equal(reach.isReachTap({ x: 0, y: 0 }, 6, 8), true);
    assert.equal(reach.isReachTap({ x: 0, y: 0 }, 8, 8), false);
    assert.equal(reach.isReachTap(null, 0, 0), false);
    // A model's pin: its reach is its number's own `::after`, outside the number it paints.
    const num = { getBoundingClientRect: () => ({ left: 89, top: 49, right: 111, bottom: 71 }) };
    const mpin = { querySelector: (q) => (q === ".dla-pin-n" ? num : null) };
    const mev = (x, y) => ({ currentTarget: mpin, target: num, clientX: x, clientY: y });
    assert.equal(reach.pressOnNumberReach(mev(100, 60)), false, "on a model pin's painted number");
    assert.equal(reach.pressOnNumberReach(mev(120, 60)), true, "on its reach, past its number");

    // The shared tracker (Nit 1; M1, the one-shot click guard; Nit 2, no live mark while a tap is in the making).
    const held = [];
    const t = reach.reachTracker((h) => held.push(h));
    let stopped = 0;
    const pe = (target, x, y) => ({ currentTarget: pin, target, clientX: x, clientY: y, stopPropagation: () => stopped++ });
    const at = (x, y) => ({ clientX: x, clientY: y });
    const click = (detail = 1) => ({ detail });
    // A press on the painted box stays the pin's (stopped there); the view takes none.
    assert.equal(t.pin(pe(pin, 130, 60), "n1"), false);
    assert.equal(stopped, 1, "the pin's own press stops at the pin");
    assert.equal(t.take(), null);
    // A tap on the reach: taken by the view, held (no live mark) until it ends, opens the note, once.
    assert.equal(t.pin(pe(pin, 90, 60), "n1"), true);
    assert.equal(stopped, 1, "a reach press goes on to the view");
    assert.equal(t.take(), "n1");
    assert.equal(t.take(), null, "taken once");
    t.begin("n1", at(90, 60));
    t.move(at(93, 64));
    assert.deepEqual(held, [true], "within REACH_TAP the live mark stays hidden");
    assert.equal(t.end(at(93, 64)), "n1", "a tap opens its note");
    assert.deepEqual(held, [true, false]);
    assert.equal(t.click(click()), false, "a tap's own click opens nothing more: its note is open");
    assert.equal(t.click(click()), true, "one click alone");
    // Its note opened, the view may have moved: the click goes to another pin, and opens nothing there either.
    const after = reach.reachTracker();
    const tapped = () => {
      after.pin(pe(pin, 90, 60), "n1");
      after.begin(after.take(), at(90, 60));
      return after.end(at(90, 60));
    };
    assert.equal(tapped(), "n1");
    assert.equal(after.click(click(0)), true, "a key on another pin opens its note");
    assert.equal(after.click(click()), false, "a tap's click on another pin opens nothing");
    // A tap whose click never came: the next press, on a pin's paint, is its own.
    tapped();
    after.pin(pe(pin, 130, 60), "n2");
    assert.equal(after.click(click()), true, "the next press on a pin's paint opens its note");
    // A drag from the reach past REACH_TAP (yet inside a finger's click slop): the live mark shows once it is no tap,
    // it opens nothing, and the platform's click on the pin that follows is skipped, once.
    t.pin(pe(pin, 90, 60), "n1");
    t.begin(t.take(), at(90, 60));
    t.move(at(96, 66));
    assert.deepEqual(held, [true, false, true]);
    t.move(at(102, 66));
    assert.deepEqual(held, [true, false, true, false], "past REACH_TAP: the live mark shows");
    assert.equal(t.end(at(102, 66)), null, "a drag opens no note");
    assert.equal(t.click(click()), false, "the drag's click on its pin is skipped");
    assert.equal(t.click(click()), true, "once");
    // The click goes to the pin the drag ended on, maybe another one: skipped too, once.
    t.pin(pe(pin, 90, 60), "n1");
    t.begin(t.take(), at(90, 60));
    assert.equal(t.end(at(103, 60)), null);
    assert.equal(t.click(click(0)), true, "a key on another pin opens its note");
    assert.equal(t.click(click()), false, "the drag's click on another pin is skipped");
    assert.equal(t.click(click()), true, "once");
    // A drag whose click never came: the next press lets it go; a key's click (detail 0) is never skipped.
    t.pin(pe(pin, 90, 60), "n1");
    t.begin(t.take(), at(90, 60));
    assert.equal(t.end(at(120, 60)), null);
    assert.equal(t.click(click(0)), true, "Enter or Space on the pin opens its note");
    t.pin(pe(pin, 130, 60), "n1");
    assert.equal(t.click(click()), true, "a later press on the pin clears the skip");
    // A press the browser took over: nothing opens, nothing held.
    t.pin(pe(pin, 90, 60), "n1");
    t.begin(t.take(), at(90, 60));
    t.cancel();
    assert.equal(held.at(-1), false);
    assert.equal(t.end(at(90, 60)), null, "a cancelled press opens nothing");

    // Every canvas with pins takes it so, through the one tracker: a reach press goes on to the view, a painted one
    // stops at the pin; a tap on a reach opens the note rather than marking beside it; the drag's click is skipped.
    for (const file of ["ImageAdapter.tsx", "PdfAdapter.tsx"]) {
      const code = readFileSync(resolve(SRC, "deliverables/adapters", file), "utf8");
      assert.match(code, /import \{ reachTracker \} from "\.\/pinReach";/, file);
      assert.doesNotMatch(code, /let (reachNote|pressNote|pressFrom)\b/, `${file}: no tracker of its own`);
      assert.match(code, /const reach = reachTracker\(setReachHeld\);/, `${file}: one tracker, telling the live mark`);
      assert.match(code, /onPointerDown=\{\(e\) => reach\.pin\(e, m\.note\.id\)\}/, `${file}: the pin's press`);
      assert.match(code, /onClick=\{\(e\) => reach\.click\(e\) && props\.onNoteSelect\(m\.note\.id\)\}/, `${file}: the drag's click is skipped`);
      assert.doesNotMatch(code, /class="dla-pin"[\s\S]{0,400}onPointerDown=\{\(e\) => e\.stopPropagation\(\)\}/, `${file}: no pin swallowing every press`);
      assert.match(code, /if \(tap\) return void props\.onNoteSelect\(tap\);/, `${file}: a tap on a reach opens its note`);
      assert.match(code, /<Show when=\{!reachHeld\(\) && (dragBox|drag)\(\)\}>\{\(d\) => <span class="dla-sel dla-sel-live"/, `${file}: no live mark while a reach tap is in the making`);
    }
    // M3: a model's pin passes a press on its reach on to the canvas (its controls turn the model from there).
    const m3d = readFileSync(resolve(SRC, "deliverables/adapters/Model3dAdapter.tsx"), "utf8");
    assert.match(m3d, /import \{ pressOnNumberReach, reachTracker \} from "\.\/pinReach";/);
    assert.match(m3d, /if \(!reach\.pin\(e, m\.note\.id, pressOnNumberReach\)\) return;\s*e\.stopPropagation\(\);/, "a painted press stays the pin's");
    assert.match(m3d, /forwarded\.delete\(e\.pointerId\);\s*if \(!reach\.pin\(e, m\.note\.id, pressOnNumberReach\)\) return;/, "a new press on a pin forgets this pointer's last one, its lift lost or not, before the pin takes it");
    assert.match(m3d, /if \(!canvas\) return void reach\.take\(\);\s*canvas\.dispatchEvent\(new PointerEvent\(e\.type, e\)\);/, "a reach press goes on to the canvas; with none, it is not kept for the next press");
    assert.match(m3d, /canvas\.setPointerCapture\(e\.pointerId\);/, "the canvas holds every finger sent on to it");
    assert.doesNotMatch(m3d, /onPointerDown=\{\(e\) => e\.stopPropagation\(\)\}/, "no model pin swallowing every press");
    assert.match(m3d, /const tap = reach\.end\(e\);\s*if \(tap\) \{\s*tapped = true;\s*return void props\.onNoteSelect\(tap\);/, "a tap on a model pin's reach opens its note, never marks the model");
  });

  test("the probe's chip words are describeSelector's for its picks (a region, a pin, a long-named region)", async () => {
    const [T] = await loadMany(["deliverables/types"]);
    for (const [name, pick] of Object.entries(PICKS)) assert.equal(T.describeSelector(pick), WORDS[name], `${name}: ${J(pick)}`);
  });
});
