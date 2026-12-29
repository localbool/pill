// The capsules to choose from: at the top of the New project sheet, and at the head of a project an agent proposes.

import { createEffect, createMemo, onCleanup, onSettled, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { CapsuleId } from "./capsules";
import { canDraw, reprint } from "./engine";
import { Stage } from "./stage";
import { BIG, Ring } from "./ring";
import type { Finish } from "./finishes";

export interface RingHandle {
  finish: () => Finish;
  /** Where the one taken is on the page, and how long it is drawn. */
  at: () => { x: number; y: number; len: number } | null;
  /** Put away as it leaves, and back if it never went. */
  hide: (on: boolean) => void;
  pick: (id: string) => void;
}
export interface RingProps {
  name: string;
  /** The one it starts on; left out, they go round until one is taken. */
  start?: CapsuleId | null;
  /** The ones beside the one taken stay half in sight. */
  peek?: boolean;
  /** The surface it is drawn on. */
  surface?: string;
  class?: string;
  disabled?: boolean;
  /** It stands over the field it is named in, and is made shorter while a phone's keyboard is up (craft.css). */
  shortens?: boolean;
  ref?: (h: RingHandle | null) => void;
  /** Told each one that comes to the front; `byHand`, whether the member brought it there. */
  onPick?: (f: Finish, byHand: boolean) => void;
}
export function RingStage(props: RingProps): JSX.Element {
  let cv: HTMLCanvasElement | undefined;
  let stage: Stage | null = null;
  let touched = false;
  const ring = untrack(() => new Ring(props.start ?? null, props.peek));
  /** How many pixels one of its units is, where the one taken lies. */
  const unit = (h: number) => (1 / Math.tan((((ring.cam.lens ?? 14) / 2) * Math.PI) / 180) / ((ring.cam.far ?? 15) - 3.1)) * (h / 2);
  onSettled(() => {
    if (!cv || !canDraw()) return;
    ring.onPick = (f) => {
      const byHand = touched;
      queueMicrotask(() => props.onPick?.(f, byHand));
    };
    stage = new Stage(cv, cv.clientWidth, cv.clientHeight, (dt) => ring.play(dt), { surface: () => props.surface ?? "--u-panel", rest: () => ring.rest() });
    void document.fonts?.ready.then(() => (reprint(), stage?.wake()));
    let tall = cv.clientHeight;
    const ro = new ResizeObserver(() => {
      if (!cv) return;
      stage?.size(cv.clientWidth, cv.clientHeight);
      // made shorter for the keyboard: whole over the field it came up for, wherever the browser scrolled to show that
      if (cv.clientHeight < tall && props.shortens) {
        const pane = cv.closest(".u-sheet-b");
        if (pane) pane.scrollTop = 0;
      }
      tall = cv.clientHeight;
    });
    ro.observe(cv);
    props.ref?.({
      finish: () => ring.finish,
      at: () => {
        const r = cv?.getBoundingClientRect();
        return r && r.width ? { x: r.left + r.width / 2, y: r.top + r.height * 0.46, len: 2.5 * BIG * unit(r.height) } : null;
      },
      hide: (on) => cv && (cv.style.visibility = on ? "hidden" : ""),
      pick: (id) => {
        // it is there already, or in the hand that is bringing it
        if (ring.held || ring.finish.id === id) return;
        touched = false;
        ring.pick(id);
        stage?.wake();
      },
    });
    return () => (ro.disconnect(), props.ref?.(null));
  });
  onCleanup(() => stage?.dispose());
  // through a memo: a comment typed on the card, or a model picked, writes what the name is read from, and is no reason
  // to draw the capsule again
  createEffect(
    createMemo(() => props.name.trim()),
    (n) => {
      ring.call(n);
      stage?.wake();
    },
  );
  let last: { x: number; t: number; far: number } | null = null;
  return (
    <canvas
      ref={(el) => (cv = el)}
      class={`cft-ring${props.class ? ` ${props.class}` : ""}`}
      aria-hidden="true"
      data-u-pic=""
      data-off={props.disabled ? "" : undefined}
      onPointerDown={(e) => {
        if (props.disabled) return;
        cv!.setPointerCapture(e.pointerId);
        last = { x: e.clientX, t: e.timeStamp, far: 0 };
        touched = true;
        ring.grab();
        stage?.wake();
      }}
      onPointerMove={(e) => {
        if (!last || !cv) return;
        ring.drag(e.clientX - last.x, (e.timeStamp - last.t) / 1000, Ring.SPREAD * 2.5 * BIG * unit(cv.clientHeight));
        last = { x: e.clientX, t: e.timeStamp, far: last.far + Math.abs(e.clientX - last.x) };
      }}
      onPointerUp={(e) => {
        const tap = last && last.far < 4;
        last = null;
        ring.free();
        // a press on one at the side brings it round
        if (tap && cv) {
          const r = cv.getBoundingClientRect();
          const u = (e.clientX - r.left) / r.width - 0.5;
          if (Math.abs(u) > 0.12) ring.step(u > 0 ? 1 : -1);
        }
        stage?.wake();
      }}
      onPointerCancel={() => ((last = null), ring.free())}
    />
  );
}
