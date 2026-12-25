// The arithmetic of marking something up, kept apart from the screen so it
// can be tested: a drag as a shape in shares of the picture (0 to 1), a
// shape as the overlay draws it, and a picked element as the agent reads
// it (a selector, its HTML with anything live taken out, the styles that
// say how it looks).

import { clampShape } from "../attach/format";
import type { Shape } from "../attach/format";

export type Tool = "pin" | "box" | "circle" | "path";
export type Point = [number, number];

/** A drawn line keeps at most this many points, each at least `STEP` from the last. */
export const PATH_MOST = 400;
const STEP = 0.004;
/** A box or ring smaller than this is taken as a pin where it started. */
const TINY = 0.01;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Where a pointer is, in shares of a box. */
export function shareOf(x: number, y: number, box: { left: number; top: number; width: number; height: number }): Point {
  return [clamp01((x - box.left) / (box.width || 1)), clamp01((y - box.top) / (box.height || 1))];
}

/** A line's points thinned to what a person drew, never more than `PATH_MOST`. */
export function thin(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= STEP) out.push(p);
  }
  const end = points[points.length - 1];
  if (end && out[out.length - 1] !== end && out.length > 0) out.push(end);
  if (out.length <= PATH_MOST) return out;
  const every = out.length / PATH_MOST;
  const kept: Point[] = [];
  for (let i = 0; i < PATH_MOST - 1; i++) kept.push(out[Math.floor(i * every)]!);
  kept.push(out[out.length - 1]!);
  return kept;
}

/**
 * The shape a drag made with a tool: `points` from where it started to
 * where it ended (a path's every point). `aspect` is width over height, so
 * a ring stays round on a wide picture. Null when nothing was drawn.
 */
export function shapeFrom(tool: Tool, points: Point[], aspect = 1): Shape | null {
  const a = points[0];
  const b = points[points.length - 1];
  if (!a || !b) return null;
  if (tool === "pin") return clampShape({ shape: "pin", x: b[0], y: b[1] });
  if (tool === "box") {
    const w = Math.abs(b[0] - a[0]);
    const h = Math.abs(b[1] - a[1]);
    if (w < TINY && h < TINY) return clampShape({ shape: "pin", x: a[0], y: a[1] });
    return clampShape({ shape: "box", x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w, h });
  }
  if (tool === "circle") {
    // r is a share of the width; the height's share is r times the aspect.
    const r = Math.hypot(b[0] - a[0], (b[1] - a[1]) / (aspect || 1));
    if (r < TINY) return clampShape({ shape: "pin", x: a[0], y: a[1] });
    return clampShape({ shape: "circle", cx: a[0], cy: a[1], r: Math.min(r, 1) });
  }
  const line = thin(points);
  if (line.length < 2) return clampShape({ shape: "pin", x: a[0], y: a[1] });
  return clampShape({ shape: "path", points: line });
}

/** A shape as SVG in a 0..100 square stretched over the picture, and where its number goes. */
export function drawn(s: Shape, aspect = 1): { d: string; at: Point } {
  const p = (v: number) => Math.round(v * 10000) / 100;
  switch (s.shape) {
    case "pin":
      return { d: "", at: [p(s.x), p(s.y)] };
    case "box":
      return { d: `M${p(s.x)} ${p(s.y)}h${p(s.w)}v${p(s.h)}h${-p(s.w)}Z`, at: [p(s.x), p(s.y)] };
    case "circle": {
      const rx = p(s.r);
      const ry = p(s.r * (aspect || 1));
      return { d: `M${p(s.cx) - rx} ${p(s.cy)}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0`, at: [p(s.cx), p(Math.max(0, s.cy - s.r * (aspect || 1)))] };
    }
    case "path": {
      const [first, ...rest] = s.points;
      return { d: `M${p(first![0])} ${p(first![1])}${rest.map(([x, y]) => `L${p(x)} ${p(y)}`).join("")}`, at: [p(first![0]), p(first![1])] };
    }
  }
}

// ------------------------------------------------------------ picking an element

export const HTML_MOST = 3_000;
/** The styles that say how an element looks, in the order they are given. */
export const STYLE_KEYS = [
  "display",
  "position",
  "width",
  "height",
  "margin",
  "padding",
  "gap",
  "color",
  "background-color",
  "background-image",
  "border",
  "border-radius",
  "box-shadow",
  "opacity",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "text-align",
  "text-transform",
  "flex-direction",
  "justify-content",
  "align-items",
  "grid-template-columns",
  "overflow",
  "z-index",
];
/** Values every element has, not worth naming. */
export const STYLE_EMPTY = ["none", "normal", "auto", "0px", "rgba(0, 0, 0, 0)", "transparent", "static", "visible", "start", "0px none rgb(0, 0, 0)", "1"];
const EMPTY = new Set(STYLE_EMPTY);

/** The styles worth naming: the keys above, leaving out what every element has. */
export function keyStyles(get: (prop: string) => string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of STYLE_KEYS) {
    const v = get(k).trim();
    if (!v || EMPTY.has(v)) continue;
    out[k] = v.length > 200 ? `${v.slice(0, 200)}…` : v;
  }
  return out;
}

const cssIdent = (s: string) => (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`));

/**
 * The isolate a to-do's words and a cell's stand in (md/ownWay.ts) is how they are drawn, never a place of its own: a
 * note is on what holds it, and a note's path neither names it nor counts it, so a path kept before there was one, and
 * one kept since, are the same.
 */
const OWN = "md-own";
const isOwn = (el: Element) => el.classList.contains(OWN);

/** What a note on `el` is on: the item, paragraph or cell round an isolate, else `el` itself. */
export function heldBy(el: Element): Element {
  let at = el;
  while (isOwn(at) && at.parentElement) at = at.parentElement;
  return at;
}
const parentOf = (el: Element): Element | null => (el.parentElement ? heldBy(el.parentElement) : null);
/** An element's children, an isolate's in its place. */
function childrenOf(el: Element): Element[] {
  const kids = Array.from(el.children);
  return kids.some(isOwn) ? kids.flatMap((k) => (isOwn(k) ? childrenOf(k) : [k])) : kids;
}

/**
 * A selector for `el` under `root`: its id when that is unique, else tags and places down from the root. `ids: false`
 * keeps to tags and places alone, for a page whose ids differ where it is drawn (a heading's id carries its view's
 * prefix), so the same selector finds the element in every view of it.
 */
export function selectorOf(el: Element, root: Element, ids = true): string {
  const parts: string[] = [];
  let at: Element | null = heldBy(el);
  while (at && at !== root) {
    if (ids && at.id && root.querySelectorAll(`#${cssIdent(at.id)}`).length === 1) {
      parts.unshift(`#${cssIdent(at.id)}`);
      break;
    }
    const tag = at.tagName.toLowerCase();
    const parent = parentOf(at);
    const same = parent ? childrenOf(parent).filter((c) => c.tagName === at!.tagName) : [];
    parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(at) + 1})` : tag);
    at = parent;
  }
  return parts.join(" > ") || el.tagName.toLowerCase();
}

/** An element's HTML with nothing live in it: no scripts, frames, handlers or script addresses, nor an isolate's tags; long
 *  text cut. */
export function cleanHtml(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  copy.querySelectorAll(`.${OWN}`).forEach((n) => n.replaceWith(...Array.from(n.childNodes)));
  copy.querySelectorAll("script,style,iframe,object,embed,noscript,template").forEach((n) => n.remove());
  for (const n of [copy, ...Array.from(copy.querySelectorAll("*"))]) {
    for (const a of Array.from(n.attributes)) {
      const name = a.name.toLowerCase();
      if (name.startsWith("on") || name === "srcdoc" || name === "style" || /^\s*(javascript|data|vbscript):/i.test(a.value)) n.removeAttribute(a.name);
      else if (a.value.length > 200) n.setAttribute(a.name, `${a.value.slice(0, 200)}…`);
    }
  }
  const html = copy.outerHTML.replace(/\s+/g, " ").trim();
  return html.length > HTML_MOST ? `${html.slice(0, HTML_MOST)}…` : html;
}

/** An element's own words, short, for the agent to find it by. */
export function quoteText(el: Element): string {
  const t = (el.textContent ?? "").replace(/\s+/g, " ").trim();
  return t.length > 200 ? `${t.slice(0, 200)}…` : t;
}

/** One step of a selector's path: a tag, and its place among those of its kind. */
const STEP_OF = /^([a-z][\w-]*)(?::nth-of-type\((\d+)\))?$/i;

/** The first element down `steps` from `from`, as the browser would find it were there no isolates. */
function walk(from: Element, steps: Array<{ tag: string; nth: number }>, i = 0): Element | null {
  const step = steps[i];
  if (!step) return from;
  let n = 0;
  for (const kid of childrenOf(from)) {
    if (kid.tagName.toLowerCase() !== step.tag) continue;
    n += 1;
    if (step.nth && n !== step.nth) continue;
    const found = walk(kid, steps, i + 1);
    if (found || step.nth) return found;
  }
  return null;
}

/** The element a selector from `selectorOf` names under `root`, or none (the page drawn differently, or a bad selector). */
export function elementAt(root: Element, selector: string): Element | null {
  try {
    const parts = selector.split(" > ");
    const from = selector.startsWith("#") ? root.querySelector(parts.shift()!) : root;
    if (!from) return null;
    const steps = parts.map((p) => STEP_OF.exec(p)).map((m) => (m ? { tag: m[1]!.toLowerCase(), nth: Number(m[2] ?? 0) } : null));
    if (steps.every((x) => x !== null)) return walk(from, steps);
    // Not a path of ours: as the browser reads it.
    return selector.startsWith("#") ? root.querySelector(selector) : root.querySelector(`:scope > ${selector}`);
  } catch {
    return null;
  }
}
