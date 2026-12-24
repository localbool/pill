// A multi-process deterministic system test (anomalyco/tear, `tear test`) of the sync client against a hub: two
// devices (`clientA`, `clientB`), each the real `@pill/sync` `Engine` and `IdbDisk` in a process of its own
// (`system/client-host.ts`), and a hub speaking the client wire protocol from a real `Bun.serve` WebSocket server
// (`system/hub-host.ts`). Every frame between them goes through tear's switch, which orders, holds and cuts them; the
// hosts' clocks, timers and randomness are tear's, so a run replays exactly from its token.
//
// The test renames threads on either device (`A`, `B`, and `bad`, which the hub refuses), renames and removes them on
// the hub, holds and releases each direction of each line, cuts lines, restarts the hub (which keeps what it
// committed) and device A (which starts cold), and moves time on so redials and their backoff fire. The last
// `DRAIN` steps release whatever is held and move time on, so the devices converge and are compared with the hub.
//
// What it holds the system to:
//   - devices-converged: after the drain, with nothing held, both devices are open, follow the hub's feed and are
//     caught up at the hub's revision, with the hub's digest, and show every thread as the hub holds it.
//   - durable-across-hub-restart: every command a device was answered `done` for is applied on the hub, once, across
//     cuts and hub restarts; after the drain, every command a device made has its answer and its engine holds none.
//   - no-phantom-cross-device: no device shows a refused `bad` title once its refusal came, nor (after the drain) a
//     thread the hub removed.
//
// Planted bug (`--plant-bug`): `hub-skips-peer-broadcast`, a hub that answers a device's command and sends that device
// its batch, but never the other device's. It breaks devices-converged.
//
//   bash pill/scripts/tear-run.sh test pill/client/sync/test/sync-system.system.ts --runs 50 --schedule pct
//   bash pill/scripts/tear-run.sh test pill/client/sync/test/sync-system.system.ts --plant-bug --runs 50 --schedule pct

import { assert, choice, test, type Choice, type World } from "@anomaly/tear/mbt";

import { clientHost, type ClientAction, type ClientSnap } from "./system/client-host.js";
import { BAD, BUG, THREADS, hubHost, type HubAction, type HubSnap } from "./system/hub-host.js";

const MAX_STEPS = 16;
/** The last steps only release what is held and move time on. */
const DRAIN = 3;
/** At most this many directions held at once: the drain releases them all and still moves time on. */
const HELD_MOST = DRAIN - 1;
const ADVANCE_MS = 2_000;
const TITLES = ["A", "B", BAD] as const;

type Device = "clientA" | "clientB";
const DEVICES: readonly Device[] = ["clientA", "clientB"];
type Link = "clientA>hub" | "hub>clientA" | "clientB>hub" | "hub>clientB";
const LINKS: readonly Link[] = ["clientA>hub", "hub>clientA", "clientB>hub", "hub>clientB"];

type EnvAct =
  | { kind: "hold"; link: Link }
  | { kind: "release"; link: Link }
  | { kind: "cut"; between: [Device, "hub"] }
  | { kind: "restart"; host: "hub" | "clientA" }
  | { kind: "advance"; by: { ms: number } };

type Act = { clientA: ClientAction } | { clientB: ClientAction } | { hub: HubAction } | { env: EnvAct };

interface State {
  /** Directions held now. */
  held: Link[];
  /** The drain moved time on with nothing held, and nothing happened since: the devices must agree with the hub. */
  drained: boolean;
  /** Command ids a device was answered `done` for, as seen so far (a device restarted forgets its own). */
  done: string[];
  hubRestarts: number;
  cuts: number;
  holds: number;
  wrote: Record<Device, boolean>;
}

const hosts = { hub: hubHost, clientA: clientHost(), clientB: clientHost() };
type Hosts = typeof hosts;

interface Snaps {
  hub: HubSnap;
  clientA: ClientSnap;
  clientB: ClientSnap;
}

function snaps(w: { readonly snapshots: unknown }): Snaps {
  return w.snapshots as Snaps;
}

function draining(w: { readonly step: number }): boolean {
  return w.step > MAX_STEPS - DRAIN;
}

/** Ids `snap` was answered `done` for. */
function doneOf(snap: ClientSnap | undefined): string[] {
  return snap ? Object.keys(snap.answers).filter((id) => snap.answers[id] === true) : [];
}

/** Takes in what the devices were answered at the last quiet, before an action can restart one. */
function learn(w: World<State, Hosts>): void {
  const s = snaps(w);
  for (const d of DEVICES) for (const id of doneOf(s[d])) if (!w.state.done.includes(id)) w.state.done.push(id);
}

export default test<Act, State, Hosts>({
  id: "sync-system",
  description: "Two real sync engines and a hub over tear's WebSocket switch converge, keep every command done, and show no phantom, across holds, cuts and restarts",
  maxSteps: MAX_STEPS,
  horizonMs: 250,
  bug: BUG,
  hosts,
  links: { clientA: ["hub"], clientB: ["hub"] },
  cover: { "hub-restarted": 10, "link-cut": 10, "link-held": 20, "both-devices-wrote": 30, drained: 60 },
  state: (): State => ({ held: [], drained: false, done: [], hubRestarts: 0, cuts: 0, holds: 0, wrote: { clientA: false, clientB: false } }),

  choices(w): Choice<Act>[] {
    const held = w.state.held;
    if (draining(w)) {
      // Release what is held, one direction a step, then move time on so redials and batches land.
      if (held.length > 0) return held.map((link) => choice<Act>({ env: { kind: "release", link } }));
      return [choice<Act>({ env: { kind: "advance", by: { ms: ADVANCE_MS } } })];
    }
    const hub = snaps(w).hub;
    // Time moving on first: the simplest action, what a shrunk run's steps that do not matter become.
    const out: Choice<Act>[] = [choice<Act>({ env: { kind: "advance", by: { ms: ADVANCE_MS } } }, 2)];
    for (const thread of THREADS) {
      for (const title of TITLES) {
        const weight = title === BAD ? 1 : 2;
        out.push(choice<Act>({ clientA: { kind: "rename", thread, title } }, weight), choice<Act>({ clientB: { kind: "rename", thread, title } }, weight));
      }
    }
    const standing = THREADS.filter((t) => hub.titles[t] !== null);
    for (const thread of standing) {
      out.push(choice<Act>({ hub: { kind: "server_rename", thread, title: "S" } }, 2));
      if (standing.length > 1) out.push(choice<Act>({ hub: { kind: "server_remove", thread } }, 1));
    }
    for (const link of LINKS) {
      if (held.includes(link)) out.push(choice<Act>({ env: { kind: "release", link } }, 2));
      else if (held.length < HELD_MOST) out.push(choice<Act>({ env: { kind: "hold", link } }, 1));
    }
    for (const d of DEVICES) out.push(choice<Act>({ env: { kind: "cut", between: [d, "hub"] } }, 1));
    out.push(choice<Act>({ env: { kind: "restart", host: "hub" } }, 2), choice<Act>({ env: { kind: "restart", host: "clientA" } }, 1));
    return out;
  },

  act(w, a) {
    learn(w);
    const s = w.state;
    if ("clientA" in a) {
      s.drained = false;
      s.wrote.clientA = true;
      w.hosts.clientA.send(a.clientA);
      return;
    }
    if ("clientB" in a) {
      s.drained = false;
      s.wrote.clientB = true;
      w.hosts.clientB.send(a.clientB);
      return;
    }
    if ("hub" in a) {
      s.drained = false;
      w.hosts.hub.send(a.hub);
      return;
    }
    const e = a.env;
    switch (e.kind) {
      case "hold":
        s.drained = false;
        s.holds += 1;
        if (!s.held.includes(e.link)) s.held.push(e.link);
        w.env.hold(e.link);
        return;
      case "release":
        s.drained = false;
        s.held = s.held.filter((l) => l !== e.link);
        w.env.release(e.link);
        return;
      case "cut":
        s.drained = false;
        s.cuts += 1;
        w.env.cut(`${e.between[0]}>${e.between[1]}`);
        return;
      case "restart":
        s.drained = false;
        if (e.host === "hub") s.hubRestarts += 1;
        w.env.restart(e.host);
        return;
      case "advance":
        s.drained = draining(w) && s.held.length === 0;
        w.env.advance(e.by.ms);
        return;
    }
  },

  check(w) {
    const s = snaps(w);
    const hub = s.hub;
    const devices = DEVICES.map((d) => [d, s[d]] as const);

    // Every command a device heard `done` for is on the hub, applied once: across cuts, and the hub's restarts.
    const applied = new Set(hub.applied);
    const done = new Set([...w.state.done, ...doneOf(s.clientA), ...doneOf(s.clientB)]);
    const lost = [...done].filter((id) => !applied.has(id));
    assert(lost.length === 0, "durable-across-hub-restart", `answered done but not applied on the hub: ${lost.join(", ")}`);
    assert(hub.twice.length === 0, "durable-across-hub-restart", `applied more than once on the hub: ${hub.twice.join(", ")}`);

    // A refused `bad` never shows once its refusal came: only while a rename to it on that device is unanswered.
    for (const [d, snap] of devices) {
      for (const t of THREADS) {
        if (snap.titles[t] !== BAD) continue;
        const pending = snap.made.some((m) => m.thread === t && m.title === BAD && snap.answers[m.id] === undefined);
        assert(pending, "no-phantom-cross-device", `${d} shows ${t} as "${BAD}" with no rename to it unanswered`);
      }
    }

    if (w.state.drained && w.state.held.length === 0) {
      w.collect("drained");
      // A thread the hub removed shows on no device.
      for (const t of THREADS) {
        if (hub.titles[t] !== null) continue;
        for (const [d, snap] of devices) assert(snap.titles[t] === null, "no-phantom-cross-device", `${d} still shows ${t} ("${snap.titles[t]}"), which the hub removed`);
      }
      const off: string[] = [];
      for (const [d, snap] of devices) {
        if (!snap.open) off.push(`${d}'s line is not open`);
        if (snap.catching) off.push(`${d} is still catching up`);
        if (snap.rev !== hub.rev) off.push(`${d} is at revision ${snap.rev}, the hub at ${hub.rev}`);
        if (snap.digest !== hub.digest) off.push(`${d}'s digest is ${snap.digest}, the hub's ${hub.digest}`);
        for (const t of THREADS) {
          if (snap.titles[t] !== hub.titles[t]) off.push(`${d} shows ${t} as ${JSON.stringify(snap.titles[t])}, the hub holds ${JSON.stringify(hub.titles[t])}`);
        }
      }
      if (hub.following !== DEVICES.length) off.push(`${hub.following} devices follow the hub's feed, not ${DEVICES.length}`);
      assert(off.length === 0, "devices-converged", off.join("; "));
      // Every command a device made survived the cuts and the hub's restarts: answered, and none still held.
      for (const [d, snap] of devices) {
        const unanswered = snap.made.filter((m) => snap.answers[m.id] === undefined).map((m) => m.id);
        assert(unanswered.length === 0, "durable-across-hub-restart", `${d} never had an answer for ${unanswered.join(", ")}`);
        assert(snap.waiting === 0, "durable-across-hub-restart", `${d}'s engine still holds ${snap.waiting} command(s) after the drain`);
      }
    }

    if (w.state.hubRestarts > 0) w.collect("hub-restarted");
    if (w.state.cuts > 0) w.collect("link-cut");
    if (w.state.holds > 0) w.collect("link-held");
    if (w.state.wrote.clientA && w.state.wrote.clientB) w.collect("both-devices-wrote");
  },
});
