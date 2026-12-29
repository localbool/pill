// What a tooltip says, and for which element (wiki design-system-and-ux/tooltips, section 4). From what the pointer is on,
// up to the first element that gives words: its `data-tip`, else its `title`, else, on a control that shows only an
// icon, its `aria-label`. A shortcut at the words' end stands apart from them. It reads the page and changes nothing, and
// imports nothing, so the tests and the layout lint ask it the same question the host does (`kit/tooltip.ts`).

export interface TipWords {
  /** The element the words are of: what the tip stands beside. */
  el: HTMLElement;
  words: string;
  /** Its shortcut, as it is shown: `Esc`, `⌘B`, `Ctrl+Shift+F`. */
  keys: string | null;
  /** It shows an icon and no words of its own: its tip comes sooner than a text's. */
  icon: boolean;
  /** The words are on the screen in full already: nothing to show, and the browser's own tip is kept quiet. */
  shown: boolean;
}

const GLYPH_MOD = "[⌘⌃⌥⇧]";
const WORD_MOD = "(?:Ctrl|Cmd|Alt|Shift|Meta|Win)";
const NAMED = "(?:Esc|Enter|Return|Tab|Space|Del|Delete|Backspace|Home|End|PageUp|PageDown|F(?:[1-9]|1[0-2])|[←↑→↓↩↵⏎⌫⌦⎋⇥])";
const WITH_GLYPHS = new RegExp(`^((?:${GLYPH_MOD}\\s?)+)(${NAMED}|\\S)$`, "u");
const WITH_WORDS = new RegExp(`^((?:${WORD_MOD}(?:\\s?\\+\\s?|\\s))+)(${NAMED}|\\S)$`, "u");
const ALONE = new RegExp(`^${NAMED}$`, "u");
const LETTER = /^[A-Z?/]$/;

/** The keys `text` names, as they are shown, or null when it names none. `letter`: a letter alone may be a key. */
export function keysOf(text: string, letter = false): string | null {
  const t = text.trim();
  if (ALONE.test(t) || (letter && LETTER.test(t))) return t;
  const glyphs = WITH_GLYPHS.exec(t);
  if (glyphs) return glyphs[1]!.replace(/\s/g, "") + glyphs[2]!;
  const words = WITH_WORDS.exec(t);
  return words ? [...words[1]!.split(/[\s+]+/).filter(Boolean), words[2]!].join("+") : null;
}

/** Words that end in the name of a place, which people give: `Back to Plan (B)`, `Back to Layout (Home)`, `返回 Plan (B)`. */
const TO_A_PLACE = /^(?:Back to |返回)/;

/** `Close (Esc)` as its words and its keys; words that end in anything else (`Notes (3)`, `Local (auto)`) whole. Chinese sets its
 * own brackets round the keys: `关闭（Esc）`, read so (`wide`) where the app speaks it alone: elsewhere they are in a name a
 * person gave (`复盘（B）`). */
export function splitKeys(text: string, letter = false, wide = true): { words: string; keys: string | null } {
  const m = /^([\s\S]*\S)\s*(?:\(([^()]+)\)|（([^（）]+)）)$/.exec(text.trim());
  const end = m?.[2] ?? (wide ? m?.[3] : undefined) ?? "";
  const named = !!m && TO_A_PLACE.test(m[1]!);
  const keys = m && !(named && ALONE.test(end.trim())) ? keysOf(end, letter && !named) : null;
  return m && keys ? { words: m[1]!, keys } : { words: text.trim(), keys: null };
}

/** Where words are said for a screen reader alone. */
const SAID = ".sr, .u-sr, .limg-sr, .rlc-sr, .wdc-sr, .wk-sr, svg, style, script";
const CONTROL = 'button, a[href], summary, [role="button"], [role="link"], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]';
/**
 * What has a hover surface of its own: Help ⓘ, the Turn Outline's mark, and whatever says so (`data-tips="off"`). And a
 * page in a frame (a View, an HTML view): its `title` is its name for a screen reader, and once the pointer is in it no
 * event comes out to close a tip.
 */
const OWN_SURFACE = '.inf, .te-trg, iframe, [data-tips="off"]';
/** An entity's chip (`attach/EntityHover.tsx`): its card is its hover surface, but for an icon control of its own in it. */
const CHIP = "[data-entity][data-kind]";

const plain = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The words `el` shows: never a screen reader's, nor any not drawn. */
export function shownText(el: Element): string {
  const out: string[] = [];
  const walk = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    const at = t.parentElement;
    if (!t.textContent?.trim() || !at || at.closest(SAID)) continue;
    if (typeof at.checkVisibility === "function" && !at.checkVisibility({ visibilityProperty: true })) continue;
    out.push(t.textContent);
  }
  return plain(out.join(" "));
}

export const isControl = (el: Element): boolean => el.matches(CONTROL);

/** Whether a press at `el` is for something: a control, a field, a page in a frame. */
export const isPressable = (el: Element): boolean => el.closest(`${CONTROL}, input, textarea, select, label, iframe, [contenteditable="true"], [draggable="true"]`) !== null;

/** A control that shows an icon and no words. */
export const isIconControl = (el: Element): boolean => isControl(el) && !!el.querySelector("svg") && shownText(el) === "";

const cut = (el: Element): boolean => {
  const over = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
  if (!over || !el.clientWidth) return false;
  const s = getComputedStyle(el);
  return s.overflowX !== "visible" || s.overflowY !== "visible";
};

/** Whether `words` are on the screen in full, in `el` or in one part of it: said again they would only repeat it. */
function readable(el: Element, words: string): boolean {
  const want = plain(words);
  const parts = [el, ...Array.from(el.querySelectorAll("*")).slice(0, 60)].filter((p) => !p.closest("svg") && shownText(p) === want);
  if (parts.length === 0) return false;
  if (parts.some(cut)) return false;
  // Cut by what holds it: a name's own span in the box that ends it.
  for (let up = el.parentElement, n = 0; up && n < 3 && shownText(up) === want; up = up.parentElement, n++) if (cut(up)) return false;
  return true;
}

/**
 * The tip for what the pointer or the focus is on, or null. `titleOf` reads an element's `title`: the host's, while it
 * has blanked one (`tipTitles.ts`), says what it was.
 */
export function tipFor(from: Element | null, titleOf: (el: Element) => string | null = (el) => el.getAttribute("title")): TipWords | null {
  const chip = from?.closest(CHIP) ?? null;
  for (let el = from; el && el !== el.ownerDocument.documentElement; el = el.parentElement) {
    if (el.matches(OWN_SURFACE)) return null;
    // A chip, and all in it but an icon control with words of its own.
    if (chip && (el === chip || (chip.contains(el) && !isIconControl(el)))) {
      if (el === chip) return null;
      continue;
    }
    const own = el.getAttribute("data-tip");
    // Said to have none: nothing here, and nothing of what holds it.
    if (own !== null && !own.trim()) return null;
    const text = own ?? (titleOf(el)?.trim() || (isIconControl(el) ? el.getAttribute("aria-label") : null));
    if (!text?.trim() || !(el instanceof HTMLElement)) continue;
    if (el.closest(OWN_SURFACE)) return null;
    const said = el.getAttribute("data-tip-keys");
    const seen = shownText(el);
    const whole = { words: text.trim(), keys: said?.trim() || null };
    // On the screen as they are, end and all: a name that ends as a shortcut would (`Plan (B)`), never split.
    const shown = !whole.keys && seen !== "" && readable(el, whole.words);
    const { words, keys } = said === null && !shown ? splitKeys(text, isControl(el), /^zh/i.test(el.ownerDocument.documentElement.lang)) : whole;
    return { el, words, keys, icon: seen === "" && !!el.querySelector("svg"), shown: shown || (!keys && seen !== "" && readable(el, words)) };
  }
  return null;
}
