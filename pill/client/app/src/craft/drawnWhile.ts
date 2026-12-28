// Whether a capsule that stays on screen is drawn: New project's ring, a proposal card's, a setup discussion's head.

import { createMemo } from "solid-js";
import { canDraw, ready } from "./engine";

/**
 * Whether one is drawn while `on`. That is settled as it comes up: a device found too slow meanwhile keeps the one it
 * shows, at rest (`stage.ts`), so nothing under it moves, and the next to come up is a picture. It goes only with
 * nothing to draw it with.
 */
export const drawnWhile = (on: () => boolean): (() => boolean) => createMemo<boolean>((was) => on() && (was ? ready() : canDraw()));
