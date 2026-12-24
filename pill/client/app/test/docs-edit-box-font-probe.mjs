// What the paragraph edit box suites share (itm_01MABTGFQNYQR5X5GNFK708RG9): the file they open, made with the real
// engine, and the page expressions that read what the drawn words and an open box are set in.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const OFFICE = resolve(here, "../src/deliverables/office");
const J = JSON.stringify;

export const MAIN = "section.dlv:not([data-placement=inline])";
export const PAPER = `${MAIN} .dlv-office-doc`;
export const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const HEAD = "Quarterly review";
export const BODY =
  "The northern stores kept their margins through the winter, and the coastal ones closed the gap by March. Freight costs rose for a second quarter, so the plan for the spring keeps the same three suppliers and holds the new routes until June.";
export const LEAD = "Note:";
export const MIXED = `${LEAD} only the first word of this line is bold, so its box stays at the paragraph's normal weight.`;
export const BOLD = "Every word of this line is bold, so its box is bold too.";

export const H1 = "Regional results";

/**
 * The blocks, by index: a 20pt heading-sized line, the body paragraph and its twin, a bold lead-in, an all-bold line,
 * an empty one, a Heading 1 and an empty Heading 1 (set in its style's own size).
 */
export const B = { head: 0, body: 1, twin: 2, mixed: 3, bold: 4, empty: 5, h1: 6, emptyH1: 7 };

/**
 * The file: every line set in Calibri (the blank file's own default, named on each run as Word writes it), 11pt but
 * the first at 20pt; one line with a bold first word, one bold throughout; an empty paragraph; a Heading 1 and an
 * empty one, in what their style gives (no run format of their own). Made with the
 * real engine (the prebuilt pill-office-wasm).
 */
export async function fontDoc() {
  const glue = await import(pathToFileURL(resolve(OFFICE, "wasm/pill_office_wasm.js")).href);
  glue.initSync({ module: readFileSync(resolve(OFFICE, "wasm/pill_office_wasm_bg.wasm")) });
  const apply = (b, op) => glue.apply_operations(b, J([op]));
  const all = (text) => ({ start: 0, end: text.length, expect_text: text });
  const lines = [HEAD, BODY, BODY, MIXED, BOLD];
  let b = glue.create_blank("docx");
  b = apply(b, { op: "docx_replace_paragraph_text", block_index: 0, expect_text: "", new_text: HEAD });
  for (let i = 1; i < lines.length; i++) b = apply(b, { op: "docx_insert_paragraph_after", block_index: i - 1, text: lines[i] });
  b = apply(b, { op: "docx_insert_paragraph_after", block_index: lines.length - 1, text: "" });
  b = apply(b, { op: "docx_insert_paragraph_after", block_index: B.empty, text: H1, style_id: "Heading1" });
  b = apply(b, { op: "docx_insert_paragraph_after", block_index: B.h1, text: "", style_id: "Heading1" });
  lines.forEach((text, i) => (b = apply(b, { op: "docx_set_run_format", block_index: i, ...all(text), format: { font_family: "Calibri", size_pt: i === B.head ? 20 : 11 } })));
  b = apply(b, { op: "docx_set_run_format", block_index: B.mixed, start: 0, end: LEAD.length, expect_text: LEAD, format: { bold: true } });
  b = apply(b, { op: "docx_set_run_format", block_index: B.bold, ...all(BOLD), format: { bold: true } });
  return Buffer.from(b);
}

const para = (n) => `document.querySelector(${J(`${PAPER} [data-block="${n}"]`)})`;

/** A page expression: the file is drawn as the engine draws it, its runs in (each line's words in spans of their own, the bold lead-in apart). */
export const pageDrawn = `(() => {
  const at = (n) => document.querySelector(${J(`${PAPER} [data-block="`)} + n + '"]');
  const runs = (n) => [...(at(n)?.querySelectorAll("[data-text] span") ?? [])];
  return runs(${B.head}).length > 0 && runs(${B.body}).length > 0 && runs(${B.twin}).length > 0 && runs(${B.mixed}).some((e) => getComputedStyle(e).fontWeight === "700") && !!at(${B.empty}) && runs(${B.h1}).length > 0 && !!at(${B.emptyH1});
})()`;

/** A page expression: what block `n`'s first drawn words are set in (null where they are not drawn). */
export const drawnLook = (n) => `(() => {
  const e = ${para(n)}?.querySelector("[data-text] span");
  if (!e) return null;
  const s = getComputedStyle(e);
  return { family: s.fontFamily, size: s.fontSize, weight: s.fontWeight, style: s.fontStyle };
})()`;

/** A page expression: block `n`'s height as laid out now (drawn, or with its box open), and its own font size. */
export const blockHeight = (n) => `(() => {
  const p = ${para(n)};
  return p ? { h: p.getBoundingClientRect().height, size: getComputedStyle(p).fontSize, minH: getComputedStyle(p).minHeight } : null;
})()`;

/** A page expression: what block `n`'s open box is set in, and whether its words fit it (null where no box is open). */
export const boxLook = (n) => `(() => {
  const t = ${para(n)}?.querySelector("textarea.dlv-office-edit");
  if (!t) return null;
  const s = getComputedStyle(t);
  return { family: s.fontFamily, size: s.fontSize, weight: s.fontWeight, style: s.fontStyle, height: t.clientHeight, scroll: t.scrollHeight, value: t.value, coarse: matchMedia("(pointer: coarse)").matches };
})()`;

/**
 * Where to press to open block `n`'s box: its words, else (an empty line) the paragraph itself; the first of its nodes
 * drawn on screen. Where none is, `{ missing }` says what each node it found is (for the failure's message).
 */
export const pressAt = (n) => `(() => {
  const all = [...document.querySelectorAll(${J(`${PAPER} [data-block="${n}"]`)})];
  for (const p of all) {
    p.scrollIntoView({ block: "center", inline: "nearest" });
    // Its first drawn words, else (an empty line, whose run draws nothing) the paragraph itself.
    for (const w of [p.querySelector("[data-text] span"), p]) {
      const r = w?.getBoundingClientRect();
      if (r && r.width > 0 && r.height > 0) return { x: r.left + Math.min(12, Math.max(1, r.width / 2)), y: r.top + Math.max(1, r.height / 2) };
    }
  }
  const blocks = [...document.querySelectorAll(${J(`${PAPER} [data-block]`)})].map((e) => e.dataset.block).join(",");
  return { missing: all.map((p) => { const r = p.getBoundingClientRect(); return { cls: p.className, w: r.width, h: r.height, display: getComputedStyle(p).display, html: p.outerHTML.slice(0, 300) }; }), blocks };
})()`;

/** A page expression: what each paragraph draws now (for a failure's message). */
export const pageState = `[...document.querySelectorAll(${J(`${PAPER} [data-block]`)})].map((p) => ({ block: p.dataset.block, cls: p.className, box: !!p.querySelector("textarea"), runs: [...p.querySelectorAll("[data-text] span")].map((e) => [e.textContent.slice(0, 12), getComputedStyle(e).fontWeight]) }))`;

/** Whether a font-family list is the page's fallback serif (Georgia) rather than the paragraph's own. */
export const isGeorgia = (family) => /^\s*"?Georgia/i.test(family ?? "");
