// A custom plugin's icon (`icon_svg`, the SVG its manifest names, kept by the hub when the plugin was added), read as
// data so it is drawn declaratively like a built-in's (`icons.gen.ts`): nothing is ever set as HTML. It is held to the
// allowlist `tools/gen-integrations-roster.mjs` holds the built-ins to (the root `<svg>`, `<g>` folded into its shapes,
// and the geometric shapes alone, each attribute named and its value checked). Its paints are the same: none, the
// text's colour (`currentColor`, so a black mark reads in dark and light alike) or a brand's own colour as hex
// (`#F38020`) or numeric `rgb()`/`rgba()`, kept as it is. Three allowances for an icon a member drew in any editor:
//   - its own `viewBox` (four numbers, a width and a height above 0), or one made from its `width` and `height`, so a
//     16 or 32 grid scales cleanly; none at all reads as the built-ins' 24;
//   - `transparent` reads as `none`, and `currentcolor` or `NONE` in any case as the roster says them; a root's
//     `width` and `height` may say `px`;
//   - what draws nothing is dropped, never kept and never drawn: an `id`, a `class`, `width`, `height`, `version`,
//     `xmlns:xlink`, `xml:space`, `data-*`, and a `<title>` or `<desc>` with only words in it.
// Anything else (a script, a style, a foreignObject, an image, a link, an event handler, an entity, a `url(...)`, a
// `var(...)`, a colour by name) refuses the whole icon: the caller shows the default one. Each text is read once and kept.

import type { IconDef, IconNode, IconShape } from "./icons.gen";

/** A built-in's icon as data, or a plugin's with its own `viewBox` (left out: `0 0 24 24`). */
export interface PluginIconDef extends IconDef {
  readonly viewBox?: string;
}

/** The most an icon's text may hold: the hub's own limit (`PLUGIN_ICON_MOST`), refused at that size or over. */
export const PLUGIN_ICON_MOST = 8 * 1024;

const SHAPES: readonly IconShape[] = ["path", "rect", "circle", "line", "polyline", "polygon", "ellipse"];
const NUM = /^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
// The roster's own paints (`tools/gen-integrations-roster.mjs` PAINT, byte for byte): none, currentColor, hex,
// numeric rgb()/rgba().
export const PAINT = /^(?:none|currentColor|#[0-9a-fA-F]{3,4}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\))$/;
/** A number in a transform: digits, one point at most, no exponent (the hub's `is_transform`). */
const PLAIN = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;
/**
 * `rotate(...)`, `translate(...)`, `scale(...)` and `matrix(...)`, one or more, each of one to six plain numbers. Read
 * once from its start to its end, never by one pattern over the whole: a long one that is wrong at its end would have
 * such a pattern try every way of splitting it, and hold the page while it did.
 */
function isTransform(text: string): boolean {
  if (!text || /[^a-z\d.,()\- \t\r\n]/.test(text)) return false;
  const OPEN = /\s*(?:rotate|translate|scale|matrix)\(/y;
  let at = 0;
  do {
    OPEN.lastIndex = at;
    if (!OPEN.test(text)) return false;
    const from = OPEN.lastIndex;
    const end = text.indexOf(")", from);
    if (end < 0) return false;
    // A comma at either end leaves an empty one, which is no number.
    const numbers = text.slice(from, end).trim().split(/[\s,]+/);
    if (numbers.length > 6 || !numbers.every((n) => PLAIN.test(n))) return false;
    at = end + 1;
  } while (text.slice(at).trim());
  return true;
}
const POINTS = /^[\d\s.,eE+-]+$/;

type Rule = RegExp | "paint" | ((value: string) => boolean);
const PRESENT: Readonly<Record<string, Rule>> = {
  fill: "paint",
  stroke: "paint",
  "stroke-width": NUM,
  "stroke-linecap": /^(?:butt|round|square)$/,
  "stroke-linejoin": /^(?:miter|round|bevel)$/,
  "stroke-miterlimit": NUM,
  "fill-rule": /^(?:nonzero|evenodd)$/,
  "clip-rule": /^(?:nonzero|evenodd)$/,
  opacity: NUM,
  "fill-opacity": NUM,
  "stroke-opacity": NUM,
};
const GEOMETRY: Readonly<Record<IconShape, Readonly<Record<string, Rule>>>> = {
  path: { d: /^[\d\s.,eE+\-MmLlHhVvCcSsQqTtAaZz]+$/ },
  rect: { x: NUM, y: NUM, width: NUM, height: NUM, rx: NUM, ry: NUM },
  circle: { cx: NUM, cy: NUM, r: NUM },
  ellipse: { cx: NUM, cy: NUM, rx: NUM, ry: NUM },
  line: { x1: NUM, y1: NUM, x2: NUM, y2: NUM },
  polyline: { points: POINTS },
  polygon: { points: POINTS },
};
// A group's opacity is never folded into its shapes (each would fade alone, overlaps showing through): refused.
const { opacity: _o, "fill-opacity": _fo, "stroke-opacity": _so, ...FOLDABLE } = PRESENT;
const GROUP: Readonly<Record<string, Rule>> = { ...FOLDABLE, transform: isTransform };
/** A root's size: a number, in pixels or none (the viewBox decides how it is drawn). */
const SIZE = /^(?:\d+\.?\d*|\.\d+)(?:px)?$/;
const ROOT: Readonly<Record<string, Rule>> = { xmlns: /^http:\/\/www\.w3\.org\/2000\/svg$/, viewBox: /^[\d\s.,eE+-]+$/, width: SIZE, height: SIZE, ...PRESENT };
/** Attributes that draw nothing, dropped wherever they are. */
const INERT = new Set(["id", "class", "version", "xmlns:xlink", "xml:space", "baseProfile", "x", "y"]);
const INERT_ROOT_ONLY = new Set(["x", "y"]);

class Refused extends Error {}

/** A `viewBox` of four numbers, its width and height above 0, as one plain string; else null. */
function readViewBox(raw: string | undefined, width?: string, height?: string): string | null {
  if (raw === undefined) {
    const w = Number(width?.replace(/px$/, ""));
    const h = Number(height?.replace(/px$/, ""));
    if (width !== undefined && height !== undefined && w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h)) return `0 0 ${w} ${h}`;
    return "0 0 24 24";
  }
  const parts = raw.trim().split(/[\s,]+/);
  if (parts.length !== 4 || !parts.every((p) => NUM.test(p))) return null;
  const [x = NaN, y = NaN, w = NaN, h = NaN] = parts.map(Number);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
  return `${x} ${y} ${w} ${h}`;
}

/** `text` as data, or why it is refused (thrown). */
function parse(text: string): PluginIconDef {
  const fail = (why: string): never => {
    throw new Refused(why);
  };
  if (text.length >= PLUGIN_ICON_MOST) fail("too big");
  const src = text
    .replace(/^\uFEFF/, "")
    .replace(/^\s*<\?xml[^?]*\?>/, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  if (/<!|<\?|&/.test(src)) fail("a doctype, a processing instruction or an entity");
  const TAG = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"<>]*"|'[^'<>]*'))*)\s*(\/?)>/y;
  const ATTR = /\s+([^\s=/>]+)\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)')/g;
  const attrsOf = (raw: string, allowed: Readonly<Record<string, Rule>>, tag: string, root = false): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const m of raw.matchAll(ATTR)) {
      const k = m[1] ?? "";
      const val = (m[2] ?? m[3] ?? "").trim();
      // Own keys alone: `constructor`, `__proto__` and the like are names an icon may not use, never rules.
      const rule = Object.hasOwn(allowed, k) ? allowed[k] : null;
      if (!rule) {
        if ((INERT.has(k) && (root || !INERT_ROOT_ONLY.has(k))) || /^data-[\w-]+$/.test(k)) continue;
        fail(`<${tag}> may not carry ${k}`);
      }
      if (k in out) fail(`<${tag}> carries ${k} twice`);
      if (rule === "paint") {
        // An editor's `currentcolor` or `None` is the same paint, said as the roster says it.
        const said = /^currentcolor$/i.test(val) ? "currentColor" : /^none$/i.test(val) ? "none" : val;
        if (PAINT.test(said)) out[k] = said;
        else if (/^transparent$/i.test(val)) out[k] = "none";
        else fail(`<${tag} ${k}> is not a paint it may hold`);
        continue;
      }
      if (!(typeof rule === "function" ? rule(val) : (rule as RegExp).test(val))) fail(`<${tag} ${k}> is not a value it may hold`);
      out[k] = val;
    }
    return out;
  };
  let at = 0;
  let root: Record<string, string> | null = null;
  let closed = false;
  const groups: Record<string, string>[] = [];
  const nodes: IconNode[] = [];
  while (at < src.length) {
    const ws = /\s*/y;
    ws.lastIndex = at;
    ws.exec(src);
    at = ws.lastIndex;
    if (at >= src.length) break;
    if (closed) fail("something after </svg>");
    if (src[at] !== "<") fail("text in an icon");
    TAG.lastIndex = at;
    const m = TAG.exec(src);
    if (!m) fail("a tag it cannot read");
    at = TAG.lastIndex;
    const end = m![1] ?? "";
    const tag = m![2] ?? "";
    const raw = m![3] ?? "";
    const self = m![4] ?? "";
    if (end) {
      if (raw.trim() || self) fail(`</${tag}> with attributes`);
      if (tag === "g" && groups.length) groups.pop();
      else if (tag === "svg" && root && !groups.length) closed = true;
      else fail(`</${tag}> closes nothing it opened`);
      continue;
    }
    if (tag === "svg") {
      if (root) fail("an <svg> inside the icon");
      root = attrsOf(raw, ROOT, tag, true);
      if (self) closed = true;
      continue;
    }
    if (!root) fail(`<${tag}> before <svg>`);
    // A title or a description: words alone, never drawn.
    if (tag === "title" || tag === "desc") {
      if (raw.trim()) fail(`<${tag}> with attributes`);
      if (self) continue;
      const words = new RegExp(`[^<]*</${tag}\\s*>`, "y");
      words.lastIndex = at;
      if (!words.exec(src)) fail(`<${tag}> holds more than words`);
      at = words.lastIndex;
      continue;
    }
    if (tag === "g") {
      const own = attrsOf(raw, GROUP, tag);
      const up = groups.at(-1) ?? {};
      const merged = { ...up, ...own };
      if (up.transform && own.transform) merged.transform = `${up.transform} ${own.transform}`;
      if (!self) groups.push(merged);
      continue;
    }
    if (!(SHAPES as readonly string[]).includes(tag)) fail(`<${tag}> is not a shape an icon may draw`);
    const shape = tag as IconShape;
    const own = attrsOf(raw, { ...PRESENT, ...GEOMETRY[shape], transform: isTransform }, tag);
    const up = groups.at(-1) ?? {};
    const merged = { ...up, ...own };
    if (up.transform && own.transform) merged.transform = `${up.transform} ${own.transform}`;
    nodes.push([shape, merged]);
    if (!self) {
      const close = new RegExp(`\\s*</${tag}\\s*>`, "y");
      close.lastIndex = at;
      if (!close.exec(src)) fail(`<${tag}> holds something`);
      at = close.lastIndex;
    }
  }
  if (!root) fail("no <svg>");
  if (!closed || groups.length) fail("an element left open");
  if (!nodes.length) fail("no shape");
  const { xmlns: _ns, viewBox: rawBox, width, height, ...attrs } = root!;
  const viewBox = readViewBox(rawBox, width, height);
  if (!viewBox) fail("a viewBox it cannot read");
  return viewBox === "0 0 24 24" ? { attrs, nodes } : { attrs, nodes, viewBox: viewBox! };
}

/** The texts read so far, each to its icon or null: at most `KEPT`, the oldest let go first. */
const read = new Map<string, PluginIconDef | null>();
const KEPT = 128;

/**
 * A plugin's icon (`icon_svg`) as data to draw, or null when it has none or it is refused (the caller draws the default
 * icon). Read once per text: a thread scrolled or drawn again never reads an icon twice.
 */
export function parsePluginIcon(svg: string | null | undefined): PluginIconDef | null {
  if (typeof svg !== "string" || !svg.trim()) return null;
  const was = read.get(svg);
  if (was !== undefined) return was;
  let def: PluginIconDef | null;
  try {
    def = parse(svg);
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    def = null;
  }
  const oldest = read.size >= KEPT ? read.keys().next().value : undefined;
  if (oldest !== undefined) read.delete(oldest);
  read.set(svg, def);
  return def;
}

/**
 * An icon read, written again as the hub keeps a View's own (`page_icon_svg`): its shapes alone, what its groups said on
 * each. That is the text held to `PLUGIN_ICON_MOST` there, so a small file of many groups may be too long once written.
 */
export function pluginIconSvg(def: PluginIconDef): string {
  const tag = (name: string, attrs: Readonly<Record<string, string>>, end: string) => `<${name}${Object.entries(attrs).map(([k, v]) => ` ${k}="${v}"`).join("")}${end}`;
  return `${tag("svg", { xmlns: "http://www.w3.org/2000/svg", viewBox: def.viewBox ?? "0 0 24 24", ...def.attrs }, ">")}${def.nodes.map(([shape, attrs]) => tag(shape, attrs, "/>")).join("")}</svg>`;
}
