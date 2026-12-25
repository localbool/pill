// The sign-in page's capsule: the one the first sync draws (craft/LaunchLayer.tsx), met a screen earlier with its cap
// off. Open, this screen has no hub. As it pairs the cap comes down, and while a signed-in device decides it lies with
// this screen's name on it, a hair from shut. Decoration alone: every state it shows is said in words beside it, and
// where it cannot be drawn a flat one stands in its place. At rest it draws nothing (craft/stage.ts).

import { Show, createEffect, createSignal, onSettled } from "solid-js";
import type { JSX } from "@solidjs/web";
import { canDraw, reprint, shrink, warm } from "../craft/engine";
import { Stage } from "../craft/stage";
import type { Play } from "../craft/stage";
import { finishOf } from "../craft/finishes";
import { LIE } from "../craft/ring";
import { less, springy } from "../craft/clock";
import { axis, clamp, mix, mul, slerp } from "../craft/math";

/** `open`: no hub yet. `near`: asking one. `held`: a signed-in device decides. `off`: the hub was not reached. */
export type CapStage = "open" | "near" | "held" | "off";

/** Each one's cap: how far off its seat along the capsule, how far it leans, how far aside. `lie`: it lies, to be read. */
const POSE: Record<CapStage, { gap: number; lean: number; side: number; lie: number }> = {
  open: { gap: 0.74, lean: 0.14, side: 0.08, lie: 0 },
  near: { gap: 0.2, lean: 0, side: 0, lie: 0 },
  held: { gap: 0.1, lean: 0, side: 0, lie: 1 },
  off: { gap: 0.8, lean: 0.4, side: 0.22, lie: 0 },
};
/** As the logo's own capsule stands, and the first sync's as it starts. */
const STAND = mul(axis(0, 0, 1, -0.21), axis(0, 1, 0, 0.4));
/** With nothing drawn by then (ms), the flat one comes; it goes again if the drawing is only late, as on a slow phone. */
const FLAT_MS = 1_600;
/** In less room than this (px) there is none: the words and the keyboard need it more. */
const SMALLEST = 132;

/** One for the page: a pairing opens where the sign-in page left it, so its cap is never seen to start over. */
class Pose {
  private readonly come = springy(0, 0.9, 0.08);
  private readonly gap = springy(0, 1.1, 0.16);
  private readonly lean = springy(0, 1.1, 0.16);
  private readonly side = springy(0, 1.1, 0.1);
  private readonly lie = springy(0, 1.2, 0.06);
  private readonly all = [this.come, this.gap, this.lean, this.side, this.lie];
  to(at: CapStage): void {
    const p = POSE[at];
    this.come.to = 1;
    this.gap.to = p.gap;
    this.lean.to = p.lean;
    this.side.to = p.side;
    this.lie.to = p.lie;
    if (less()) for (const s of this.all) s.set(s.to);
  }
  play(name: string): Play {
    return (dt) => {
      const moving = this.all.map((s) => s.step(dt)).includes(true);
      const lie = this.lie.x;
      return {
        moving,
        scene: {
          caps: [
            {
              finish: finishOf("porcelain"),
              // half its cap's way down (lying, to the start side), so the whole of it stays in the middle
              at: [-0.05 * lie, -0.2 * this.gap.x * (1 - lie), 0],
              q: slerp(STAND, LIE, lie),
              gap: Math.max(0, this.gap.x),
              lean: this.lean.x,
              side: [this.side.x, 0, 0],
              scale: (0.86 + 0.14 * this.come.x) * (1 + 0.16 * lie),
              fade: clamp(this.come.x * 1.4),
              print: name,
              mid: true,
              // printed as it lies down: standing, it would be read sideways
              inked: clamp(lie * 2 - 0.9),
            },
          ],
          cam: { far: 13, lens: 21, down: 0.1, y: 0 },
          floor: mix(-1.62, -0.86, clamp(lie)),
        },
      };
    };
  }
}
let pose: Pose | null = null;
/** The flat one was what there was: the next screen begins with it, not with a gap. */
let flat = false;

export function PairCapsule(props: { at: CapStage; name: string }): JSX.Element {
  let box: HTMLDivElement | undefined;
  let cv: HTMLCanvasElement | undefined;
  let stage: Stage | null = null;
  const [how, setHow] = createSignal<"" | "drawn" | "flat">(flat ? "flat" : "", { ownedWrite: true });
  const its = (pose ??= new Pose());
  onSettled(() => {
    let over = false;
    const plain = () => {
      flat = true;
      setHow("flat");
    };
    /** As large as its place: square, and past its sides, where there is only air. */
    const fit = () => {
      if (!cv || !box) return;
      const h = box.clientHeight;
      const s = h < SMALLEST ? 0 : Math.round(Math.min(h * 1.12, box.clientWidth * 1.3, 460));
      cv.style.width = cv.style.height = `${s}px`;
      box.toggleAttribute("data-none", !s);
      if (s) stage?.size(s, s);
    };
    const wait = setTimeout(() => !stage && plain(), FLAT_MS);
    const ro = new ResizeObserver(fit);
    if (box) ro.observe(box);
    fit();
    warm(() => {
      if (over || stage || !cv) return;
      if (!canDraw()) return plain();
      stage = new Stage(cv, 1, 1, its.play(props.name), { lost: plain });
      fit();
      // on this screen's first paint already, where the one before it had it drawn
      stage.now();
      flat = false;
      setHow("drawn");
      void document.fonts?.ready.then(() => (reprint(), stage?.wake()));
    });
    return () => {
      over = true;
      clearTimeout(wait);
      ro.disconnect();
      stage?.dispose();
      shrink();
    };
  });
  createEffect(
    () => props.at,
    (at) => {
      its.to(at);
      stage?.wake();
    },
  );
  return (
    <div class="gcp" ref={(el) => (box = el)} data-cap={props.at} data-how={how()} aria-hidden="true">
      <canvas ref={(el) => (cv = el)} />
      <Show when={how() === "flat"}>
        <span class="gcf">
          <i />
          <i>
            <b>{props.name}</b>
          </i>
        </span>
      </Show>
    </div>
  );
}
