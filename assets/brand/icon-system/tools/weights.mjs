// Every line weight the app's stylesheets put on an icon. One weight is the system's (`--ic-w`, and `--ic-w-s` at 14px
// and under): a number of a rule's own is how an icon goes back to 1.6 beside its neighbours' 2.
// `audit-icons.mjs --check-coverage` holds each to `inventory/icon-weights.json`.

import { each, tagEnd } from "./drawings.mjs";

/** The classes an icon is drawn by, whatever else it is called. */
const BASE = ["ic", "u-ic", "ab-i", "pdfe-ic", "onb-ic", "vw-ic", "bi"];
/** The tokens, and what each is: a fallback says the same number, and only `design/icon-system.css` sets one. */
const TOKENS = { "--ic-w": "2", "--ic-w-s": "2.25" };
const HOME = "design/icon-system.css";
/** An icon's insides: a rule on one is a rule on the icon it stands in. */
const PART = /^(?:use|g|path|rect|circle|ellipse|line|polyline|polygon)$/;

/**
 * The classes `source` (TSX) puts on an icon: every one on an `<Ic>`, and on an `<svg>` that takes an icon's own class.
 * An icon called only by a name of its own (`<Ic class="u-mp-place-i">`) is found by that name in the stylesheets.
 */
export function iconClasses(sources) {
  const out = new Set(BASE);
  for (const t of sources)
    for (const m of t.matchAll(/<(Ic|svg)(?=[\s/>])/g)) {
      const tag = t.slice(m.index, tagEnd(t, m.index)), at = tag.search(/\sclass=/);
      if (at < 0) continue;
      const said = /^\sclass=(["'])(.*?)\1/s.exec(tag.slice(at));
      const words = (said ? [said[2]] : [...braced(tag, tag.indexOf("{", at)).matchAll(/(["'])(.*?)\1|`([^`]*)`/gs)].flatMap((q) => (q[2] ?? `${q[3].replace(/\$\{[^}]*\}/g, " ")} ${[...q[3].matchAll(/(["'])(.*?)\1/g)].map((s) => s[2]).join(" ")}`)))
        .join(" ").split(/\s+/).filter((w) => /^-?[a-z_][\w-]*$/i.test(w) && !/^[ih]-/.test(w));
      if (m[1] === "Ic" || words.some((w) => BASE.includes(w))) for (const w of words) out.add(w);
    }
  return out;
}
/** What the brace at `at` holds, to the one that closes it. */
function braced(t, at) {
  let depth = 0;
  for (let i = at; i >= 0 && i < t.length; i++) if (t[i] === "{") depth++;
    else if (t[i] === "}" && --depth === 0) return t.slice(at + 1, i);
  return "";
}

/** Each declaration of a stylesheet (its comments out), with the selector it is under, rules inside rules said whole. */
function declarations(css) {
  const out = [], stack = [];
  let from = 0, round = 0, quote = "";
  const say = (to) => {
    const [, name, value] = /^\s*(-{0,2}[\w-]+)\s*:\s*([\s\S]*?)\s*$/.exec(css.slice(from, to)) ?? [];
    const under = stack.filter((s) => !s.startsWith("@"));
    if (name && under.length) out.push({ name, value, selector: under.reduce((a, b) => (b.includes("&") ? b.replaceAll("&", `:is(${a})`) : `:is(${a}) ${b}`)) });
  };
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === "\\") i++;
    else if (quote) c === quote && (quote = "");
    else if (c === '"' || c === "'") quote = c;
    else if (c === "(") round++;
    else if (c === ")") round--;
    else if (round > 0) continue;
    else if (c === "{") stack.push(css.slice(from, i).replace(/\s+/g, " ").trim()), (from = i + 1);
    else if (c === ";") say(i), (from = i + 1);
    else if (c === "}") say(i), stack.pop(), (from = i + 1);
  }
  return out;
}

/** A selector's compounds, first to last: `.a > .b:is(.c, .d) svg` is `.a`, `.b:is(.c, .d)`, `svg`. */
function compounds(selector) {
  const out = [""];
  let depth = 0;
  for (const c of selector) {
    if ("([".includes(c)) depth++;
    if (")]".includes(c)) depth--;
    if (!depth && /[\s>+~]/.test(c)) out.at(-1) && out.push("");
    else out[out.length - 1] += c;
  }
  return out.filter(Boolean);
}
/** The plain compounds one stands for: itself without its brackets, and each a `:is()` or `:where()` in it names. What a `:not()` or a `:has()` names it is not. */
function plainly(compound) {
  const out = [];
  let bare = "";
  for (let i = 0; i < compound.length; i++) {
    if (!"([".includes(compound[i])) {
      bare += compound[i];
      continue;
    }
    const from = i;
    for (let depth = 0; i < compound.length; i++) if ("([".includes(compound[i])) depth++;
      else if (")]".includes(compound[i]) && --depth === 0) break;
    if (/:(?:is|where)$/.test(bare)) for (const s of each(compound.slice(from + 1, i))) out.push(...plainly(compounds(s).at(-1) ?? ""));
  }
  return [bare, ...out];
}
/** Whether one selector (no commas) draws on an icon. Another company's mark (`.int-ic`) is none of ours. */
function onIcon(selector, icons) {
  const all = compounds(selector).map(plainly);
  const named = (bare) => /^pill-icon\b/.test(bare) || [...bare.matchAll(/\.(-?[\w-]+)/g)].some(([, c]) => icons.has(c));
  const last = all.at(-1) ?? [];
  if (last.some((b) => /\.int-ic(?![\w-])/.test(b))) return false;
  if (last.some((b) => named(b) || /^(?:svg|\*)(?![\w-])/.test(b))) return true;
  return last.some((b) => PART.test(b.replace(/:.*$/, ""))) && all.slice(0, -1).some((c) => c.some(named));
}

const tight = (s) => s.replace(/\s+/g, " ").replace(/\s*([>+~,])\s*/g, "$1").trim();
const right = (value) => {
  const v = value.replace(/\s*!important$/, "");
  if (v === "inherit") return true;
  const m = /^var\(\s*(--ic-w(?:-s)?)\s*(?:,\s*([^\s)]+)\s*)?\)$/.exec(v);
  return !!m && (m[2] === undefined || m[2] === TOKENS[m[1]]);
};
/**
 * The weights `css` (its comments out) puts on an icon that are not the system's: `{ file, selector, name, value }`, one
 * for each selector of a rule. A token set again anywhere but its home is one too, since it says a weight by another name.
 */
export function weightsIn(file, css, icons) {
  if (!/stroke-width|--ic-w/.test(css)) return [];
  return declarations(css).flatMap(({ name, value, selector }) => {
    if (name in TOKENS) return file.endsWith(HOME) && selector === ":root" && value === TOKENS[name] ? [] : [{ file, selector: tight(selector), name, value }];
    if (name !== "stroke-width" || right(value)) return [];
    return each(selector).filter((s) => onIcon(s, icons)).map((s) => ({ file, selector: tight(s), name, value }));
  });
}

/** The weights `allowed` does not cover, and its entries that cover nothing now: `file`, `selector`, `weight` and `why`. */
export function weigh(all, allowed) {
  const left = new Set(all), wrong = [];
  for (const e of allowed) {
    const hits = all.filter((w) => w.file === e.file && w.selector === tight(e.selector) && w.name === "stroke-width" && w.value === e.weight);
    const what = `${e.file}: ${e.selector} at ${e.weight}`;
    if (!e.why) wrong.push(`${what}: says no why`);
    if (!hits.length) wrong.push(`${what}: is not there now, so its entry goes`);
    for (const w of hits) left.delete(w);
  }
  return { escaped: [...left], wrong };
}
