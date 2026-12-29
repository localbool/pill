// #36979: the hub's own machine named by its container (`box-node-…`, a Docker id) reads "Pill hub" wherever a screen
// names it from the hub's `places.targets` or the synced rows, as Places already says it (UX-24): the place pickers
// (Places' "Where new runs start", a project's, a role's, a thread's), a project's ordered places, where a thread runs
// and a task's own target, and a contact's Where it runs. Every other machine, and a hub's machine a person named, reads as it is. Pure, no page.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, "../src");
const source = (rel) => asEnglish(readFileSync(resolve(SRC, rel), "utf8"));
const targetsJs = ts
  .transpileModule(asEnglish(readFileSync(resolve(here, "../../sync/src/targets.ts"), "utf8")), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
  .outputText.replace(/^export /gm, "")
  .replace(/^import .*$/gm, "");
const W = await load("settings/placesWords");
const X = await load("thread/execLocation", { "@pill/sync": targetsJs });
const L = await load("assistant/logic");

const HUB = "nod_01JD0000000000000000000001";
const MAC = "nod_01JD0000000000000000000002";
const RAW = "box-node-04518fd945048e5b";
const T1 = "thr_01JD0000000000000000000001";

const answer = (hubName, macName = "Studio Mac", more = {}) => ({
  groups: [
    { kind: "sandbox", name: "Cloud sandboxes", targets: [{ target: "sandbox:sbx_1", kind: "sandbox", label: "boat.dev", available: true }] },
    {
      kind: "vm",
      name: "Isolated VMs",
      targets: [
        { target: `vm:${HUB}`, kind: "vm", label: `${hubName}, Isolated VM`, available: false, reason: `${hubName} is offline` },
        { target: `vm:${MAC}`, kind: "vm", label: `${macName}, Isolated VM`, available: true },
      ],
    },
    {
      kind: "node",
      name: "Machines",
      targets: [
        { target: `node:${HUB}`, kind: "node", label: hubName, available: false, reason: `${hubName} is paused` },
        { target: `node:${MAC}`, kind: "node", label: macName, available: false, reason: `${macName} is off` },
      ],
    },
  ],
  default: `node:${HUB}`,
  safest: "sandbox:sbx_1",
  ...more,
});

test("machineLabel: the hub's own machine named by its container reads Pill hub; every other name as it is", () => {
  assert.equal(W.machineLabel(RAW, true), "Pill hub");
  assert.equal(W.machineLabel("3f9c2a1b7d4e", true), "Pill hub", "a Docker container's short id");
  assert.equal(W.machineLabel(RAW, false), RAW, "another machine is never renamed");
  assert.equal(W.machineLabel("Studio server", true), "Studio server", "a name a person chose");
  assert.equal(W.machineLabel("", true), "", "blank stays blank, for the caller's own words");
});

test("displayPlaceTargets: the local hub's target, its Isolated VM and why either waits read Pill hub", () => {
  const shown = W.displayPlaceTargets(answer(RAW), HUB);
  const by = Object.fromEntries(shown.groups.flatMap((g) => g.targets).map((t) => [t.target, t]));
  assert.equal(by[`node:${HUB}`].label, "Pill hub");
  assert.equal(by[`node:${HUB}`].reason, "Pill hub is paused");
  assert.equal(by[`vm:${HUB}`].label, "Pill hub, Isolated VM");
  assert.equal(by[`vm:${HUB}`].reason, "Pill hub is offline");
  // Everything else as the hub said it: another machine, a sandbox, the groups' order, the default and the safest.
  assert.equal(by[`node:${MAC}`].label, "Studio Mac");
  assert.equal(by[`node:${MAC}`].reason, "Studio Mac is off");
  assert.equal(by[`vm:${MAC}`].label, "Studio Mac, Isolated VM");
  assert.equal(by["sandbox:sbx_1"].label, "boat.dev");
  assert.deepEqual(shown.groups.map((g) => [g.kind, g.name]), answer(RAW).groups.map((g) => [g.kind, g.name]));
  assert.equal(shown.default, `node:${HUB}`);
  assert.equal(shown.safest, "sandbox:sbx_1");
  assert.ok(!JSON.stringify(shown).includes(RAW), JSON.stringify(shown));
  // The answer handed in is never changed in place, and the other fields ride along (`reaching`).
  const a = answer(RAW, "Studio Mac", { reaching: { own: null } });
  W.displayPlaceTargets(a, HUB);
  assert.equal(a.groups[2].targets[0].label, RAW);
  assert.deepEqual(W.displayPlaceTargets(a, HUB).reaching, { own: null });
});

test("displayedTargets: one reader's same answer gives back the same object; a new answer or local node, its own", () => {
  const shown = W.displayedTargets();
  const raw = answer(RAW);
  const first = shown(raw, HUB);
  assert.notEqual(first, raw);
  assert.equal(shown(raw, HUB), first, "read again in the same flush: the very same object");
  assert.equal(shown(raw, null), raw, "no local node: the hub's answer as it is");
  assert.notEqual(shown(answer(RAW), HUB), first, "a new answer");
  // Only the groups that changed are new; the others are the hub's own.
  assert.equal(first.groups[0], raw.groups[0], "the sandboxes' group untouched");
});

test("displayPlaceTargets: nothing to rename hands back the very answer", () => {
  const named = answer("Studio server");
  assert.equal(W.displayPlaceTargets(named, HUB), named, "a hub's machine a person named");
  const raw = answer(RAW);
  assert.equal(W.displayPlaceTargets(raw, null), raw, "no local node");
  assert.equal(W.displayPlaceTargets(raw, undefined), raw);
  assert.equal(W.displayPlaceTargets(raw, "nod_01JD0000000000000000000099"), raw, "the hub runs another machine");
  // A container-named machine that is not the hub's own is left as it is (only the hub's own is "Pill hub").
  const other = W.displayPlaceTargets(answer("Studio server", RAW), HUB);
  assert.equal(other.groups[2].targets[1].label, RAW);
  assert.equal(other.groups[2].targets[1].reason, `${RAW} is off`);
  // A reason that names no machine (the hub itself paused) is kept.
  const paused = answer(RAW);
  paused.groups[2].targets[0].reason = "the hub is paused";
  assert.equal(W.displayPlaceTargets(paused, HUB).groups[2].targets[0].reason, "the hub is paused");
});

test("where a thread runs and a task's own target name the local hub's machine Pill hub", () => {
  const nodes = [{ id: HUB, name: RAW, state: "running", revoked: false }, { id: MAC, name: RAW, state: "running", revoked: false }];
  const workspace = { hub_state: "running", local_node: HUB };
  const base = { nodes, places: [], workspace };
  assert.equal(X.resolveExecLocation({ ...base, thread: { id: T1, state: "running", node: HUB, target: `node:${HUB}` } }).detail, "Local (Pill hub)");
  assert.equal(X.resolveExecLocation({ ...base, thread: { id: T1, state: "idle", target: `node:${HUB}` } }).detail, "Local (Pill hub)");
  assert.equal(X.resolveExecLocation({ ...base, thread: { id: T1, state: "idle", target: `vm:${HUB}` } }).detail, "Runs in Isolated VM on Pill hub");
  assert.equal(X.resolveExecLocation({ ...base, thread: { id: T1, state: "running", node: HUB, target: `vm:${HUB}` } }).detail, "Running in Isolated VM on Pill hub");
  // A place on the hub's machine, with no target: the place's own name when its node's is not known.
  const placed = { ...base, nodes: [], places: [{ id: "plc_1", name: RAW, node: HUB }] };
  assert.equal(X.resolveExecLocation({ ...placed, thread: { id: T1, state: "idle", place: "plc_1" } }).detail, "Local (Pill hub)");
  // A task no thread has claimed, to run at a place on it: its node's name, or the place's own while that is not known.
  const at = (node, name = RAW) => ({ ...base, item: { place: "plc_1" }, project: { target: "sandbox:auto" }, places: [{ id: "plc_1", name, kind: "node", node }] });
  assert.equal(X.resolveExecLocation(at(HUB)).detail, "Local (Pill hub)");
  assert.equal(X.resolveExecLocation({ ...at(HUB), nodes: [] }).detail, "Local (Pill hub)");
  assert.equal(X.resolveExecLocation({ ...at(HUB, "Studio place"), nodes: [] }).detail, "Local (Studio place)", "a place a person named");
  assert.equal(X.resolveExecLocation(at(MAC)).detail, `Runs on ${RAW}`, "another machine keeps its name");
  // Another machine named by its container keeps its name: only the hub's own is renamed.
  assert.equal(X.resolveExecLocation({ ...base, thread: { id: T1, state: "idle", target: `vm:${MAC}` } }).detail, `Runs in Isolated VM on ${RAW}`);
  assert.equal(X.targetWords(`node:${HUB}`, nodes, workspace).words, "Pill hub");
  assert.equal(X.targetWords(`vm:${HUB}`, nodes, workspace).words, "Pill hub · Isolated VM");
  assert.equal(X.targetWords(`node:${MAC}`, nodes, workspace).words, RAW);
  assert.equal(X.targetWords(`node:${HUB}`, [{ id: HUB, name: "Studio server" }], workspace).words, "Studio server", "a name a person chose");
});

test("a contact's Where it runs names the local hub's machine, its Isolated VM and a place on it Pill hub", () => {
  const vm = { microvm: { available: true } };
  const nodes = [{ id: HUB, name: RAW, ...vm }, { id: MAC, name: RAW, ...vm }];
  const said = (groups) => Object.fromEntries(groups.flatMap((g) => g.items).map((t) => [t.value, [t.name, t.full]]));
  const groups = L.targetGroups([], nodes, HUB);
  assert.deepEqual(said(groups), {
    [`vm:${HUB}`]: ["Pill hub", "Pill hub, Isolated VM"],
    [`vm:${MAC}`]: [RAW, `${RAW}, Isolated VM`],
    [`node:${HUB}`]: ["Pill hub", "Pill hub"],
    [`node:${MAC}`]: [RAW, RAW],
  });
  assert.deepEqual(said(L.targetGroups([], nodes))[`node:${HUB}`], [RAW, RAW], "no local node: as it is");
  assert.deepEqual(said(L.targetGroups([], [{ id: HUB, name: "Studio server" }], HUB))[`node:${HUB}`], ["Studio server", "Studio server"], "a name a person chose");
  assert.equal(L.targetWords(`vm:${HUB}`, groups), "Pill hub, Isolated VM", "one offered: the groups' words");
  // One the select no longer offers, said from its node or its place.
  assert.equal(L.targetWords(`node:${HUB}`, [], [], nodes, HUB), "Pill hub");
  assert.equal(L.targetWords(`vm:${HUB}`, [], [], nodes, HUB), "Pill hub, Isolated VM");
  assert.equal(L.targetWords(`node:${MAC}`, [], [], nodes, HUB), RAW, "another machine is never renamed");
  const places = [{ id: "plc_1", name: RAW, node: HUB }, { id: "plc_2", name: RAW, node: MAC }, { id: "plc_3", name: "Studio", node: HUB }, { id: "plc_4", name: RAW }];
  const kept = (id, local = HUB) => L.missingTarget(`place:${id}`, groups, places, nodes, local)?.name;
  assert.equal(kept("plc_1"), "Pill hub", "a place named after its machine as it paired");
  assert.equal(kept("plc_2"), RAW);
  assert.equal(kept("plc_3"), "Studio", "a place a person named");
  assert.equal(kept("plc_4"), RAW, "a place on no known machine");
  assert.equal(kept("plc_1", null), RAW, "no local node");
  assert.equal(kept("plc_gone"), "No longer available");
  // The screen hands the hub's own machine to the choices and to every select that keeps a saved one.
  assert.match(source("assistant/Assistant.tsx"), /targetGroups\([^\n]*, d\.nodes\(\), localNode\(\), d\.places\(\)\)/);
  for (const f of ["assistant/Approved.tsx", "assistant/Requests.tsx"]) assert.match(source(f), /<WhereItRuns [^>]*nodes=\{ctx\.d\.nodes\(\)\} localNode=\{ctx\.localNode\(\)\}[^>]* live /, f);
});

test("every picker and row read from places.targets says the hub's machine as Places does", () => {
  const picker = source("settings/PlaceTargetPicker.tsx");
  const hook = source("settings/useTargets.ts");
  // useTargets says it once for every screen that reads it (Places, a project, a role, a thread's picker)...
  assert.match(hook, /const shown = displayedTargets\(\);\s*return \(\) => \{\s*const a = answer\(\);\s*return a && shown\(a, localNodeOf\(m\.workspace\(\)\)\);\s*\};/);
  // ...and the picker says an answer handed to it the same way, whoever read it.
  assert.match(picker, /const targets = \(\) => shown\(\(props\.targets !== undefined \? props\.targets : own!\(\)\) \?\? NONE, localNodeOf\(m\.workspace\(\)\)\);/);
  // What is kept for a fresh thread is the hub's own answer: it is said as a screen says it on the way out.
  assert.match(hook, /const targets = targetsOf\(a\);\n\s+kept\(scope, targets\);/);
  // A project's ordered place on the hub's machine.
  assert.match(source("settings/ProjectParts.tsx"), /name: machineLabel\(str\(row\?\.name\), badge === "Local"\) \|\| "A place"/);
  // Places' own Name field keeps the machine's raw name, to be edited (places.test.mjs).
  assert.doesNotMatch(source("settings/Places.tsx"), /displayPlaceTargets/);
});
