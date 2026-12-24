// Page thumbnails, drawn by pdf.js a page at a time and only once they scroll into view: the view's Thumbnails rail
// and the editor's Pages share this. Each canvas remembers the document it was drawn from, so a new document (every
// staged edit draws one) draws again only the thumbnails that are in view.

import type { PDFDocumentProxy } from "pdfjs-dist";

export interface ThumbDrawer {
  /** Watches a thumbnail's element (`data-page`, 0-based) and its canvas: drawn once it scrolls into view. */
  watch(el: Element, page: number, canvas: HTMLCanvasElement): void;
  /** A new document: the thumbnails in view are drawn again from it. */
  redraw(): void;
  dispose(): void;
}

/**
 * Thumbnails `width` CSS pixels wide, drawn from `doc()` (read again at each draw: the newest document wins). `root`:
 * the scrolling list whose viewport decides what is in view (null: the window's).
 */
export function thumbDrawer(doc: () => PDFDocumentProxy | null, width: number, root: () => Element | null = () => null): ThumbDrawer {
  const canvases = new Map<number, HTMLCanvasElement>();
  let drawn = new WeakMap<HTMLCanvasElement, PDFDocumentProxy>();
  let io: IntersectionObserver | null = null;

  const draw = async (i: number, canvas: HTMLCanvasElement) => {
    const d = doc();
    if (!d || i >= d.numPages || drawn.get(canvas) === d) return;
    drawn.set(canvas, d);
    try {
      const pg = await d.getPage(i + 1);
      const base = pg.getViewport({ scale: 1 });
      const vp = pg.getViewport({ scale: width / base.width });
      const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
      // Drawn aside and copied in: a thumbnail never blinks white between two edits.
      const off = document.createElement("canvas");
      off.dir = "ltr";
      off.width = Math.max(1, Math.floor(vp.width * dpr));
      off.height = Math.max(1, Math.floor(vp.height * dpr));
      await pg.render({ canvas: off, viewport: vp, ...(dpr !== 1 ? { transform: [dpr, 0, 0, dpr, 0, 0] } : {}) }).promise;
      if (doc() !== d) return;
      canvas.width = off.width;
      canvas.height = off.height;
      canvas.style.aspectRatio = `${vp.width} / ${vp.height}`;
      canvas.getContext("2d")?.drawImage(off, 0, 0);
      pg.cleanup();
    } catch {
      drawn.delete(canvas);
    }
  };

  const observer = (): IntersectionObserver | null => {
    if (io || typeof IntersectionObserver !== "function") return io;
    io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const i = Number((e.target as HTMLElement).dataset.page);
          const cv = canvases.get(i);
          if (cv) void draw(i, cv);
        }
      },
      { root: root(), rootMargin: "200px 0px" },
    );
    return io;
  };

  return {
    watch(el, page, canvas) {
      canvases.set(page, canvas);
      const o = observer();
      if (o) o.observe(el);
      else void draw(page, canvas);
    },
    redraw() {
      drawn = new WeakMap();
      const box = root()?.getBoundingClientRect();
      const top = box?.top ?? 0;
      const bottom = box?.bottom ?? (globalThis.innerHeight || 2000);
      const left = box?.left ?? 0;
      const right = box?.right ?? (globalThis.innerWidth || 2000);
      for (const [i, cv] of canvases) {
        if (!cv.isConnected) {
          canvases.delete(i);
          continue;
        }
        const r = cv.getBoundingClientRect();
        if (!io || (r.bottom > top && r.top < bottom && r.right > left && r.left < right)) void draw(i, cv);
      }
    },
    dispose() {
      io?.disconnect();
      io = null;
      canvases.clear();
    },
  };
}
