// The review's own controls over the guide (`VITE_PILL_REVIEW=on`; no other build has them): any screen, the moments
// that are otherwise waited for (a sign-in finishing, a phone pairing, an agent at work), and the first run again.

import { Show, createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";
import type { Row } from "@pill/sync";
import { ASSISTANT_NAME, str } from "../../ui";
import { mode, setTheme } from "../../theme";
import { REVIEW, setSamplePaired } from "../../kit/pieces";
import { send, the } from "../../sync";
import { place } from "../../route";
import type { OnboardingStep } from "../data";
import { forgetVisit } from "../host";
import { resetProgress, setProgress } from "../live";
import { openOnboarding } from "../parts";
import { clearSamples, sampleRelay, sampleSignIn } from "./sample";
import { flowOn, setFlow } from "./on";

const [run, setRun] = createSignal(1, { ownedWrite: true });
/** Which first run this is: a new one draws the guide afresh. */
export const flowRun = run;

/** The workspace's harnesses, as this device holds them. */
const held = (): Promise<Row[]> =>
  new Promise((res) => {
    const p = the();
    let keys: string[] = [];
    const stop = p.watchList({ kind: "harness" }, (k) => (keys = k));
    setTimeout(() => (stop(), res(keys.map((id) => p.row("harness", id)).filter((r): r is Row => !!r))), 400);
  });

let timers: ReturnType<typeof setTimeout>[] = [];
const later = (ms: number, f: () => void) => void timers.push(setTimeout(f, ms));
const on = (step: OnboardingStep): number => {
  timers.forEach(clearTimeout);
  timers = [];
  const sc = place().screen;
  if (sc.kind === "onboarding" && sc.step === step) return 0;
  openOnboarding(step);
  return 1300;
};
export const PHONE = { id: "sample", name: "Maya's iPhone", os: "iOS 27" };
export const reviewed = {
  signIn: () => later(on("harnesses"), () => sampleSignIn("claude-code")),
  pair: () => later(on("devices"), () => (sampleRelay(true), later(500, () => setSamplePaired(PHONE)))),
  agent: () => {
    clearSamples();
    setProgress((p) => ({ ...p, nameDone: false }));
    const from = on("agent") + 500;
    later(from, () => setProgress((p) => ({ ...p, nameDone: true })));
    later(from + 1100, () => sampleSignIn("claude-code"));
    later(from + 2200, () => sampleRelay(true));
    later(from + 3300, () => setSamplePaired(PHONE));
  },
  /** As the workspace was made: nothing named, added, turned on or paired. */
  async startOver(): Promise<void> {
    on("welcome");
    clearSamples();
    forgetVisit();
    resetProgress();
    void send("workspace.name_assistant", { name: ASSISTANT_NAME }).answer.catch(() => {});
    void send("workspace.set_connection", { relay: false }).answer.catch(() => {});
    for (const h of await held()) if (h.state !== "available") void send("harness.remove", { harness: str(h.name) }).answer.catch(() => {});
    openOnboarding("welcome");
    setRun((n) => n + 1);
  },
};

export function ReviewFlow(): JSX.Element {
  const [open, setOpen] = createSignal(false, { ownedWrite: true });
  if (!REVIEW || new URLSearchParams(location.search).has("film")) return null;
  const Act = (p: { name: string; on: () => void }) => (
    <button type="button" onClick={() => (setOpen(false), p.on())}>
      {p.name}
    </button>
  );
  return (
    <div class="ofl-rv">
      <Show when={open()}>
        <div class="ofl-rv-m">
          <Act name="Start over" on={() => void reviewed.startOver()} />
          <Act name="A sign-in finishes" on={reviewed.signIn} />
          <Act name="A phone pairs" on={reviewed.pair} />
          <Act name="An agent sets it up" on={reviewed.agent} />
          <hr />
          <Act name="Welcome" on={() => void on("welcome")} />
          <Act name="Name" on={() => void on("assistant")} />
          <Act name="Connect" on={() => void on("harnesses")} />
          <Act name="Phone" on={() => void on("devices")} />
          <Act name="Hand it to your agent" on={() => void on("agent")} />
          <Act name="Ready" on={() => void on("ready")} />
          <hr />
          <Act name={mode() === "paper" ? "Dark" : "Light"} on={() => setTheme(mode() === "paper" ? "dark" : "light")} />
          <Act name={flowOn() ? "Show today's" : "Show the new one"} on={() => setFlow(!flowOn())} />
        </div>
      </Show>
      <button type="button" class="ofl-rv-b" aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
        Review
      </button>
    </div>
  );
}
