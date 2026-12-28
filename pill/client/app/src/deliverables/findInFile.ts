// Find in file (DELIVERABLES_UNIFIED_SPEC 5.8): ⌘F or Ctrl+F while the surface has the focus, or More's "Find in file".
// The middle slot becomes one field: "Find", the count ("3 of 12"), Previous, Next, and Escape to close. It searches
// the words the file is drawn as, whatever the kind: text, code, a patch, Markdown, a data table, a sheet's cells and a
// PDF's text layer are all words on the canvas. Matches take the selection tint, the current one the outline (the CSS
// Custom Highlight API where the browser has it; the current one is also brought into view either way).

import "../i18n/catalogs/en/deliverables";
import { t } from "../i18n/t";

/** One match: which text piece it is in, and where in it (UTF-16 offsets). */
export interface FindMatch {
  piece: number;
  start: number;
  end: number;
}

/** The most matches counted: past it the count reads "1000+". */
export const FIND_MOST = 1000;

/**
 * Lower case that keeps every offset where it was: a character whose lower case is longer or shorter (`İ` is two code
 * units lower-cased) stays as it is, so a match's offsets in the folded words are its offsets in the drawn ones.
 */
export function foldCase(text: string): string {
  let out = "";
  for (const ch of text) {
    const low = ch.toLowerCase();
    out += low.length === ch.length ? low : ch;
  }
  return out;
}

/** Every match of `query` in `pieces`, in order, case aside (offsets never shift: `foldCase`). */
export function findMatches(pieces: readonly string[], query: string, most = FIND_MOST): FindMatch[] {
  const q = foldCase(query);
  if (!q.trim()) return [];
  const out: FindMatch[] = [];
  pieces.forEach((text, piece) => {
    const t = foldCase(text);
    for (let at = t.indexOf(q); at >= 0 && out.length < most; at = t.indexOf(q, at + q.length)) out.push({ piece, start: at, end: at + q.length });
  });
  return out;
}

/** "3 of 12", "1000+" past the most, "No matches" for none, "" before anything is typed. */
export function findCount(at: number, total: number, query: string): string {
  if (!query.trim()) return "";
  if (total === 0) return t("deliverables.find.noMatches");
  return t("deliverables.find.at", { at: String(at + 1), of: total >= FIND_MOST ? `${FIND_MOST}+` : String(total) });
}

/** The next match's index going one way, round the ends. */
export function stepMatch(at: number, total: number, dir: 1 | -1): number {
  if (total === 0) return 0;
  return (((at + dir) % total) + total) % total;
}

/** Whether a key press opens Find: ⌘F on a Mac, Ctrl+F elsewhere, with nothing else held. */
export function isFindKey(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): boolean {
  return (e.key === "f" || e.key === "F") && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey;
}

// ------------------------------------------------------------------------------------------------- on the page

type HighlightRegistry = { set: (name: string, h: unknown) => void; delete: (name: string) => void };
const highlights = (): HighlightRegistry | null => {
  const css = (globalThis as { CSS?: { highlights?: HighlightRegistry } }).CSS;
  return css?.highlights ?? null;
};
const HighlightCtor = (): (new (...r: Range[]) => unknown) | null => (globalThis as { Highlight?: new (...r: Range[]) => unknown }).Highlight ?? null;

/**
 * What Find never searches inside the canvas: frames, what is hidden, a note's marker, and a document's own chrome drawn
 * on the canvas, which is not the file: the Docs head and status line (`#30840` 1C P1-3), an outline, any menu bar or
 * tool row, and whatever an adapter marks `data-find-skip`. An element it names is skipped whole, a shadow root under
 * it too.
 */
export const FIND_SKIP = "script,style,iframe,[hidden],[aria-hidden=true],.dlv-marker,.dlv-docs-head,.dlv-docs-status,.dlv-office-outline,[role=menubar],[role=toolbar],[data-find-skip]";

/**
 * The words drawn under `root`, one piece per text node, frames and the surface's own chrome left out. Open shadow roots
 * are read too (a diff's `@pierre/diffs` lines are drawn in one): each is put in `shadows`, so the matches' tint is
 * taught there (`adoptFindStyles`), where the page's own stylesheet does not reach.
 */
export function textPieces(root: Element, shadows?: Set<ShadowRoot>): Text[] {
  const out: Text[] = [];
  // A root that is chrome itself has nothing to find; chrome it only sits under (the shared surface parked `aria-hidden`,
  // a hidden pane) is no part of the file and is never read (m3).
  if (root.closest(FIND_SKIP) === root) return out;
  const doc = root.ownerDocument;
  const walk = (scope: Node) => {
    const walker = doc.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => {
        // An element skipped is skipped whole (its words and any shadow root under it).
        if (n.nodeType === 1) return (n as Element).matches(FIND_SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        if (!n.nodeValue?.trim()) return NodeFilter.FILTER_REJECT;
        // Its own element read too, as each piece's always was, but only chrome inside the file (in this scope) counts:
        // a host the surface sits in matches the skip list too, and would leave nothing to find.
        const skip = n.parentElement?.closest(FIND_SKIP);
        return skip && scope.contains(skip) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.nodeType !== 1) {
        out.push(n as Text);
        continue;
      }
      const shadow = (n as Element).shadowRoot;
      if (shadow) {
        shadows?.add(shadow);
        walk(shadow);
      }
    }
  };
  walk(root);
  return out;
}

/** The matches' tint, as the page's stylesheet gives it (`deliverables.css`), for a shadow root it does not reach. */
export const FIND_SHADOW_CSS =
  "::highlight(dlv-find){background-color:var(--u-find-bg)}::highlight(dlv-find-current){background-color:var(--u-find-current-bg);color:var(--u-find-current-fg)}";

/**
 * What the page's stylesheet says of the matches in Windows' High Contrast (`deliverables.css`), for the same roots: the
 * system's selection, and its mark for the one stepped onto, whose element (`CURRENT`) opts out of the forced colours.
 */
export const FIND_SHADOW_HC_CSS =
  "@media (forced-colors:active){[data-dlv-find-current]{forced-color-adjust:none;border-color:CanvasText!important;background:none!important;box-shadow:none!important;color:CanvasText!important;text-decoration-color:currentColor!important}a[data-dlv-find-current]{color:LinkText!important}[data-dlv-find-current]>:not([data-dlv-find-current]){forced-color-adjust:auto}::highlight(dlv-find){background-color:Highlight;color:HighlightText}::highlight(dlv-find-current){background-color:Mark;color:MarkText;text-decoration:underline 2px MarkText}}";

/** The shadow roots taught the tint already: each once. */
const taught = new WeakSet<ShadowRoot>();
let findSheet: CSSStyleSheet | null = null;

/** Teaches each shadow root the matches' tint, once: an adopted sheet, or a `<style>` where those are not had. */
export function adoptFindStyles(shadows: Iterable<ShadowRoot>): void {
  for (const shadow of shadows) {
    if (taught.has(shadow)) continue;
    taught.add(shadow);
    try {
      if ("adoptedStyleSheets" in shadow && typeof CSSStyleSheet === "function" && "replaceSync" in CSSStyleSheet.prototype) {
        findSheet ??= (() => {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(FIND_SHADOW_CSS + FIND_SHADOW_HC_CSS);
          return sheet;
        })();
        if (!shadow.adoptedStyleSheets.includes(findSheet)) shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, findSheet];
        continue;
      }
    } catch {
      // Adopted sheets refused (another document's): a `<style>` instead.
    }
    const style = (shadow.ownerDocument ?? document).createElement("style");
    style.dataset.dlvFind = "";
    style.textContent = FIND_SHADOW_CSS + FIND_SHADOW_HC_CSS;
    shadow.appendChild(style);
  }
}

/**
 * The matches each surface paints, by the surface's own key: the page has one pair of highlight names (`dlv-find`,
 * `dlv-find-current`, which the stylesheet names), so they are the union of every surface's, and one surface clearing
 * its own never clears another's.
 */
const painted = new Map<string, { all: Range[]; current: Range | null }>();

/**
 * On the element whose own words the match stepped onto is in, while it is painted, for Windows' High Contrast alone
 * (`deliverables.css`), as a thread's Find marks its own by another name (thread/search/highlight.ts), so neither ever
 * clears the other's. Nothing else reads it.
 */
const CURRENT = "data-dlv-find-current";
let marked = new Set<Element>();

function markCurrent(current: readonly Range[]): void {
  // A match is always inside one text node (`paintFind`).
  const now = new Set(current.map((r) => r.startContainer.parentElement).filter((el): el is HTMLElement => !!el));
  for (const el of marked) if (!now.has(el as HTMLElement)) el.removeAttribute(CURRENT);
  for (const el of now) if (!el.hasAttribute(CURRENT)) el.setAttribute(CURRENT, "");
  marked = now;
}

function repaint(): void {
  const reg = highlights();
  const H = HighlightCtor();
  if (!reg || !H) return;
  const all = [...painted.values()].flatMap((p) => p.all);
  const current = [...painted.values()].map((p) => p.current).filter((r): r is Range => !!r);
  if (all.length) reg.set("dlv-find", new H(...all));
  else reg.delete("dlv-find");
  if (current.length) reg.set("dlv-find-current", new H(...current));
  else reg.delete("dlv-find-current");
  markCurrent(current);
}

/**
 * Paints the matches in `root` for the surface `key` and brings `current` into view; returns how many there are.
 * Clear with `clearFind(key)`.
 */
export function paintFind(root: Element, query: string, current: number, key = "dlv"): number {
  const shadows = new Set<ShadowRoot>();
  const nodes = textPieces(root, shadows);
  const matches = findMatches(
    nodes.map((n) => n.nodeValue ?? ""),
    query,
  );
  const doc = root.ownerDocument;
  const ranges = matches.map((m) => {
    const r = doc.createRange();
    r.setStart(nodes[m.piece]!, m.start);
    r.setEnd(nodes[m.piece]!, m.end);
    return r;
  });
  const cur = ranges[current];
  if (ranges.length && shadows.size) adoptFindStyles(shadows);
  painted.set(key, { all: ranges, current: cur ?? null });
  repaint();
  // A text right under a shadow root has no parent element: its host is brought into view instead.
  const at = cur?.startContainer;
  const shown = at ? (at.parentElement ?? (at.parentNode as ShadowRoot | null)?.host ?? null) : null;
  shown?.scrollIntoView({ block: "center", inline: "nearest" });
  return matches.length;
}

/** Takes away the matches the surface `key` painted, and only those. */
export function clearFind(key = "dlv"): void {
  if (!painted.delete(key)) return;
  repaint();
}
