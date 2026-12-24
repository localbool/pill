// The fonts F-Office lays a `.docx` out with, from Pill's own files only (`./fonts/`, OFL-1.1, built into content-hashed
// `assets/` the hub serves immutable): the twins F-Office's own registry pairs with Word's families. Celeborn CF for
// Calibri (with its bold), Caladea for Cambria, Liberation Mono for Courier New, the two Compatifont builds that carry
// Arabic (from Mirza) beside the Latin: Arimo CF for Arial and Tinos CF for Times New Roman, and the two that carry
// today's Word defaults: Intos CF for Aptos (the body, with its bold) and Intos Display CF for Aptos Display (the
// headings). F-Office's own default source is a font CDN; it is never asked. Every address is checked to be this page's
// own origin before it is fetched (and may not redirect), each file is fetched once per worker and kept as bytes, and
// only what a layout misses is fetched: nothing before a document opens. Each document is laid out by a renderer made
// empty for it (`foffice.worker.ts`), given from those bytes only what its own layout misses.
//
// Carlito, Caladea and Liberation Mono ship as lossless WOFF2 (every table kept, null transforms): F-Office draws them
// pixel for pixel as the TTFs. The Compatifont twins (Celeborn CF, Arimo CF, Tinos CF, Intos CF, Intos Display CF) stay
// TTF: F-Office knows those exact files (by their checksum) as twins that match the metrics, or have the layout, of
// Calibri, Arial, Times New Roman, Aptos and Aptos Display and sets Word's advances with them; a WOFF2 rebuilds the file
// in another table order, is not recognised, and is drawn as a plain face (an Arabic line drifts by a fifth of a point).
//
// Calibri has two: Celeborn CF (2.8 MB a face) for a document whose text is set in it, and Carlito (212 KB, a plain face
// with Calibri's line heights) for one that names Calibri and sets no text in it (Word's default font from 2007 to 2023,
// still named behind the paragraph marks of a document written in Aptos, today's default, or Arial). F-Office says
// which: `text in font Calibri is not drawn` or `font Calibri is not found`. No face is kept for the next document: its renderer starts empty, so its Calibri text asks for
// Celeborn CF even after Carlito, Tinos CF or Caladea was added for an earlier one (any of which F-Office would otherwise
// draw it with, as a fallback, asking for nothing).
//
// Calibri Light and Consolas have no twin in F-Office 0.9.1's registry, nor in 0.12.0's (Celeborn CF is Calibri's, not
// Calibri Light's; nothing stands in for Consolas, not Liberation Mono), so they walk their tried lists like any family
// without one.
//
// F-Office draws a run only in a face of its family or of that family's twin, and a right-to-left run asks for its
// complex-script family (Arial in today's Word, Times New Roman in older documents): a twin without Arabic draws those
// runs as empty boxes, and no twin at all leaves them out. So only true twins are mapped, and a family without one walks
// its tried list (which ends at Times New Roman) to the first twin not yet tried. Bold where the pack has no bold face is
// drawn as a synthetic bold; where it has one (Celeborn CF, Caladea, Intos CF), that face is fetched when a run asks for
// it. Italics are drawn slanted from the upright faces.

/** One of the four styles a run asks a family's face in (`@f-office/core`'s `FaceStyle`). */
export type OfficeFace = "regular" | "bold" | "italic" | "bold-italic";

/** A family a document asks for and the families tried for it, in order (`@f-office/core`'s `FontNeed`). */
export interface OfficeFontNeed {
  family: string | null;
  tried: string[];
  faces: OfficeFace[];
}

/**
 * A family's files: its twin's face for each style the pack has, and (`marks`) a smaller face for a document that names
 * the family and sets no text in it, whose line heights are all a layout takes from it.
 */
type FaceFiles = Readonly<Partial<Record<OfficeFace, string>>> & { regular: string; marks?: string };

const CELEBORN: FaceFiles = { regular: "CelebornCF-Regular.ttf", bold: "CelebornCF-Bold.ttf" };
const CALIBRI: FaceFiles = { ...CELEBORN, marks: "Carlito-Regular.woff2" };
const CARLITO: FaceFiles = { regular: "Carlito-Regular.woff2" };
const CAMBRIA: FaceFiles = { regular: "Caladea-Regular.woff2", bold: "Caladea-Bold.woff2" };
const ARIAL: FaceFiles = { regular: "ArimoCF-Regular.ttf" };
const TIMES: FaceFiles = { regular: "TinosCF-Regular.ttf" };
const MONO: FaceFiles = { regular: "LiberationMono-Regular.woff2" };
const APTOS: FaceFiles = { regular: "IntosCF-Regular.ttf", bold: "IntosCF-Bold.ttf" };
const APTOS_DISPLAY: FaceFiles = { regular: "IntosDisplayCF-Regular.ttf" };

/** Every file of the pack. */
export const OFFICE_FONT_FILES: readonly string[] = [...new Set([CALIBRI, CARLITO, CAMBRIA, ARIAL, TIMES, MONO, APTOS, APTOS_DISPLAY].flatMap((f) => Object.values(f)))];

/**
 * Word's families, by lower-cased name, and the files of the twin F-Office 0.9.1's registry pairs with each (and each
 * twin by its own name). Nothing else: a family mapped to a face F-Office does not take for it would stop the walk
 * through its tried list short of a twin that draws it.
 */
export const OFFICE_FONT_FAMILIES: ReadonlyMap<string, FaceFiles> = new Map<string, FaceFiles>([
  ["calibri", CALIBRI],
  ["celeborn cf", CELEBORN],
  ["carlito", CARLITO],
  ...["cambria", "caladea"].map((f) => [f, CAMBRIA] as const),
  ...["arial", "arimo cf"].map((f) => [f, ARIAL] as const),
  ...["times new roman", "tinos cf"].map((f) => [f, TIMES] as const),
  ...["courier new", "liberation mono"].map((f) => [f, MONO] as const),
  ...["aptos", "intos cf"].map((f) => [f, APTOS] as const),
  ...["aptos display", "intos display cf"].map((f) => [f, APTOS_DISPLAY] as const),
]);

/**
 * The families the Sheets and Docs font pickers offer (Iter 2C): Word's and Excel's everyday ones, each with a twin in
 * the pack above, so a pick is drawn true by the Pages renderer as well as named in the file.
 */
export const OFFICE_FONT_CHOICES: readonly string[] = ["Aptos", "Aptos Display", "Arial", "Calibri", "Cambria", "Courier New", "Times New Roman"];

/** The app shells' schemes, whose URLs WHATWG gives an opaque origin (`"null"`): each serves its own `localhost` only. */
const SHELL_SCHEMES: ReadonlySet<string> = new Set(["capacitor:", "tauri:"]);

/** Whether `u` is an app shell's own `localhost` (`capacitor://localhost`, `tauri://localhost`): no port, no credentials. */
function shellLocalhost(u: URL): boolean {
  return SHELL_SCHEMES.has(u.protocol) && u.host === "localhost" && !u.username && !u.password;
}

/**
 * Whether `url` (taken against `origin`) is this origin's own. `origin` is an `http(s)` origin, or an app shell's
 * (`capacitor://localhost`, `tauri://localhost`), compared by scheme and host: WHATWG says every such URL's `.origin` is
 * `"null"`, so comparing those would refuse the shell's own files. Anything else (`"null"`, `file:`, `blob:`, `data:`) is
 * no origin, and nothing is its own; nor is a `blob:` of this origin (whose `.origin` is this one's).
 */
export function sameOrigin(url: string, origin: string): boolean {
  try {
    const base = new URL(origin);
    const parsed = new URL(url, base);
    if (base.protocol === "http:" || base.protocol === "https:") return base.origin !== "null" && base.origin === origin && parsed.protocol === base.protocol && parsed.origin === base.origin;
    return shellLocalhost(base) && origin === `${base.protocol}//localhost` && shellLocalhost(parsed) && parsed.protocol === base.protocol;
  } catch {
    return false;
  }
}

/**
 * A worker's own origin, for `sameOrigin`: `location.origin` when it is one, else the origin its `href` names. WebKit
 * may say `"null"` in a module worker under `capacitor://localhost` or `tauri://localhost`, as WHATWG has it. Empty when
 * neither names an `http(s)` origin or an app shell's `localhost`: then nothing is this origin's own.
 */
export function workerOrigin(loc: { origin?: string; href?: string }): string {
  for (const at of [loc.origin, loc.href]) {
    if (!at || at === "null") continue;
    try {
      const u = new URL(at);
      if ((u.protocol === "http:" || u.protocol === "https:") && u.origin !== "null") return u.origin;
      if (shellLocalhost(u)) return `${u.protocol}//localhost`;
    } catch {
      // Not an address: the next one is tried.
    }
  }
  return "";
}

/**
 * A pack file's address on `origin`, from the build's own addresses for the files (`urls`, by file name); throws for a
 * name that is not one of the pack's or an address on another origin.
 */
export function officeFontUrl(file: string, origin: string, urls: Readonly<Record<string, string>>): string {
  const at = OFFICE_FONT_FILES.includes(file) ? urls[file] : undefined;
  if (!at) throw new Error(`not an Office font: ${file}`);
  if (!sameOrigin(at, origin)) throw new Error("Office fonts come from this page's origin only");
  return new URL(at, origin).href;
}

export interface OfficeFontSource {
  /** A pack file's bytes (fetched once, kept), or null when it could not be fetched. */
  bytes(file: string): Promise<Uint8Array | null>;
  /** Forgets what was fetched. */
  clear(): void;
  /** Files fetched so far, in order. */
  readonly fetched: readonly string[];
}

type FontFetch = (url: string, init: { redirect: "error" }) => Promise<{ ok: boolean; arrayBuffer(): Promise<ArrayBuffer> }>;

/**
 * Fetches pack files from `origin` with `fetchImpl`, each once and never through a redirect; an address on any other
 * origin is never fetched. A failed fetch, or an answer that is not a success (a 502 while the hub restarts), is not
 * kept: the next document asks again.
 */
export function createOfficeFontSource(origin: string, urls: Readonly<Record<string, string>>, fetchImpl: FontFetch): OfficeFontSource {
  const cache = new Map<string, Promise<Uint8Array | null>>();
  const fetched: string[] = [];
  return {
    fetched,
    bytes(file) {
      let got = cache.get(file);
      if (!got) {
        const forget = () => {
          if (cache.get(file) === got) cache.delete(file);
          return null;
        };
        got = (async () => {
          const url = officeFontUrl(file, origin, urls);
          // Thrown, not `return forget()`: this runs before `got` is assigned and cached, so only the rejection's
          // `.catch(forget)` (after `cache.set`) can drop the entry; a returned null would be kept for good.
          if (!sameOrigin(url, origin)) throw new Error(`office font ${file} is not on ${origin}`);
          fetched.push(file);
          const r = await fetchImpl(url, { redirect: "error" });
          return r.ok ? new Uint8Array(await r.arrayBuffer()) : forget();
        })().catch(forget);
        cache.set(file, got);
      }
      return got;
    },
    clear() {
      cache.clear();
      fetched.length = 0;
    },
  };
}

/** The pack files for a family in the faces asked (regular when nothing says), each style's nearest file. */
export function filesFor(family: string, faces: readonly OfficeFace[] | undefined): string[] {
  const set = OFFICE_FONT_FAMILIES.get(family.toLowerCase());
  if (!set) return [];
  const asked = faces && faces.length > 0 ? faces : (["regular"] as OfficeFace[]);
  const files = new Set<string>();
  for (const face of asked) {
    const bold = face === "bold" || face === "bold-italic";
    files.add(set[face] ?? (bold ? set.bold : undefined) ?? set.regular);
  }
  return [...files];
}

/** Whether the renderer has a face of `family`'s own twin (not its `marks` face alone). */
function twinAdded(family: string, added: ReadonlySet<string>): boolean {
  const set = OFFICE_FONT_FAMILIES.get(family.toLowerCase());
  return !!set && (["regular", "bold", "italic", "bold-italic"] as const).some((face) => set[face] !== undefined && added.has(set[face]!));
}

/** The families a layout asked for and set no text in (`font X is not found`, not `text in font X is not drawn`). */
export function textlessFamilies(warnings: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const w of warnings) {
    const m = /^font (.+?) is not found\b/.exec(w.toLowerCase());
    if (m) out.add(m[1]!);
  }
  return out;
}

/**
 * The families a layout drew, from F-Office's warnings: `font X is drawn with …` and no `text in font X is not drawn`,
 * nor a face it was drawn with that is `missing … glyphs`. Lower-cased.
 */
export function drawnFamilies(warnings: readonly string[]): Set<string> {
  const drawnWith = new Map<string, string>();
  const notDrawn = new Set<string>();
  const missing: string[] = [];
  for (const w of warnings) {
    const l = w.toLowerCase();
    let m = /^font (.+?) is drawn with (.+)$/.exec(l);
    if (m) drawnWith.set(m[1]!, m[2]!);
    m = /^text in font (.+?) is not drawn/.exec(l);
    if (m) notDrawn.add(m[1]!);
    m = /^font (.+?) is missing \d+ glyphs?/.exec(l);
    if (m) missing.push(m[1]!);
  }
  const out = new Set<string>();
  for (const [family, face] of drawnWith) if (!notDrawn.has(family) && !missing.some((f) => face.startsWith(f))) out.add(family);
  return out;
}

/**
 * Characters a pinned pack file maps to a glyph with no outline, by the face F-Office names it as: F-Office lays them out
 * (their advance is kept) and draws an empty space, and says nothing of it. Arimo CF and Tinos CF as pinned (SHA256SUMS)
 * keep Arial's and Times New Roman's cmap with empty placeholders (compatifont/compatifont#98), so `١٨٪` draws as `١٨ `.
 *
 * Said here: the nine such characters real documents hold most (Arabic and Urdu punctuation, ﷺ and ﷻ, ₿), searched once
 * each per open and only when one of these faces drew. Each file has about 200 more (all of Armenian, Arimo CF's Latin
 * Extended-D/F/G, Tinos CF's Number Forms, …): searching for each on every open is not worth it, so they go unsaid until
 * one pass can find them all. The on-disk test locks the whole set, said and unsaid, to each file's own glyphs: once a
 * fixed build is pinned, it fails until the entries it fixed go, here or from the test's unsaid list.
 */
const BLANK_IN_BOTH: readonly (readonly [char: string, name: string])[] = [
  ["\u066A", "U+066A ARABIC PERCENT SIGN"],
  ["\u06D4", "U+06D4 ARABIC FULL STOP"],
  ["\u0609", "U+0609 ARABIC-INDIC PER MILLE SIGN"],
  ["\u060A", "U+060A ARABIC-INDIC PER TEN THOUSAND SIGN"],
  ["\u060D", "U+060D ARABIC DATE SEPARATOR"],
  ["\u061E", "U+061E ARABIC TRIPLE DOT PUNCTUATION MARK"],
  ["\uFDFA", "U+FDFA ARABIC LIGATURE SALLALLAHOU ALAYHE WASALLAM"],
  ["\uFDFB", "U+FDFB ARABIC LIGATURE JALLAJALALOUHOU"],
  ["\u20BF", "U+20BF BITCOIN SIGN"],
];

export const OFFICE_BLANK_GLYPHS: readonly { face: string; file: string; char: string; name: string }[] = (
  [
    ["Arimo CF", "ArimoCF-Regular.ttf"],
    ["Tinos CF", "TinosCF-Regular.ttf"],
  ] as const
).flatMap(([face, file]) => BLANK_IN_BOTH.map(([char, name]) => ({ face, file, char, name })));

/**
 * What a layout drew blank, as font gaps (beside `fofficeProtocol`'s `fontGaps`, never fed back into `officeFontPlan`):
 * for each family F-Office's warnings say it drew with a face of `OFFICE_BLANK_GLYPHS`, that face's blank characters the
 * document holds (`count`: its matches of one character in the whole document, in any font, asked once per character and
 * only for a face that drew). Nothing when no such face drew, or the document holds none of its blank characters.
 */
export function blankGlyphGaps(warnings: readonly string[], count: (char: string) => number): string[] {
  const counted = new Map<string, number>();
  const out: string[] = [];
  for (const w of warnings) {
    const m = /^font (.+?) is drawn with (.+)$/.exec(w);
    if (!m) continue;
    // The face's own name: less its version (`Arimo CF 7.06.1`) and what F-Office says of it (`, which has its layout`).
    const face = m[2]!.replace(/(?: \d[\w.]*)?(?:,.*| as .*)?$/, "");
    for (const blank of OFFICE_BLANK_GLYPHS) {
      if (face !== blank.face) continue;
      let n = counted.get(blank.char);
      if (n === undefined) counted.set(blank.char, (n = count(blank.char)));
      if (n > 0) out.push(`font ${m[1]} is drawn with ${blank.face}, which draws ${blank.name} blank (${n} in the document, in any font)`);
    }
  }
  return out;
}

/**
 * The pack files to add for what a layout missed (`Document.fontNeeds()`, read beside its `warnings()`), less those the
 * renderer has (`added`). A need whose family was drawn is only missing a style: its own twin's face for that style when
 * the twin drew it and the pack has one the renderer lacks (Intos CF Bold for a bold Aptos run a later round asks for),
 * else nothing, drawn synthetic (and never for a family drawn with its `marks` face: no text is set in it); never a
 * walk on. A family named with no text in it (`font Calibri is not found`) gets its `marks` face when it has
 * one. Otherwise its own family and then its tried ones, in order, to the first whose twin the pack has and the renderer
 * lacks, in the faces it asked; a twin already added that still did not draw it is walked past. Asking again after
 * adding comes to an end: each round adds a file, or nothing.
 */
export function officeFontPlan(needs: readonly OfficeFontNeed[], added: ReadonlySet<string>, warnings: readonly string[] = []): string[] {
  const drawn = drawnFamilies(warnings);
  const textless = textlessFamilies(warnings);
  const out = new Set<string>();
  for (const need of needs) {
    const family = need.family?.toLowerCase();
    if (family && drawn.has(family)) {
      if (twinAdded(family, added)) for (const f of filesFor(family, need.faces)) if (!added.has(f)) out.add(f);
      continue;
    }
    const marks = family && textless.has(family) ? OFFICE_FONT_FAMILIES.get(family)?.marks : undefined;
    if (marks && !added.has(marks)) {
      out.add(marks);
      continue;
    }
    for (const family of [need.family, ...need.tried]) {
      if (!family) continue;
      // A twin the renderer has already, that still did not draw it, is walked past.
      const files = filesFor(family, need.faces).filter((f) => !added.has(f));
      if (files.length === 0) continue;
      for (const f of files) out.add(f);
      break;
    }
  }
  return [...out];
}
