// The presentation editor's pictures: the slide in view, drawn large, and the filmstrip's, drawn small by the same
// engine call, that one first and outward from it (`thumbOrder`), a moment after the deck last changed, so a run of
// edits (a held arrow key) draws them once. Only a slide whose key moved is drawn again (`thumbKeys`): an edit to one
// slide redraws that one, not the 48 round it. A picture stays while its newer one is on its way: the strip never
// blinks. A slide with no picture (not drawn yet, too heavy to keep small, or one the engine could not draw) shows its
// words instead.
//
// The engine draws from the copy it has open, which trails the session's view while a newer copy opens: a slide's
// index in the view may name another slide in that copy (a move, a delete, a duplicate). Each copy handed to the
// engine carries its own slide order, and a picture is drawn for (and kept under) a slide only where that copy holds
// the slide at that index: a picture of one slide is never shown or kept for another.

import { createEffect, createSignal, onCleanup, untrack, type Accessor } from "solid-js";
import { svgUrl } from "../../md/imageRef";
import { thumbKeys, thumbOrder } from "./deckModel";
import type { OfficeEngineClient } from "./engineClient";
import type { EngineProjection } from "./engineProjection";
import type { DocumentInspection, SlideSummary } from "./officeTypes";

/** The filmstrip draws this many slides' pictures at most, round the one in view (`thumbOrder`). */
export const THUMBS_MOST = 48;
/** A slide's picture past this many characters of SVG (its own images inside it) is not kept small: its words stand in. */
export const THUMB_MOST_CHARS = 400_000;
/** The filmstrip's pictures are drawn this long after the deck last changed: a run of edits draws them once. */
export const THUMB_WAIT_MS = 180;

/** One copy of the deck as handed to the engine: its slides in order, by id, and each one's filmstrip key. */
interface CopyMeta {
  ids: readonly number[];
  keys: ReadonlyMap<number, string>;
}

export interface SlideDrawingOptions {
  projection: Pick<EngineProjection, "client" | "version" | "opened" | "open">;
  /** The session's view: the bytes the engine is to open, and what they hold. */
  view: Accessor<{ bytes: Uint8Array; inspection: Pick<DocumentInspection, "deck" | "targets"> }>;
  /** The view's slides, in order (`view().inspection.deck.slides`). */
  slides: Accessor<readonly SlideSummary[]>;
  /** The index of the slide in view. */
  active: Accessor<number>;
  /** The file the edits stand on (`session.baseHash`). */
  base: () => string;
  /** The file's name, for the engine. */
  name: () => string;
  /** No filmstrip: no small pictures drawn or kept. */
  compact: () => boolean;
  /** Default `THUMB_WAIT_MS`. */
  thumbWaitMs?: number;
}

export interface SlideDrawing {
  /** The slide in view's picture (a `data:` address), null until drawn. */
  slideUrl: Accessor<string | null>;
  drawFailed: Accessor<boolean>;
  /** Each slide's filmstrip picture, by id. */
  thumbs: Accessor<Readonly<Record<number, string>>>;
}

export function createSlideDrawing(o: SlideDrawingOptions): SlideDrawing {
  const { projection } = o;
  const wait = o.thumbWaitMs ?? THUMB_WAIT_MS;

  // Each copy handed to the engine carries its slides' order and filmstrip keys, read from the view it came with: a
  // picture is keyed by the copy the engine drew it from, never by a newer view the engine has not opened yet.
  const metaOf = new WeakMap<Uint8Array, CopyMeta>();
  createEffect(
    () => o.view().bytes,
    (bytes) => {
      const view = untrack(o.view);
      if (view.bytes === bytes) {
        metaOf.set(bytes, {
          ids: (view.inspection.deck?.slides ?? []).map((s) => s.slide_id),
          keys: thumbKeys(view.inspection.targets?.slides, o.base()),
        });
      }
      void projection.open(bytes, untrack(o.name));
    },
  );
  /** A slide's filmstrip key in the copy the engine has open: its part's hash and place, else the engine's version. */
  const thumbKey = (meta: CopyMeta | undefined, slideId: number, version: number): string => meta?.keys.get(slideId) ?? `v${version}`;

  const [slideUrl, setSlideUrl] = createSignal<string | null>(null, { ownedWrite: true });
  const [drawFailed, setDrawFailed] = createSignal(false, { ownedWrite: true });
  const [thumbs, setThumbs] = createSignal<Readonly<Record<number, string>>>({}, { ownedWrite: true });
  /** The key (`thumbKey`) each slide's picture was last drawn, or passed over, for. */
  const thumbAt = new Map<number, string>();

  function keepThumb(slideId: number, key: string, url: string | null): void {
    thumbAt.set(slideId, key);
    setThumbs((all) => {
      if (url === null) return slideId in all ? Object.fromEntries(Object.entries(all).filter(([id]) => Number(id) !== slideId)) : all;
      return all[slideId] === url ? all : { ...all, [slideId]: url };
    });
  }

  let drawTurn = 0;
  createEffect(
    () => ({ v: projection.version(), b: projection.opened(), c: projection.client(), i: o.active(), n: o.slides().length }),
    ({ v, b, c, i, n }) => {
      if (!c || n === 0) return;
      // Bumped first: a picture still on its way for the slide in view before is never shown for this one.
      const t = ++drawTurn;
      const slideId = untrack(o.slides)[i]?.slide_id;
      const meta = b ? metaOf.get(b) : undefined;
      // The copy the engine has open holds another slide here (a move it has not opened yet): its open draws this one.
      if (meta && meta.ids[i] !== slideId) return;
      c.call("pptx.svg", i).then(
        (svg) => {
          if (t !== drawTurn) return;
          // An SVG is shown from a `data:` address, never a `blob:` one (`md/imageRef.ts`).
          const url = svgUrl(new TextEncoder().encode(svg));
          setSlideUrl(url);
          setDrawFailed(false);
          // The slide in view is its own filmstrip picture: drawn once for both, kept only by a copy that says it is.
          if (slideId !== undefined && meta?.ids[i] === slideId && !untrack(o.compact)) {
            keepThumb(slideId, thumbKey(meta, slideId, v), svg.length <= THUMB_MOST_CHARS ? url : null);
          }
        },
        () => t === drawTurn && setDrawFailed(true),
      );
    },
  );

  let thumbTurn = 0;
  let thumbTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(thumbTimer));
  async function drawThumbs(c: OfficeEngineClient, version: number, opened: Uint8Array | null, at: number, turn: number): Promise<void> {
    const list = untrack(o.slides);
    const meta = opened ? metaOf.get(opened) : undefined;
    for (const index of thumbOrder(list.length, at, THUMBS_MOST)) {
      const s = list[index];
      // Only where the open copy holds this slide at this index: elsewhere the copy's open draws it.
      if (!s || !meta || meta.ids[index] !== s.slide_id) continue;
      const key = thumbKey(meta, s.slide_id, version);
      if (thumbAt.get(s.slide_id) === key) continue;
      let svg: string | null = null;
      try {
        svg = await c.call("pptx.svg", index);
      } catch {
        // This slide keeps its words; the others are still drawn.
      }
      // A newer deck, or a move to another slide: that pass draws what this one has not.
      if (turn !== thumbTurn) return;
      keepThumb(s.slide_id, key, svg !== null && svg.length <= THUMB_MOST_CHARS ? svgUrl(new TextEncoder().encode(svg)) : null);
    }
    // A slide that left the deck takes its picture with it.
    const here = new Set(list.map((s) => s.slide_id));
    for (const id of [...thumbAt.keys()]) if (!here.has(id)) thumbAt.delete(id);
    setThumbs((all) => (Object.keys(all).every((id) => here.has(Number(id))) ? all : Object.fromEntries(Object.entries(all).filter(([id]) => here.has(Number(id))))));
  }
  createEffect(
    () => ({ v: projection.version(), b: projection.opened(), c: projection.client(), i: o.active(), ids: o.slides().map((s) => s.slide_id).join(" "), on: !o.compact() }),
    ({ v, b, c, i, on }) => {
      clearTimeout(thumbTimer);
      const turn = ++thumbTurn;
      if (!c || !on) return;
      thumbTimer = setTimeout(() => void drawThumbs(c, v, b, i, turn), wait);
    },
  );

  return { slideUrl, drawFailed, thumbs };
}
