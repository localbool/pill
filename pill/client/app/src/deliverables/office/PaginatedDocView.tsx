// Pages: a `.docx` as Word prints it, page by page, painted by F-Office in a worker of its own (`fofficeClient.ts`,
// imported only when this view first opens). True white paper on the surface's ground, the width of a printed page
// where there is room and the full width where there is not. The first page is painted at once; the rest as they come
// near (an `IntersectionObserver` on the scroller, a page and a half ahead), and a page scrolled far away gives its
// pixels back. New bytes (an edit, Undo, Redo, a save) open again as a new turn: what an older turn still paints is
// dropped. Leaving (back to Edit or Text, or closing) zeroes every canvas and ends the worker. View › Zoom scales the
// pages and paints those in view again at their new size.

import { For, Show, createEffect, createSignal, onCleanup, onSettled, untrack, type Accessor } from "solid-js";
import { clampDpi, type FofficePageSize } from "./fofficeProtocol";
import type { FofficeClient } from "./fofficeClient";
import "../../i18n/catalogs/en/deliverables";
import { t } from "../../i18n/t";

export interface PagesPosition {
  current: number;
  total: number;
}

export interface PaginatedDocViewProps {
  /** The document as the session holds it now. */
  bytes: Accessor<Uint8Array>;
  /** The way back: `Switch to Edit` or `Switch to Text`. */
  leaveLabel: string;
  onLeave: () => void;
  /** Which page is in view, of how many (null when none are drawn). */
  onPosition?: (p: PagesPosition | null) => void;
  dimPaper?: boolean;
  /**
   * View › Zoom, as a fraction (1: a printed page's width). The pages' boxes take it from the scroller's
   * `--dlv-docs-zoom`; a change paints the pages near the view again at their new size, so they stay sharp.
   */
  zoom?: Accessor<number>;
}

/** How far past the scroller's edges a page is painted ahead (and kept). */
export const PAGES_AHEAD = "150% 0px";

export const PAGES_WORDS = {
  get failed() { return t("deliverables.pages.failed"); },
  get tryAgain() { return t("deliverables.tryAgain"); },
  get rendering() { return t("deliverables.pages.renderingPages"); },
} as const;

type PageItem = { doc: number; index: number; size: FofficePageSize; gone: boolean };

/** Whether two documents are the same bytes (a session state tick, a save, hands over an equal copy). */
export function sameBytes(a: Uint8Array | null, b: Uint8Array): boolean {
  if (a === b) return true;
  if (!a || a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * The resolution to paint a page at for the width it is shown at: as many device pixels as it covers (Retina at most
 * twice over), wider than its own width too (View › Zoom above 100%), held to what F-Office paints (`clampDpi`).
 */
export function shownDpi(page: FofficePageSize, shownPx: number, devicePixelRatio: number): number {
  const ratio = Math.min(Math.max(Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1, 1), 2);
  const natural = (page.widthPt / 72) * 96;
  const fit = natural > 0 && shownPx > 0 ? shownPx / natural : 1;
  return clampDpi(96 * ratio * fit, page);
}

/** A canvas's backing store given back now, not when a collector gets to it. */
export function zeroCanvas(c: HTMLCanvasElement): void {
  c.width = 0;
  c.height = 0;
  delete c.dataset.painted;
}

export default function PaginatedDocView(props: PaginatedDocViewProps) {
  const [phase, setPhase] = createSignal<"loading" | "ready" | "error">("loading", { ownedWrite: true });
  const [pages, setPages] = createSignal<PageItem[]>([], { ownedWrite: true });
  const [attempt, setAttempt] = createSignal(0, { ownedWrite: true });
  /**
   * Font gaps, kept on the view (`data-font-gaps`) for whoever looks into it: F-Office's own warnings for text the pack
   * had no face or glyph for.
   */
  const [gaps, setGaps] = createSignal("", { ownedWrite: true });
  /** Why the last open or paint failed: kept on the notice (`data-reason`) for whoever looks into it, never shown. */
  const [reason, setReason] = createSignal("", { ownedWrite: true });

  let alive = true;
  let turn = 0;
  let client: FofficeClient | null = null;
  let loading: Promise<FofficeClient> | null = null;
  let host: HTMLDivElement | undefined;
  let scroller: HTMLElement | null = null;
  let io: IntersectionObserver | null = null;
  /** Every page's canvas now in the view, with its page. */
  const canvases = new Map<HTMLCanvasElement, PageItem>();
  const painting = new Set<HTMLCanvasElement>();
  /** Pages whose zoom changed while they were being painted: painted again, at the new size, once that paint ends. */
  const again = new Set<HTMLCanvasElement>();
  /** What the observer last said of each canvas's page: near the scroller's view, or not. */
  const near = new WeakMap<HTMLCanvasElement, boolean>();
  /** The bytes and the attempt last opened: the same again (a session tick, a save) opens nothing. */
  let opened: { bytes: Uint8Array; attempt: number } | null = null;

  // A failed import (offline, a deploy that moved the chunk) is not kept: Try again imports again.
  const clientNow = () =>
    (loading ??= import("./fofficeClient").then(
      (m) => {
        const c = new m.FofficeClient();
        if (!alive) {
          c.dispose();
          throw new m.FofficeError("closed", "Pages was closed");
        }
        client = c;
        return c;
      },
      (e: unknown) => {
        loading = null;
        throw e;
      },
    ));

  const narrow = () => typeof matchMedia === "function" && matchMedia("(max-width: 600px) and (pointer: coarse)").matches;

  async function load(bytes: Uint8Array): Promise<void> {
    const t = ++turn;
    setPhase("loading");
    try {
      const c = await clientNow();
      const doc = await c.open(bytes, narrow());
      if (!doc || t !== turn || !alive) return;
      setGaps(doc.fontGaps.join(" | "));
      setPages(doc.pages.map((size, index) => ({ doc: doc.doc, index, size, gone: false })));
      setPhase("ready");
      props.onPosition?.(doc.pageCount > 0 ? { current: 1, total: doc.pageCount } : null);
      // The new pages keep the scroller where it was: once they are laid out, say which one is in view.
      requestAnimationFrame(() => requestAnimationFrame(() => t === turn && alive && position()));
    } catch (e) {
      if (t !== turn || !alive) return;
      setReason(e instanceof Error ? e.message : String(e));
      setPages([]);
      setPhase("error");
      props.onPosition?.(null);
    }
  }

  createEffect(
    () => [props.bytes(), attempt()] as const,
    ([bytes, n]) => {
      if (opened && opened.attempt === n && sameBytes(opened.bytes, bytes)) return;
      opened = { bytes, attempt: n };
      void load(bytes);
    },
  );

  async function paint(canvas: HTMLCanvasElement): Promise<void> {
    const item = canvases.get(canvas);
    const c = client;
    if (!item || item.gone || !c || painting.has(canvas) || canvas.dataset.painted === String(item.doc)) return;
    painting.add(canvas);
    try {
      const shown = canvas.parentElement?.getBoundingClientRect().width ?? 0;
      const r = await c.renderPage(item.index, shownDpi(item.size, shown, typeof devicePixelRatio === "number" ? devicePixelRatio : 1));
      if (!r || item.gone || !alive || r.doc !== item.doc) return;
      // Scrolled away while it was being painted: its pixels are not kept.
      if (near.get(canvas) === false) return zeroCanvas(canvas);
      canvas.width = r.width;
      canvas.height = r.height;
      canvas.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(r.pixels), r.width, r.height), 0, 0);
      canvas.dataset.painted = String(item.doc);
    } catch (e) {
      if (!item.gone && alive) {
        setReason(e instanceof Error ? e.message : String(e));
        setPages([]);
        setPhase("error");
        props.onPosition?.(null);
      }
    } finally {
      painting.delete(canvas);
      if (again.delete(canvas) && alive && !item.gone) {
        delete canvas.dataset.painted;
        if (near.get(canvas) !== false) void paint(canvas);
      }
    }
  }

  const seen = (entries: IntersectionObserverEntry[]) => {
    for (const e of entries) {
      const c = e.target.querySelector("canvas");
      if (!c) continue;
      near.set(c, e.isIntersecting);
      if (e.isIntersecting) void paint(c);
      else if (!painting.has(c)) zeroCanvas(c);
    }
  };

  // A new zoom: the pages' boxes resize with it (CSS), so each page near the view is painted again at its new width,
  // once the new boxes are laid out; the rest paint as they come near, as ever.
  let zoomShown: number | null = null;
  createEffect(
    () => props.zoom?.() ?? 1,
    (z) => {
      const before = zoomShown;
      zoomShown = z;
      if (before === null || before === z) return;
      requestAnimationFrame(() => {
        if (!alive) return;
        for (const c of canvases.keys()) {
          if (painting.has(c)) {
            again.add(c);
            continue;
          }
          delete c.dataset.painted;
          if (near.get(c) !== false) void paint(c);
        }
        position();
      });
    },
  );

  /** The page whose box holds the line two fifths down the scroller. */
  const position = () => {
    if (!scroller || !host) return;
    const list = [...canvases.values()].filter((p) => !p.gone);
    if (list.length === 0) return;
    const box = scroller.getBoundingClientRect();
    const line = box.top + box.height * 0.4;
    const els = host.querySelectorAll<HTMLElement>(".dlv-pages-page");
    let current = 1;
    els.forEach((el, i) => {
      if (el.getBoundingClientRect().top <= line) current = i + 1;
    });
    props.onPosition?.({ current, total: list.length });
  };
  let raf = 0;
  const onScroll = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      position();
    });
  };

  onSettled(() => {
    scroller = host?.closest<HTMLElement>(".dlv-office-docwrap") ?? null;
    if (typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(seen, { root: scroller, rootMargin: PAGES_AHEAD });
      for (const c of canvases.keys()) if (c.parentElement) io.observe(c.parentElement);
    }
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller?.removeEventListener("scroll", onScroll);
  });

  onCleanup(() => {
    alive = false;
    turn += 1;
    if (raf) cancelAnimationFrame(raf);
    io?.disconnect();
    io = null;
    for (const [c, item] of canvases) {
      item.gone = true;
      zeroCanvas(c);
    }
    canvases.clear();
    client?.dispose();
    client = null;
    props.onPosition?.(null);
  });

  /** A page's canvas, as it is drawn: observed, and the first page painted at once whatever the observer says. */
  const mountCanvas = (item: PageItem, canvas: HTMLCanvasElement) => {
    canvases.set(canvas, item);
    queueMicrotask(() => {
      if (item.gone) return;
      if (canvas.parentElement) io?.observe(canvas.parentElement);
      if (item.index === 0 || !io) void paint(canvas);
    });
  };

  /** A page leaving the view (a newer document, or Pages closing): unobserved and its pixels given back. */
  const unmountCanvas = (item: PageItem, canvas: HTMLCanvasElement | undefined) => {
    item.gone = true;
    if (!canvas) return;
    canvases.delete(canvas);
    if (canvas.parentElement) io?.unobserve(canvas.parentElement);
    zeroCanvas(canvas);
  };

  const label = (item: PageItem) => t("deliverables.pages.pageOf", { n: String(item.index + 1), of: String(untrack(pages).length) });

  return (
    <div ref={(el) => (host = el)} class="dlv-pages" aria-busy={phase() === "loading" ? "true" : undefined} data-font-gaps={gaps() || undefined}>
      <Show when={phase() === "error"}>
        <p class="dlv-notice dlv-pages-error" role="alert" data-reason={reason() || undefined}>
          <span>{PAGES_WORDS.failed}</span>
          <span class="dlv-notice-actions">
            <button type="button" class="dlv-link" onClick={() => setAttempt(attempt() + 1)}>
              {PAGES_WORDS.tryAgain}
            </button>
            <button type="button" class="dlv-link" onClick={() => props.onLeave()}>
              {props.leaveLabel}
            </button>
          </span>
        </p>
      </Show>
      <Show when={phase() === "loading" && pages().length === 0}>
        <div class="dlv-paper dlv-pages-page dlv-pages-skel" role="status" aria-label={PAGES_WORDS.rendering} data-paper={props.dimPaper ? "dim" : "white"}>
          <span class="dlv-skel" />
          <span class="dlv-skel" />
          <span class="dlv-skel" />
          <span class="dlv-skel" />
          <span class="dlv-skel" />
        </div>
      </Show>
      <For each={pages()}>
        {(item) => {
          let canvas: HTMLCanvasElement | undefined;
          onCleanup(() => unmountCanvas(item, canvas));
          return (
            <div
              class="dlv-paper dlv-pages-page"
              role="img"
              aria-label={label(item)}
              data-page={String(item.index + 1)}
              data-paper={props.dimPaper ? "dim" : "white"}
              style={`--dlv-page-w:${Math.round((item.size.widthPt / 72) * 96)}px;aspect-ratio:${item.size.widthPt} / ${item.size.heightPt}`}
            >
              <canvas
                ref={(el) => {
                  canvas = el;
                  mountCanvas(item, el);
                }}
                width={0}
                height={0}
              />
            </div>
          );
        }}
      </For>
    </div>
  );
}
