// The owner's review bar: each of the capsule's moments, over whatever is on screen. Drawn only by a build made for a
// review (`VITE_PILL_REVIEW=on`); any other leaves it out whole.

import { Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { REVIEW, crafted, setCrafted } from "./which";
import { film, running } from "./clock";
import { draw } from "./engine";
import { finishOf } from "./finishes";
import { RAIL } from "./flight";
import { mode, setTheme } from "../theme";
import { playLaunch } from "./LaunchLayer";
import { openNewProject } from "../project/NewProject";
import { isProjectSetup } from "../asks/askEdits";
import { playShip } from "./ShipLayer";
import { the } from "../sync";
import { go, place } from "../route";
import { str } from "../ui";

export { REVIEW };

/** Every row of a kind this device holds: asked, and waited for (the first answer can take a moment). */
const rows = (kind: "outcome" | "ask"): Promise<Row[]> =>
  new Promise((res) => {
    const p = the();
    let keys: string[] = [];
    let waited = 0;
    const stop = p.watchList({ kind }, (k) => (keys = k));
    const look = () => {
      waited += 80;
      const held = keys.map((id) => p.row(kind, id)).filter((r): r is Row => !!r);
      if ((held.length && held.length === keys.length && waited > 240) || waited > 4000) return stop(), res(held);
      setTimeout(look, 80);
    };
    setTimeout(look, 80);
  });
let turn = 0;
/** Plays an outcome's moment as if it had just shipped: nobody's outcome is closed. The project on show first. */
async function shipOne(): Promise<void> {
  const here = place().project;
  const os = (await rows("outcome")).filter((o) => o.state === "open" && !o.parent).sort((a, b) => Number(b.project === here) - Number(a.project === here));
  const o = os[turn++ % Math.max(1, Math.min(3, os.length))];
  if (o) playShip({ id: str(o.id), project: str(o.project), title: str(o.title) });
}
/** A project an agent has proposed and nobody has answered yet, where it was asked. */
async function proposed(where: "thread" | "inbox"): Promise<void> {
  const a = (await rows("ask")).find((x) => x.state === "open" && ((x.parts as Row[] | undefined) ?? []).some((p) => isProjectSetup(p) && !p.answer));
  if (!a) return;
  if (where === "thread") go({ project: str(a.project) || null, screen: { kind: "thread", id: str(a.thread) } });
  else go({ project: null, screen: { kind: "needs", ask: str(a.id) } });
}
/** A capsule as an icon, for the pictures in art/. */
function art(id: string, dark: boolean, px: number): string {
  const c = document.createElement("canvas");
  c.width = c.height = px;
  draw(c, { caps: [{ finish: finishOf(id), at: [0, 0, 0], q: RAIL }], cam: { far: 14, lens: 10.6, down: 0.04 }, shade: 0 }, { ground: dark ? "#121311" : "#f4f4f1", dark }, 24);
  return c.toDataURL("image/webp", 0.92);
}

export function ReviewBar(): JSX.Element {
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  if (new URLSearchParams(location.search).has("film")) {
    (globalThis as { __film?: unknown }).__film = { ...film, setCrafted, playLaunch, running, shipOne, proposed, art };
    return null;
  }
  const Act = (p: { name: string; on: () => void }) => (
    <button type="button" onClick={() => (setOpen(false), p.on())}>
      {p.name}
    </button>
  );
  return (
    <div class="cft-bar">
      <button type="button" class="cft-bar-b" aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
        {crafted() ? "With the capsule" : "As it is today"}
      </button>
      <Show when={open()}>
        <div class="cft-bar-m">
          <div class="cft-bar-p">
            <Show when={crafted()}>
              <Act name="New project" on={openNewProject} />
              <Act name="Proposed in a thread" on={() => void proposed("thread")} />
              <Act name="Proposed in Inbox" on={() => void proposed("inbox")} />
              <Act name="Ship an outcome" on={() => void shipOne()} />
              <Act name="First sync" on={() => playLaunch()} />
            </Show>
            <Act name={crafted() ? "Show today's" : "Show the capsule"} on={() => setCrafted(!crafted())} />
            <Act name={mode() === "paper" ? "Dark" : "Light"} on={() => setTheme(mode() === "paper" ? "dark" : "light")} />
          </div>
        </div>
      </Show>
    </div>
  );
}
