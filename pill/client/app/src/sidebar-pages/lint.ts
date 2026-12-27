// The publish-time lint for a Page's bundle (kit: 2), as the app's tests and any client-side check run it, with the 25
// rule ids of the spec (wiki `architecture/sidebar-pages` v2, section 4): the core 12, the structural 6, the SDK's
// `clipboard-api`, then Kit 2's 6 (`kit-api`, `undeclared-port`, `port-escape`, `unlabelled-control`, `status-dot`,
// `drag-only`: the SDK's surface, its typed ports, and what a person needs to use the Page). The hub's `sidebar_page_upsert` names its findings by the same ids (test/sidebar-views-sdk-parity
// checks the two lists are one). test/fixtures/sidebar-pages-lint.json is written to be shared by both. Each finding
// says what to do instead, in words an agent acts on.
//
// It runs in time linear in the bundle: one pass splits it into tags, text, styles and scripts as the HTML parser
// would (an unclosed `<style`, `<script` or `<!--` runs to the end once, never again for each one after it), lines are
// found by binary search, and no rule reports more than a few findings.

import { ICON_NAMES } from "./icons";
import { BUNDLE_MOST } from "./cache";

/** The rule ids, in the spec's order: the core 12, then the structural 6, then the SDK's own, then Kit 2's 6. */
export const RULE_IDS = [
  "raw-color",
  "shadow",
  "gradient",
  "radius",
  "font",
  "emoji",
  "h1",
  "position-fixed",
  "viewport-height",
  "inline-handler",
  "eval",
  "external-url",
  "empty",
  "size",
  "script-src",
  "stylesheet-link",
  "embed",
  "icon",
  "clipboard-api",
  "kit-api",
  "undeclared-port",
  "port-escape",
  "unlabelled-control",
  "status-dot",
  "drag-only",
] as const;
export type Rule = (typeof RULE_IDS)[number];

export interface Finding {
  rule: Rule;
  message: string;
  line: number;
  excerpt: string;
}

/** The most findings one rule reports, and the most in all: enough to act on, never a flood. */
export const MOST_PER_RULE = 5;
export const MOST_FINDINGS = 30;

export const RULES: Record<Rule, string> = {
  "raw-color": "No raw colours: use the kit's tokens (var(--u-text), var(--u-text-2), var(--u-panel), var(--u-step), var(--u-rule), var(--u-fault)). A var() fallback is drawn too: give it none, or another token.",
  shadow: "No shadows: a surface is one tone step (.u-panel, var(--u-step)), never lifted.",
  gradient: "No gradients, in CSS or SVG (<linearGradient>, <radialGradient>): flat tone steps only.",
  radius: "Radii come from the kit: var(--u-r), var(--u-r-s), var(--u-r-pill), or 0, 6px, 8px, 12px, 16px, 999px, 9999px or 50%.",
  font: "Fonts are the kit's: var(--u-sans) or var(--u-mono). No @font-face, @import or other families.",
  emoji: "No emoji in a Page: use <pill-icon name=\"...\"> or words.",
  h1: "No <h1>: the app's bar shows the Page's title. Start sections with .u-h2.",
  "position-fixed": "No position: fixed: use .u-actionbar (sticky) for a bottom bar; the app owns overlays (pill.menu, pill.confirm).",
  "viewport-height": "No 100vh, 100dvh, 100svh or 100lvh: the frame is the viewport; let the page flow, and use var(--u-safe-b) / var(--u-kb) for the bottom.",
  "inline-handler": "No inline on* handlers or javascript: URLs: add listeners in a <script> (the policy runs only the Page's own nonce'd scripts).",
  eval: "No eval, new Function or string timers: write the code out.",
  "external-url": "Nothing from the network and no leaving the Page: no http(s) or // URLs, no meta refresh, no location changes. Inline pictures as data: URIs, read data through window.pill, and change what the Page shows with pill.route.set.",
  empty: "A Page needs content: this bundle is empty, or holds only whitespace, comments and a doctype.",
  size: `A bundle is one index.html of at most ${BUNDLE_MOST} bytes, its pictures inlined as data: URIs.`,
  "script-src": "No script from a URL (<script src>, an SVG <script href>): the bundle is one file; put the script inline.",
  "stylesheet-link": "No <link>: put styles in a <style> block.",
  embed: "No <iframe>, <object>, <embed> or <base> in a Page.",
  icon: `Icons are the kit's: ${ICON_NAMES.join(", ")}.`,
  "clipboard-api": "No navigator.clipboard: a View's frame has an opaque origin, so the browser refuses it (writeText and readText always fail). Copy with pill.clipboard.write(text).",
  "kit-api": "Call only what window.pill has (sidebar_page_guide declares it): there is no pill.fetch, pill.http, pill.shell or pill.window, and a Data Contract is pill.contract.call(slot, op, input?) or pill.contract.subscribe(slot, cb). A variable of the Page's own named pill reads as the SDK too: name it something else.",
  "undeclared-port": "Name a slot the View declares in contracts, as written there: lowercase letters, digits and _, starting with a letter, at most 32 characters.",
  "port-escape": "Read and write through the View's own ports (pill.contract, pill.data, pill.store, pill.actions): never pill.call of view_contract.*, view_offer.*, integration(s).*, secrets.* or sidebar_page.contract_store_* (nor their tool names, view_contract_* and the rest), and never parent/top or postMessage out of the frame.",
  "unlabelled-control": "Name every control: an icon-only button or link takes aria-label (or title); an input, select or textarea takes aria-label, a placeholder, or a <label> round it or for its id.",
  "status-dot": "No status dots: say the state in words with .u-chip (and data-tone), so it reads without colour.",
  "drag-only": "Dragging needs a keyboard way too: give the draggable aria-keyshortcuts and handle keydown, or add a Move control (data-move, an aria-label that says move or reorder, or pill.menu); pill.ui.kanban does both.",
};

/**
 * `window.pill` as the frame makes it (frame.ts, the guide's `declare const pill`): each member, and a namespace's own
 * members (none: a method or a value). The hub's `KIT_API` (sidebar_page_lint.rs) is the same, in the same order.
 */
export const KIT_API: Readonly<Record<string, readonly string[]>> = {
  kit: [],
  ready: [],
  dirty: [],
  saved: [],
  call: [],
  data: ["list", "subscribe"],
  files: ["list", "read", "pick"],
  actions: ["cached", "run", "subscribe"],
  store: ["get", "set", "delete", "subscribe"],
  auth: ["status", "connect", "disconnect", "subscribe"],
  contract: ["call", "subscribe"],
  export: ["csv"],
  clipboard: ["write"],
  route: ["get", "set", "subscribe"],
  open: [],
  menu: [],
  confirm: [],
  select: [],
  toast: [],
  badge: ["set", "clear"],
  discuss: [],
  charts: ["bar", "stackedBar", "line", "sparkline", "render", "readout", "format", "MAX_SERIES"],
  ui: ["num", "windowOf", "shownColumns", "virtualTable", "kanban", "filterBar", "dataGrid", "splitPane", "diffViewer", "timeline"],
  icons: [],
};

/** What `pill.call` must never be handed from a View: the host's own contract, offer, integration and secret calls. */
const PORT_ESCAPES = [
  "view_contract.",
  "view_offer.",
  "integration.",
  "integrations.",
  "secrets.",
  "sidebar_page.contract_store_",
  // The same, by the name a tool gives each: the bridge resolves either.
  "view_contract_",
  "view_offer_",
  "integration_",
  "integrations_",
  "secrets_",
  "sidebar_page_contract_store_",
];

/** A slot's name as the hub holds one (`pill_proto::sidebar_page_slot`). */
const SLOT = /^[a-z][a-z0-9_]{0,31}$/;

export interface LintOpts {
  /** The View's contract slots, when it declares any: a `pill.contract` call names one of them. */
  declaredSlots?: readonly string[];
}

/** `navigator.clipboard`'s own methods, reached through the global `navigator` (`window.navigator` too, `?.` or not). */
export const CLIPBOARD_API = /(?<![\w$])navigator\s*\??\.\s*clipboard\s*\??\.\s*(?:writeText|readText|write|read)(?![\w$])/g;

const COLOR_FN = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\s*\(/i;
const HEX = /#[0-9a-f]{3,8}\b/i;
const NAMED = /(?<![\w-])(red|orange|yellow|green|blue|purple|pink|brown|black|white|gray|grey|cyan|magenta|lime|olive|maroon|navy|teal|aqua|fuchsia|silver|gold|coral|salmon|tomato|crimson|indigo|violet|orangered|darkorange|chocolate|tan|beige|ivory|khaki|lavender|plum|orchid|turquoise|skyblue|steelblue|firebrick|sienna|peru)(?![\w-])/i;
const COLOR_PROPS = /^(?:color|background(?:-color)?|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-color)?|outline(?:-color)?|fill|stroke|stop-color|flood-color|lighting-color|caret-color|accent-color|text-decoration(?:-color)?|column-rule(?:-color)?|scrollbar-color|-webkit-text-fill-color|-webkit-tap-highlight-color)$/i;
const RADIUS_OK = /^(?:0|0px|6px|8px|12px|16px|999px|9999px|50%|var\(--u-r(?:-s|-pill)?\)|inherit|initial|unset|revert)$/i;
const FAMILY_OK = /^(?:var\(--u-(?:sans|mono)\)|inherit|initial|unset|revert|Instrument Sans|JetBrains Mono|ui-sans-serif|ui-monospace|system-ui|sans-serif|monospace)$/i;
/** Words a `font:` shorthand may hold besides its families: styles, weights, stretches, sizes and system fonts. */
const FONT_WORD = /^(?:[\d.]+[a-z%]*|normal|italic|oblique|bold|bolder|lighter|small-caps|(?:ultra-|extra-|semi-)?(?:condensed|expanded)|(?:xx?-)?(?:small|large)|medium|larger|smaller|xxx-large|inherit|initial|unset|revert|caption|icon|menu|message-box|small-caption|status-bar)$/i;
/** An emoji: one drawn as one, a pictograph with VS16, or a keycap's enclosing mark (`1\uFE0F\u20E3`, as the hub's lint). */
const EMOJI = /\p{Extended_Pictographic}\uFE0F|\p{Emoji_Presentation}|\u20E3/u;
/** A colour attribute's values that draw nothing of the Page's own choosing. */
const PAINT_OK = /^(?:|none|currentcolor|transparent|inherit|context-fill|context-stroke|var\(--u-[a-z0-9-]+\)|url\(#[^)]*\))$/i;
const PAINT_ATTRS = new Set(["fill", "stroke", "stop-color", "flood-color", "lighting-color", "color", "bgcolor", "text", "link", "vlink", "alink"]);
const URL_ATTRS = new Set(["src", "href", "xlink:href", "action", "formaction", "srcset", "imagesrcset", "poster", "data", "background", "ping", "cite", "longdesc", "manifest", "codebase", "archive"]);
const WORD_ATTRS = new Set(["title", "aria-label", "alt", "placeholder", "label", "value"]);
const EMBEDS = new Set(["iframe", "object", "embed", "base", "frame", "frameset", "portal", "fencedframe"]);
const GRADIENTS = new Set(["lineargradient", "radialgradient", "meshgradient"]);
/** Elements whose body the parser does not read as markup: the lint passes over it (scripts and styles are read apart). */
const RAW_BODY = new Set(["script", "style", "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext"]);
/** Elements whose body is text, not markup. */
const TEXT_BODY = new Set(["textarea", "title"]);
/** Elements that are not content on their own: a bundle of only these (and text-less) is empty. */
const FRAME_TAGS = new Set(["html", "head", "body", "meta", "title"]);

interface Attr {
  name: string;
  /** The value as written. */
  raw: string;
  /** The value with its character references read. */
  value: string;
  at: number;
}

interface Tag {
  name: string;
  at: number;
  attrs: Attr[];
}

interface Part {
  text: string;
  at: number;
  /** Offsets inside `text` are not offsets in the bundle (a value with its references read): findings point at `at`. */
  fixed?: boolean;
}

interface Parsed {
  tags: Tag[];
  texts: Part[];
  styles: Part[];
  scripts: Part[];
  /** Anything a person would see or the Page would run: an element, or text that is not blank. */
  content: boolean;
  /** The markup in order: start tags, end tags and text (Kit 2's rules read what is inside what). */
  events: Event[];
}

type Event = { kind: "start"; tag: Tag } | { kind: "end"; name: string } | { kind: "text"; text: string };

const NAMED_REFS: Record<string, string> = { colon: ":", tab: "\t", newline: "\n", num: "#", lpar: "(", rpar: ")", quot: '"', apos: "'", amp: "&", lt: "<", gt: ">", sol: "/", period: ".", comma: ",", semi: ";", equals: "=", nbsp: "\u00a0" };

/** Reads the character references in `s` that could hide a colour, a URL or an emoji. */
function decode(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(?:#(\d{1,8})|#[xX]([0-9a-fA-F]{1,7})|([a-zA-Z]{2,8}));?/g, (all, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (dec || hex) {
      const cp = dec ? parseInt(dec, 10) : parseInt(hex!, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : all;
    }
    return NAMED_REFS[name!.toLowerCase()] ?? all;
  });
}

const isSpace = (c: string | undefined) => c === " " || c === "\n" || c === "\t" || c === "\r" || c === "\f";

/**
 * Where a start tag ends: after its `>`. A quote opens a value only after `=`, as the HTML parser reads it, so a stray
 * quote in a name cannot hide the rest of the bundle; an unclosed value runs to the end (the parser drops it all).
 */
function tagEnd(html: string, from: number): number {
  const n = html.length;
  let i = from;
  while (i < n) {
    const c = html[i];
    if (c === ">") return i + 1;
    if (c === "=") {
      i++;
      while (i < n && isSpace(html[i])) i++;
      const q = html[i];
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, i + 1);
        if (close < 0) return n;
        i = close + 1;
      }
      continue;
    }
    i++;
  }
  return n;
}

/** The attributes of the start tag `html[from..end)`, `from` just past its name. */
function attrsOf(html: string, from: number, end: number): Attr[] {
  const out: Attr[] = [];
  let i = from;
  while (i < end) {
    while (i < end && (isSpace(html[i]) || html[i] === "/")) i++;
    if (i >= end || html[i] === ">") break;
    const s = i;
    i++;
    while (i < end && !isSpace(html[i]) && html[i] !== "/" && html[i] !== ">" && html[i] !== "=") i++;
    const name = html.slice(s, i).toLowerCase();
    let j = i;
    while (j < end && isSpace(html[j])) j++;
    let raw = "";
    if (html[j] === "=") {
      j++;
      while (j < end && isSpace(html[j])) j++;
      const q = html[j];
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, j + 1);
        const stop = close < 0 || close >= end ? end : close;
        raw = html.slice(j + 1, stop);
        i = stop + 1;
      } else {
        const v = j;
        while (j < end && !isSpace(html[j]) && html[j] !== ">") j++;
        raw = html.slice(v, j);
        i = j;
      }
    }
    out.push({ name, raw, value: decode(raw), at: s });
  }
  return out;
}

const NAME = /[a-zA-Z][^\s/>]*/y;
const END_NAME = /[a-zA-Z][^\s/>]*/y;

/** One pass over the bundle: its tags, its text, its style and script bodies. */
function parse(html: string): Parsed {
  const lower = html.toLowerCase();
  const n = html.length;
  const out: Parsed = { tags: [], texts: [], styles: [], scripts: [], content: false, events: [] };
  const text = (from: number, to: number, counts = true) => {
    if (to <= from) return;
    const t = html.slice(from, to);
    if (counts && !out.content && /\S/.test(t)) out.content = true;
    out.texts.push({ text: t, at: from });
    out.events.push({ kind: "text", text: t });
  };
  let i = 0;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      text(i, n);
      break;
    }
    text(i, lt);
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    const c = html[lt + 1];
    // A doctype, a CDATA section, a processing instruction or an end tag: passed over to its `>`.
    if (c === "!" || c === "?" || c === "/") {
      const end = html.indexOf(">", lt + 2);
      if (c === "/") {
        END_NAME.lastIndex = lt + 2;
        const m = END_NAME.exec(html);
        if (m && (end < 0 || m.index + m[0].length <= end)) out.events.push({ kind: "end", name: m[0].toLowerCase() });
      }
      i = end < 0 ? n : end + 1;
      continue;
    }
    NAME.lastIndex = lt + 1;
    const m = NAME.exec(html);
    if (!m) {
      text(lt, lt + 1);
      i = lt + 1;
      continue;
    }
    const name = m[0].toLowerCase();
    const nameEnd = lt + 1 + m[0].length;
    const end = tagEnd(html, nameEnd);
    const tag = { name, at: lt, attrs: attrsOf(html, nameEnd, end) };
    out.tags.push(tag);
    out.events.push({ kind: "start", tag });
    if (!FRAME_TAGS.has(name)) out.content = true;
    i = end;
    const selfClosed = html[end - 2] === "/" && html[end - 1] === ">";
    if ((RAW_BODY.has(name) || TEXT_BODY.has(name)) && !selfClosed) {
      const close = lower.indexOf(`</${name}`, end);
      const stop = close < 0 ? n : close;
      if (name === "script") out.scripts.push({ text: html.slice(end, stop), at: end });
      else if (name === "style") out.styles.push({ text: html.slice(end, stop), at: end });
      else if (TEXT_BODY.has(name)) text(end, stop, false);
      i = stop;
    }
  }
  return out;
}

/** CSS with its comments blanked out (offsets kept); an unclosed comment runs to the end. */
function blankComments(css: string): string {
  if (!css.includes("/*")) return css;
  let out = "";
  let i = 0;
  for (;;) {
    const s = css.indexOf("/*", i);
    if (s < 0) {
      out += css.slice(i);
      break;
    }
    out += css.slice(i, s);
    const e = css.indexOf("*/", s + 2);
    const stop = e < 0 ? css.length : e + 2;
    out += " ".repeat(stop - s);
    i = stop;
  }
  return out;
}

const DECL = /(^|[{;\s])(-{0,2}[a-zA-Z][a-zA-Z0-9-]*)\s*:\s*([^;{}]+)/g;

/** Each declaration in some CSS, with its offset. A selector's pseudo-class (`a:hover {`) is not one. */
function declarations(clean: string): { prop: string; value: string; at: number }[] {
  const out: { prop: string; value: string; at: number }[] = [];
  for (const m of clean.matchAll(DECL)) {
    if (clean[m.index! + m[0].length] === "{") continue;
    out.push({ prop: m[2]!.toLowerCase(), value: m[3]!.trim(), at: m.index! + m[1]!.length });
  }
  return out;
}

/** A value with every `var(--name` opening taken out: what is left is the fallbacks (and the rest of the value). */
const unvar = (v: string) => v.replace(/var\(\s*--[a-zA-Z0-9_-]+\s*(?:\)|,)/g, " ");

/** Whether a `font:` shorthand names only the kit's families. */
function fontShorthandOk(v: string): boolean {
  let ok = true;
  const rest = v.replace(/var\(\s*--u-[a-z0-9-]+\s*\)/gi, " ").replace(/"([^"]*)"|'([^']*)'/g, (_, a: string | undefined, b: string | undefined) => {
    if (!FAMILY_OK.test((a ?? b ?? "").trim())) ok = false;
    return " ";
  });
  if (!ok || /var\(/i.test(rest)) return false;
  // Families written out without quotes: what is left of each comma part once its sizes and keywords go.
  return rest
    .split(",")
    .map((f) => f.split(/[\s/]+/).filter((w) => w && !FONT_WORD.test(w)).join(" "))
    .every((f) => !f || FAMILY_OK.test(f));
}

/** The lines `html` starts each of, for finding a line by binary search. */
function lineStarts(html: string): number[] {
  const out = [0];
  for (let i = html.indexOf("\n"); i >= 0; i = html.indexOf("\n", i + 1)) out.push(i + 1);
  return out;
}

const LOCATION = /\blocation\s*(?:\.\s*(?:reload|assign|replace)\s*\(|(?:\.\s*(?:href|pathname|search|protocol|host|hostname|port|origin))?\s*=(?!=))/g;

/** Whether the `location` at `at` in `js` is the document's own (not a property of something else, not a new name). */
function ownLocation(js: string, at: number): boolean {
  const before = js.slice(Math.max(0, at - 40), at);
  if (/\b(?:let|const|var)\s+$/.test(before)) return false;
  return !/[\w$.]\s*$/.test(before) || /\b(?:window|self|globalThis|document)\s*\.\s*$/.test(before);
}

/** Lints a Page's `index.html`. An empty list is a Page the kit accepts. */
export function lintPage(html: string, opts: LintOpts = {}): Finding[] {
  const found: Finding[] = [];
  const seen = new Set<string>();
  const per = new Map<Rule, number>();
  const starts = lineStarts(html);
  const lineOf = (at: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const done = () => found.length >= MOST_FINDINGS;
  const full = (rule: Rule) => done() || (per.get(rule) ?? 0) >= MOST_PER_RULE;
  const add = (rule: Rule, at: number, excerpt: string, extra = "") => {
    if (full(rule)) return;
    const line = lineOf(at);
    const ex = excerpt.trim().slice(0, 120);
    const key = `${rule}:${line}:${ex}`;
    if (seen.has(key)) return;
    seen.add(key);
    per.set(rule, (per.get(rule) ?? 0) + 1);
    found.push({ rule, message: extra ? `${RULES[rule]} ${extra}` : RULES[rule], line, excerpt: ex });
  };
  const result = () => found.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));

  const bytes = new TextEncoder().encode(html).length;
  if (bytes > BUNDLE_MOST) add("size", 0, `${bytes} bytes`);

  const doc = parse(html);
  if (!doc.content) add("empty", 0, html.trim().slice(0, 120) || "(nothing)");

  // CSS: each style block, and each style attribute (its references read).
  const css: Part[] = [...doc.styles];
  for (const t of doc.tags) for (const a of t.attrs) if (a.name === "style") css.push({ text: a.value, at: a.at, fixed: true });
  for (const part of css) {
    if (done()) return result();
    const clean = blankComments(part.text);
    const where = (i: number) => (part.fixed ? part.at : part.at + i);
    const fontAt = clean.search(/@font-face\b|@import\b/i);
    if (fontAt >= 0) add("font", where(fontAt), clean.slice(fontAt, fontAt + 12));
    for (const m of clean.matchAll(/url\(\s*["']?\s*\/\/[^)\s"']*/gi)) {
      if (full("external-url")) break;
      add("external-url", where(m.index!), m[0]);
    }
    for (const d of declarations(clean)) {
      if (done()) return result();
      const at = where(d.at);
      const v = d.value.replace(/!important\s*$/i, "").trim();
      const said = `${d.prop}: ${v}`;
      const fallbacks = unvar(v);
      if (!full("shadow") && ((/^(?:box-shadow|-webkit-box-shadow|text-shadow)$/.test(d.prop) && !/^none$/i.test(v)) || (d.prop === "filter" && /drop-shadow\s*\(/i.test(v)))) add("shadow", at, said);
      if (!full("gradient") && /(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i.test(v)) add("gradient", at, said);
      if (!full("radius") && /^border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius$/.test(d.prop) && !v.split(/\s+\/\s+|\s+/).every((x) => RADIUS_OK.test(x))) add("radius", at, said);
      if (!full("font") && d.prop === "font-family" && !v.split(",").every((f) => FAMILY_OK.test(f.trim().replace(/^(["'])(.*)\1$/, "$2")))) add("font", at, said);
      if (!full("font") && d.prop === "font" && !fontShorthandOk(v)) add("font", at, said);
      if (!full("position-fixed") && d.prop === "position" && /^fixed$/i.test(v)) add("position-fixed", at, said);
      if (!full("viewport-height") && /(?:^|[\s(,*+/-])100[dsl]?vh\b/i.test(v)) add("viewport-height", at, said);
      if (!full("emoji") && d.prop === "content" && EMOJI.test(decode(v))) add("emoji", at, said);
      if (!full("raw-color") && (HEX.test(fallbacks) || COLOR_FN.test(fallbacks) || ((COLOR_PROPS.test(d.prop) || d.prop.startsWith("--")) && NAMED.test(fallbacks)))) add("raw-color", at, said);
    }
  }

  // Tags and their attributes.
  for (const t of doc.tags) {
    if (done()) return result();
    if (t.name === "h1") add("h1", t.at, "<h1>");
    if (GRADIENTS.has(t.name)) add("gradient", t.at, `<${t.name}>`);
    if (t.name === "link") add("stylesheet-link", t.at, "<link>");
    if (EMBEDS.has(t.name)) add("embed", t.at, `<${t.name}>`);
    if (t.name === "pill-icon") {
      const n = t.attrs.find((a) => a.name === "name")?.value ?? "";
      if (!ICON_NAMES.includes(n)) add("icon", t.at, `<pill-icon name="${n}">`, n ? `No icon named "${n}".` : "Name the icon.");
    }
    if (t.name === "meta" && t.attrs.some((a) => a.name === "http-equiv" && a.value.trim().toLowerCase() === "refresh")) add("external-url", t.at, '<meta http-equiv="refresh">');
    for (const a of t.attrs) {
      if (a.name.length > 2 && a.name.startsWith("on")) add("inline-handler", a.at, a.name);
      // The URL parser drops tabs and newlines, and leading spaces and controls: so does this.
      if (/^(?:javascript|vbscript):/i.test(a.value.replace(/[\u0000- ]+/g, ""))) add("inline-handler", a.at, `${a.name}="${a.raw}"`);
      if (t.name === "script" && (a.name === "src" || a.name === "href" || a.name === "xlink:href")) add("script-src", t.at, `<script ${a.name}>`);
      if (PAINT_ATTRS.has(a.name) && !PAINT_OK.test(a.value.trim())) add("raw-color", a.at, `${a.name}=${a.raw}`);
      if (URL_ATTRS.has(a.name) && !/^\s*data:/i.test(a.value) && !/https?:\/\//i.test(a.raw) && /(?:^|[\s,])(?:[a-zA-Z][a-zA-Z0-9+.-]*:)?\/\//.test(a.value)) add("external-url", a.at, `${a.name}="${a.raw}"`);
      if (WORD_ATTRS.has(a.name) && EMOJI.test(a.value)) add("emoji", a.at, a.value.slice(0, 40));
    }
  }

  for (const s of doc.scripts) {
    if (done()) return result();
    const scan = (rule: Rule, re: RegExp) => {
      for (const m of s.text.matchAll(re)) {
        if (full(rule)) break;
        add(rule, s.at + m.index!, m[0]);
      }
    };
    scan("eval", /\beval\s*\(|\bnew\s+Function\s*\(|(?<![\w$.])Function\s*\(\s*["'`]|\bset(?:Timeout|Interval)\s*\(\s*["'`]/g);
    scan("position-fixed", /position\s*[:=]\s*["'`]?fixed\b/g);
    scan("viewport-height", /\b100[dsl]?vh\b/g);
    scan("shadow", /(?:boxShadow|textShadow)\s*=|(?:box|text)-shadow\s*:/g);
    scan("gradient", /(?:linear|radial|conic)-gradient\s*\(|create(?:Linear|Radial|Conic)Gradient\s*\(/g);
    scan("clipboard-api", CLIPBOARD_API);
    for (const m of s.text.matchAll(LOCATION)) {
      if (full("external-url")) break;
      if (ownLocation(s.text, m.index!)) add("external-url", s.at + m.index!, m[0]);
    }
  }

  for (const m of html.matchAll(/\bhttps?:\/\/[^\s"'<>)]+/gi)) {
    if (full("external-url")) break;
    // An XML namespace names a vocabulary; nothing is fetched from it.
    if (/^https?:\/\/www\.w3\.org\//i.test(m[0])) continue;
    add("external-url", m.index!, m[0]);
  }

  for (const t of doc.texts) {
    if (full("emoji")) break;
    const text = decode(t.text);
    const m = EMOJI.exec(text);
    if (m) add("emoji", t.at, text.slice(Math.max(0, m.index - 20), m.index + 20));
  }

  if (!done()) kit2(doc, add, opts.declaredSlots);

  return result();
}

/** The spec's name for {@link lintPage}. */
export const lintHtml = lintPage;


/**
 * A script with its comments blanked and, unless `keepStrings`, what is inside its string literals ('…', "…", `…`,
 * escapes read) blanked too: the same length, every line break kept, so an offset in it is the same offset in the
 * script. The hub's `blank_js` reads alike.
 */
function blankJs(js: string, keepStrings: boolean): string {
  const out: string[] = [];
  const blank = (c: string) => out.push(c === "\n" ? "\n" : " ");
  const n = js.length;
  let i = 0;
  while (i < n) {
    const c = js[i]!;
    if (c === "/" && js[i + 1] === "/") {
      while (i < n && js[i] !== "\n") blank(js[i++]!);
      continue;
    }
    if (c === "/" && js[i + 1] === "*") {
      // The `*` that opens it never closes it: `/*/` is still open.
      blank(c);
      blank(js[i + 1]!);
      i += 2;
      let star = false;
      while (i < n) {
        const d = js[i++]!;
        blank(d);
        if (star && d === "/") break;
        star = d === "*";
      }
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      out.push(c);
      i++;
      while (i < n) {
        const d = js[i++]!;
        if (d === c) {
          out.push(d);
          break;
        }
        if (d === "\n" && c !== "`") {
          out.push("\n");
          break;
        }
        if (keepStrings) out.push(d);
        else blank(d);
        if (d === "\\" && i < n) {
          const e = js[i++]!;
          if (keepStrings && e !== "\n") out.push(e);
          else blank(e);
        }
      }
      continue;
    }
    out.push(c);
    i++;
  }
  return out.join("");
}

const isJsIdent = (c: string | undefined) => c !== undefined && /[A-Za-z0-9_$]/.test(c);
const isJsSpace = (c: string | undefined) => c === " " || c === "\n" || c === "\t" || c === "\r" || c === "\f" || c === "\v";

/** The member a script reaches after `at` (`.name` or `?.name`, spaces round the dot): its name and where it ends. */
function memberAfter(code: string, at: number): { name: string; end: number } | null {
  let i = at;
  while (i < code.length && isJsSpace(code[i])) i++;
  if (code[i] === "?" && code[i + 1] === ".") i++;
  if (code[i] !== ".") return null;
  i++;
  while (i < code.length && isJsSpace(code[i])) i++;
  const start = i;
  if (!/[A-Za-z_$]/.test(code[i] ?? "")) return null;
  while (i < code.length && isJsIdent(code[i])) i++;
  return { name: code.slice(start, i), end: i };
}

/** The object a name at `at` is reached through (`object.name`, spaces round the dot): its name and start; null: bare. */
function objectBefore(code: string, at: number): { name: string; start: number } | null {
  let i = at;
  while (i > 0 && isJsSpace(code[i - 1])) i--;
  if (i === 0 || code[i - 1] !== ".") return null;
  i--;
  if (i > 0 && code[i - 1] === "?") i--;
  while (i > 0 && isJsSpace(code[i - 1])) i--;
  const end = i;
  while (i > 0 && isJsIdent(code[i - 1])) i--;
  return { name: code.slice(i, end), start: i };
}

/** Whether a name at `at` is the global window's own: bare, or reached through a bare `window`, `self` or `globalThis`. */
function throughGlobal(code: string, at: number): boolean {
  const o = objectBefore(code, at);
  return !o || (/^(?:window|self|globalThis)$/.test(o.name) && !objectBefore(code, o.start));
}

/** The string literal a call whose `(` follows `from` is handed first, as written; null when it is no plain literal. */
function firstLiteral(raw: string, code: string, from: number): string | null {
  let i = from;
  while (i < code.length && isJsSpace(code[i])) i++;
  if (code[i] !== "(") return null;
  i++;
  while (i < raw.length && isJsSpace(raw[i])) i++;
  const q = raw[i];
  if (q !== '"' && q !== "'" && q !== "`") return null;
  const close = raw.indexOf(q, i + 1);
  if (close < 0) return null;
  const lit = raw.slice(i + 1, close);
  if (lit.includes("\\") || lit.includes("\n") || lit.includes("${")) return null;
  return lit;
}

/** A run of CSS declarations that draws a dot: a width and a height of 12px or less, and a round border-radius. */
function dotStyle(decls: string): boolean {
  const small = (v: string) => {
    const m = /^(\d[\d.]*)px$/.exec(v);
    if (!m || (m[1]!.match(/\./g)?.length ?? 0) > 1) return false;
    const n = Number(m[1]);
    return n > 0 && n <= 12;
  };
  let width = false;
  let height = false;
  let round = false;
  for (const d of decls.split(";")) {
    const colon = d.indexOf(":");
    if (colon < 0) continue;
    const prop = d.slice(0, colon).trim().toLowerCase();
    const value = d.slice(colon + 1).trim().toLowerCase().replace(/(?:!important)+$/, "").trim();
    if (prop === "width") width = small(value);
    else if (prop === "height") height = small(value);
    else if (prop === "border-radius") round = value === "50%" || value === "999px" || value === "9999px";
  }
  return width && height && round;
}

interface Control {
  name: "button" | "a";
  at: number;
  labelled: boolean;
  named: boolean;
  icon: boolean;
}

interface DotTag {
  name: string;
  at: number;
  classes: string[];
  inline: boolean;
  hidden: boolean;
  empty: boolean;
}

/**
 * Kit 2's six rules, as the hub's `Kit2` reads them: the SDK's surface and its ports (each script), the controls a
 * person needs named, status dots, and dragging with no keyboard way. Each finding points where the hub's does.
 */
function kit2(doc: Parsed, add: (rule: Rule, at: number, excerpt: string) => void, declaredSlots?: readonly string[]): void {
  // The page's own classes that draw a dot: a rule whose selectors are each one class alone.
  const dotClasses = new Set<string>();
  for (const part of doc.styles) {
    const css = blankComments(part.text);
    let from = 0;
    for (let i = 0; i < css.length; i++) {
      const c = css[i];
      if (c === "{") {
        let end = i + 1;
        while (end < css.length && css[end] !== "{" && css[end] !== "}") end++;
        if (css[end] === "}" && dotStyle(css.slice(i + 1, end))) {
          for (const sel of css.slice(from, i).split(",")) {
            const m = /^\.([A-Za-z_-][A-Za-z0-9_-]*)$/.exec(sel.trim());
            if (m) dotClasses.add(m[1]!);
          }
        }
        from = i + 1;
      } else if (c === "}" || c === ";") from = i + 1;
    }
  }

  // Scripts: what of window.pill they reach, their ports, their ways out of the frame, how they drag.
  let moveControl = false;
  let keydown = false;
  const dragstarts: number[] = [];
  const later: [Rule, number, string][] = [];
  for (const s of doc.scripts) {
    const raw = s.text;
    const code = blankJs(raw, false);
    for (let at = code.indexOf("pill"); at >= 0; at = code.indexOf("pill", at + 1)) {
      // The global pill: bare, or window.pill, self.pill, globalThis.pill; never another object's.
      if ((at > 0 && isJsIdent(code[at - 1])) || !throughGlobal(code, at)) continue;
      if (isJsIdent(code[at + 4])) continue;
      const m = memberAfter(code, at + 4);
      if (!m) continue;
      const inner = Object.prototype.hasOwnProperty.call(KIT_API, m.name) ? KIT_API[m.name]! : null;
      if (!inner) {
        later.push(["kit-api", s.at + at, `pill.${m.name}`]);
        continue;
      }
      if (m.name === "menu") moveControl = true;
      if (m.name === "call") {
        const tool = firstLiteral(raw, code, m.end);
        if (tool !== null && PORT_ESCAPES.some((p) => tool.startsWith(p))) later.push(["port-escape", s.at + at, `pill.call("${tool}")`]);
        continue;
      }
      if (!inner.length) continue;
      const n = memberAfter(code, m.end);
      if (!n) continue;
      if (!inner.includes(n.name)) {
        later.push(["kit-api", s.at + at, `pill.${m.name}.${n.name}`]);
        continue;
      }
      if (m.name === "contract") {
        const slot = firstLiteral(raw, code, n.end);
        if (slot !== null && (!SLOT.test(slot) || (declaredSlots !== undefined && !declaredSlots.includes(slot)))) later.push(["undeclared-port", s.at + at, `pill.contract.${n.name}("${slot}")`]);
      }
    }
    for (let at = code.indexOf("postMessage"); at >= 0; at = code.indexOf("postMessage", at + 1)) {
      if (isJsIdent(code[at + "postMessage".length])) continue;
      const o = objectBefore(code, at);
      if (!o) continue;
      const escapes = o.name === "parent" ? throughGlobal(code, o.start) : o.name === "top" ? !objectBefore(code, o.start) : false;
      if (escapes) later.push(["port-escape", s.at + o.start, `${o.name}.postMessage`]);
    }
    for (let at = code.indexOf("top"); at >= 0; at = code.indexOf("top", at + 1)) {
      if ((at > 0 && isJsIdent(code[at - 1])) || isJsIdent(code[at + 3])) continue;
      const o = objectBefore(code, at);
      if (o && /^(?:window|self|globalThis)$/.test(o.name) && !objectBefore(code, o.start)) later.push(["port-escape", s.at + at, `${o.name}.top`]);
    }
    const lower = blankJs(raw, true).toLowerCase();
    if (lower.includes("keydown")) keydown = true;
    for (let at = lower.indexOf("dragstart"); at >= 0; at = lower.indexOf("dragstart", at + 1)) dragstarts.push(s.at + at);
  }

  // The markup, in order.
  const controls: Control[] = [];
  let labelDepth = 0;
  const labelFor = new Set<string>();
  const inputs: { at: number; name: string; id: string }[] = [];
  let pending: DotTag | null = null;
  const dots: DotTag[] = [];
  const draggables: number[] = [];
  const marks: [Rule, number, string][] = [];
  const settle = (empty: boolean) => {
    if (!pending) return;
    pending.empty = empty;
    if (pending.empty || pending.hidden) dots.push(pending);
    pending = null;
  };
  const close = () => {
    const c = controls.pop();
    if (!c) return;
    if (c.icon && !c.named && !c.labelled) marks.push(["unlabelled-control", c.at, `<${c.name}>`]);
    const outer = controls[controls.length - 1];
    if (outer) {
      outer.named ||= c.named;
      outer.icon ||= c.icon;
    }
  };
  for (const ev of doc.events) {
    if (ev.kind === "text" && !/\S/.test(decode(ev.text))) continue;
    if (ev.kind === "end" && pending && (pending as DotTag).name === ev.name) settle(true);
    else settle(false);
    if (ev.kind === "text") {
      const top = controls[controls.length - 1];
      if (top) top.named = true;
      continue;
    }
    if (ev.kind === "end") {
      if (ev.name === "label") labelDepth = Math.max(0, labelDepth - 1);
      else if (controls[controls.length - 1]?.name === ev.name) close();
      continue;
    }
    const t = ev.tag;
    const value = (name: string) => t.attrs.find((a) => a.name === name)?.value;
    const said = (name: string) => /\S/.test(value(name) ?? "");
    const top = controls[controls.length - 1];
    if (top) {
      if (t.name === "svg" || t.name === "pill-icon") top.icon = true;
      // A name inside it names it: aria-label, alt or aria-labelledby on anything, a kit icon's label, an SVG's title.
      if (said("aria-label") || said("alt") || said("aria-labelledby") || (t.name === "pill-icon" && said("label")) || (t.name === "svg" && said("title"))) top.named = true;
    }
    if (t.name === "label") {
      labelDepth++;
      const target = (value("for") ?? "").trim();
      if (target) labelFor.add(target);
    }
    const labelled = said("aria-label") || said("aria-labelledby") || said("title");
    if (t.name === "button" || (t.name === "a" && value("href") !== undefined)) controls.push({ name: t.name === "button" ? "button" : "a", at: t.at, labelled, named: false, icon: false });
    const field = t.name === "input" ? !/^(?:hidden|submit|button|reset)$/.test((value("type") ?? "").trim().toLowerCase()) : t.name === "select" || t.name === "textarea";
    if (field && !labelled && !said("placeholder") && labelDepth === 0) inputs.push({ at: t.at, name: t.name, id: (value("id") ?? "").trim() });
    const classes = (value("class") ?? "").split(/\s+/).filter(Boolean);
    const dotNamed = classes.some((c) => /status-dot|dot-indicator|state-dot/.test(c.toLowerCase()));
    if (dotNamed || value("data-dot") !== undefined) marks.push(["status-dot", t.at, `<${t.name}>`]);
    else if (t.name === "span" || t.name === "i" || t.name === "div") {
      const inline = dotStyle(value("style") ?? "");
      const hidden = (value("aria-hidden") ?? "").trim().toLowerCase() === "true";
      if (inline || classes.length) pending = { name: t.name, at: t.at, classes, inline, hidden, empty: false };
    }
    if ((value("draggable") ?? "").trim().toLowerCase() === "true" && !said("aria-keyshortcuts")) draggables.push(t.at);
    const label = value("aria-label");
    if ((label !== undefined && label.split(/[^A-Za-z]+/).some((w) => /^(?:move|reorder)/i.test(w))) || value("data-move") !== undefined) moveControl = true;
  }
  settle(false);
  while (controls.length) close();
  for (const f of inputs) if (!f.id || !labelFor.has(f.id)) marks.push(["unlabelled-control", f.at, `<${f.name}>`]);
  for (const d of dots) if (d.inline || d.classes.some((c) => dotClasses.has(c))) marks.push(["status-dot", d.at, `<${d.name}>`]);
  if (!moveControl) for (const at of draggables) marks.push(["drag-only", at, 'draggable="true"']);
  if (!keydown) for (const at of dragstarts) marks.push(["drag-only", at, "dragstart"]);
  for (const [rule, at, excerpt] of [...marks, ...later]) add(rule, at, excerpt);
}
