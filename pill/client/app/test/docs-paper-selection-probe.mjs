// What the paper's selection suites share: the file they open, how words are chosen on its page, and what a picture
// of the page really drew there (a screenshot's own pixels, never a computed style alone).

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const OFFICE = resolve(here, "../src/deliverables/office");
const J = JSON.stringify;

export const MAIN = "section.dlv:not([data-placement=inline])";
export const PAPER = `${MAIN} .dlv-office-doc`;
export const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** The paper's selection, as a page computes it, and as it lands on the paper's white and on an open box's ground. */
export const SELECT = "rgba(17, 85, 204, 0.22)";
export const ON_PAPER = [203, 218, 244];
export const ON_BOX = [189, 207, 240];
/** The inks a selection must leave alone: the paper's own, a link's (Word's Hyperlink style) and a word set in red. */
export const INK = [18, 19, 17];
export const LINK_INK = [5, 99, 193];
export const RED_INK = [192, 57, 43];

export const TITLE = "Regional review";
export const LINK_LINE = "Read the Gulf report for the year's figures.";
export const LINKED = "Gulf report";
export const URL = "https://pill.dev/reports/gulf";
export const MIX_LINE = "The Levant held its line; the Gulf fell short.";
export const MARKED = "held its line";
export const RED = "fell short";
export const WORD = "Levant";

/**
 * The file: a title; a line whose "Gulf report" links to an address; a line with words highlighted yellow and words
 * set in red; a table of two columns. Made with the real engine (the prebuilt pill-office-wasm).
 */
export async function reportDoc() {
  const glue = await import(pathToFileURL(resolve(OFFICE, "wasm/pill_office_wasm.js")).href);
  glue.initSync({ module: readFileSync(resolve(OFFICE, "wasm/pill_office_wasm_bg.wasm")) });
  const apply = (b, op) => glue.apply_operations(b, J([op]));
  const span = (line, words) => ({ start: line.indexOf(words), end: line.indexOf(words) + words.length, expect_text: words });
  let b = glue.create_blank("docx");
  b = apply(b, { op: "docx_replace_paragraph_text", block_index: 0, expect_text: "", new_text: TITLE });
  b = apply(b, { op: "docx_insert_paragraph_after", block_index: 0, text: LINK_LINE });
  b = apply(b, { op: "docx_insert_paragraph_after", block_index: 1, text: MIX_LINE });
  b = apply(b, { op: "docx_set_hyperlink", block_index: 1, ...span(LINK_LINE, LINKED), url: URL });
  b = apply(b, { op: "docx_set_run_format", block_index: 2, ...span(MIX_LINE, MARKED), format: { highlight_color: "yellow" } });
  b = apply(b, { op: "docx_set_run_format", block_index: 2, ...span(MIX_LINE, RED), format: { color: "C0392B" } });
  b = apply(b, { op: "docx_insert_table", after_block: 2, rows: 2, cols: 2, headers: ["Region", "Change"] });
  return Buffer.from(b);
}

/**
 * A page expression: the file is drawn as the engine draws it, its runs in (the link, the highlighted words and the red
 * ones as spans of their own). Until then a paragraph stands as plain words, and its spans are made again as the runs
 * arrive: words chosen before that lose their selection with the nodes they were chosen in.
 */
export const pageDrawn = `(() => {
  const paper = document.querySelector(${J(PAPER)});
  if (!paper) return false;
  const runs = [...paper.querySelectorAll('[data-block="2"] [data-text] *')].map((e) => getComputedStyle(e));
  return [...paper.querySelectorAll('[data-block="1"] .dlv-doc-link')].some((e) => e.dataset.link === ${J(URL)}) && runs.some((s) => s.backgroundColor === "rgb(255, 255, 0)") && runs.some((s) => s.color === "rgb(${RED_INK.join(", ")})");
})()`;

/**
 * A page expression: the words from `a.words` in block `a.block` to the end of `b.words` in block `b.block` (the same
 * place when `b` is left out) selected on the page as drawn, and where each named run of words stands
 * (`parts`: `{ name: { block, words } }`). Null where they are not drawn.
 */
export const selectOnPage = (a, b = a, parts = {}) => `(() => {
  const paper = document.querySelector(${J(PAPER)});
  const host = (n) => paper?.querySelector('[data-block="' + n + '"] [data-text]');
  const point = (el, at) => {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (at <= seen + n.data.length) return [n, at - seen];
      seen += n.data.length;
    }
    return null;
  };
  const span = (block, words) => {
    const el = host(block);
    const from = el ? el.textContent.indexOf(words) : -1;
    if (from < 0) return null;
    const [s, e] = [point(el, from), point(el, from + words.length)];
    if (!s || !e) return null;
    const r = document.createRange();
    r.setStart(s[0], s[1]);
    r.setEnd(e[0], e[1]);
    return r;
  };
  const px = (r) => { const q = r.getBoundingClientRect(); return { x: q.left, y: q.top, w: q.width, h: q.height }; };
  const [from, to] = [span(${J(a.block)}, ${J(a.words)}), span(${J(b.block)}, ${J(b.words)})];
  if (!from || !to) return null;
  const r = document.createRange();
  r.setStart(from.startContainer, from.startOffset);
  r.setEnd(to.endContainer, to.endOffset);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
  const parts = {};
  for (const [name, p] of Object.entries(${J(parts)})) { const q = span(p.block, p.words); parts[name] = q ? px(q) : null; }
  return { words: s.toString(), parts };
})()`;

/** A page expression: what the page computes for a selection on the element holding `words` in a block. */
export const selectionStyle = (block, words) => `(() => {
  const el = [...document.querySelectorAll(${J(PAPER)} + ' [data-block="${block}"] [data-text] *, ' + ${J(PAPER)} + ' [data-block="${block}"] [data-text]')].reverse().find((e) => e.textContent.includes(${J(words)}) && [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim()));
  if (!el) return null;
  const s = getComputedStyle(el, "::selection");
  return { ground: s.backgroundColor, ink: s.color, own: getComputedStyle(el).color };
})()`;

/** A PNG's pixels (8-bit RGB or RGBA, not interlaced): what a screenshot really drew. */
export function pngPixels(buf) {
  let at = 8;
  let w = 0;
  let h = 0;
  let ct = 0;
  const idat = [];
  while (at < buf.length) {
    const len = buf.readUInt32BE(at);
    const type = buf.toString("ascii", at + 4, at + 8);
    const data = buf.subarray(at + 8, at + 8 + len);
    if (type === "IHDR") [w, h, ct] = [data.readUInt32BE(0), data.readUInt32BE(4), data[9]];
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    at += 12 + len;
  }
  const bpp = ct === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
      let v = raw[y * (stride + 1) + 1 + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = v & 255;
    }
  }
  return { w, h, rgb: (x, y) => [out[y * stride + x * bpp], out[y * stride + x * bpp + 1], out[y * stride + x * bpp + 2]] };
}

/** How far apart two colours are, by their widest channel (0–255). */
export const apart = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

/**
 * What stands in a box of a picture (page pixels, `scale` picture pixels to one): the ground (its commonest colour) and
 * how many of its pixels are each ink, told by the widest channel's distance (`near`).
 */
export function census(img, box, scale, inks = {}, near = 40) {
  const [x0, y0, x1, y1] = [Math.max(0, Math.floor(box.x * scale)), Math.max(0, Math.floor(box.y * scale)), Math.min(img.w, Math.ceil((box.x + box.w) * scale)), Math.min(img.h, Math.ceil((box.y + box.h) * scale))];
  const seen = new Map();
  const counts = Object.fromEntries(Object.keys(inks).map((k) => [k, 0]));
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const c = img.rgb(x, y);
      const key = (c[0] << 16) | (c[1] << 8) | c[2];
      seen.set(key, (seen.get(key) ?? 0) + 1);
      for (const [k, ink] of Object.entries(inks)) if (apart(c, ink) <= near) counts[k]++;
    }
  }
  let ground = [0, 0, 0];
  let most = 0;
  for (const [key, n] of seen) if (n > most) [most, ground] = [n, [key >> 16, (key >> 8) & 255, key & 255]];
  return { ground, share: most / Math.max(1, (x1 - x0) * (y1 - y0)), counts, pixels: (x1 - x0) * (y1 - y0) };
}
