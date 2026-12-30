// What keeps a Mermaid diagram on a wiki page from reaching anywhere but the app, beside the frame it is drawn in.
// The boundary is the frame (`diagramFrame.ts`): Mermaid runs only in a sandboxed, opaque-origin page (not `srcdoc`) whose
// own policy blocks every load but `data:` pictures, so whatever a diagram might have fetched never leaves the device.
// Mermaid 13 fetches nothing itself (12 did, for some diagrams), but no list of words can be shown to catch every way a
// drawing might be made to; so the checks here are defence in depth, never the guard itself:
// a diagram whose words plainly reach elsewhere (an address, a stylesheet's way to load, markup that loads, a picture
// shape, a participant's properties, YAML anchors in a shape's data, an escape or URL-punctuation entity that could
// spell one) is not drawn and shows its source (`refusal`, read before Mermaid is even loaded); tabs are spaces and
// line breaks `\n` before Mermaid reads it (`plainSource`), so no address hides a tab the URL parser would drop; the settings a diagram
// could change for itself are locked (`SECURE`); and the SVG the frame sends back is cleaned once more before it is
// shown as a picture (`cleanSvg`): anything that could load, run or link elsewhere taken out, and under reduced motion
// anything that moves held still.
// And what a diagram is called for whoever cannot see it (`diagramTitle`).
// Pure: `refusal`, `plainSource` and `diagramTitle` read text only; `cleanSvg` works on a parsed drawing, with the
// DOM's own calls.

import { t } from "../i18n/t";
import "../i18n/catalogs/en/wiki";

/**
 * The settings no diagram may change with its own `%%{init: …}%%` or front matter (Mermaid's `secure`): the ones Mermaid
 * keeps for whoever runs it (said here too, so a later Mermaid cannot open one), pictures in labels and the schemes a link
 * may have among them; then every one that could bring back HTML labels, restyle the drawing with a stylesheet of its
 * own, or change how it looks and is laid out from what the app chose.
 */
export const SECURE = [
  "secure",
  "securityLevel",
  "startOnLoad",
  "maxTextSize",
  "suppressErrorRendering",
  "maxEdges",
  "limits",
  "measurer",
  "deterministic",
  "idPrefix",
  "output",
  "linkSchemes",
  "imageLabels",
  "htmlLabels",
  "flowchart",
  "sequence",
  "class",
  "state",
  "er",
  "gantt",
  "journey",
  "themeCSS",
  "themeVariables",
  "fontFamily",
  "altFontFamily",
  "theme",
  "darkMode",
  "look",
  "layout",
  "groupTitlePosition",
] as const;

/** The most a diagram's words may run to (Mermaid's own `maxTextSize`): a longer one is not drawn. */
export const DIAGRAM_MOST = 50_000;

/**
 * The most lines between nodes a diagram may have: one with more is not drawn. It is Mermaid 12's own number, which that
 * held flowcharts alone to; Mermaid 13 holds nearly every kind that joins one thing to another to it (a class,
 * sequence, state, entity, requirement, C4, block, architecture, Sankey, Cynefin or event model diagram too).
 */
export const EDGES_MOST = 500;

/** Markup that loads, runs or embeds something, as a diagram's label could write it. */
const TAGS = /<\/?(?:img|image|svg|use|foreignobject|script|iframe|frame|object|embed|link|style|video|audio|source|track|picture|feimage|meta|base|input|form|math|template)\b/;

/**
 * Entities that could spell an address's punctuation (`&colon;`, `&sol;`, `&#47;`…). Everyday ones (`&lt;`, `&gt;`,
 * `&quot;`, `&amp;`, `&nbsp;`) and an `&` between names (`A-->B&C;`) are left alone.
 */
const ENTITY = /&(?:#|(?:colon|sol|bsol|period|lpar|rpar|tab|newline|percnt|num|commat|quest|equals|excl|lowbar|hyphen|dash|plus|semi);)/;

/**
 * What may not be in a diagram's words, each with why, read in the lowercased text. Every pattern is linear: no two
 * quantifiers that could match the same text sit side by side, and each start's run ends where the next start's begins.
 */
const REFUSED: ReadonlyArray<[RegExp, string]> = [
  [/\\/, "an escape"],
  [ENTITY, "an HTML entity"],
  [/\/\//, "an address"],
  // A scheme and its colon with an address after it: `http:x`, `https:example`. A message's label (`Client->>WS:
  // subscribe`, `->>HTTP: GET /items`) has a space after its colon, and is left alone.
  [/\b(?:https?|ftps?|wss?):[^\s]/, "an address"],
  [/\b(?:file:\/|javascript:|vbscript:)/, "an address"],
  [/\bdata:[a-z0-9.+-]*[\/;,]/, "an inline file"],
  // A stylesheet's `url(…)`, not a method that ends in it (`+getUrl() String`).
  [/\burl\s*\(/, "a stylesheet address"],
  [/image-set\s*\(|cross-fade\s*\(/, "a stylesheet picture"],
  [/@import|@font-face|@namespace/, "a stylesheet rule"],
  [/xlink:href/, "a link"],
  [TAGS, "markup"],
  // A sequence diagram's participant data (`properties A: {"icon": …}`, `details A: …`): Mermaid draws its icon from
  // an address it decodes itself. Such a statement may start the diagram or a line, or follow a `;` (Mermaid reads
  // both as a line break), after any whitespace but a line break (an NBSP or U+2028 too, which Mermaid skips); its
  // colon comes before the statement ends. Line breaks are `\n` alone by now (`plainSource`), and no `m` flag: `^` in
  // that mode also starts after every `\r` and U+2028, which are whitespace too, so a run of them would be read again
  // from each. Linear: from each start the whitespace before the word and the words after it each end at the next `;`
  // or `\n`, so no two starts read the same text, and the two runs never meet (the word between them is not
  // whitespace).
  [/(?:^|[\n;])[^\S\n]*(?:properties|details)[^\S\n][^\n:;]*:/, "a participant's properties"],
  // The same statement on the line of what came before it, with no line break between: after a block's `end`
  // (`loop`, `opt`, `box`… each closes with one), after `accDescr {…}`'s brace, or after a `%%{…}%%` directive, which
  // Mermaid takes out before it reads the rest. Only as a statement: the word, then a participant (at most 80
  // characters on its line, starting with one that is not whitespace and holding no `:` or `;`, so a name of two
  // words, `Alice Smith`, `Web App`, too; or one word of any length, as Mermaid's names have no cap) and its colon, so
  // everyday words in a label with no colon after them (`Front-end details panel`, `100% details shown`, `{id} details
  // list`) are never read as one. Still linear: every start is a character that is not whitespace, the whitespace
  // after the word ends where the participant begins (its first character is never whitespace, so a long run of it is
  // read once), a one-word name ends at the first whitespace, `:` or `;` (so it is read once from each start, and the
  // starts it could be read from are the `}`, `%` and `end` before it, each with its own word), and a longer name is
  // read at most 80 characters on, so no text is read again more than a bounded number of times (the rule above,
  // started here too, would read its whole tail again from every `}` and `end`).
  [
    /(?:\bend|[}%])[^\S\n]*(?:properties|details)[^\S\n]+(?:[^\s:;]+[^\S\n]*|[^\s:;][^\n:;]{0,79}):/,
    "a participant's properties",
  ],
];

/**
 * Tabs as spaces, as Mermaid is given a diagram: no address hides a tab the URL parser would drop (`ht	tps:`). And
 * every line break `\n`, as Mermaid makes them itself before it reads a diagram (`\r\n` and a lone `\r`).
 */
export const plainSource = (source: string): string => source.replace(/\t/g, " ").replace(/\r\n?/g, "\n");

/** Just past the quote that ends the quoted span opening at `i` (`"…"` or `'…'`, a backslash escaping the next). */
function quoteEnd(t: string, i: number): number {
  const q = t[i];
  for (let k = i + 1; k < t.length; k++) {
    if (t[k] === "\\") k++;
    else if (t[k] === q) return k + 1;
  }
  return t.length;
}

/** Whether a `'` at `i` opens a YAML quoted scalar (after `:`, `{`, `,`, `[`, `-`, `?` or a line's start), not an apostrophe. */
function opensScalar(t: string, i: number, at: number): boolean {
  let k = i - 1;
  while (k >= at && (t[k] === " " || t[k] === "\t")) k--;
  return k < at || "\n:{,[-?".includes(t[k]!);
}

/**
 * Where a shape's data ends, as wide as either way of reading it: as Mermaid's lexer does (at the first `}` outside a
 * `"…"`, which holds any `}` and has no escapes), and with its braces matched, quoted spans skipped. Each reads the text
 * once from `at`.
 */
function shapeEnd(t: string, at: number): number {
  let lexed = t.length;
  for (let i = at; i < t.length; i++) {
    if (t[i] === '"') {
      const q = t.indexOf('"', i + 1);
      if (q < 0) break;
      i = q;
    } else if (t[i] === "}") {
      lexed = i + 1;
      break;
    }
  }
  let matched = t.length;
  let depth = 1;
  for (let i = at; i < t.length; ) {
    const c = t[i]!;
    if (c === '"' || (c === "'" && opensScalar(t, i, at))) {
      i = quoteEnd(t, i);
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      matched = i + 1;
      break;
    }
    i++;
  }
  return Math.max(lexed, matched);
}

/**
 * A scheme with an address after it, or one that runs script: as a shape's data reads once its line breaks are gone.
 * No `\b` before the web schemes: a block scalar's indentation indicator (`|1`) could stand just before an `ht`. `file:/`
 * needs no letter just before it (a digit or `|1` may stand there), so a label ending a line in `profile:` with a path
 * on the next (`user profile:` and `/settings/account`) is no scheme: no URL reads `profile:` as `file:`.
 */
const SPLIT_SCHEME = /(?:https?|ftps?|wss?):[^\s]|(?<![a-z])file:\/|javascript:|vbscript:/g;

/**
 * Whether a shape's data spells a scheme only once a line break is gone (`ht` and `tps:…` on two lines of a block
 * scalar, which the URL parser joins): a match of `SPLIT_SCHEME` in the data with its line breaks (and the indent after
 * each) taken out that a removed break falls inside. A scheme written whole on one line (`label: "Config file:
 * app.yml"`, `Rows:2`) is left to `REFUSED`, which reads it as written. One pass: each match is a few characters, read
 * again from the character after its start, and the breaks are walked once, in order.
 */
function splitScheme(data: string): boolean {
  const parts: string[] = [];
  // Where a break was taken out: the index, in the joined text, of the character after it.
  const joins: number[] = [];
  let length = 0;
  let last = 0;
  for (const m of data.matchAll(/\r|\n[^\S\n]*/g)) {
    parts.push(data.slice(last, m.index));
    length += m.index - last;
    joins.push(length);
    last = m.index + m[0].length;
  }
  if (!joins.length) return false;
  parts.push(data.slice(last));
  const joined = parts.join("");
  SPLIT_SCHEME.lastIndex = 0;
  let j = 0;
  for (let m = SPLIT_SCHEME.exec(joined); m; m = SPLIT_SCHEME.exec(joined)) {
    const start = m.index;
    const end = start + m[0].length;
    while (j < joins.length && joins[j]! <= start) j++;
    if (j < joins.length && joins[j]! < end) return true;
    SPLIT_SCHEME.lastIndex = start + 1;
  }
  return false;
}

/**
 * Why a shape's data (`A@{ … }`, `t` lowercased, from `at` past its `@{`) is not drawn, or null: a picture key
 * (`img:`, quoted or not), a YAML anchor or alias (`&k`, `*k`, which can build any key), a tag (`!!str`), a
 * complex key (`? …`), or a scheme split by a line break (a block scalar's lines, `ht` then `tps:…`, which the URL
 * parser would join). And where its data ends (`shapeEnd`), so every shape is read once.
 */
function shapeData(t: string, at: number): { why: string | null; end: number } {
  const end = shapeEnd(t, at);
  const data = t.slice(at, end);
  if (/(?:^|[^a-z0-9_-])["']?img["']? *:/.test(data)) return { why: "a picture", end };
  if (/[&*][a-z0-9_-]/.test(data)) return { why: "a YAML anchor", end };
  if (/![a-z!<]|(?:^|[{,\n]) *\? /.test(data)) return { why: "a YAML tag", end };
  if (splitScheme(data)) return { why: "an address", end };
  return { why: null, end };
}

/**
 * Why a diagram is not drawn, or null when it may be: too long, or its words plainly reach elsewhere (see `REFUSED`
 * and `shapeData`). Read before Mermaid is loaded, so a refused diagram never reaches it: it is shown as its source,
 * said plainly. Defence in depth only: the frame is what keeps a diagram in.
 */
export function refusal(source: string): string | null {
  if (source.length > DIAGRAM_MOST) return "too long";
  const t = plainSource(source).toLowerCase();
  for (let at = t.indexOf("@{"); at >= 0; ) {
    const { why, end } = shapeData(t, at + 2);
    if (why) return why;
    at = t.indexOf("@{", end);
  }
  for (const [re, why] of REFUSED) if (re.test(t)) return why;
  return null;
}

// ------------------------------------------------------------------ the drawing, cleaned

/** Elements a drawing shown as a picture never needs: each loads, runs or embeds something. */
const DROP = new Set(["image", "foreignobject", "script", "iframe", "frame", "object", "embed", "video", "audio", "canvas", "feimage", "link", "meta", "base", "handler", "listener"]);
/** SVG's own animation: held still under reduced motion. */
const MOTION = new Set(["animate", "animatemotion", "animatetransform", "animatecolor", "set", "discard"]);

/** Whether a `url(…)`'s inside names something in the drawing itself (`url(#arrow)`): the only kind kept. */
const localUrl = (inner: string) => /^(['"]?)#[^'"\s]*\1$/.test(inner.trim());

/**
 * A stylesheet's text with nothing in it that loads anything: `@import` and `@font-face` taken out, every `url(…)`
 * not to the drawing's own `#id` made `none`, escapes dropped (they could spell any of those), and under reduced
 * motion every `animation` and `transition` taken out.
 */
export function cleanCss(css: string, reduced: boolean): string {
  let out = css
    .replace(/\\/g, "")
    .replace(/@import[^;]*;?/gi, "")
    .replace(/@font-face\s*\{[^}]*\}?/gi, "")
    .replace(/@namespace[^;]*;?/gi, "")
    .replace(/url\s*\(([^)]*)\)?/gi, (all, inner: string) => (localUrl(inner) ? all : "none"))
    .replace(/(?:-webkit-)?image-set\s*\(|cross-fade\s*\(/gi, "none(");
  if (reduced) out = out.replace(/(?:-webkit-)?(?:animation|transition)(?:-[a-z]+)*\s*:[^;}]*;?/gi, "");
  return out;
}

/** Whether an address stays in the drawing: a fragment (`#id`) and nothing else. */
const local = (v: string) => v.trim().startsWith("#");

/**
 * A drawing Mermaid made, cleaned in place before it is shown: elements that load, run or embed anything taken out
 * (`<image>`, `<foreignObject>`, `<script>`, frames and the like), every `on…` handler, every link or `href` that is
 * not to the drawing's own `#id`, every `url(…)` in a stylesheet, a `style` or a presentation attribute that is not to
 * one. A link's words stay, as plain words: shown as a picture it opens nothing, so it is not underlined as if it did. Under `reduced` motion its SVG animations are taken out, its stylesheet's animations too, and a rule holds the
 * rest still.
 */
export function cleanSvg(root: Element, reduced: boolean): void {
  const all = [root, ...Array.from(root.querySelectorAll("*"))];
  for (const el of all) {
    // Inside one already taken out.
    if (el !== root && !root.contains(el)) continue;
    const name = el.localName.toLowerCase();
    if (el !== root && (DROP.has(name) || (reduced && MOTION.has(name)) || (name === "use" && !local(el.getAttribute("href") ?? el.getAttributeNS("http://www.w3.org/1999/xlink", "href") ?? "")))) {
      el.remove();
      continue;
    }
    if (name === "style") el.textContent = cleanCss(el.textContent ?? "", reduced);
    // A node that opens something has the pointer on itself, not on its link.
    el.removeAttribute("cursor");
    if (name === "a") for (const n of ["text-decoration", "target", "rel"]) el.removeAttribute(n);
    for (const a of Array.from(el.attributes)) {
      const n = a.name.toLowerCase();
      const v = a.value;
      if (n.startsWith("on")) el.removeAttributeNode(a);
      else if ((n === "href" || n.endsWith(":href") || n === "src" || n === "action" || n === "formaction") && !local(v)) el.removeAttributeNode(a);
      else if (n === "style") {
        const css = cleanCss(v, reduced);
        if (css !== v) el.setAttribute(a.name, css);
      } else if (/url\s*\(/i.test(v) && cleanCss(v, false) !== v) el.removeAttributeNode(a);
    }
  }
  if (reduced) {
    const still = root.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "style");
    still.textContent = "*{animation:none!important;transition:none!important}";
    root.appendChild(still);
  }
}

// ------------------------------------------------------------------ its name

/** The line of `source` from `at` with no indent, and where the next starts. */
function lineAt(source: string, at: number): { line: string; next: number } {
  const nl = source.indexOf("\n", at);
  const end = nl < 0 ? source.length : nl;
  return { line: source.slice(at, end).replace(/^[ \t]+/, ""), next: end + 1 };
}

/**
 * Where a diagram goes on after front matter whose opening `---`, with `indent` before it, ends just before `at`: past
 * the first `---` as far in as it, else the first with no indent, as Mermaid reads it. One further in is its words.
 */
function afterFront(source: string, at: number, indent: string): number {
  let loose = source.length;
  while (at < source.length) {
    const nl = source.indexOf("\n", at);
    const end = nl < 0 ? source.length : nl;
    const line = source.slice(at, end).trimEnd();
    at = end + 1;
    if (line === `${indent}---`) return at;
    if (line === "---" && loose === source.length) loose = at;
  }
  return loose;
}

/**
 * What kind a diagram is: its first word after any front matter, `%%{…}%%` settings (on one line or many, or many on
 * one line), `%%` lines and blank ones, lowercased, with no `-beta` or colon after it. Settings never closed are a `%%`
 * line. "" for one with no words. Read once from its start, never back.
 */
export function diagramKind(source: string): string {
  const space = /\s*/y;
  let closes = true;
  // Past a byte order mark, which is no indent.
  for (let at = source.startsWith("\ufeff") ? 1 : 0; at < source.length; ) {
    space.lastIndex = at;
    const blank = space.exec(source)![0];
    at += blank.length;
    if (closes && source.startsWith("%%{", at)) {
      const end = source.indexOf("}%%", at + 3);
      closes = end >= 0;
      if (closes) {
        at = end + 3;
        continue;
      }
    }
    const nl = source.indexOf("\n", at);
    const next = nl < 0 ? source.length : nl + 1;
    if (source.startsWith("%%", at)) at = next;
    else if (source.startsWith("---", at) && !source.slice(at + 3, next).trim()) at = afterFront(source, next, blank.slice(blank.lastIndexOf("\n") + 1));
    else {
      // Its first word: up to the first space, `;`, quote or comment, found once (never split into every word).
      const rest = source.slice(at);
      const cut = rest.search(/[\s;"]|%%/);
      return (cut < 0 ? rest : rest.slice(0, cut)).toLowerCase().replace(/:$/, "").replace(/-beta$/, "");
    }
  }
  return "";
}

/**
 * What a diagram says it is, for whoever cannot see it: its `accTitle`, else its kind. Read a line at a time, each line
 * once: no pattern runs over the whole diagram.
 */
export function diagramTitle(source: string): string {
  for (let at = 0; at <= source.length; ) {
    const { line, next } = lineAt(source, at);
    at = next;
    if (!line.startsWith("accTitle")) continue;
    const rest = line.slice(8).replace(/^[ \t]+/, "");
    const title = rest.startsWith(":") ? rest.slice(1).trim() : "";
    if (title) return title.slice(0, 200);
  }
  const KINDS: Record<string, string> = {
    graph: t("wiki.dia.flowchart"),
    flowchart: t("wiki.dia.flowchart"),
    sequencediagram: t("wiki.dia.sequence"),
    classdiagram: t("wiki.dia.class"),
    statediagram: t("wiki.dia.state"),
    "statediagram-v2": t("wiki.dia.state"),
    erdiagram: t("wiki.dia.er"),
    gantt: t("wiki.dia.gantt"),
    pie: t("wiki.dia.pie"),
    journey: t("wiki.dia.journey"),
    gitgraph: t("wiki.dia.git"),
    mindmap: t("wiki.dia.mind"),
    timeline: t("wiki.dia.timeline"),
    radar: t("wiki.dia.radar"),
    kanban: t("wiki.dia.kanban"),
    treeview: t("wiki.dia.treeview"),
    packet: t("wiki.dia.packet"),
    venn: t("wiki.dia.venn"),
    eventmodeling: t("wiki.dia.eventmodeling"),
    cynefin: t("wiki.dia.cynefin"),
    treemap: t("wiki.dia.treemap"),
    xychart: t("wiki.dia.xychart"),
  };
  const kind = diagramKind(source);
  return Object.hasOwn(KINDS, kind) ? KINDS[kind]! : t("wiki.dia.name");
}
