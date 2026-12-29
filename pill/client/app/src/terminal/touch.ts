// A finger on a terminal (xterm.js 6 knows a mouse alone): its way through the scrollback, to the pixel and gliding on
// (`glide.ts`), and what it selects: a word held, dragged on by the cell. Wired to one xterm.js and its host.
//
// - Scrolling: whole lines are xterm.js's own (`scrollLines`), the part of one between them a `translate` on its rows
//   (`.xterm-screen`), written as the rows themselves are drawn (`onRender`), so the two never part for a frame. A touch
//   stops it at once; so does a full-screen program (the alternate screen has no scrollback). It comes to rest on a line.
// - Selecting: a finger held `HOLD_MS` within `SLOP_PX` selects the word under it; dragged on, whole cells to it; at the
//   top or the bottom edge a line more every `EDGE_MS`. The press a browser makes of that touch is not made.
// - A tap clears what is selected, else it is the terminal's own (the keyboard comes up).

import type { Terminal } from "@xterm/xterm";
import { START_SPEED, SETTLE_MS, STOP_SPEED, Speed, atOf, glideBy, spanOf, wordAt } from "./glide";
import { hapticDetent } from "../platform/haptics";

export const HOLD_MS = 380;
export const SLOP_PX = 8;
export const EDGE_MS = 50;
/** This near the top or the bottom, a selection drags the scrollback with it. */
const EDGE_PX = 24;
/** Rows asked for and never drawn (a hidden page): the shift is written without them. */
const DRAWN_MS = 100;

export function onTouch(t: Terminal, host: HTMLElement): { stop(): void; dispose(): void } {
  const screen = () => host.querySelector<HTMLElement>(".xterm-screen");
  const buf = () => t.buffer.active;
  const line = () => Math.max(8, (screen()?.clientHeight || host.clientHeight) / Math.max(1, t.rows));
  const alternate = () => buf().type === "alternate";

  // ------------------------------------------------------------------ the scrollback
  let part = 0;
  let drawn = 0;
  let owed: ReturnType<typeof setTimeout> | undefined;
  const shift = () => {
    if (owed !== undefined) (clearTimeout(owed), (owed = undefined));
    if (drawn === part) return;
    drawn = part;
    const el = screen();
    if (el) el.style.translate = part ? `0 ${-part}px` : "";
  };
  /** The view at `px` from the scrollback's start: its lines, then (as they are drawn) the part of one between. */
  const showAt = (px: number) => {
    const to = atOf(px, line(), buf().baseY);
    part = Math.round(to.part * 4) / 4;
    const by = to.row - buf().viewportY;
    if (!by) return owed === undefined ? shift() : undefined;
    t.scrollLines(by);
    owed ??= setTimeout(shift, DRAWN_MS);
  };
  const here = () => buf().viewportY * line() + part;
  const rendered = t.onRender(() => {
    if (owed !== undefined) shift();
  });

  let frame = 0;
  /** At rest, on a line: nothing between two is left cut at the top. */
  const settle = () => {
    if (!part) return;
    const from = here();
    const to = Math.round(from / line()) * line();
    const began = performance.now();
    const step = (at: number) => {
      const k = Math.min(1, Math.max(0, (at - began) / SETTLE_MS));
      showAt(from + (to - from) * (1 - (1 - k) ** 3));
      frame = k < 1 && !alternate() ? requestAnimationFrame(step) : 0;
      if (!frame) ((part = 0), owed === undefined && shift());
    };
    frame = requestAnimationFrame(step);
  };
  const glide = (speed: number) => {
    let last = performance.now();
    let px = here();
    let v = -speed;
    const step = (at: number) => {
      frame = 0;
      if (alternate()) return flat();
      const g = glideBy(v, Math.max(0, at - last));
      last = at;
      v = g.speed;
      px += g.px;
      const end = buf().baseY * line();
      showAt(px);
      if (px <= 0 || px >= end) return flat();
      if (Math.abs(v) < STOP_SPEED) return settle();
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  };
  const halt = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };
  /** Whole lines alone again: at an end, on another screen, resized, or typed into. */
  const flat = () => {
    halt();
    part = 0;
    if (owed === undefined) shift();
  };
  const swapped = t.buffer.onBufferChange(flat);
  const resized = t.onResize(flat);
  const typed = t.onData(flat);

  // ------------------------------------------------------------------ a finger
  let y0 = 0;
  let x0 = 0;
  let px0 = 0;
  let mode: "" | "wait" | "scroll" | "select" | "still" = "";
  let hold: ReturnType<typeof setTimeout> | undefined;
  let edge: ReturnType<typeof setInterval> | undefined;
  let word = { from: 0, to: 0 };
  let at = { x: 0, y: 0 };
  let touchedAt = 0;
  const speed = new Speed();

  /** The cell under a point, counted from the first cell of all. */
  const cellAt = (x: number, y: number) => {
    const r = screen()?.getBoundingClientRect() ?? host.getBoundingClientRect();
    const col = Math.max(0, Math.min(t.cols - 1, Math.floor(((x - r.left) / Math.max(1, r.width)) * t.cols)));
    const row = Math.max(0, Math.min(t.rows - 1, Math.floor((y - r.top) / line())));
    return { col, row: buf().viewportY + row };
  };
  const select = (span: { from: number; to: number }) => t.select(span.from % t.cols, Math.floor(span.from / t.cols), span.to - span.from);
  const pick = () => {
    hold = undefined;
    const { col, row } = cellAt(at.x, at.y);
    const l = buf().getLine(row);
    if (!l) return;
    const cells = Array.from({ length: t.cols }, (_, i) => {
      const c = l.getCell(i);
      return !c || c.getWidth() === 0 ? "" : c.getChars() || " ";
    });
    mode = "select";
    flat();
    const w = wordAt(cells, col);
    word = { from: row * t.cols + w.from, to: row * t.cols + w.to };
    select(word);
    hapticDetent();
  };
  const extend = () => {
    const { col, row } = cellAt(at.x, at.y);
    select(spanOf(word, row * t.cols + col));
  };
  const atEdge = () => {
    const r = host.getBoundingClientRect();
    const dir = at.y < r.top + EDGE_PX ? -1 : at.y > r.bottom - EDGE_PX ? 1 : 0;
    if (!dir) return void (edge !== undefined && (clearInterval(edge), (edge = undefined)));
    edge ??= setInterval(() => {
      const b = host.getBoundingClientRect();
      t.scrollLines(at.y < b.top + EDGE_PX ? -1 : 1);
      extend();
    }, EDGE_MS);
  };
  const letGo = () => {
    if (hold !== undefined) clearTimeout(hold);
    if (edge !== undefined) clearInterval(edge);
    hold = edge = undefined;
  };

  const start = (e: TouchEvent) => {
    touchedAt = performance.now();
    letGo();
    if (e.touches.length !== 1) {
      mode = "";
      return;
    }
    const p = e.touches[0]!;
    // Stopped by a finger: that touch is no tap.
    mode = frame ? "still" : "wait";
    halt();
    at = { x: p.clientX, y: p.clientY };
    [x0, y0, px0] = [p.clientX, p.clientY, here()];
    speed.clear();
    speed.move(p.clientY, e.timeStamp);
    hold = setTimeout(pick, HOLD_MS);
  };
  const move = (e: TouchEvent) => {
    const p = e.touches[0];
    if (!mode || !p || e.touches.length !== 1) return;
    at = { x: p.clientX, y: p.clientY };
    if (mode === "select") {
      e.preventDefault();
      extend();
      return atEdge();
    }
    if (mode !== "scroll") {
      if (Math.hypot(p.clientX - x0, p.clientY - y0) <= SLOP_PX) return;
      letGo();
      // Sideways is the shell's (its swipe back), and a full-screen program has no scrollback.
      if (alternate() || Math.abs(p.clientX - x0) > Math.abs(p.clientY - y0)) return void (mode = "");
      mode = "scroll";
      // From here, not from where it landed: the rows never jump by the slop.
      [y0, px0] = [p.clientY, here()];
    }
    if (alternate()) return flat();
    e.preventDefault();
    speed.move(p.clientY, e.timeStamp);
    showAt(px0 - (p.clientY - y0));
  };
  const end = (e: TouchEvent) => {
    letGo();
    const was = mode;
    mode = "";
    if (was === "select") return e.preventDefault();
    if (was === "scroll") {
      const v = speed.of(e.timeStamp);
      return Math.abs(v) >= START_SPEED ? glide(v) : settle();
    }
    if (was === "still") {
      e.preventDefault();
      return settle();
    }
    if (was === "wait" && t.hasSelection()) {
      e.preventDefault();
      t.clearSelection();
    }
  };
  const cancel = () => {
    letGo();
    if (mode === "scroll" || mode === "still") settle();
    mode = "";
  };
  /** Android makes a right press of a long one, which xterm.js would select by again, and the system draw a menu for. */
  const menu = (e: Event) => {
    if ((e as PointerEvent).pointerType !== "touch" && performance.now() - touchedAt > 1500) return;
    e.preventDefault();
    e.stopPropagation();
  };
  host.addEventListener("touchstart", start, { passive: true });
  host.addEventListener("touchmove", move, { passive: false });
  host.addEventListener("touchend", end, { passive: false });
  host.addEventListener("touchcancel", cancel, { passive: true });
  host.addEventListener("contextmenu", menu, true);

  return {
    /** Everything under way let go of: typed into by a key of the screen's own, or no longer on screen (whose rows, with no
     *  height to measure, would be scrolled by a made-up one). */
    stop() {
      letGo();
      mode = "";
      flat();
    },
    dispose() {
      letGo();
      halt();
      if (owed !== undefined) clearTimeout(owed);
      host.removeEventListener("touchstart", start);
      host.removeEventListener("touchmove", move);
      host.removeEventListener("touchend", end);
      host.removeEventListener("touchcancel", cancel);
      host.removeEventListener("contextmenu", menu, true);
      for (const d of [rendered, swapped, resized, typed]) d.dispose();
    },
  };
}
