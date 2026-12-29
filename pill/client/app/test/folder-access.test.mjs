// Folder access: which folders agents read and write on the machines, as Settings reads it from the rows and says it. The
// hub decides (`effective_folder_access`); the pure helpers here are held to the same table, to structured words (never
// a sentence, never "node"), and to what the ask's card says.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const F = await load("settings/folderAccess");
const N = await load("asks/native");
const source = (path) => asEnglish(readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8"));
const A = "nod_01AAAAAAAAAAAAAAAAAAAAAAAA";
const B = "nod_01BBBBBBBBBBBBBBBBBBBBBBBB";
const C = "nod_01CCCCCCCCCCCCCCCCCCCCCCCC";
const ALL = "all_folders";
const FINE = "fine_grained";
const node = (id, name, mode) => ({ id, name, ...(mode ? { folder_access: mode } : {}) });
const project = (mode, machines = []) => ({ id: "prj_1", settings: { ...(mode ? { folder_access: mode } : {}), folder_access_machines: machines } });

test("what holds on a machine is read as the hub reads it, over every way the four may say", () => {
  for (const ws of [undefined, ALL, FINE]) {
    for (const machine of [undefined, ALL, FINE]) {
      assert.equal(F.effectiveMode({ folder_access: ws }, node(A, "Studio", machine)), machine ?? ws ?? ALL, "outside every project");
      for (const own of [undefined, ALL, FINE]) {
        const want = own && machine ? (own === machine ? own : FINE) : (own ?? machine ?? ws ?? ALL);
        const at = `${ws} ${machine} ${own}`;
        assert.equal(F.effectiveMode({ folder_access: ws }, node(A, "Studio", machine), project(own, [{ node: B, mode: FINE }])), want, at);
        for (const here of [ALL, FINE]) assert.equal(F.effectiveMode({ folder_access: ws }, node(A, "Studio", machine), project(own, [{ node: A, mode: here }])), here, at);
      }
    }
  }
  assert.equal(F.effectiveMode(null, node(A, "Studio"), project(null, [{ node: A, mode: ALL }, { node: A, mode: FINE }])), FINE, "said twice against itself");
  assert.equal(F.modeOf("a_mode_from_a_newer_hub"), FINE, "never read as every folder");
  assert.deepEqual([F.modeOf(undefined), F.modeOf(null), F.modeOf("")], [null, null, null]);
});

test("each row says what holds in short parts, a machine by its name", () => {
  const nodes = [node(A, "Studio"), node(B, "Laptop", FINE), node(C, "Mini", FINE)];
  assert.equal(F.inheritedLine(ALL), "Inherited, All folders");
  assert.equal(F.projectAccessLine({}, [nodes[0]], project()), "Inherited, All folders");
  assert.equal(F.projectAccessLine({}, nodes, project()), "Inherited, Varies");
  assert.equal(F.projectAccessLine({}, [], project()), "Inherited, All folders");
  // Set to every folder, the machines whose own word is narrower still hold: said, so nobody takes it to be open there.
  assert.equal(F.projectAccessLine({}, nodes.slice(0, 2), project(ALL)), "Fine-grained on Laptop");
  assert.equal(F.projectAccessLine({}, [...nodes, node("nod_d", "Box", FINE)], project(ALL)), "Fine-grained on Laptop, Mini, +1");
  assert.equal(F.projectAccessLine({}, nodes, project(FINE)), "");
  assert.equal(F.projectAccessLine({}, nodes, project(FINE, [{ node: A, mode: ALL }])), "All folders on Studio");

  assert.equal(F.overridesValue(project(), nodes), "None");
  assert.equal(F.overridesValue(project(null, [{ node: A, mode: FINE }]), nodes), "Fine-grained on Studio");
  assert.equal(F.overridesValue(project(null, [{ node: "nod_gone", mode: FINE }]), nodes), "1 override");
  assert.equal(F.overridesValue(project(null, [{ node: A, mode: FINE }, { node: B, mode: ALL }]), nodes), "2 overrides");

  assert.equal(F.machineAccessValue(ALL, true, 2, ""), "All folders, 2 drives");
  assert.equal(F.machineAccessValue(FINE, true, 1, ""), "Fine-grained, 1 drive");
  assert.equal(F.machineAccessValue(FINE, true, 3, "1 needs access"), "Fine-grained, 1 needs access");
  assert.equal(F.machineAccessValue(ALL, true, null, ""), "All folders", "drives not read yet");
  assert.equal(F.machineAccessValue(FINE, false, 2, ""), "Offline, Fine-grained", "what holds is told while it is away");
  assert.equal(F.machineAccessValue(ALL, false, null, ""), "Offline, All folders");
  assert.equal(F.machineAccessValue(ALL, false, null, "", "Updating"), "Updating, All folders", "why it is away, as its State says it");
  assert.deepEqual(F.ACCESS_CHOICES.map((c) => c.name), ["Inherit", "All folders", "Fine-grained"]);
});

test("an ask to change it says so on its card, never the command's name", () => {
  const part = (name, args) => ({ id: "p1", spec: { kind: "change", of: { kind: "setting", command: { name, args } } } });
  for (const name of ["workspace.set_folder_access", "node.set_folder_access", "project.set_folder_access"]) {
    assert.equal(N.changeQuestion(part(name, { mode: ALL })), "Change folder access?");
    assert.equal(N.primaryLabel(part(name, { mode: ALL }), "Make it"), "Allow all folders");
    assert.equal(N.primaryLabel(part(name, { mode: FINE }), "Make it"), "Set to fine-grained");
    assert.equal(N.primaryLabel(part(name, {}), "Make it"), "Set to inherited");
    assert.equal(N.categoryOf({ record_raised: true, parts: [part(name, { mode: ALL })] }), "Folder access");
  }
  assert.equal(N.categoryOf({ record_raised: true, parts: [part("node.pause", {})] }), "Machine");
});

test("every control waits for the hub's word, and none says node", () => {
  const places = source("settings/Places.tsx");
  const parts = source("settings/ProjectParts.tsx");
  assert.match(places, /<Show when=\{hasFeature\("folder_access_policy"\)\}>\s*<WorkspaceFolderAccess \/>\s*<\/Show>/);
  assert.match(places, /const access = \(\) => hasFeature\("folder_access_policy"\);/);
  assert.match(places, /<Show when=\{access\(\)\}>\s*<MachineFolderAccess n=\{props\.n\} name=\{name\(\)\} \/>\s*<\/Show>/);
  assert.match(places, /if \(!hasFeature\("folder_access_policy"\)\) return tally;/, "a hub from before: the drives alone, as it was");
  assert.match(parts, /<Show when=\{hasFeature\("folder_access_policy"\)\}>\s*<ProjectFolderAccess project=\{props\.project\} \/>\s*<\/Show>/);
  // The machine's control stands before (outside) what waits for it to be online.
  const page = places.slice(places.indexOf("function FileAccessMachine("));
  assert.ok(page.indexOf("<MachineFolderAccess") > 0 && page.indexOf("<MachineFolderAccess") < page.indexOf("<Show when={props.online()}"), "set while the machine is offline too");
  for (const file of ["settings/FolderAccess.tsx", "settings/folderAccess.ts"]) {
    const code = source(file).replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    for (const [, words] of code.matchAll(/(?:name|label|title|line|help)=(?:"([^"]*)"|\{`([^`]*)`\})/g)) assert.doesNotMatch(words ?? "", /\bnodes?\b/i, `${file}: ${words}`);
  }
  const css = source("design/folder-access.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /\b(border(?!-radius)|box-shadow|outline)\b/, "tone steps alone: no edge, ring or shadow");
  assert.doesNotMatch(css, /border-radius/, "the kit's own pill");
});
