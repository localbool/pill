// A machine's Isolated VM and a sandbox provider have a reach of their own (`ReachTarget::NodeVm`,
// `ReachTarget::SandboxProvider` in pill-proto, Thread Mobility Slice 1): `reach.set` names them as the hub does, and
// either goes back to what it inherits with `inherit: true` and no reach (the VM follows its machine's again; the
// provider serves every work again). A reach left out is never sent without `inherit`.

import { test } from "node:test";
import assert from "node:assert/strict";

import { EVERYWHERE, NOWHERE, inherits, reachOf, reachSetOf } from "../src/reach.js";
import type { Reach, ReachSet, ReachTarget } from "../src/reach.js";

const NODE = "nod_01M9P8ACC7DKAP48YGQ4ZAX4BF";
const PROVIDER = "sbx_01M9P8ACC7DKAP48YGQ4ZAX4BG";
const wire = (x: unknown) => JSON.parse(JSON.stringify(x));

test("reach.set names an Isolated VM and a sandbox provider as pill-proto does", () => {
  const vm: ReachTarget = { kind: "node_vm", node: NODE };
  const provider: ReachTarget = { kind: "sandbox_provider", provider: PROVIDER };
  // `ReachTarget` is tagged by `kind`, snake_case, its one field by name.
  assert.deepEqual(wire(vm), { kind: "node_vm", node: NODE });
  assert.deepEqual(wire(provider), { kind: "sandbox_provider", provider: PROVIDER });
  // Each kind's one field is its own name, as the hub's rows read it (`ReachTarget::row`).
  const field = (t: ReachTarget) => Object.keys(t).filter((k) => k !== "kind");
  assert.deepEqual(field(vm), ["node"]);
  assert.deepEqual(field(provider), ["provider"]);
});

test("only an Isolated VM and a sandbox provider inherit", () => {
  assert.equal(inherits({ kind: "node_vm", node: NODE }), true);
  assert.equal(inherits({ kind: "sandbox_provider", provider: PROVIDER }), true);
  for (const t of [{ kind: "place", place: "plc_x" }, { kind: "resource", resource: "res_x" }, { kind: "account", account: "a" }] as ReachTarget[]) {
    assert.equal(inherits(t), false, t.kind);
    assert.throws(() => reachSetOf(t, null), /nothing to inherit/, "never a reach left out for one with nothing to inherit");
  }
});

test("inherit: true goes with no reach; a reach goes tidy, with force said", () => {
  const vm: ReachTarget = { kind: "node_vm", node: NODE };
  const back: ReachSet = reachSetOf(vm, null);
  assert.deepEqual(wire(back), { target: { kind: "node_vm", node: NODE }, inherit: true }, "no `reach`, no `force` key");
  assert.equal("reach" in back, false);
  assert.deepEqual(wire(reachSetOf(vm, null, true)), { target: { kind: "node_vm", node: NODE }, inherit: true, force: true });
  // Personal & Home only: no project, every thread outside projects.
  const home: Reach = { projects: { kind: "none" }, threads: { kind: "all_outside" } };
  assert.deepEqual(wire(reachSetOf(vm, home)), { target: { kind: "node_vm", node: NODE }, reach: { projects: { kind: "none" }, threads: { kind: "all_outside" } }, force: false });
  const provider: ReachTarget = { kind: "sandbox_provider", provider: PROVIDER };
  const some: Reach = { projects: { kind: "only", projects: ["prj_b", "prj_a", "prj_b"] }, threads: { kind: "none" }, except: [] };
  assert.deepEqual(wire(reachSetOf(provider, some, true)), {
    target: { kind: "sandbox_provider", provider: PROVIDER },
    reach: { projects: { kind: "only", projects: ["prj_a", "prj_b"] }, threads: { kind: "none" } },
    force: true,
  });
  assert.deepEqual(wire(reachSetOf(provider, NOWHERE)).reach, NOWHERE);
});

test("a provider with no reach of its own serves every work; a reach of its own reads as it is", () => {
  // `SandboxProvider.reach` left out: the provider serves every work, as `reachOf` reads a row with none. (A VM with no
  // reach of its own follows its machine's instead: the page gives that reach, never everywhere.)
  assert.deepEqual(reachOf({ id: PROVIDER }), { ...EVERYWHERE, lines: [], except: [] });
  assert.deepEqual(reachOf({ reach: { projects: { kind: "none" }, threads: { kind: "all_outside" } } }), { projects: { kind: "none" }, threads: { kind: "all_outside" }, lines: [], except: [] });
});
