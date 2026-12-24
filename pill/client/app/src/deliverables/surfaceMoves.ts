// How many times the shared Deliverable Surface (`sharedSurface.tsx`) has been moved between its hosts by a plain
// re-insert: where the browser has no `moveBefore` (WebKit: the desktop app, iPadOS and iOS, Safari), a move reloads
// every frame in the surface. A view whose frame must not be reloaded under it (a hub web page's live view,
// `CodeAndDocsAdapter`'s `LivePage`) is drawn afresh on each, its state kept on this device (`viz/view.ts`
// `loadState`). A move by `moveBefore` keeps the frame as it is, and is never counted. A module of its own, so an
// adapter reads it without importing the surface that mounts it.

import { createSignal } from "solid-js";

const [moves, setMoves] = createSignal(0, { ownedWrite: true });

/** Bumped on each plain re-insert of the surface's node: read it to draw a frame afresh after one. */
export const surfaceReparentRev = moves;

/** Counts a plain re-insert, said before the node is moved: the screen catches up before the reloaded frame speaks. */
export function noteSurfaceReparented(): void {
  setMoves((n) => n + 1);
}
