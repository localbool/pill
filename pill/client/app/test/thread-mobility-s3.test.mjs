// Thread Mobility Slice 3, with no page (the pages drawn are thread-mobility-s3-ui.test.mjs's). A thread moves
// mid-thread: where it lives now (a machine, a cloud sandbox) never locks its "Where it runs"; only an Isolated VM's
// thread and a contact's conversation are locked, with a short reason. A task's one-off target is said by name
// (`<Machine> · Isolated VM`, `Cloud sandbox`, a provider's name), never an id and never "Node". An Isolated VM and a
// sandbox provider set who may use them as "Same as machine" / "Everywhere" (`inherit: true`), "Personal & Home only"
// in one pick, or Custom; a machine's row says its access in tokens only where it narrows.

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
const source = (path) => asEnglish(readFileSync(resolve(SRC, path), "utf8"));
const targetsJs = ts
  .transpileModule(asEnglish(readFileSync(resolve(here, "../../sync/src/targets.ts"), "utf8")), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
  .outputText.replace(/^export /gm, "")
  .replace(/^import .*$/gm, "");
const X = await load("thread/execLocation", { "@pill/sync": targetsJs });
const R = await load("settings/resourceReach", { "@pill/sync": 'import { isEverywhere, tidy } from "../../../sync/src/reach";' });

const RAW_ID = /\b[a-z]{2,8}_[0-9A-HJKMNP-TV-Z]{20,}\b/;
const N1 = "nod_01JD0000000000000000000001";
const N2 = "nod_01JD0000000000000000000002";
const POOL = "sbx_01JD0000000000000000000002";
const BOAT = "sbx_01JD0000000000000000000003";
const T1 = "thr_01JD0000000000000000000001";
const node = (id, name, more = {}) => ({ id, name, state: "running", revoked: false, ...more });
const vmOn = { microvm: { available: true }, vm: { enabled: true } };
const poolWs = (more = {}) => ({ hub_state: "running", sandbox_providers: [{ id: POOL, name: "Cloud pool", kind: "custom", capabilities: { endpoint: true } }], ...more });

test("mid-thread: a thread on a machine or in a cloud sandbox is never locked; the picker offers the move before the hub answers", () => {
  const nodes = [node(N1, "Studio server", vmOn), node(N2, "Home server")];
  // On a machine, with no target of its own: free.
  assert.equal(X.mobilityLock({ thread: { id: T1, node: N1 }, nodes }), null);
  assert.equal(X.mobilityLock({ thread: { id: T1, node: N1, target: `node:${N2}` }, nodes }), null);
  // In a cloud sandbox of its own (no node, `turn_in_sandbox`): free.
  assert.equal(X.mobilityLock({ thread: { id: T1, target: `sandbox:${POOL}`, turn_in_sandbox: true }, nodes }), null);
  assert.equal(X.mobilityLock({ thread: { id: T1, turn_in_sandbox: true }, inherited: "sandbox:auto", nodes }), null);
  // An owner's own assistant conversation is the owner's thread: free.
  assert.equal(X.mobilityLock({ thread: { id: T1, node: N1, assistant: { contact_tier: "owner" } }, nodes }), null);
  // Before `places.targets` answers: a thread living on Studio beside a thread-capable pool has a choice at once.
  const where = { thread: T1, project: null };
  assert.equal(X.placeChoiceBeforeTargets({ nodes: [node(N1, "Studio server")], workspace: poolWs(), places: [], where, thread: { id: T1, node: N1 } }), true);
  // A thread in the pool with one machine: the machine is a choice for it too.
  assert.equal(X.placeChoiceBeforeTargets({ nodes: [node(N1, "Studio server")], workspace: poolWs(), places: [], where, thread: { id: T1, turn_in_sandbox: true, target: `sandbox:${POOL}` } }), true);
  // Studio's VM is not the only VM it may take: Home's would count too (two machines, Studio's VM).
  assert.equal(X.countTargetsFromRows(nodes, { hub_state: "running", sandbox_providers: [] }), 3);
});

test("locked only in an Isolated VM and for a contact's conversation, each with a short reason and no id", () => {
  const nodes = [node(N1, "Studio server", { ...vmOn, microvm: { available: true, active_vms: [{ id: "vm1", thread_id: T1, state: "running" }] } })];
  const vm = X.mobilityLock({ thread: { id: T1, target: `vm:${N1}` }, nodes });
  // Said by its machine from the rows at once, never a bare "Isolated VM" while one is known.
  assert.deepEqual(vm, { kind: "vm", label: "Studio server · Isolated VM", machine: "Studio server", reason: X.VM_LOCK_REASON });
  assert.equal(X.mobilityLock({ thread: { id: T1, target: "vm:nod_01JD000000000000000000000X" }, nodes }).label, "Isolated VM", "a machine gone from the rows: its kind");
  // Inherited a VM (its role's or project's), or awake in one now: locked the same.
  assert.equal(X.mobilityLock({ thread: { id: T1 }, inherited: `vm:${N1}`, nodes })?.kind, "vm");
  assert.equal(X.mobilityLock({ thread: { id: T1, node: N1 }, nodes })?.kind, "vm", "awake in a VM for it now");
  assert.equal(X.mobilityLock({ thread: { id: T1, node: N1 }, nodes: [node(N1, "Studio server", { vm: { enabled: true }, microvm: { available: true } })] }), null, "no VM awake for it: free");
  const asleep = [node(N1, "Studio server", { vm: { enabled: true }, microvm: { available: true, active_vms: [{ id: "vm1", thread_id: T1, state: "sleeping" }] } })];
  assert.equal(X.mobilityLock({ thread: { id: T1, node: N1 }, nodes: asleep }), null);
  const contact = X.mobilityLock({ thread: { id: T1, node: N1, assistant: { contact_tier: "known" }, runs_at: `node:${N1}` }, nodes, label: (t) => (t === `node:${N1}` ? "Studio server" : "") });
  assert.deepEqual(contact, { kind: "contact", label: "Studio server", reason: X.CONTACT_LOCK_REASON });
  // A contact set to an Isolated VM: the same words before and after the hub's answer (its own label has a comma), in
  // parts, with a machine's own " · " kept in its name. Machine not known: the hub's label, then the kind; no part to drop.
  const inVm = { id: T1, assistant: { contact_tier: "known" }, runs_at: `vm:${N1}` };
  const comma = () => "Studio server, Isolated VM";
  for (const label of [undefined, comma]) assert.deepEqual(X.mobilityLock({ thread: inVm, nodes, label }), { kind: "contact", label: "Studio server · Isolated VM", machine: "Studio server", reason: X.CONTACT_LOCK_REASON });
  assert.equal(X.mobilityLock({ thread: inVm, nodes: [node(N1, "Rack · Studio")] }).machine, "Rack · Studio");
  assert.deepEqual(X.mobilityLock({ thread: inVm, nodes: [], label: comma }), { kind: "contact", label: "Studio server, Isolated VM", reason: X.CONTACT_LOCK_REASON });
  assert.deepEqual(X.mobilityLock({ thread: inVm, nodes: [] }), { kind: "contact", label: "Isolated VM", reason: X.CONTACT_LOCK_REASON });
  // Before the hub's answer: the pin's machine from the rows; with nothing to name, "Contact". Never the pin's id.
  assert.equal(X.mobilityLock({ thread: { id: T1, assistant: { contact_tier: "known" }, runs_at: `node:${N1}` }, nodes }).label, "Studio server");
  assert.equal(X.mobilityLock({ thread: { id: T1, assistant: { contact_tier: "known" } }, nodes }).label, "Contact");
  // Set to a place, or nowhere, it is said by the machine it lives on: the hub's own, named by its container, reads
  // "Pill hub" as it does everywhere else, in both spellings; one a person named, and any other machine, keeps its name.
  const known = { id: T1, node: N1, assistant: { contact_tier: "known" } };
  const on = (name, local_node, thread = known) => X.mobilityLock({ thread, nodes: [node(N1, name)], workspace: { local_node } }).label;
  for (const host of ["box-node-7f3a", "3f2a9c81d0be"]) {
    assert.equal(on(host, N1), "Pill hub", host);
    assert.equal(on(host, N1, { ...known, runs_at: "place:plc_01JD0000000000000000000001" }), "Pill hub", `${host}: set to its place`);
    assert.equal(on(host, N1, { ...known, runs_at: `node:${N1}` }), "Pill hub", `${host}: the same words when set to it`);
    assert.equal(on(host, N2), host, `${host}: not the hub's own machine`);
    assert.equal(on(host, undefined), host, `${host}: no hub machine known`);
  }
  assert.equal(on("Studio server", N1), "Studio server", "the hub's machine a person named");
  assert.equal(on("", N1), "Contact", "no name at all");
  for (const l of [vm, contact]) {
    assert.doesNotMatch(`${l.label} ${l.reason}`, RAW_ID);
    assert.doesNotMatch(`${l.label} ${l.reason}`, /\bNode\b|\b(vm|node|sandbox):/);
    assert.ok(l.reason.split(" ").length <= 5, `short: ${l.reason}`);
  }
});

test("a chip's VM badge: only for an Isolated VM whose machine is known, said by that machine's own name", () => {
  const nodes = [node(N1, "Studio server"), node(N2, "Rack · Studio")];
  assert.equal(X.vmMachine(`vm:${N1}`, nodes, {}), "Studio server");
  assert.equal(X.vmMachine(` vm:${N2} `, nodes, {}), "Rack · Studio", "a name's own dot kept");
  // Not known: no badge, and the chip says "Isolated VM" in words.
  assert.equal(X.vmMachine("vm:nod_01JD000000000000000000000X", nodes, {}), "");
  for (const t of [null, undefined, "", "vm:", `node:${N1}`, "sandbox:auto"]) assert.equal(X.vmMachine(t, nodes, {}), "", String(t));
});

test("a task's one-off target in words: a machine by name, its Isolated VM, a cloud sandbox, a provider; never an id or Node", () => {
  const nodes = [node(N1, "Studio server"), node(N2, "Home server")];
  const ws = { local_node: N2, sandbox_providers: [{ id: POOL, name: "Cloud pool" }, { id: BOAT, name: "boat.dev" }] };
  assert.deepEqual(X.targetWords(`node:${N1}`, nodes, ws), { kind: "node", icon: "i-server", words: "Studio server" });
  assert.deepEqual(X.targetWords(`node:${N2}`, nodes, ws), { kind: "local", icon: "i-laptop", words: "Home server" });
  assert.deepEqual(X.targetWords(`vm:${N1}`, nodes, ws), { kind: "vm", icon: "i-shield", words: "Studio server · Isolated VM" });
  assert.deepEqual(X.targetWords("sandbox:auto", nodes, ws), { kind: "sandbox", icon: "i-cloud", words: "Cloud sandbox" });
  assert.deepEqual(X.targetWords(`sandbox:${BOAT}`, nodes, ws), { kind: "sandbox", icon: "i-cloud", words: "boat.dev" });
  assert.equal(X.targetWords(`sandbox:${BOAT},${POOL}`, nodes, ws).words, "boat.dev → Cloud pool");
  // Gone from the rows: what kind it is, never its id.
  assert.equal(X.targetWords("node:nod_01JD000000000000000000000X", nodes, ws).words, "Machine");
  assert.equal(X.targetWords("vm:nod_01JD000000000000000000000X", nodes, ws).words, "Isolated VM");
  assert.equal(X.targetWords("sandbox:sbx_01JD000000000000000000000X", nodes, ws).words, "Cloud sandbox");
  assert.equal(X.targetWords(`sandbox:${BOAT},sbx_01JD000000000000000000000X`, nodes, ws).words, "Cloud sandbox");
  for (const t of [null, "", "anywhere", "place:x"]) assert.equal(X.targetWords(t, nodes, ws), null, String(t));
  for (const t of [`node:${N1}`, `vm:${N1}`, "sandbox:auto", `sandbox:${POOL}`, "node:nod_01JD000000000000000000000X"]) {
    const w = X.targetWords(t, nodes, ws).words;
    assert.doesNotMatch(w, RAW_ID);
    assert.doesNotMatch(w, /\bNode\b/);
  }
});

test("a task's own target is for the thread that takes it: never ahead of a claiming thread's own placing (Review 1 P2-2)", () => {
  const nodes = [node(N1, "Studio server", vmOn), node(N2, "Home server", vmOn)];
  const item = { id: "itm_x", target: `vm:${N2}`, project: "prj_x", claim: { thread: T1 } };
  const project = { id: "prj_x", target: `node:${N1}` };
  // A claiming thread with no target of its own runs where its project says, as the hub places it: not in N2's VM.
  assert.equal(X.effectiveTarget({ thread: { id: T1, project: "prj_x" }, item, project, nodes }), `node:${N1}`);
  const loc = X.resolveExecLocation({ thread: { id: T1, project: "prj_x", node: N1 }, item, project, workspace: {}, nodes, places: [] });
  assert.equal(loc.kind, "node", `runs on its host, not "Isolated VM": ${JSON.stringify(loc)}`);
  assert.equal(loc.label, "Studio server");
  // Unclaimed, the task's own target still says where its thread will run.
  assert.equal(X.resolveExecLocation({ item: { ...item, claim: null }, project, workspace: {}, nodes, places: [] }).label, "Isolated VM");
  // The page says a claimed task's own target apart ("One-off target"), "Where it runs · One-off" only while unclaimed.
  const task = source("outcome/Task.tsx");
  assert.match(task, /<Field name="One-off target">/);
  assert.match(task, /when=\{!claimed\(\)\}/);
});

test("a contact's conversation keeps the hub's narrowing before it answers, so its lock never flashes (Review 1 m5)", () => {
  const nodes = [node(N1, "Studio server")];
  const workspace = poolWs();
  const where = { thread: T1, project: null };
  // An owner's thread on Studio may move to the pool: a choice.
  assert.equal(X.placeChoiceBeforeTargets({ nodes, workspace, places: [], where, thread: { id: T1, node: N1 } }), true);
  // A contact's conversation on Studio stays there (`stays_on`): one target, as the hub's answer will say.
  assert.equal(X.placeChoiceBeforeTargets({ nodes, workspace, places: [], where, thread: { id: T1, node: N1, assistant: { contact_tier: "known" } } }), false);
  assert.equal(X.isContact({ assistant: { contact_tier: "owner" } }), false);
  assert.equal(X.isContact({ assistant: { contact_tier: "known" } }), true);
});

test("a task's own target comes ahead of its role's, its project's and the workspace's, as the hub places it", () => {
  const nodes = [node(N1, "Studio server", vmOn), node(N2, "Home server")];
  const item = { id: "itm_x", target: `vm:${N1}`, project: "prj_x" };
  const project = { id: "prj_x", target: `node:${N2}` };
  assert.equal(X.effectiveTarget({ item, project, workspace: { default_target: `node:${N2}` }, nodes }), `vm:${N1}`);
  assert.equal(X.effectiveTarget({ item: { id: "itm_y" }, project, nodes }), `node:${N2}`);
  // The thread's own still first.
  assert.equal(X.effectiveTarget({ thread: { id: T1, target: `node:${N1}` }, item, project, nodes }), `node:${N1}`);
  const loc = X.resolveExecLocation({ item, project, workspace: {}, nodes, places: [] });
  assert.equal(loc.label, "Isolated VM");
});

test("Isolated VM and provider access: Same as machine / Everywhere, Personal & Home only in one pick, or Custom", () => {
  assert.deepEqual(R.PERSONAL_ONLY, { projects: { kind: "none" }, threads: { kind: "all_outside" } });
  assert.equal(R.isPersonalOnly(R.PERSONAL_ONLY), true);
  assert.equal(R.isPersonalOnly({ ...R.PERSONAL_ONLY, lines: ["iMessage"] }), false);
  assert.equal(R.isPersonalOnly({ projects: { kind: "all" }, threads: { kind: "all_outside" } }), false);
  assert.deepEqual(
    R.inheritModes("Same as machine").map((m) => m.name),
    ["Same as machine", "Personal & Home only", "Custom"],
  );
  assert.deepEqual(R.inheritModes("Everywhere").map((m) => m.value), ["inherit", "home", "custom"]);
  assert.equal(R.inheritModeOf(true, R.PERSONAL_ONLY, false), "inherit", "inheriting wins, whatever it follows");
  assert.equal(R.inheritModeOf(false, R.PERSONAL_ONLY, false), "home");
  assert.equal(R.inheritModeOf(false, R.PERSONAL_ONLY, true), "custom", "Custom picked over the preset");
  assert.equal(R.inheritModeOf(false, { projects: { kind: "only", projects: ["prj_a"] }, threads: { kind: "none" } }, false), "custom");
  // The two picks that send: the preset is sent tidy, as the record keeps it.
  assert.deepEqual(R.reachSetArgs({ kind: "node_vm", node: N1 }, R.PERSONAL_ONLY, false), { target: { kind: "node_vm", node: N1 }, reach: R.PERSONAL_ONLY, force: false });
});

test("a machine's row says its access in tokens, only where it narrows; never a sentence", () => {
  const say = (r) => (r.projects.kind === "none" && r.threads.kind === "all_outside" ? "Personal & Home" : r.projects.kind === "all" ? "All projects · −2" : "3 projects");
  const everywhere = { projects: { kind: "all" }, threads: { kind: "all_outside" } };
  assert.deepEqual(R.accessTokens(everywhere, null, say), []);
  assert.deepEqual(R.accessTokens(everywhere, R.PERSONAL_ONLY, say), [{ kind: "vm", words: "Isolated VM · Personal & Home" }]);
  // A VM's own reach set to everywhere narrows nothing: no token (Review 1 m10).
  assert.deepEqual(R.accessTokens(everywhere, everywhere, say), []);
  assert.deepEqual(R.accessTokens({ ...everywhere, except: ["a", "b"] }, null, say), [{ kind: "machine", words: "All projects · −2" }]);
  for (const t of R.accessTokens({ projects: { kind: "only", projects: ["a", "b", "c"] }, threads: { kind: "none" } }, R.PERSONAL_ONLY, say)) {
    assert.doesNotMatch(t.words, /\b(is|are|by|used|except)\b/i, `no prose: ${t.words}`);
  }
});

test("the pages wire the new targets: a machine's Isolated VM, a provider, the composer's lock and the task's badge", () => {
  const vms = source("settings/IsolatedVms.tsx");
  assert.match(vms, /kind: "node_vm", node: props\.id/);
  assert.match(vms, /same: "Same as this machine"/);
  assert.match(vms, /section="Who can use these VMs"/);
  // The machine's own Access stays on its page in Places; its Isolated VMs' is theirs.
  const places = source("settings/Places.tsx");
  assert.ok(places.includes('target={{ kind: "place"') && !places.includes('"node_vm"'));
  const sandboxes = source("settings/Sandboxes.tsx");
  assert.match(sandboxes, /kind: "sandbox_provider", provider: id\(\)/);
  assert.match(sandboxes, /same: "Everywhere"/);
  const reach = source("settings/Reach.tsx");
  assert.match(reach, /await act\("reach\.set", reachSetOf\(props\.target, null, !!force\)\)/, "inherit goes as `inherit: true`, through the question");
  const picker = source("thread/Picker.tsx");
  assert.match(picker, /mobilityLock\(/);
  assert.match(picker, /data-locked=/);
  const task = source("outcome/Task.tsx");
  assert.match(task, /<TargetBadge target=\{str\(props\.i\.target\)\}/);
  // Every word the new parts show: never "Node", never "node:" etc.
  for (const file of ["settings/LReach.tsx", "thread/Picker.tsx", "outcome/Task.tsx", "thread/ExecBadge.tsx"]) {
    const literals = [...source(file).matchAll(/"([^"\n]*)"|`([^`\n]*)`/g)].map((m) => m[1] ?? m[2]).filter((l) => /[A-Z][a-z]/.test(l));
    for (const l of literals) assert.doesNotMatch(l, /\bNode\b/, `${file}: ${l}`);
  }
});

test("an Isolated VM's or a provider's threads set to run there: the hub's conflict read as a question that clears them", () => {
  const reach = source("settings/Reach.tsx");
  const targetedNames = R.targetedNames;
  const said = "That reach of Isolated VM on Studio server leaves out threads set to run there: Gateway, phase 2 (thr_01M9P8ACC7DKAP48YGQ4ZAX4BF), Nightly build (thr_01M9P8ACC7DKAP48YGQ4ZAX4BG); force it to clear where they run";
  assert.deepEqual(targetedNames(said), ["Gateway, phase 2", "Nightly build"], "a title with a comma stays one name; no id");
  // An untitled thread: the hub writes "{title} ({id})" with an empty title.
  assert.deepEqual(targetedNames("That reach of X leaves out threads set to run there:  (thr_01M9P8ACC7DKAP48YGQ4ZAX4BF); force it to clear where they run"), ["a thread"]);
  assert.equal(targetedNames("GPU box is used by the thread Held work (thr_01M9TXDHNVSGE416VZ2Z9B9VYW), which that reach leaves out: move or clear them first"), null, "an unforceable conflict asks nothing");
  // N1-b: forcing keeps a thread blocked there when clearing would take it out of its isolation; the hub's ending says
  // whether it clears every one (no `keeps`), keeps every one (`all`) or clears those that can move (`some`).
  const lead = "That reach of boat.dev leaves out threads set to run there: Gateway, phase 2 (thr_01M9P8ACC7DKAP48YGQ4ZAX4BF), Nightly build (thr_01M9P8ACC7DKAP48YGQ4ZAX4BG); ";
  assert.deepEqual(R.targetedRefusal(`${lead}force it to clear where they run`), { names: ["Gateway, phase 2", "Nightly build"] });
  assert.deepEqual(R.targetedRefusal(`${lead}force it to keep them blocked there`), { names: ["Gateway, phase 2", "Nightly build"], keeps: "all" });
  assert.deepEqual(R.targetedRefusal(`${lead}force it to clear what can move and keep the rest blocked there`), { names: ["Gateway, phase 2", "Nightly build"], keeps: "some" });
  assert.deepEqual(targetedNames(`${lead}force it to keep them blocked there`), ["Gateway, phase 2", "Nightly build"], "the names alone, whatever forcing does");
  assert.equal(R.targetedRefusal(`${lead}force it to do something else`), null, "an ending the hub never writes asks nothing");
  // The section asks for it as for threads that stand on it, and forces only on its yes.
  // Only for an Isolated VM's or a provider's own reach: a machine's forced reach would also unbind threads the
  // question never names (Review 1 P2-1).
  assert.match(reach, /rejected\(\) === "conflict" && targeted && inherits\(props\.target\)\)/);
  // Custom while inheriting is built on the lane's latest, never the row as it was (Review 1 P2-3).
  assert.match(source("settings/LReach.tsx"), /return inheriting\(\) \? set\(\(from\) => from\) : true;/);
  assert.match(reach, /setHeld\(\{ next, lost: targeted\.names, clears: true, \.\.\.\(targeted\.keeps \? \{ keeps: targeted\.keeps \} : \{\}\) \}\)/);
});
