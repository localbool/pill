// The head of a project's Project setup discussion: its capsule, its name on it, where it came to rest as the project was
// made. It stands over what its Hive asks first, and goes up with it.

import { Show, createEffect, createMemo, onCleanup, onSettled, untrack } from "solid-js";
import type { JSX } from "@solidjs/web";
import { canDraw, reprint } from "./engine";
import { drawnWhile } from "./drawnWhile";
import { Stage } from "./stage";
import { finishOf } from "./finishes";
import { LIE } from "./ring";
import { less, springy } from "./clock";
import { capsuleOf } from "./capsules";
import type { CapsuleId } from "./capsules";
import { useRow } from "../sync";
import { str } from "../ui";
import type { Leg } from "./flight";
import { onItsWay } from "./rail";
import { mode } from "../theme";

export const LEN = 184;
const W = LEN + 44;
const H = 128;
const FAR = 14;
/** Where it is to land: here, once this is on show. */
export function setupPlace(project: string): Leg | null {
  const r = document.querySelector<HTMLElement>(`.cft-setup[data-project="${CSS.escape(project)}"]>canvas`)?.getBoundingClientRect();
  return r && r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2, len: LEN, lies: true } : null;
}
export function SetupHead(props: { project: string; name: string; capsule: CapsuleId }): JSX.Element {
  let cv: HTMLCanvasElement | undefined;
  let stage: Stage | null = null;
  // its shadow comes under it as it is set down
  const down = springy(untrack(() => onItsWay(props.project)) ? 0 : 1, 0.7, 0);
  onSettled(() => {
    if (!cv || !canDraw()) return;
    stage = new Stage(cv, W, H, (dt) => ({
      moving: down.step(dt),
      scene: {
        caps: [{ finish: finishOf(props.capsule), at: [0, 0, 0], q: LIE, print: props.name, inked: 1 }],
        cam: { far: FAR, lens: 2 * (180 / Math.PI) * Math.atan(H / (2 * (LEN / 2.5) * FAR)), down: 0.04 },
        floor: -0.78,
        shade: down.x * (mode() === "paper" ? 0.24 : 0.7),
      },
    }));
    void document.fonts?.ready.then(() => (reprint(), stage?.wake()));
  });
  onCleanup(() => stage?.dispose());
  // compared one by one: anything else written to the project's row leaves the capsule as it is
  createEffect(
    createMemo(() => [onItsWay(props.project), props.capsule, props.name] as const, { equals: (a, b) => a.every((x, i) => x === b[i]) }),
    ([coming]) => {
      if (coming) down.set(0);
      else if (less()) down.set(1);
      else down.to = 1;
      stage?.wake();
    },
  );
  return (
    <div class="cft-setup" data-project={props.project} data-away={onItsWay(props.project) ? "" : undefined} aria-hidden="true">
      <canvas ref={(el) => (cv = el)} style={{ width: `${W}px`, height: `${H}px` }} />
    </div>
  );
}

/** At the start of a setup discussion's messages: its project's capsule, when its icon is one. */
export function SetupTop(props: { project: string }): JSX.Element {
  const row = useRow("project", () => props.project);
  const capsule = () => capsuleOf(row()?.icon);
  const drawn = drawnWhile(() => !!capsule());
  return <Show when={drawn() && capsule()}>{(c) => <SetupHead project={props.project} name={str(row()?.name)} capsule={c()} />}</Show>;
}
