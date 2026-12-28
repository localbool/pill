// A brand guide's blocks on a wiki page, read from plain fenced text: a palette's swatches (` ```palette `,
// ` ```swatch `), a type scale's styles (` ```typography `, ` ```type-scale `) and a gallery of the wiki's own pictures
// (` ```gallery `). Each is written as key-value lines or as JSON. Pure: what `brandBlocks.tsx` draws, and what it
// refuses (a colour it can't read, a CSS value that could be anything but the one value, a picture from anywhere but
// the wiki).

import { wikiAssetOf } from "../md/imageRef";
import { t } from "../i18n/t";
import "../i18n/catalogs/en/wiki";

// ------------------------------------------------------------------ colour

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`/`rgba()` and `hsl()`/`hsla()`; null for anything else. */
export function parseColor(text: string): Rgba | null {
  const s = text.trim().toLowerCase();
  if (s.length > 64) return null;
  let m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (m) {
    let h = m[1]!;
    if (h.length <= 4) h = [...h].map((c) => c + c).join("");
    const n = (i: number) => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? Math.round((n(6) / 255) * 1000) / 1000 : 1 };
  }
  const num = String.raw`(-?\d*\.?\d+)`;
  const sep = String.raw`\s*[,\s]\s*`;
  const alpha = String.raw`(?:\s*[,/]\s*(\d*\.?\d+)(%)?)?`;
  m = new RegExp(String.raw`^rgba?\(\s*${num}(%)?${sep}${num}(%)?${sep}${num}(%)?${alpha}\s*\)$`).exec(s);
  if (m) {
    const ch = (v: string, pct?: string) => clamp(Math.round(pct ? (Number(v) * 255) / 100 : Number(v)), 0, 255);
    const a = m[7] === undefined ? 1 : clamp(m[8] ? Number(m[7]) / 100 : Number(m[7]), 0, 1);
    return { r: ch(m[1]!, m[2]), g: ch(m[3]!, m[4]), b: ch(m[5]!, m[6]), a };
  }
  m = new RegExp(String.raw`^hsla?\(\s*${num}(?:deg)?${sep}${num}%${sep}${num}%${alpha}\s*\)$`).exec(s);
  if (m) {
    const h = (((Number(m[1]) % 360) + 360) % 360) / 360;
    const sat = clamp(Number(m[2]) / 100, 0, 1);
    const l = clamp(Number(m[3]) / 100, 0, 1);
    const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat;
    const p = 2 * l - q;
    const hue = (t: number) => {
      const u = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
      if (u < 1 / 6) return p + (q - p) * 6 * u;
      if (u < 1 / 2) return q;
      if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
      return p;
    };
    const ch = (t: number) => Math.round((sat === 0 ? l : hue(t)) * 255);
    const a = m[4] === undefined ? 1 : clamp(m[5] ? Number(m[4]) / 100 : Number(m[4]), 0, 1);
    return { r: ch(h + 1 / 3), g: ch(h), b: ch(h - 1 / 3), a };
  }
  return null;
}

const hex2 = (n: number) => n.toString(16).padStart(2, "0").toUpperCase(); // taste-skill-ignore: two hex digits a channel, a colour's own notation
/** `#RRGGBB`, with `AA` after it when it is not opaque. */
export const toHex = (c: Rgba): string => `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}${c.a < 1 ? hex2(Math.round(c.a * 255)) : ""}`;
export const toRgb = (c: Rgba): string => (c.a < 1 ? `rgb(${c.r} ${c.g} ${c.b} / ${c.a})` : `rgb(${c.r} ${c.g} ${c.b})`);
export function toHsl(c: Rgba): string {
  const r = c.r / 255;
  const g = c.g / 255;
  const b = c.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  const out = `${Math.round(h * 360)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
  return c.a < 1 ? `hsl(${out} / ${c.a})` : `hsl(${out})`;
}

/** WCAG 2.x relative luminance. */
export function luminance(c: Rgba): number {
  const ch = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
}

/** A colour seen over another: a see-through one mixed with what is under it. */
const over = (fg: Rgba, bg: Rgba): Rgba => ({
  r: Math.round(fg.r * fg.a + bg.r * (1 - fg.a)),
  g: Math.round(fg.g * fg.a + bg.g * (1 - fg.a)),
  b: Math.round(fg.b * fg.a + bg.b * (1 - fg.a)),
  a: 1,
});

/** The WCAG contrast ratio of text `fg` on `bg`, from 1 to 21, unrounded: WCAG grades the ratio itself. */
export function contrast(fg: Rgba, bg: Rgba): number {
  const base = over(bg, { r: 255, g: 255, b: 255, a: 1 });
  const a = luminance(over(fg, base));
  const b = luminance(base);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * A ratio as it is shown: cut, never rounded, to two places, so a ratio just short of a grade never reads as one
 * (4.4993 is `4.49`, not `4.50`). The tiny nudge keeps a ratio that is exactly `n.nn` from reading one lower.
 */
export const ratioWords = (ratio: number): string => (Math.floor(ratio * 100 + 1e-9) / 100).toFixed(2);

/** What a ratio passes for body text, from the ratio itself: AAA from 7, AA from 4.5, AA for large text only from 3. */
export type Grade = "AAA" | "AA" | "AA Large" | "Fail";
export const grade = (ratio: number): Grade => (ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : ratio >= 3 ? "AA Large" : "Fail");

const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };

// ------------------------------------------------------------------ key-value blocks

/** A block of `key: value` lines; `head`: a first line with no key (a name). */
interface Kv {
  head: string;
  kv: Map<string, string>;
}

/** A `key: value` line, read from its trimmed words: a bullet, a short key, `:` or `=`, its value. */
const KEY = /^[-*]?[ \t]*([A-Za-z][A-Za-z0-9 _-]{0,30}?)[ \t]*[:=][ \t]*(.*)$/;
/** A line longer than this is never a key and a value: only a block's name, cut short. */
const LINE_MOST = 2048;

/**
 * Key-value lines in blocks: a blank line, or a key a block already has (a second `name:`), starts the next. A line
 * that is not `key: value` is the block's name when it comes first, else the next block's. Keys are lowercase, with
 * spaces and underscores as dashes.
 */
function kvBlocks(body: string, known: ReadonlySet<string>): Kv[] {
  const out: Kv[] = [];
  let cur: Kv = { head: "", kv: new Map() };
  const next = (): Kv => {
    if (cur.head || cur.kv.size) out.push(cur);
    cur = { head: "", kv: new Map() };
    return cur;
  };
  for (const raw of body.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("//")) {
      next();
      continue;
    }
    const m = line.length <= LINE_MOST ? KEY.exec(line) : null;
    const key = m ? m[1]!.trim().toLowerCase().replace(/[\s_]+/g, "-") : "";
    if (m && known.has(key)) {
      const at = cur.kv.has(key) || (key === "name" && !!cur.head) ? next() : cur;
      at.kv.set(key, m[2]!.trim());
    } else {
      const at = cur.head || cur.kv.size ? next() : cur;
      at.head = line.slice(0, LINE_MOST).replace(/^[-*][ \t]+/, "").replace(/:$/, "").trim();
    }
  }
  next();
  return out;
}

/** JSON, when the block is written as JSON: an array, or an object holding one under `key`. */
function jsonItems(body: string, key: string): Record<string, unknown>[] | null {
  const t = body.trim();
  if (!t.startsWith("[") && !t.startsWith("{")) return null;
  let v: unknown;
  try {
    v = JSON.parse(t);
  } catch {
    return null;
  }
  const list = Array.isArray(v) ? v : v && typeof v === "object" && Array.isArray((v as Record<string, unknown>)[key]) ? (v as Record<string, unknown[]>)[key] : null;
  return list ? list.filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)) : null;
}

const text = (v: unknown, most = 200) => (typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, most) : "");
const first = (o: Record<string, unknown> | Map<string, string>, ...keys: string[]) => {
  for (const k of keys) {
    const v = o instanceof Map ? o.get(k) : o[k];
    if (text(v)) return text(v, 400);
  }
  return "";
};

// ------------------------------------------------------------------ palette

/** A CSS custom property's name, as a token is written: `--brand-ink`. */
const TOKEN = /^--[A-Za-z0-9_-]{1,64}$/;

export interface Swatch {
  name: string;
  color: Rgba;
  hex: string;
  rgb: string;
  hsl: string;
  /** Its CSS token, when it names one. */
  token: string;
  usage: string;
  /** The colour text on it is checked against: the one it names, else white or black, whichever reads better. */
  on: { hex: string; words: string; ratio: number; grade: Grade };
}

export interface Palette {
  swatches: Swatch[];
  /** Entries that named no colour the app reads, by what they said. */
  skipped: string[];
  /** Swatches past the most shown (`PALETTE_MOST`), not drawn. */
  more: number;
}

/** The most swatches, type styles and gallery pictures a block shows. */
export const PALETTE_MOST = 64;
export const TYPE_MOST = 32;
export const GALLERY_MOST = 48;

const PALETTE_KEYS = new Set(["name", "color", "colour", "hex", "value", "rgb", "hsl", "token", "var", "css", "usage", "use", "note", "notes", "on", "against"]);

function swatchOf(name: string, value: string, token: string, usage: string, on: string): Swatch | null {
  const color = parseColor(value);
  if (!color) return null;
  const tok = token.trim();
  const pair = parseColor(on);
  let against: Swatch["on"];
  if (pair) {
    const ratio = contrast(pair, color);
    against = { hex: toHex(pair), words: t("wiki.brand.textOf", { hex: toHex(pair) }), ratio, grade: grade(ratio) };
  } else {
    const w = contrast(WHITE, color);
    const b = contrast(BLACK, color);
    against = w >= b ? { hex: "#FFFFFF", words: t("wiki.brand.white"), ratio: w, grade: grade(w) } : { hex: "#000000", words: t("wiki.brand.black"), ratio: b, grade: grade(b) };
  }
  return { name: name || toHex(color), color, hex: toHex(color), rgb: toRgb(color), hsl: toHsl(color), token: TOKEN.test(tok) ? tok : "", usage, on: against };
}

/** A colour written in a swatch's line: `#…` or `rgb(…)`/`hsl(…)`. */
const COLOR_IN = /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?)\([^)]*\)/gi;
/** The longest line read as one swatch. */
const SWATCH_LINE_MOST = 512;

/**
 * One line, one swatch: `Ink #121311 --ink | Body text`, or `Ink: #121311`. The first colour written after which the
 * rest of the line reads as an optional token and an optional `|`, `—`, `–` or ` - ` and its usage; the words before
 * it, less any `:` or spaces, are its name. Read piece by piece: no pattern runs over the whole line.
 */
function swatchLine(line: string): { name: string; value: string; token: string; usage: string } | null {
  if (line.length > SWATCH_LINE_MOST) return null;
  for (const m of line.matchAll(COLOR_IN)) {
    const after = line.slice(m.index + m[0].length);
    let rest = after.trimStart();
    // Whether spaces come before what follows: ` - ` needs them, as a dash in a word is no separator.
    let spaced = rest.length < after.length;
    const tok = /^--[A-Za-z0-9_-]+/.exec(rest)?.[0] ?? "";
    if (tok) {
      const t = rest.slice(tok.length);
      rest = t.trimStart();
      spaced = rest.length < t.length;
    }
    let usage = "";
    if (rest) {
      const c = rest[0];
      const sep = c === "|" || c === "—" || c === "–" || (c === "-" && spaced && rest.length > 1 && /\s/.test(rest[1]!));
      if (!sep) continue;
      usage = rest.slice(1).trim();
    }
    let end = m.index;
    while (end > 0 && (line[end - 1] === ":" || /\s/.test(line[end - 1]!))) end--;
    return { name: line.slice(0, end), value: m[0], token: tok, usage };
  }
  return null;
}

/** A palette block's swatches, from key-value lines, one-line swatches, or JSON. */
export function parsePalette(body: string): Palette {
  const swatches: Swatch[] = [];
  const skipped: string[] = [];
  const json = jsonItems(body, "colors") ?? jsonItems(body, "swatches");
  if (json) {
    for (const o of json) {
      const value = first(o, "hex", "color", "colour", "value", "rgb", "hsl");
      const s = swatchOf(first(o, "name", "label"), value, first(o, "token", "var", "css"), first(o, "usage", "use", "note", "notes"), first(o, "on", "against"));
      if (s) swatches.push(s);
      else skipped.push(first(o, "name", "label") || value || t("wiki.brand.unnamed"));
    }
    return { swatches: swatches.slice(0, PALETTE_MOST), skipped, more: Math.max(0, swatches.length - PALETTE_MOST) };
  }
  for (const b of kvBlocks(body, PALETTE_KEYS)) {
    const value = first(b.kv, "hex", "color", "colour", "value", "rgb", "hsl");
    if (!value && b.head && !b.kv.size) {
      // A swatch on one line.
      const m = swatchLine(b.head);
      const s = m ? swatchOf(m.name.replace(/^[-*]\s+/, "").trim(), m.value, m.token, m.usage, "") : null;
      if (s) swatches.push(s);
      else skipped.push(b.head.slice(0, 60));
      continue;
    }
    const s = swatchOf(first(b.kv, "name") || b.head, value, first(b.kv, "token", "var", "css"), first(b.kv, "usage", "use", "note", "notes"), first(b.kv, "on", "against"));
    if (s) swatches.push(s);
    else skipped.push(first(b.kv, "name") || b.head || value || t("wiki.brand.unnamed"));
  }
  return { swatches: swatches.slice(0, PALETTE_MOST), skipped, more: Math.max(0, swatches.length - PALETTE_MOST) };
}

// ------------------------------------------------------------------ typography

export interface TypeStyle {
  /** What the style is for: `Display`, `Body`, `Caption`. */
  role: string;
  /** CSS for the specimen, each value checked to be only what it says. */
  css: { "font-family"?: string; "font-weight"?: string; "font-size"?: string; "line-height"?: string; "letter-spacing"?: string; "font-style"?: string; "text-transform"?: string };
  /** The values as a person reads them, in order: family, weight, size / line height, tracking. */
  specs: string[];
  sample: string;
  usage: string;
  /** Values that were not taken, by their key. */
  refused: string[];
}

const TYPE_KEYS = new Set(["role", "name", "family", "font", "font-family", "weight", "font-weight", "size", "font-size", "line-height", "leading", "lh", "tracking", "letter-spacing", "style", "font-style", "transform", "case", "text-transform", "sample", "text", "example", "usage", "use", "note"]);

/** A font family list: names, quoted or not, separated by commas; nothing CSS could read as anything else. */
export function safeFamily(v: string): string | null {
  const t = v.trim();
  if (!t || t.length > 200) return null;
  if (/url\s*\(|expression|[;{}<>\\()@!]|\/\*|var\s*\(/i.test(t)) return null;
  const names = t.split(",").map((n) => n.trim());
  // An unquoted name may start with a dash, as a vendor's does (`-apple-system`).
  const name = /^(?:"[A-Za-z0-9 _.-]{1,60}"|'[A-Za-z0-9 _.-]{1,60}'|-?[A-Za-z][A-Za-z0-9 _-]{0,59})$/;
  return names.every((n) => name.test(n)) ? names.join(", ") : null;
}

/** A weight: 1 to 1000, or a keyword. */
export function safeWeight(v: string): string | null {
  const t = v.trim().toLowerCase();
  if (/^(normal|bold|lighter|bolder)$/.test(t)) return t;
  const n = Number(t);
  return /^\d{1,4}$/.test(t) && n >= 1 && n <= 1000 ? String(n) : null;
}

/** A length within bounds: a number with one of `units` (a bare number taken in `bare`), never a function or keyword. */
function safeLength(v: string, units: readonly string[], lo: number, hi: number, bare: string | null): string | null {
  const m = /^(-?\d*\.?\d+)\s*([a-z%]*)$/i.exec(v.trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2]!.toLowerCase();
  if (!Number.isFinite(n)) return null;
  if (!unit) return bare === null ? null : n >= lo && n <= hi ? `${n}${bare}` : null;
  if (!units.includes(unit)) return null;
  // Bounds are in px; a relative unit is held to them at 16px.
  const px = unit === "px" ? n : unit === "pt" ? (n * 4) / 3 : unit === "%" ? (n / 100) * 16 : n * 16;
  return px >= lo && px <= hi ? `${n}${unit}` : null;
}

export const safeSize = (v: string) => safeLength(v, ["px", "rem", "em", "pt", "%"], 6, 200, "px");
export function safeLineHeight(v: string): string | null {
  const t = v.trim().toLowerCase();
  if (t === "normal") return t;
  const n = Number(t);
  if (/^\d*\.?\d+$/.test(t)) return n >= 0.5 && n <= 4 ? String(n) : null;
  return safeLength(t, ["px", "rem", "em", "%"], 6, 320, null);
}
export function safeTracking(v: string): string | null {
  const t = v.trim().toLowerCase();
  if (t === "normal" || t === "0") return t;
  return safeLength(t, ["em", "px", "rem"], -8, 16, null);
}

/** `48px/56px`, `48/1.1`: a size and a line height together. */
const SIZE_LH = /^\s*([^/\s]+)\s*\/\s*(\S+)\s*$/;

/** A type scale's styles (`styles`), from key-value blocks (a role on the first line or as `role:`) or JSON; `more`: those past `TYPE_MOST`, not shown. */
export function parseTypography(body: string): { styles: TypeStyle[]; more: number } {
  const items: Array<Record<string, unknown> | Map<string, string>> = [];
  const heads: string[] = [];
  const json = jsonItems(body, "styles") ?? jsonItems(body, "scale");
  if (json) {
    for (const o of json) {
      items.push(o);
      heads.push("");
    }
  } else {
    for (const b of kvBlocks(body, TYPE_KEYS)) {
      items.push(b.kv);
      heads.push(b.head);
    }
  }
  const more = Math.max(0, items.length - TYPE_MOST);
  const styles = items.slice(0, TYPE_MOST).map((o, i) => {
    const refused: string[] = [];
    const css: TypeStyle["css"] = {};
    const specs: string[] = [];
    const take = (key: keyof TypeStyle["css"], said: string, ok: string | null) => {
      if (!said) return;
      if (ok === null) refused.push(key);
      else css[key] = ok;
    };
    let size = first(o, "size", "font-size");
    let lh = first(o, "line-height", "leading", "lh");
    const both = SIZE_LH.exec(size);
    if (both && !lh) {
      size = both[1]!;
      // `48/56`: both in pixels, as type scales are written.
      lh = /^\d+$/.test(both[2]!) && Number(both[2]) > 4 ? `${both[2]}px` : both[2]!;
    }
    const family = first(o, "family", "font", "font-family");
    take("font-family", family, safeFamily(family));
    const weight = first(o, "weight", "font-weight");
    take("font-weight", weight, safeWeight(weight));
    take("font-size", size, safeSize(size));
    take("line-height", lh, safeLineHeight(lh));
    const tracking = first(o, "tracking", "letter-spacing");
    take("letter-spacing", tracking, safeTracking(tracking));
    const style = first(o, "style", "font-style").toLowerCase();
    take("font-style", style, /^(normal|italic|oblique)$/.test(style) ? style : null);
    const tt = first(o, "transform", "case", "text-transform").toLowerCase();
    take("text-transform", tt, /^(none|uppercase|lowercase|capitalize)$/.test(tt) ? tt : null);
    if (css["font-family"]) specs.push(css["font-family"].split(",")[0]!.replace(/["']/g, ""));
    if (css["font-weight"]) specs.push(css["font-weight"]);
    if (css["font-size"]) specs.push(css["line-height"] ? `${css["font-size"]} / ${css["line-height"]}` : css["font-size"]);
    else if (css["line-height"]) specs.push(t("wiki.brand.lineHeight", { value: css["line-height"] }));
    if (css["letter-spacing"] && css["letter-spacing"] !== "normal" && css["letter-spacing"] !== "0") specs.push(t("wiki.brand.tracking", { value: css["letter-spacing"] }));
    if (css["font-style"] && css["font-style"] !== "normal") specs.push(css["font-style"]);
    if (css["text-transform"] && css["text-transform"] !== "none") specs.push(css["text-transform"]);
    const role = first(o, "role", "name") || heads[i] || t("wiki.brand.style", { n: i + 1 });
    return { role: role.slice(0, 80), css, specs, sample: (first(o, "sample", "text", "example") || role).slice(0, 200), usage: first(o, "usage", "use", "note"), refused };
  });
  return { styles, more };
}

// ------------------------------------------------------------------ gallery

export type Verdict = "do" | "dont" | null;

export interface Figure {
  /** The wiki picture it shows: `pill-wiki-asset://was_…`. */
  src: string;
  alt: string;
  caption: string;
  verdict: Verdict;
}

export interface Gallery {
  columns: 2 | 3;
  figures: Figure[];
  /** Pictures that are not the wiki's own (a web address, a file, anything else): never fetched, only counted. */
  refused: number;
  /** Pictures past `GALLERY_MOST`, not shown. */
  more: number;
}

const verdictOf = (v: string): Verdict => {
  const t = v.trim().toLowerCase().replace(/[’`]/g, "'");
  if (/^(do|yes|good)$/.test(t)) return "do";
  if (/^(don't|dont|do not|no|bad|avoid)$/.test(t)) return "dont";
  return null;
};

/**
 * A gallery's figures: a picture a line (`![alt](pill-wiki-asset://was_… "caption") do`, or
 * `pill-wiki-asset://was_… | caption | don't`, a `Do:`/`Don't:` before either), `columns: 2` or `3`, or JSON. Only
 * the wiki's own pictures are taken; any other source is refused and never fetched.
 */
export function parseGallery(body: string): Gallery {
  const figures: Figure[] = [];
  let refused = 0;
  let columns: 2 | 3 = 3;
  const add = (src: string, alt: string, caption: string, verdict: Verdict) => {
    const asset = wikiAssetOf(src);
    if (!asset) return void refused++;
    figures.push({ src: `pill-wiki-asset://${asset}`, alt: alt.trim().slice(0, 300), caption: caption.trim().slice(0, 300), verdict });
  };
  const t = body.trim();
  if (t.startsWith("{") || t.startsWith("[")) {
    let v: unknown;
    try {
      v = JSON.parse(t);
    } catch {
      v = null;
    }
    const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    if (Number(o.columns) === 2) columns = 2;
    for (const it of jsonItems(t, "items") ?? jsonItems(t, "figures") ?? []) {
      add(first(it, "src", "image", "asset"), first(it, "alt"), first(it, "caption"), verdictOf(first(it, "verdict", "badge", "kind")));
    }
    return { columns, figures: figures.slice(0, GALLERY_MOST), refused, more: Math.max(0, figures.length - GALLERY_MOST) };
  }
  for (const raw of body.replace(/\r\n?/g, "\n").split("\n")) {
    let line = raw.trim().replace(/^[-*]\s+/, "");
    if (!line) continue;
    // A picture's line is short: a longer one is no picture, counted with the rest refused.
    if (line.length > LINE_MOST) {
      refused++;
      continue;
    }
    const col = /^columns?\s*[:=]\s*(\d)\s*$/i.exec(line);
    if (col) {
      columns = col[1] === "2" ? 2 : 3;
      continue;
    }
    let verdict: Verdict = null;
    const lead = /^(do|don['’]?t|do not)\s*:\s*/i.exec(line);
    if (lead) {
      verdict = verdictOf(lead[1]!);
      line = line.slice(lead[0].length);
    }
    const img = /^!\[([^\]]*)\]\(\s*(\S+?)(?:\s+"([^"]*)")?\s*\)\s*(.*)$/.exec(line);
    if (img) {
      const rest = img[4]!.trim();
      add(img[2]!, img[1]!, img[3] ?? "", verdict ?? verdictOf(rest));
      continue;
    }
    const parts = line.split("|").map((p) => p.trim());
    add(parts[0] ?? "", "", parts[1] ?? "", verdict ?? verdictOf(parts[2] ?? ""));
  }
  return { columns, figures: figures.slice(0, GALLERY_MOST), refused, more: Math.max(0, figures.length - GALLERY_MOST) };
}
