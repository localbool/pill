// The picture view's geometry (ImageAdapter.tsx), pure so it is tested with no page: the zoom that fits a picture in
// its view, and the stage's transform (centred out of flow, so a picture's own size never sizes the view).

export const ZOOM_MIN = 0.05;
export const ZOOM_MAX = 16;
/** A drag shorter than this (in `[0, 1]` of the picture) is a point. */
export const POINT_MOST = 0.004;
/** The margin a fitted picture keeps inside its view; a card's crop is a glimpse, fitted edge to edge. */
export const FIT_PAD = 24;

/**
 * The zoom that fits a picture of natural size `n` inside a view of `w` by `h` (less `pad`), never past 1:1 (a small
 * icon stays its own size). Never floored at `ZOOM_MIN`: a 3024×4032 phone photo or a 1440×9000 page screenshot needs
 * less than that to show whole in a card's crop. A view not laid out yet (no room) gives the least zoom; the view's
 * resize fits it again.
 */
export function fitZoomFor(n: { w: number; h: number }, w: number, h: number, pad = FIT_PAD): number {
  const z = Math.min((w - pad) / n.w, (h - pad) / n.h, 1);
  return Number.isFinite(z) && z > 0 ? Math.min(ZOOM_MAX, z) : ZOOM_MIN;
}

/**
 * The zoom after a step of `f` from `z`. Its floor is `ZOOM_MIN`, or the fit or the zoom it is at when either is
 * smaller, so zooming out never zooms in: not a picture fitted below `ZOOM_MIN`, nor an unfitted super-tall one left
 * below it when its view grew taller (`#19502`).
 */
export function zoomStep(z: number, f: number, fit: number): number {
  return Math.min(ZOOM_MAX, Math.max(Math.min(ZOOM_MIN, fit, z), z * f));
}

/** The stage's transform: its centre on the view's centre, moved by the pan (in screen pixels), then scaled about it. */
export function stageTransform(pan: { x: number; y: number }, zoom: number): string {
  return `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px) scale(${zoom})`;
}

/**
 * Whether a press on the picture marks (a pin or a box) rather than pans: the main button while Notes annotates, unless
 * Space is held. The middle button always pans; reading, every drag pans.
 */
export function marksOnPress(annotating: boolean, button: number, spaceHeld: boolean): boolean {
  return annotating && button === 0 && !spaceHeld;
}

/**
 * The pan that keeps the point under the pointer where it is as the zoom goes from `z0` to `z1`: `ox`, `oy` are the
 * pointer's offset from the view's centre (where the stage is centred before its pan), in screen pixels. A point of the
 * picture at `(o - pan) / z0` from the stage's centre is drawn at `o` again after the zoom.
 */
export function zoomPanFor(pan: { x: number; y: number }, z0: number, z1: number, ox: number, oy: number): { x: number; y: number } {
  if (!(z0 > 0) || !Number.isFinite(z1) || !(z1 > 0)) return { x: pan.x, y: pan.y };
  const k = z1 / z0;
  return { x: ox - (ox - pan.x) * k, y: oy - (oy - pan.y) * k };
}

/** A zoom out that comes this near the fit (a hundredth above it) is the fit. */
export const FIT_NEAR = 1.01;

/**
 * Whether a zoom out from `z0` to `z1` has come back to the fit, so the picture is fitted again rather than left a hair
 * off it. A picture already smaller than its fit is left alone: zooming out never makes it bigger (`#19502`).
 */
export function backToFit(z0: number, z1: number, fit: number): boolean {
  return z1 < z0 && z1 <= fit * FIT_NEAR && z0 >= fit / FIT_NEAR;
}

/**
 * The pan kept so the picture stays in its view, by the fit's own margin (half of `pad` a side): along each way, one
 * larger than the view shows at most that margin past its edge, so a pin on the edge keeps its whole number; one smaller
 * keeps that margin from the view's edge. At the fit it is centred. `n` is the picture's natural size, `v` the view's own.
 */
export function clampPan(pan: { x: number; y: number }, zoom: number, n: { w: number; h: number }, v: { w: number; h: number }, pad = FIT_PAD): { x: number; y: number } {
  const along = (p: number, size: number, room: number) => {
    const most = Math.abs(size * zoom - Math.max(0, room - pad)) / 2;
    // Under half a pixel is a rounding, not room: along the side that limits its fit a dragged picture goes nowhere, and
    // stays fitted. Along the other, where the view has room beside it, it moves, and is fitted no more.
    return Number.isFinite(p) && Number.isFinite(most) && most > 0.5 ? Math.min(most, Math.max(-most, p)) : 0;
  };
  return { x: along(pan.x, n.w, v.w), y: along(pan.y, n.h, v.h) };
}
