// A real-binary crash-resume system test (anomalyco/tear, `tear test`; nightly only, never on a pull request): the
// real `pill-hub`, a real paired node (`stand_in_node`) and two devices (`A`, `B`), each the real `@pill/sync` `Engine`
// and `IdbDisk`, with nothing of the hub or its SQLite mocked. Their processes run in real time beside one tear host
// (`system/real-stack-host.ts`, `system/real-stack-driver.ts`); tear picks the actions and checks what the stack shows
// once it has settled after each.
//
// The actions: a device makes a thread (`create`: non-idempotent, so a command applied twice shows twice), renames a
// seeded thread, or answers the last ask; the hub is killed with SIGKILL and started again over the same data folder
// (`crash_hub`), or killed the moment the first of a burst of three makes is answered (`burst_crash`: some are applied
// before the kill, the rest replayed from the device's outbox after it); a device's TCP line is cut (`drop`), or its
// engine started again over its kept IndexedDB (`restart_device`); the node is killed and started again; device B is
// revoked (and may still try to write); a thread raises an ask to the member (`raise`) or claims the item with a lease
// (`claim`), both as the hub's own program does it (`--as-thread-id`).
//
// What it holds the stack to, at every step:
//   - durable-across-sigkill: every database the hub keeps passes `PRAGMA integrity_check` after each start; every
//     thread a device was answered `done` for is on the hub exactly once, across every kill; and, settled, every
//     command a device not revoked made has its answer.
//   - real-stack-converged: the stack settles (the hub answers; the paired node is connected to it again; each device
//     not revoked has its line open, is caught up, holds no command, and shows the hub's threads, asks and the item's
//     holder; a revoked one is signed out).
//   - revoked-access-enforced: nothing device B made after its revocation is applied, or answered `done`; it is shown
//     signed out; and each time it starts again (a fresh install holding the revoked token, a write queued as it dials)
//     it reaches the hub and the hub turns it away. (Device revocation only: a compartment's is TEAR-W9's
//     `compartment-sight`.)
//   - no-orphan-lease-or-dup-reply: a part of an ask is taken as answered once, whichever device answers and however
//     often the hub restarts, and an ask answered is never open again; the item's lease, once taken, stays with the
//     thread that took it (no second holder, none lost to a kill).
//
// Planted bug (`--plant-bug`): `hub-acks-before-durable`, a hub whose writes of the step before a SIGKILL are lost
// (its data folder put back one step), though every device was answered `done` for them. It breaks
// durable-across-sigkill.
//
// Needs the package built (`npm run build`) and the release binaries (`npm run stand-in`, or PILL_HUB_BIN and
// PILL_STAND_IN_NODE_BIN). Run it through the nightly's own stage, which does both and cleans up after:
//
// Run directly, raise tear's per-call limit (10s by default; a hub's restart and a barrier can approach it under load):
//
//   bash pill/scripts/tear-nightly.sh --only real-stack --real-stack-runs 20
//   TEAR_CALL_TIMEOUT_MS=30000 bash pill/scripts/tear-run.sh test pill/client/sync/test/real-stack-crash.system.ts --fixed --runs 20
//   TEAR_CALL_TIMEOUT_MS=30000 bash pill/scripts/tear-run.sh test pill/client/sync/test/real-stack-crash.system.ts --plant-bug --runs 20

import { assert, choice, test, type Choice, type World } from "@anomaly/tear/mbt";

import { BUG, realStackHost, type DeviceName, type StackAction, type StackSnap } from "./system/real-stack-host.js";

const MAX_STEPS = 8;
const CREATE = /^[AB]\d+$/;

type Act = { stack: StackAction };

interface State {
  crashes: number;
  bursts: number;
  drops: number;
  deviceRestarts: number;
  nodeRestarts: number;
  wrote: Record<DeviceName, boolean>;
  claimed: boolean;
  answered: boolean;
}

const hosts = { stack: realStackHost };
type Hosts = typeof hosts;

function snap(w: { readonly snapshots: unknown }): StackSnap {
  return (w.snapshots as { stack: StackSnap }).stack;
}

const DEVICES: readonly DeviceName[] = ["A", "B"];

export default test<Act, State, Hosts>({
  id: "real-stack-crash",
  description: "The real pill-hub, a real node and two real sync engines keep every acknowledged write exactly once, converge, enforce revocation, and keep leases and answers single, across SIGKILLs, cut lines and restarts",
  maxSteps: MAX_STEPS,
  bug: BUG,
  hosts,
  // Calibrated at the nightly's depth (node pill/scripts/tear-cover-calibrate.mjs test/real-stack-crash.system.ts --runs 20
  // --seeds 1..12 --verify-seeds 13..24: min − 3σ, held on every held-out seed). The other labels (burst-crashed, revoked,
  // lease-taken, line-dropped, ask-answered) are reported but too rare at 20 runs to hold a floor.
  cover: { "hub-crashed": 33, "both-devices-wrote": 27 },
  state: (): State => ({ crashes: 0, bursts: 0, drops: 0, deviceRestarts: 0, nodeRestarts: 0, wrote: { A: false, B: false }, claimed: false, answered: false }),

  choices(w): Choice<Act>[] {
    const s = snap(w);
    const revoked = new Set(s?.revoked ?? []);
    const asks = Object.keys(s?.hub.askStates ?? {});
    const anyOpen = Object.keys(s?.hub.view.asks ?? {}).length > 0;
    const out: Choice<Act>[] = [];
    const on = (a: StackAction, weight = 1) => out.push(choice<Act>({ stack: a }, weight));
    for (const device of DEVICES) {
      if (revoked.has(device)) {
        // Revoked, it may still try to write: nothing it makes may land. Started again (a fresh install holding the
        // revoked token, a write queued as it dials), only the hub can turn it away.
        on({ op: "create", device }, 1);
        on({ op: "restart_device", device }, 1);
        continue;
      }
      on({ op: "create", device }, 3);
      for (const thread of ["t1", "t2"] as const) on({ op: "rename", device, thread, title: device === "A" ? "x" : "y" }, 1);
      if (asks.length > 0) on({ op: "answer", device }, 2);
      on({ op: "drop", device }, 1);
      on({ op: "restart_device", device }, 1);
      on({ op: "burst_crash", device }, 1);
    }
    on({ op: "crash_hub" }, 3);
    on({ op: "restart_node" }, 1);
    if (!revoked.has("B")) on({ op: "revoke", device: "B" }, 2);
    if (!anyOpen) on({ op: "raise" }, 2);
    on({ op: "claim", thread: "t1" }, 1);
    on({ op: "claim", thread: "t2" }, 1);
    return out;
  },

  act(w: World<State, Hosts>, a: Act) {
    const s = w.state;
    const x = a.stack;
    switch (x.op) {
      case "create":
      case "rename":
        s.wrote[x.device] = true;
        break;
      case "answer":
        s.answered = true;
        break;
      case "burst_crash":
        s.wrote[x.device] = true;
        s.bursts += 1;
        s.crashes += 1;
        break;
      case "crash_hub":
        s.crashes += 1;
        break;
      case "drop":
        s.drops += 1;
        break;
      case "restart_device":
        s.deviceRestarts += 1;
        break;
      case "restart_node":
        s.nodeRestarts += 1;
        break;
      case "claim":
        s.claimed = true;
        break;
      default:
        break;
    }
    w.hosts.stack.send(x);
  },

  check(w) {
    const s = snap(w);
    if (!s) return;
    const hub = s.hub;
    const revoked = new Set(s.revoked);

    // durable-across-sigkill: the hub's databases whole after every start; every `done` on the hub exactly once.
    assert(hub.integrity === "ok", "durable-across-sigkill", `the hub's databases after its start ${hub.starts}: ${hub.integrity}`);
    const lost: string[] = [];
    const twice: string[] = [];
    for (const d of DEVICES) {
      for (const m of s.devices[d].made) {
        if (!CREATE.test(m.label) || m.answer !== "done") continue;
        const n = hub.view.created[m.label] ?? 0;
        if (n === 0) lost.push(`${m.label} (${m.answer})`);
      }
    }
    for (const [label, n] of Object.entries(hub.view.created)) if (n > 1) twice.push(`${label} x${n}`);
    assert(lost.length === 0, "durable-across-sigkill", `answered done but not on the hub after ${hub.starts} start(s): ${lost.join(", ")}`);
    assert(twice.length === 0, "durable-across-sigkill", `applied more than once on the hub: ${twice.join(", ")}`);

    // revoked-access-enforced: nothing a revoked device made after its revocation lands, or is answered done.
    assert(hub.createdAfterRevoke.length === 0, "revoked-access-enforced", `made after the revocation, on the hub: ${hub.createdAfterRevoke.join(", ")}`);
    for (const d of revoked) {
      const dev = s.devices[d];
      const landed = dev.made.filter((m) => m.afterRevoke && m.answer === "done").map((m) => m.label);
      assert(landed.length === 0, "revoked-access-enforced", `${d} was answered done after its revocation for ${landed.join(", ")}`);
      // Every fresh start with the revoked token reached the hub and was turned away by it (signed out).
      assert(dev.revokedRejected === dev.revokedRestarts, "revoked-access-enforced", `${d} started ${dev.revokedRestarts} time(s) with its revoked token; the hub turned it away ${dev.revokedRejected} time(s)`);
    }

    // no-orphan-lease-or-dup-reply: one answer taken per ask, never open again once answered; one holder of the lease.
    for (const [q, n] of Object.entries(hub.answersTaken)) {
      assert(n <= 1, "no-orphan-lease-or-dup-reply", `${q} was answered ${n} times`);
      if (n > 0) assert(hub.askStates[q] !== "open" && hub.askStates[q] !== "missing", "no-orphan-lease-or-dup-reply", `${q} was answered, and the hub shows it ${hub.askStates[q]}`);
    }
    const holders = [...new Set(hub.claims)];
    assert(holders.length <= 1, "no-orphan-lease-or-dup-reply", `the item's lease was taken by ${holders.join(" and ")}`);
    if (holders.length === 1) assert(hub.view.holder === holders[0], "no-orphan-lease-or-dup-reply", `the lease ${holders[0]} took is held by ${hub.view.holder ?? "no thread"} after ${hub.starts} start(s)`);

    // real-stack-converged: settled, the node back on the hub, and every device not revoked shows the hub's view.
    assert(s.settled, "real-stack-converged", `the stack did not settle: ${s.unsettled}`);
    assert(hub.nodeConnected, "real-stack-converged", "the paired node is not connected to the hub");
    const hubView = JSON.stringify(hub.view);
    for (const d of DEVICES) {
      const dev = s.devices[d];
      if (revoked.has(d)) {
        assert(dev.signedOut, "revoked-access-enforced", `${d} was revoked and is not signed out`);
        continue;
      }
      assert(dev.open && dev.caughtUp && dev.waiting === 0, "real-stack-converged", `${d}: open=${dev.open} caughtUp=${dev.caughtUp} waiting=${dev.waiting}`);
      assert(JSON.stringify(dev.view) === hubView, "real-stack-converged", `${d} shows ${JSON.stringify(dev.view)}, the hub ${hubView}`);
      const unanswered = dev.made.filter((m) => m.answer === "none").map((m) => m.label);
      assert(unanswered.length === 0, "durable-across-sigkill", `${d} never had an answer for ${unanswered.join(", ")}`);
    }

    if (w.state.crashes > 0) w.collect("hub-crashed");
    if (w.state.bursts > 0) w.collect("burst-crashed");
    if (w.state.drops > 0) w.collect("line-dropped");
    if (w.state.wrote.A && w.state.wrote.B) w.collect("both-devices-wrote");
    if (Object.keys(hub.answersTaken).length > 0) w.collect("ask-answered");
    if (hub.claims.length > 0) w.collect("lease-taken");
    if (revoked.size > 0) w.collect("revoked");
    if (DEVICES.some((d) => s.devices[d].revokedRestarts > 0)) w.collect("revoked-restarted");
  },
});
