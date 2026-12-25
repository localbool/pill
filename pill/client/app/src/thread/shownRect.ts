// The box of the words a selection shows, for what is placed beside it (the selection menu). A range's own box counts
// every text in it, words told to a screen reader alone too: those are held at their placing box's start edge
// (`inset-inline-start:0`, itm_01MAD6GRTMFQCXKPPY37XC44KN), so a person chip's hidden "Person: " in a line reached
// back to the turn's start and pulled the menu off the words it is about.

/** The app's screen-reader utilities: words that are never drawn. */
export const UNSEEN = ".sr, .u-sr, .rlc-sr, .wdc-sr, .dla-vh, .onb-vh, .dlv-vh, .limg-sr";

/** What is drawn as a whole beside the words (a chip's icon, a picture): counted with them. */
const drawn = (el: Element) => el instanceof SVGSVGElement || el instanceof HTMLImageElement || el instanceof HTMLCanvasElement || el instanceof HTMLVideoElement;

/** The first node in the range's reach, in document order: its start text, the child its start stands before, or (a
 *  start after an element's last child) the next node after that element, never past `scope`. */
function firstNode(range: Range, scope: Node): Node | null {
  const c = range.startContainer;
  if (c.nodeType !== Node.ELEMENT_NODE && c.nodeType !== Node.DOCUMENT_FRAGMENT_NODE && c.nodeType !== Node.DOCUMENT_NODE) return c;
  const at = c.childNodes[range.startOffset];
  if (at) return at;
  for (let n: Node | null = c; n && n !== scope; n = n.parentNode) if (n.nextSibling) return n.nextSibling;
  return null;
}

/**
 * The selection's shown words' box: the boxes of its text and of what it draws whole, never of words hidden for a
 * screen reader. A range with none of those in reach is its own box (the common case, one read); one that shows
 * nothing but hidden words falls back to its own box too.
 */
export function shownRect(range: Range): DOMRect {
  const whole = range.getBoundingClientRect();
  const top = range.commonAncestorContainer;
  const scope = top.nodeType === Node.ELEMENT_NODE ? (top as Element) : top.parentElement;
  if (!scope || (!scope.closest(UNSEEN) && !scope.querySelector(UNSEEN))) return whole;
  let l = Infinity;
  let t = Infinity;
  let r = -Infinity;
  let b = -Infinity;
  const take = (q: DOMRect | DOMRectReadOnly) => {
    if (!q.width && !q.height) return;
    l = Math.min(l, q.left);
    t = Math.min(t, q.top);
    r = Math.max(r, q.right);
    b = Math.max(b, q.bottom);
  };
  const first = firstNode(range, scope);
  if (!first) return whole;
  const part = document.createRange();
  // From the range's first node, never the whole scope (a selection across turns has the thread's `.msgs` for it), to
  // the first node that starts after the range's end: in document order every node after that one does too.
  const walk = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  walk.currentNode = first;
  const shown = (n: Node) => n.nodeType === Node.TEXT_NODE || n.nodeType === Node.ELEMENT_NODE;
  for (let n: Node | null = shown(first) ? first : walk.nextNode(); n; n = walk.nextNode()) {
    if (range.comparePoint(n, 0) > 0) break;
    if (!range.intersectsNode(n)) continue;
    if (n.nodeType === Node.ELEMENT_NODE) {
      const el = n as Element;
      if (drawn(el) && !el.closest(UNSEEN)) take(el.getBoundingClientRect());
      continue;
    }
    if (n.parentElement?.closest(UNSEEN)) continue;
    part.selectNodeContents(n);
    if (n === range.startContainer) part.setStart(n, range.startOffset);
    if (n === range.endContainer) part.setEnd(n, range.endOffset);
    for (const q of part.getClientRects()) take(q);
  }
  part.detach();
  return l === Infinity ? whole : new DOMRect(l, t, r - l, b - t);
}
