// Where a run starts, read as the hub says it (`places.targets`), and a node's
// Isolated VM as its row carries it.

import { test } from "node:test";
import assert from "node:assert/strict";

import { allTargets, isMachine, kindOfTarget, memoryGb, reachingFromJson, sleepMinutes, targetLabel, targetsOf, vmOf, withCurrent } from "../src/targets.js";

const answer = {
  groups: [
    { kind: "node", name: "Machines (direct)", targets: [{ target: "node:nod_a", kind: "node", label: "MacBook Pro", available: true }, { target: "node:nod_b", kind: "node", label: "Hetzner", available: false, reason: "Hetzner is offline" }] },
    { kind: "sandbox", name: "Sandbox providers", targets: [] },
    { kind: "vm", name: "Isolated VMs on machines", targets: [{ target: "vm:nod_a", kind: "vm", label: "MacBook Pro, Isolated VM", available: true }, { target: "", label: "no id" }] },
    { kind: "other", name: "Not a kind", targets: [{ target: "x:1", label: "X" }] },
  ],
  default: "vm:nod_a",
  safest: "vm:nod_a",
};

test("targets keep the hub's groups in their order, drop empty ones and anything unnamed", () => {
  const t = targetsOf(answer);
  assert.deepEqual(t.groups.map((g) => g.kind), ["vm", "node"], "sandbox empty, `other` unknown");
  assert.equal(t.groups[0]!.name, "Isolated VMs on machines");
  assert.equal(t.groups[1]!.name, "Machines (direct)");
  assert.deepEqual(allTargets(t).map((x) => x.target), ["vm:nod_a", "node:nod_a", "node:nod_b"]);
  assert.equal(allTargets(t)[2]!.available, false);
  assert.equal(allTargets(t)[2]!.reason, "Hetzner is offline");
  assert.equal(t.default, "vm:nod_a");
  assert.equal(targetLabel(t, "vm:nod_a"), "MacBook Pro, Isolated VM");
  assert.equal(targetLabel(t, "sandbox:gone"), "", "a target the hub no longer offers has no name");
  assert.equal(targetLabel(t, null), "");
  assert.deepEqual(targetsOf(undefined), { groups: [], default: null, safest: null });
  assert.deepEqual(targetsOf({ groups: "no" }).groups, []);
});

// `#12889` N-1: the member's screens are told the work's reach, read through parents the device never holds.
const sealedSide = { project: "prj_vault", compartment: "cmp_sealed", sealed: true, root: "thr_swept", line: null };
const openSide = { project: "prj_launch", compartment: null, sealed: false, root: "thr_swept", line: "ops" };

test("the hub's reaching is read with the targets, own, root and between", () => {
  const t = targetsOf({ ...answer, reaching: { own: sealedSide, root: sealedSide, between: [openSide] } });
  assert.deepEqual(t.reaching, { own: sealedSide, root: sealedSide, between: [openSide] });
  assert.deepEqual(t.groups.map((g) => g.kind), ["vm", "node"], "the targets read as before");
  const open = targetsOf({ groups: [], reaching: { own: openSide, root: { ...openSide, line: null }, between: [] } });
  assert.deepEqual(open.reaching, { own: openSide, root: { ...openSide, line: null }, between: [] });
  const outside = { project: null, compartment: null, sealed: false, root: null, line: null };
  assert.deepEqual(targetsOf({ reaching: { own: outside, root: outside, between: [] } }).reaching, { own: outside, root: outside, between: [] });
});

test("no reaching said leaves the key out: older hubs read as before", () => {
  assert.deepEqual(targetsOf(undefined), { groups: [], default: null, safest: null });
  assert.equal("reaching" in targetsOf(answer), false);
  assert.equal("reaching" in targetsOf({ ...answer, reaching: null }), false);
});

test("a malformed reaching is never half read", () => {
  const bad: unknown[] = [
    "sealed",
    [],
    { own: sealedSide },
    { own: sealedSide, root: sealedSide },
    { own: sealedSide, root: sealedSide, between: "none" },
    { own: sealedSide, root: sealedSide, between: [{ ...openSide, sealed: "no" }] },
    { own: { ...sealedSide, sealed: undefined }, root: sealedSide, between: [] },
    { own: { ...sealedSide, project: 7 }, root: sealedSide, between: [] },
    { own: sealedSide, root: { ...sealedSide, root: "" }, between: [] },
    { own: sealedSide, root: [], between: [] },
  ];
  for (const reaching of bad) {
    assert.equal(reachingFromJson(reaching), undefined, JSON.stringify(reaching));
    assert.equal("reaching" in targetsOf({ ...answer, reaching }), false, JSON.stringify(reaching));
  }
});

test("a reach side says all five keys: one left out is never read as outside projects", () => {
  const partial: unknown[] = [
    { sealed: false },
    { project: null, compartment: null, sealed: false, root: null },
    { project: null, compartment: null, sealed: false, line: null },
    { compartment: null, sealed: false, root: null, line: null },
    { project: "prj_vault", sealed: true, root: "thr_swept", line: null },
    { project: "prj_vault", compartment: "cmp_sealed", root: "thr_swept", line: null },
  ];
  for (const side of partial) {
    for (const reaching of [{ own: side, root: sealedSide, between: [] }, { own: sealedSide, root: side, between: [] }, { own: sealedSide, root: sealedSide, between: [side] }]) {
      assert.equal(reachingFromJson(reaching), undefined, JSON.stringify(reaching));
      assert.equal("reaching" in targetsOf({ ...answer, reaching }), false, JSON.stringify(reaching));
    }
  }
  for (const line of [7, "", true, {}, ["ops"]]) assert.equal(reachingFromJson({ own: { ...openSide, line }, root: openSide, between: [] }), undefined, `line ${JSON.stringify(line)}`);
});

test("a reach side's line is read as the hub says it: the channel's name, or null", () => {
  const onLine = reachingFromJson({ own: { ...openSide, line: "ops" }, root: { ...openSide, line: null }, between: [{ ...sealedSide, line: "support" }] });
  assert.equal(onLine?.own.line, "ops");
  assert.equal(onLine?.root.line, null);
  assert.equal(onLine?.between[0]?.line, "support");
});

test("a target's kind is read from its id", () => {
  assert.equal(kindOfTarget("vm:nod_a"), "vm");
  assert.equal(kindOfTarget("sandbox:boat"), "sandbox");
  assert.equal(kindOfTarget("node:nod_a"), "node");
  assert.equal(kindOfTarget("place:x"), null);
  assert.equal(kindOfTarget(null), null);
});

test("a node's Isolated VM: settings from the record over what the node said", () => {
  const v = vmOf({
    id: "nod_a",
    vm: { enabled: true, idle_sleep_ms: 900_000, memory_mb: 4096 },
    microvm: { available: true, driver: "virtualization_framework", settings: { enabled: false, idle_sleep_ms: 120_000, memory_mb: 1024 }, active_vms: [{ id: "vm-1", label: "Usage rollups", started_at: 10, state: "running" }, { id: "vm-2", label: "Maya", started_at: 20, state: "weird" }, { label: "no id" }] },
  });
  assert.equal(v.available, true);
  assert.equal(v.enabled, true, "the record's settings win");
  assert.equal(v.idleSleepMs, 900_000);
  assert.equal(v.memoryMb, 4096);
  assert.deepEqual([v.maxVms, v.cpus], [2, 2], "what the row leaves out is the hub's default");
  assert.deepEqual(v.network, { on: true, lan: true, tailnet: false }, "a row from before networking: the internet and the local network");
  assert.deepEqual(v.active.map((a) => [a.id, a.state]), [["vm-1", "running"], ["vm-2", "booting"]]);

  const none = vmOf({ id: "nod_b", microvm: { available: false, reason: "no KVM", driver: "none" } });
  assert.equal(none.available, false);
  assert.equal(none.reason, "no KVM");
  assert.equal(none.enabled, true, "on by default");
  assert.equal(none.idleSleepMs, 300_000);
  assert.equal(none.memoryMb, 2048);
  assert.deepEqual(none.active, []);

  const silent = vmOf({ id: "nod_c" });
  assert.equal(silent.available, false, "a node that never said is not available");
  assert.equal(silent.reason, "");

  // `places.list`' shape: the settings on the object itself.
  const listed = vmOf({ microvm: { available: true, enabled: false, idle_sleep_ms: 1_800_000, memory_mb: 8192, active_vms: [] } });
  assert.equal(listed.enabled, false);
  assert.equal(listed.idleSleepMs, 1_800_000);
  assert.equal(listed.memoryMb, 8192);
});

test("a node's Isolated VM caps and network: the row's own, each field left out or malformed at its default", () => {
  const v = vmOf({ vm: { max_vms: 6, cpus: 4, memory_mb: 1024, network: { on: true, lan: false, tailnet: true } }, microvm: { available: true, settings: { max_vms: 1, cpus: 1, network: { on: false } } } });
  assert.deepEqual([v.maxVms, v.cpus, v.memoryMb], [6, 4, 1024]);
  assert.deepEqual(v.network, { on: true, lan: false, tailnet: true });
  assert.deepEqual(vmOf({ vm: { network: { on: false } } }).network, { on: false, lan: true, tailnet: false });
  for (const network of [null, "off", 0, [], { on: "no", lan: null, tailnet: "yes" }]) assert.deepEqual(vmOf({ vm: { network } }).network, { on: true, lan: true, tailnet: false }, JSON.stringify(network));
  for (const bad of [0, -1, "4", Number.NaN, null]) assert.deepEqual([vmOf({ vm: { max_vms: bad } }).maxVms, vmOf({ vm: { cpus: bad } }).cpus], [2, 2], String(bad));
  // A node that said its settings before the record kept any.
  assert.deepEqual([vmOf({ microvm: { settings: { max_vms: 5, cpus: 1 } } }).maxVms, vmOf({ microvm: { settings: { max_vms: 5, cpus: 1 } } }).cpus], [5, 1]);
});

test("choices keep a value set elsewhere; units read as the screens offer them", () => {
  assert.deepEqual(withCurrent([2, 5, 15, 30], 5), [2, 5, 15, 30]);
  assert.deepEqual(withCurrent([2, 5, 15, 30], 10), [2, 5, 10, 15, 30]);
  assert.deepEqual(withCurrent([1, 2, 4, 8], 16), [1, 2, 4, 8, 16]);
  assert.equal(sleepMinutes(300_000), 5);
  assert.equal(sleepMinutes(90_000), 1.5);
  assert.equal(memoryGb(2048), 2);
  assert.equal(memoryGb(768), 0.75);
});

test("a provider's sandbox is no machine of its own", () => {
  assert.equal(isMachine({ id: "nod_a" }), true);
  assert.equal(isMachine({ id: "nod_s", sandbox: "boat" }), false);
  assert.equal(isMachine({ id: "nod_r", revoked: true }), false);
  assert.equal(isMachine(null), false);
});

test("an Agent-Managed server is no machine of the workspace", () => {
  const managed = { integration_id: "dev.pill.hetzner-cloud", integration_name: "Hetzner Cloud", label: "web-prod-1", persistent: true };
  assert.equal(isMachine({ id: "nod_m", agent_managed: managed }), false);
  assert.equal(isMachine({ id: "nod_m", agent_managed: managed, revoked: true }), false, "detached: revoked");
  assert.equal(isMachine({ id: "nod_a", agent_managed: null }), true, "a null field is none");
});
