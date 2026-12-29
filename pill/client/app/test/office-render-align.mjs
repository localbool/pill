// Renderer alignment: where `@p10node/office-engine` draws a slide's placeholders against the boxes `crates/office`
// (the prebuilt `pill-office-wasm`) gives the canvas for them. The canvas lays its hit boxes and handles from the
// engine of `crates/office` over the slide picture the drawing engine paints, so the two must agree on what a
// placeholder inherits: a whole box from the layout or master, a partial `a:xfrm` (an offset or an extent alone)
// filled in from below, a placeholder with no layout match (the master's), a centred title on a title-only layout
// (the layout's title), a placeholder with no `p:spPr` at all, and the same after the engine's own transform ops.
// office-engine 0.23.1 merges no partial `a:xfrm` with the layout's (an offset alone is drawn 0 by 0, an extent alone
// at 0,0) and places a centred title on a title-only layout by the master's title, so the editor never draws a deck as
// it comes: it draws `crates/office`'s `render_copy` (`engineProjection.ts` `pptxDrawCopy`), each such placeholder
// given its inherited box whole. Every case here is drawn that way and must line up, the files as they come included;
// a case marked `drawCopy` must also have been rewritten for it (the shapes named), and the copy must inspect exactly as
// the original does. What `crates/office` writes lines up too: its transform completes a half box from what the
// placeholder inherits, and its style op gives a placeholder with no `p:spPr` one that keeps the inherited box.
// Not a test of the suite (no browser, but it needs `npm ci` for the drawing engine): CI's `web` job runs it after the
// app's unit tests, so an `@p10node/office-engine` upgrade or a WASM sync re-verifies the alignment; run it by hand
// when the prebuilt WASM is synced (`crates/office-wasm/scripts/sync-client-wasm.sh`).
//
//   node test/office-render-align.mjs        (exit 1 on any box more than a pixel apart, or a copy that is not as
//                                             said; every case printed)

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const OFFICE = resolve(here, "../src/deliverables/office");
const J = JSON.stringify;
const EMU_PER_PX = 9525;
const TOLERANCE = EMU_PER_PX; // the engine works in px (96 dpi): a pixel of rounding either way

const glue = await import(pathToFileURL(join(OFFICE, "wasm/pill_office_wasm.js")).href);
glue.initSync({ module: readFileSync(join(OFFICE, "wasm/pill_office_wasm_bg.wasm")) });

// ------------------------------------------------------------------------------------------------- zip

function unzip(bytes) {
  const b = Buffer.from(bytes);
  let end = b.length - 22;
  while (end >= 0 && b.readUInt32LE(end) !== 0x06054b50) end--;
  const out = new Map();
  for (let k = 0, at = b.readUInt32LE(end + 16); k < b.readUInt16LE(end + 10); k++) {
    const nameLen = b.readUInt16LE(at + 28);
    const local = b.readUInt32LE(at + 42);
    const name = b.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    const from = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const raw = b.subarray(from, from + b.readUInt32LE(at + 20));
    out.set(name, b.readUInt16LE(at + 10) === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    at += 46 + nameLen + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  return out;
}

function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const n = Buffer.from(name, "utf8");
    const packed = deflateRawSync(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc32(data), 16);
    c.writeUInt32LE(packed.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    locals.push(head, n, packed);
    centrals.push(c, n);
    offset += head.length + n.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.size, 8);
  end.writeUInt16LE(entries.size, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** A copy of the deck with `part`'s text changed by `fn`. */
function edit(bytes, part, fn) {
  const parts = unzip(bytes);
  const before = parts.get(part)?.toString("utf8");
  if (before === undefined) throw new Error(`no ${part}`);
  const after = fn(before);
  if (after === before) throw new Error(`edit of ${part} changed nothing`);
  parts.set(part, Buffer.from(after, "utf8"));
  return zip(parts);
}

const SLIDE = "ppt/slides/slide1.xml";
const SLIDE_RELS = "ppt/slides/_rels/slide1.xml.rels";
const LAYOUT2 = "ppt/slideLayouts/slideLayout2.xml";
const EMPTY_SP_PR = "<p:spPr/>";
const xfrm = (off, ext) => `<a:xfrm>${off ? `<a:off x="${off[0]}" y="${off[1]}"/>` : ""}${ext ? `<a:ext cx="${ext[0]}" cy="${ext[1]}"/>` : ""}</a:xfrm>`;
/** The slide's `n`th (0-based) empty `p:spPr` replaced. */
const nthSpPr = (s, n, to) => {
  let at = -1;
  for (let k = 0; k <= n; k++) at = s.indexOf(EMPTY_SP_PR, at + 1);
  if (at < 0) throw new Error(`no empty spPr #${n}`);
  return s.slice(0, at) + to + s.slice(at + EMPTY_SP_PR.length);
};

// The blank deck with its two placeholders filled in (an empty one is drawn as a prompt only, if at all).
let filled = 0;
const BASE = edit(glue.create_blank("pptx"), SLIDE, (s) =>
  s.replace(/<a:p><a:endParaRPr lang="en-US"\/><\/a:p>/g, () => `<a:p><a:r><a:rPr lang="en-US"/><a:t>${["Launch plan", "Quarter three review"][filled++] ?? "More"}</a:t></a:r></a:p>`),
);
// Title Only: layout 2 with its title boxed and its content placeholder gone.
const TITLE_ONLY_BOX = [457200, 274638, 8229600, 1143000];
const titleOnly = (bytes) => {
  let b = edit(bytes, LAYOUT2, (s) => {
    let t = s.replace('type="obj"', 'type="titleOnly"').replace('name="Title and Content"', 'name="Title Only"');
    t = nthSpPr(t, 0, `<p:spPr>${xfrm(TITLE_ONLY_BOX.slice(0, 2), TITLE_ONLY_BOX.slice(2))}</p:spPr>`);
    const second = t.indexOf("<p:sp>", t.indexOf("<p:sp>") + 1);
    return t.slice(0, second) + t.slice(t.indexOf("</p:sp>", second) + "</p:sp>".length);
  });
  return edit(b, SLIDE_RELS, (s) => s.replace("slideLayout1.xml", "slideLayout2.xml"));
};
const OFF_ONLY = edit(BASE, SLIDE, (s) => nthSpPr(s, 0, `<p:spPr>${xfrm([914400, 457200])}</p:spPr>`));
const EXT_ONLY = edit(BASE, SLIDE, (s) => nthSpPr(s, 0, `<p:spPr>${xfrm(null, [5486400, 1371600])}</p:spPr>`));
const OBJ_OFF_ONLY = edit(edit(BASE, SLIDE, (s) => s.replace('type="subTitle" idx="1"', 'type="obj"')), SLIDE, (s) => nthSpPr(s, 1, `<p:spPr>${xfrm([838200, 2743200])}</p:spPr>`));
const transform = (bytes, id, v) => Buffer.from(glue.apply_operations(bytes, J([{ op: "pptx_set_shape_transform", slide_index: 0, shape: { id }, ...v }])));
const style = (bytes, id, v) => Buffer.from(glue.apply_operations(bytes, J([{ op: "pptx_set_shape_style", slide_index: 0, shape: { id }, style: v }])));

// [name, bytes, { drawCopy: the shape ids the draw copy must give a whole box (an incoming file the engine alone
// would misdraw; on a title-only layout the subtitle too, which no layout placeholder of its type places) }]. A case
// without it must need no copy at all.
const CASES = [
  ["title slide: both placeholders from the layout", BASE],
  ["ctrTitle offset only (the layout's size)", OFF_ONLY, { drawCopy: [2] }],
  ["ctrTitle extent only (the layout's place)", EXT_ONLY, { drawCopy: [2] }],
  ["ctrTitle empty a:xfrm", edit(BASE, SLIDE, (s) => nthSpPr(s, 0, "<p:spPr><a:xfrm/></p:spPr>"))],
  ["obj offset only, no layout match (the master's body)", OBJ_OFF_ONLY, { drawCopy: [3] }],
  ["ctrTitle on a title-only layout (the layout's title)", titleOnly(BASE), { drawCopy: [2, 3] }],
  ["ctrTitle offset only on a title-only layout", titleOnly(OFF_ONLY), { drawCopy: [2, 3] }],
  ["ctrTitle extent only on a title-only layout", titleOnly(EXT_ONLY), { drawCopy: [2, 3] }],
  ["ctrTitle rotated, offset only", edit(BASE, SLIDE, (s) => nthSpPr(s, 0, `<p:spPr><a:xfrm rot="60000"><a:off x="914400" y="457200"/></a:xfrm></p:spPr>`)), { drawCopy: [2] }],
  ["ctrTitle with no p:spPr at all", edit(BASE, SLIDE, (s) => nthSpPr(s, 0, ""))],
  ["op: an offset alone on a ctrTitle with no p:spPr", transform(edit(BASE, SLIDE, (s) => nthSpPr(s, 0, "")), 2, { x: 914400, y: 457200 })],
  ["op: an offset alone on an inherited ctrTitle", transform(BASE, 2, { x: 914400, y: 457200 })],
  ["op: a whole box on an inherited subtitle", transform(BASE, 3, { x: 1000000, y: 4000000, cx: 6000000, cy: 1000000 })],
  ["op: an extent alone on an inherited ctrTitle", transform(BASE, 2, { cx: 5486400, cy: 1371600 })],
  ["op: an offset alone on a ctrTitle with an offset only", transform(OFF_ONLY, 2, { x: 1828800, y: 914400 })],
  ["op: an offset alone on a ctrTitle with an extent only", transform(EXT_ONLY, 2, { x: 1828800, y: 914400 })],
  ["op: an offset alone on an obj with no layout match", transform(OBJ_OFF_ONLY, 3, { x: 914400, y: 2743200 })],
  // The title's box is written whole by the op; the subtitle, which no placeholder of its type on the layout places, is
  // still boxed for drawing.
  ["op: an offset alone on a ctrTitle on a title-only layout", transform(titleOnly(BASE), 2, { x: 914400, y: 457200 }), { drawCopy: [3] }],
  ["op: a rotation alone on an inherited ctrTitle", transform(BASE, 2, { rot: 60000 })],
  ["op: a rotation alone on a ctrTitle with no p:spPr", transform(edit(BASE, SLIDE, (s) => nthSpPr(s, 0, "")), 2, { rot: 60000 })],
  ["op: a rotation alone on a ctrTitle with an offset only", transform(OFF_ONLY, 2, { rot: 60000 })],
  ["op: a rotation alone on a ctrTitle with an extent only", transform(EXT_ONLY, 2, { rot: 60000 })],
  ["op: a fill and outline on a ctrTitle with no p:spPr", style(edit(BASE, SLIDE, (s) => nthSpPr(s, 0, "")), 2, { fill: "ff0000", line_color: "00ff00", line_width: 12700 })],
];

// ------------------------------------------------------------------------------------------------- the drawing engine

const require = createRequire(import.meta.url);
const enginePath = require.resolve("@p10node/office-engine/worker");
const SHIM = `
const { parentPort, workerData } = require("node:worker_threads");
globalThis.self = globalThis;
globalThis.postMessage = (m) => parentPort.postMessage(m);
parentPort.on("message", (m) => globalThis.onmessage && globalThis.onmessage({ data: m }));
import(workerData).then(() => parentPort.postMessage({ ready: true }), (e) => parentPort.postMessage({ fatal: String((e && e.stack) || e) }));
`;

function startEngine() {
  const w = new Worker(SHIM, { eval: true, workerData: pathToFileURL(enginePath).href });
  let seq = 0;
  const pending = new Map();
  let ready;
  const started = new Promise((r, j) => (ready = { r, j }));
  w.on("message", (m) => {
    if (m?.ready) return ready.r();
    if (m?.fatal) return ready.j(new Error(m.fatal));
    if (typeof m?.id !== "number") return;
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    m.ok ? p.resolve(m.result) : p.reject(new Error(m.error));
  });
  w.on("error", (e) => ready.j(e));
  const call = (method, ...args) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      const first = args[0];
      w.postMessage({ id, method, args }, first instanceof ArrayBuffer ? [first] : []);
    });
  return { started, call, stop: () => w.terminate() };
}

// ------------------------------------------------------------------------------------------------- compare

const emu = (px) => Math.round(px * EMU_PER_PX);
const fmt = (b) => (b ? `${b.x},${b.y} ${b.cx}x${b.cy}` : "none");
/** The part's text in a deck. */
const partText = (bytes, part) => unzip(bytes).get(part)?.toString("utf8") ?? "";
/** The `p:sp` with this `cNvPr` id in a slide's text. */
const spOf = (xml, id) => xml.split("<p:sp>").slice(1).find((sp) => sp.includes(`<p:cNvPr id="${id}"`)) ?? "";
const wholeBox = (sp) => /<a:xfrm\b[^>]*>\s*<a:off x="-?\d+" y="-?\d+"\/>\s*<a:ext cx="\d+" cy="\d+"\/>/.test(sp);
const boundsOf = (bytes) => J(glue.inspect_document(bytes).deck.slides.map((s) => s.shapes.map((x) => [x.shape_id, x.bounds])));

let failures = 0;
let copied = 0;
const engine = startEngine();
await engine.started;
for (const [name, bytes, { drawCopy = [] } = {}] of CASES) {
  const deck = glue.inspect_document(bytes).deck;
  const shapes = deck.slides[0].shapes;
  // What the editor draws (`pptxDrawCopy`): the copy, or the bytes when there is nothing to write.
  const made = glue.render_copy(bytes) ?? null;
  const drawn = made ?? bytes;
  const problems = [];
  if (drawCopy.length === 0 && made) problems.push("a draw copy was made for a deck that needs none");
  if (drawCopy.length > 0 && !made) problems.push("no draw copy was made");
  if (made) {
    copied++;
    if (boundsOf(made) !== boundsOf(bytes)) problems.push(`the draw copy inspects differently: ${boundsOf(made)} vs ${boundsOf(bytes)}`);
    const before = partText(bytes, SLIDE);
    const after = partText(made, SLIDE);
    for (const id of drawCopy) if (!wholeBox(spOf(after, id))) problems.push(`shape ${id} has no whole box in the draw copy`);
    for (const s of shapes) if (!drawCopy.includes(s.shape_id) && spOf(after, s.shape_id) !== spOf(before, s.shape_id)) problems.push(`shape ${s.shape_id} was rewritten`);
    if (after.includes('rot="60000"') !== before.includes('rot="60000"')) problems.push("the transform's rotation was not kept");
  }
  const copy = Uint8Array.from(drawn).buffer;
  await engine.call("open", copy, { name: "align.pptx" });
  const model = await engine.call("pptx.slide", 0);
  const svg = await engine.call("pptx.svg", 0);
  const els = model.els.filter((e) => e.t === "shape" || e.t === "placeholder" || e.t === "pic");
  console.log(`\n## ${name}  (${made ? `draw copy, shapes ${drawCopy.join(", ")} boxed` : "drawn as it is"}; svg ${svg.startsWith("<svg") ? "ok" : "NOT AN SVG"}, ${svg.length} chars; engine els: ${J(model.els.map((e) => ({ t: e.t, top: e.top, sid: e.sid })))})`);
  if (!svg.startsWith("<svg")) failures++;
  for (const p of problems) {
    failures++;
    console.log(`  FAIL ${p}`);
  }
  for (const s of shapes) {
    const el = els.find((e) => e.sid === s.shape_id) ?? els.find((e) => e.top === s.shape_index) ?? els[s.shape_index];
    const box = el ? { x: emu(el.box.x), y: emu(el.box.y), cx: emu(el.box.w), cy: emu(el.box.h) } : null;
    const b = s.bounds ?? null;
    const ok = b && box && ["x", "y", "cx", "cy"].every((k) => Math.abs(b[k] - box[k]) <= TOLERANCE);
    if (!ok) failures++;
    console.log(`  ${ok ? "ok  " : "FAIL"} #${s.shape_index} id ${s.shape_id} ${s.placeholder ?? "-"}: crates/office ${fmt(b)} | engine ${fmt(box)}`);
  }
}
engine.stop();
console.log(`\n${failures === 0 ? "ALIGNED" : `MISALIGNED: ${failures}`} across ${CASES.length} cases (${copied} drawn from a draw copy)`);
process.exit(failures === 0 ? 0 : 1);
