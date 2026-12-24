// Where a box beside a selection goes: centred on it, wholly on the screen.

/** The space kept clear of the screen's edges. */
export const EDGE = 12;

/** The left edge of a box `width` wide, centred on `mid`, on a screen `screen` wide, `EDGE` clear of both sides. */
export function placed(mid: number, width: number, screen: number): number {
  const w = Math.min(width, screen - 2 * EDGE);
  return Math.round(Math.min(Math.max(mid - w / 2, EDGE), screen - EDGE - w));
}
