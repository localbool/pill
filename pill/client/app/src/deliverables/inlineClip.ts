// A card's crop (`placement="inline"`) cut at its foot: words, a grid's rows or a page that run on past the card's
// bottom edge are faded out over their last line, so text never ends cut through the middle of a line (DL-2C polish,
// waves/active #21329). Only where something is cut: a short file that fits has no fade. Never on a picture, a player,
// a model or an embedded page: a picture is cropped as a picture is, and a player's own marks (an audio or video
// card's length badge at its foot, `#22912` P2-1) are never faded.

import type { DeliverableAdapterKind } from "./adapterContract";

/** Kinds whose crop is a picture or a frame, never faded: an image, a player, a model, an embedded page (html, a provider's, the fallback), an archive's whole rows. */
const UNFADED: ReadonlySet<DeliverableAdapterKind> = new Set<DeliverableAdapterKind>(["image", "audio", "video", "model3d", "html", "archive"]);

/** Whether a kind's crop fades at its foot when its content is cut there. */
export const fadesWhenCut = (kind: DeliverableAdapterKind): boolean => !UNFADED.has(kind);

/** How deep under the canvas a box cut at the canvas's foot is looked for: the adapter's root, its scroller, its body. */
const DEPTH = 4;
/** How deep under a box its last block of words is looked for: a reader, its body, a part, the words' root, a list, an item. */
const INK_DEPTH = 8;
/** Sub-pixel slack: a box this close to its scroll end is not cut. */
const SLACK = 1;

const px = (v: string | null | undefined): number => parseFloat(v ?? "") || 0;

/** A box whose box runs on below what it shows (from where it is scrolled to), its own trailing padding counted. */
const runsOnBelow = (el: Element): boolean => el.scrollHeight - el.scrollTop - el.clientHeight > SLACK;

/** Where a box shows its content to: its padding box's foot, under any scrollbar's. */
const shownTo = (el: HTMLElement): number => el.getBoundingClientRect().top + el.clientTop + el.clientHeight;

/** How many of a box's last blocks side by side (a flex row's, a grid's cells) are read for the lowest. */
const SIDE_BY_SIDE = 32;

/**
 * A box's last blocks of words: its last one, or for a flex row or a grid (blocks side by side, the last not always the
 * lowest) up to its last {@link SIDE_BY_SIDE}. Null when what ends it is a line of its own (text, or an inline box such as
 * a `<code>` in a `<p>`, never looked into: the paragraph's own foot is where its last line ends). Boxes not drawn, out of
 * flow or of no height are passed over; a `display: contents` box is looked through.
 */
const lastBlocks = (el: Element): HTMLElement[] | null => {
  const cs = el instanceof HTMLElement ? getComputedStyle(el) : null;
  const side = !!cs && (/grid/.test(cs.display) || (/flex/.test(cs.display) && !(cs.flexDirection ?? "").startsWith("column")));
  const want = side ? SIDE_BY_SIDE : 1;
  const out: HTMLElement[] = [];
  let line = false;
  const walk = (box: Element): boolean => {
    const nodes = (box as Element & { childNodes?: ArrayLike<Node> }).childNodes ?? box.children;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i] as Node;
      if (n.nodeType === 3) {
        if (!(n.textContent ?? "").trim()) continue;
        line = !out.length;
        return true;
      }
      if (!(n instanceof HTMLElement)) continue;
      const k = getComputedStyle(n);
      if (k.display === "none" || k.position === "absolute" || k.position === "fixed") continue;
      if (k.display === "contents") {
        if (walk(n)) return true;
        continue;
      }
      if (k.display.startsWith("inline")) {
        line = !out.length;
        return true;
      }
      const r = n.getBoundingClientRect();
      if (n.clientHeight <= 0 && r.bottom - r.top <= 0) continue;
      out.push(n);
      if (out.length >= want) return true;
    }
    return false;
  };
  walk(el);
  return line || !out.length ? null : out;
};

/**
 * Where on the screen what a box draws ends: its last line's foot (or the foot of its last block of words), never its
 * trailing padding nor a block's bottom margin. A box that clips its content shows it to its own foot at most.
 */
const inkBottom = (el: HTMLElement, depth: number): number => {
  const cs = getComputedStyle(el);
  const kids = depth > 0 ? lastBlocks(el) : null;
  const ink = kids
    ? Math.max(...kids.map((k) => inkBottom(k, depth - 1)))
    : el.getBoundingClientRect().top + el.clientTop - el.scrollTop + Math.max(el.scrollHeight, el.clientHeight) - px(cs.paddingBottom);
  return cs.overflowY === "visible" ? ink : Math.min(ink, shownTo(el));
};

/**
 * A box whose words run on below what it shows: its scroll runs on past its foot, and not only by its trailing padding
 * or its last block's bottom margin (a four-line note in a 132px crop whose body's 20px padding is what overflows is not
 * cut, waves/active #33754 P2-1). A box of lines alone (a `<pre>`) leaves out its own padding; a box of blocks is read by
 * where its last block's last line ends.
 */
const cutBelow = (el: HTMLElement): boolean => {
  if (!runsOnBelow(el)) return false;
  const kids = lastBlocks(el);
  if (!kids) return el.scrollHeight - px(getComputedStyle(el).paddingBottom) - el.scrollTop - el.clientHeight > SLACK;
  const to = shownTo(el) + SLACK;
  return kids.some((k) => inkBottom(k, INK_DEPTH) > to);
};

/**
 * Whether what the canvas shows is cut at its foot: the canvas itself runs on below, or a box inside it that reaches the
 * canvas's bottom edge clips or scrolls content that runs on below it (a Markdown reader's own scroller, a grid's
 * wrap). Only boxes standing on the canvas's foot are looked into, so a long document costs a handful of reads.
 * Trailing padding and margins are never words: a box runs on only where a line of its content does.
 */
export function cutAtFoot(canvas: HTMLElement): boolean {
  if (canvas.clientHeight <= 0) return false;
  if (cutBelow(canvas)) return true;
  const foot = canvas.getBoundingClientRect().bottom;
  const look = (el: Element, depth: number): boolean => {
    for (const child of Array.from(el.children)) {
      if (!(child instanceof HTMLElement) || child.clientHeight <= 0) continue;
      if (child.getBoundingClientRect().bottom < foot - 2) continue;
      if (runsOnBelow(child) && getComputedStyle(child).overflowY !== "visible" && cutBelow(child)) return true;
      if (depth > 1 && look(child, depth - 1)) return true;
    }
    return false;
  };
  return look(canvas, DEPTH);
}

/**
 * The boxes whose size says the canvas's words changed size while the canvas does not (a crop pins it at 132 or 152px):
 * its content's root and the chain of last blocks under it, down to the words. Text size or a late face moves these.
 */
const innerBoxes = (canvas: HTMLElement): Set<HTMLElement> => {
  const out = new Set<HTMLElement>();
  const first = canvas.firstElementChild;
  if (first instanceof HTMLElement) out.add(first);
  let el: HTMLElement | undefined = canvas;
  for (let d = 0; d < INK_DEPTH && el; d++) {
    el = lastBlocks(el)?.[0];
    if (el) out.add(el);
  }
  return out;
};

/**
 * Keeps `onCut` told whether the canvas is cut at its foot: as it is sized, as its content comes in or changes (a
 * Markdown file's parts, a picture in it loading), and as a box in it is scrolled. Read once a frame at most.
 * Returns what stops it.
 */
export function watchCut(canvas: HTMLElement, onCut: (cut: boolean) => void): () => void {
  let frame = 0;
  let stopped = false;
  let last: boolean | null = null;
  const inner = new Set<HTMLElement>();
  let ro: ResizeObserver | null = null;
  // The canvas's content, watched as it is now: a box a new paint replaced is let go, a new one taken up.
  const rewatch = () => {
    if (!ro) return;
    const now = innerBoxes(canvas);
    for (const el of inner) {
      if (now.has(el)) continue;
      ro.unobserve(el);
      inner.delete(el);
    }
    for (const el of now) {
      if (inner.has(el)) continue;
      ro.observe(el);
      inner.add(el);
    }
  };
  const read = () => {
    frame = 0;
    if (stopped) return;
    rewatch();
    const cut = cutAtFoot(canvas);
    if (cut !== last) onCut((last = cut));
  };
  const soon = () => {
    if (!frame && !stopped) frame = requestAnimationFrame(read);
  };
  ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(soon) : null;
  ro?.observe(canvas);
  const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(soon) : null;
  mo?.observe(canvas, { childList: true, subtree: true, characterData: true });
  canvas.addEventListener("scroll", soon, { capture: true, passive: true });
  canvas.addEventListener("load", soon, { capture: true });
  // Words drawn in their own face once it loads take another height, with nothing sized or changed in the DOM: the
  // first faces, and any face that loads later (a heading's weight, a code face first used further down).
  const fonts = typeof document !== "undefined" ? document.fonts : undefined;
  void fonts?.ready.then(soon, () => {});
  fonts?.addEventListener?.("loadingdone", soon);
  soon();
  return () => {
    stopped = true;
    if (frame) cancelAnimationFrame(frame);
    ro?.disconnect();
    inner.clear();
    mo?.disconnect();
    canvas.removeEventListener("scroll", soon, { capture: true });
    canvas.removeEventListener("load", soon, { capture: true });
    fonts?.removeEventListener?.("loadingdone", soon);
  };
}
