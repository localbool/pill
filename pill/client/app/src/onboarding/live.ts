// The setup guide's live half: the workspace's real rows read through @pill/sync, kept current as the hub (or an agent
// running `pill-hub` commands) changes them, and the guide's own progress on this device.

import { createEffect, createMemo, createSignal, onSettled } from "solid-js";
import type { Accessor } from "solid-js";
import type { Row } from "@pill/sync";
import { send, the, useRows } from "../sync";
import { useModel } from "../model";
import { ASSISTANT_NAME, harnessName, str } from "../ui";
import { plainWords } from "../shell/refusals";
import { installedHarnesses, known, squash } from "../home/installedHarnesses";
import { harnessOfAccount, runnable } from "../settings/harnessAuth";
import { useAuthOf } from "../settings/Auth";
import { connectionOf, relayWord, selfDevice, useRelayStatus } from "../settings/Devices";
import { useSecond } from "../settings/Overlay";
import { REVIEW, samplePaired } from "../kit/pieces";
import { PROGRESS, freshProgress, readProgress } from "./state";
import type { Done, Progress } from "./state";
import { setCarried } from "./name";
import { shippedHarness } from "./data";
import type { HubCli } from "./data";

// ------------------------------------------------------------ progress, kept on this device

const [progress, setProgressNow] = createSignal<Progress>(readProgress(safeGet(PROGRESS)), { ownedWrite: true });
export { progress };

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Changes the progress and keeps it: the tour's sample state and the steps passed, never a key or a code. */
export function setProgress(change: (p: Progress) => Progress): void {
  setProgressNow((was) => {
    const next = change(was);
    try {
      localStorage.setItem(PROGRESS, JSON.stringify({ ...next, tour: { ...next.tour, plugDraft: "" } }));
    } catch {
      // Private mode: kept for this page only.
    }
    return next;
  });
}
/** The tour started over: its sample state and the steps passed, forgotten. */
export const resetProgress = () => setProgress(() => freshProgress());

// ------------------------------------------------------------ the workspace, as setup reads it

export interface Setup {
  /** The assistant's name as the workspace carries it. */
  name: Accessor<string>;
  /** Where the workspace keeps the assistant's picture; none while it has none (the default). */
  picture: Accessor<string | null>;
  /** The harnesses added to the workspace. */
  added: Accessor<Row[]>;
  /** The added harnesses that can run now: signed in, or on an API provider. */
  ready: Accessor<Row[]>;
  /** Harnesses a connected machine has installed and the workspace has not added, each once. */
  installed: Accessor<Array<{ harness: string; signedIn: boolean }>>;
  /** Whether `memory.detect` has answered yet. */
  detected: Accessor<boolean>;
  /** Answered, and no connected machine has any harness Pill supports, one the workspace added included (adding one never turns this). */
  noneInstalled: Accessor<boolean>;
  accounts: Accessor<Row[]>;
  pillRouter: Accessor<Row | null>;
  authOf: ReturnType<typeof useAuthOf>["authOf"];
  isReady: (harness: string) => boolean;
  rowOf: (harness: string) => Row | undefined;
  /** `harness.add`, one at a time, with the hub's words on a refusal: true once the hub took it. */
  addHarness: (harness: string) => Promise<boolean>;
  /** The added harnesses that cannot run yet (no sign-in or provider), by canonical id. */
  unready: Accessor<string[]>;
  busy: Accessor<string | null>;
  whyFor: (harness: string) => string | null;
  /** The harnesses (canonical ids) whose sign-in waits on the person now (waiting, or being checked). */
  signInHarnesses: Accessor<string[]>;
  conn: Accessor<ReturnType<typeof connectionOf>>;
  relay: Accessor<{ word: string; tone: string }>;
  /** The devices signed in now, this one first. */
  devices: Accessor<Row[]>;
  self: Accessor<string>;
  /** Devices besides this one, by name. */
  others: Accessor<Row[]>;
  /** Devices waiting on a member's approval now. */
  waiting: Accessor<Row[]>;
  done: Accessor<Done>;
  /** The assistant has a name of its own: named here, or anywhere else (an agent, Settings, another device). */
  named: Accessor<boolean>;
  /** How a shell on the hub's machine reaches it (`hub.status`'s `cli`, the member's alone), once read. */
  cli: Accessor<HubCli | null>;
  /** The name of the computer the hub runs on, once read. */
  machine: Accessor<string>;
}

/** What setup reads, live: every row it shows is the workspace's own. */
export function useSetup(): Setup {
  const m = useModel();
  const harnesses = useRows("harness", () => ({ kind: "harness", order: [{ field: "name" }] }));
  const accounts = useRows("account", () => ({ kind: "account", order: [{ field: "name" }] }));
  const signIns = useRows("sign_in", () => ({ kind: "sign_in" }));
  const deviceRows = useRows("device", () => ({ kind: "device", order: [{ field: "name" }] }));
  const [machines, setMachines] = createSignal<Row[]>([], { ownedWrite: true });
  const [detected, setDetected] = createSignal(false, { ownedWrite: true });
  const [busy, setBusy] = createSignal<string | null>(null, { ownedWrite: true });
  const [why, setWhy] = createSignal<{ key: string; text: string } | null>(null, { ownedWrite: true });
  const [hub, setHub] = createSignal<Row | null>(null, { ownedWrite: true });
  onSettled(() => {
    let p: ReturnType<typeof the>;
    try {
      p = the();
    } catch {
      return;
    }
    p.read<Row>("hub.status", {})
      .then((a) => setHub(() => a))
      .catch(() => {});
    p.read<Row>("memory.detect", {})
      .then((a) => setMachines((a.machines as Row[] | undefined) ?? []))
      .catch(() => setMachines([]))
      .finally(() => setDetected(true));
  });
  const added = createMemo(() => harnesses().filter((h: Row) => h.state !== "available"));
  const rowOf = (harness: string) => added().find((h) => squash(str(h.name)) === squash(harness));
  // Only harnesses Pill supports: the workspace's (available or added) and those it ships.
  const installed = createMemo(() => installedHarnesses(machines(), (name) => !!rowOf(name), known(harnesses())));
  const noneInstalled = createMemo(() => detected() && !installedHarnesses(machines(), () => false, known(harnesses())).length);
  const ws = () => m.workspace();
  const pillRouter = () => (ws()?.pill_router as Row | undefined) ?? null;
  const { authOf } = useAuthOf(accounts, () => ws()?.routing, pillRouter);
  const isReady = (harness: string) => !!rowOf(harness) && runnable(authOf(str(rowOf(harness)!.name)), pillRouter());
  const ready = createMemo(() => added().filter((h) => runnable(authOf(str(h.name)), pillRouter())));
  let adding = false;
  const addHarness = (harness: string): Promise<boolean> => {
    if (adding) return Promise.resolve(false);
    adding = true;
    setBusy(harness);
    setWhy(null);
    return send("harness.add", { name: harness, version: "latest" })
      .answer.catch((e: unknown) => ({ ok: false, reason: e }) as const)
      .then((a) => {
        if (!a.ok) setWhy({ key: harness, text: plainWords((a as { reason?: unknown }).reason, `Couldn't add ${harnessName(harness)}`) });
        setBusy(null);
        adding = false;
        return a.ok;
      });
  };
  const unready = createMemo(() => added().filter((h) => !runnable(authOf(str(h.name)), pillRouter())).map((h) => shippedHarness(str(h.name))?.id ?? str(h.name)));
  // A sign-in being checked is still the person's (as AccountPanel shows it): its panel stays open.
  const signInHarnesses = createMemo(() => {
    const out = new Set<string>();
    for (const x of signIns()) {
      if (x.state !== "waiting" && x.state !== "checking") continue;
      const a = accounts().find((r) => str(r.name) === str(x.account));
      const h = a ? harnessOfAccount(a) : null;
      if (h) out.add(h);
    }
    return [...out];
  });
  const conn = createMemo(() => connectionOf(ws()));
  const live = useRelayStatus(() => conn().relayOn);
  const relay = () => relayWord(live(), conn().relayOn);
  const self = createMemo(selfDevice);
  const devices = createMemo(() => {
    const shown = deviceRows().filter((d) => !d.revoked);
    // A review build's sample phone counts as the real one would: Continue opens, the preview shows it.
    if (REVIEW && samplePaired()) shown.push({ ...samplePaired()! } as unknown as Row);
    return [...shown.filter((d) => d.id === self()), ...shown.filter((d) => d.id !== self())];
  });
  const others = createMemo(() => devices().filter((d) => d.id !== self()));
  const now = useSecond();
  const waiting = createMemo(() => (((ws()?.pairing_requests as Row[] | undefined) ?? []) as Row[]).filter((r) => r.state === "waiting" && Number(r.expires_at) > now()));
  const name = () => str(ws()?.assistant_name) || ASSISTANT_NAME;
  const picture = () => str(ws()?.assistant_picture) || null;
  // What the name step saves against is the workspace's name, whether or not the step is on screen.
  createEffect(name, (n) => void setCarried(n));
  const named = () => progress().nameDone || (!!str(ws()?.assistant_name).trim() && str(ws()?.assistant_name).trim() !== ASSISTANT_NAME);
  const done = createMemo<Done>(() => {
    const p = progress();
    return { how: p.tourDone, assistant: named(), harnesses: ready().length > 0, devices: others().length > 0, ready: false };
  });
  const cli = (): HubCli | null => {
    const c = hub()?.cli as Row | undefined;
    return c && (str(c.data) || str(c.bin)) ? { bin: str(c.bin) || null, data: str(c.data) || null } : null;
  };
  const machine = () => str((hub()?.machine as Row | undefined)?.name);
  return {
    name,
    picture,
    added,
    ready,
    installed,
    detected,
    noneInstalled,
    accounts,
    pillRouter,
    authOf,
    isReady,
    rowOf,
    addHarness,
    busy,
    whyFor: (key) => (why()?.key === key ? why()!.text : null),
    unready,
    signInHarnesses,
    conn,
    relay,
    devices,
    self,
    others,
    waiting,
    done,
    named,
    cli,
    machine,
  };
}
