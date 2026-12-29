// Where runs start and each node's Isolated VM (spec 18 rev 6, docs/microvm.md) against a real hub: the demo's
// Studio server says it can run a VM and has two up, its Home server (Linux) says it has no KVM. Places' machine page
// says how its Isolated VMs stand and leads to them (their own area: isolated-vms.test.mjs), and "Where new runs start"
// offers the hub's own groups (`places.targets`) and sets the workspace's default. A default whose VM is turned off is
// kept, and both pages say new runs fail until another place is chosen. A thread's picker sets the thread's own target; once that is an Isolated VM, its place chip locks. No id
// on screen, and no mid-dot in Places or the open picker (the locked chip's sheet says "<machine> · Isolated VM").

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const FAKE = resolve(here, "fixtures/pill-sandbox-fake");

const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
  } catch (e) {
    return JSON.parse(String(e.stdout || "{}") || "{}");
  }
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const ws = (hub) => rows(hub, "workspace")[0] ?? {};
const nodeOf = (hub, id) => rows(hub, "node").find((n) => n.id === id) ?? {};
const step = (what) => console.log(`step: ${what}`);
const settle = async (ok, ms = 10_000) => {
  for (let i = 0; i < ms / 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
  return ok();
};
const J = JSON.stringify;
const CONFIRM = `document.querySelector('.pcf')`;
/** Places' area as Settings draws it (UNIFIED_SPEC 7.12): its page, its root or a machine's. */
const PART = `document.querySelector('.us-page .plc')`;
const DEF = `document.querySelector('#pl-def select')`;
const TITLE = `(document.querySelector('.us-page #us-t')?.textContent ?? '')`;

/** Opens a Settings address (`#/settings/<area>/<path>`) and waits for its page's name. */
async function openSettings(app, area, ...path) {
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: ${J(area)}${path.length ? `, path: ${J(path)}` : ""} } })`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 15_000);
}

const nodeRow = (name) => `[...document.querySelectorAll('.us-page .nds li.ndr')].find((tr) => tr.querySelector('.pnm .an .one')?.textContent === ${J(name)})`;
/** Opens a machine's page from Places' Nodes table. */
async function machine(app, name) {
  await openSettings(app, "places");
  await app.until(`!!${nodeRow(name)}`, 15_000);
  await app.run(`${nodeRow(name)}.querySelector('.an').click()`);
  await app.until(`${TITLE} === ${J(name)} && !!${VM_ROW}`, 15_000);
}
/** A machine's page's last row of its own section, which leads to its Isolated VMs, and the facts it ends with. */
const VM_ROW = `[...document.querySelectorAll('.us-page section[data-sec-name="Machine"] .us-row')].find((r) => r.querySelector('.us-row-n')?.textContent === 'Isolated VMs')`;
const VM_SAYS = `[...(${VM_ROW}?.querySelectorAll('.ivm-facts > span') ?? [])].map((s) => s.textContent).join(', ')`;
/** The machine's own page in Isolated VMs: its switch. */
const VM = `document.querySelector('.us-page .ivm [data-vm]')`;
const SWITCH = `${VM}?.querySelector('.us-tog [role=switch]')`;
const pick = (sel, value) => `(() => { const s = ${sel}; s.value = ${J(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`;
/** What the screen shows that it never should: a mid-dot, an internal id, a tool's name. */
const leaks = (root) => `(() => {
  const r = ${root};
  if (!r) return ['(nothing drawn)'];
  const texts = [r.textContent, ...[...r.querySelectorAll('option, optgroup')].map((o) => o.label || o.textContent)];
  return texts.filter((t) => /\\u00b7|\\b(vm|node|sandbox):|nod_|node\\.vm_|workspace\\.set_target|places\\.targets/.test(t)).map((t) => t.slice(0, 120));
})()`;

test("Isolated VMs from each machine's page, the turn-off confirmation, and where new runs start", async (t) => {
  const app = await openApp({ signal: t.signal });
  const dir = mkdtempSync(join(tmpdir(), "pill-tgt-"));
  try {
    // A sandbox provider, so all three groups are there to offer.
    const plugin = join(dir, "pill-sandbox-fake");
    copyFileSync(FAKE, plugin);
    chmodSync(plugin, 0o755);
    const added = cmd(app.hub, "sandbox_provider.add", { kind: "custom", name: "Home Offbox", plugin });
    assert.equal(added.ok, true, `the provider is added: ${J(added)}`);

    const nodes = rows(app.hub, "node");
    const studio = nodes.find((n) => n.name === "Studio server");
    const home = nodes.find((n) => n.name === "Home server");
    assert.ok(studio && home, "the demo's two nodes");
    assert.ok(await settle(() => nodeOf(app.hub, studio.id).microvm?.available === true, 20_000), `the Studio server said it can run a VM: ${J(nodeOf(app.hub, studio.id).microvm)}`);

    step("Studio server's page: its Isolated VMs on, two up, a row that leads to them");
    await machine(app, "Studio server");
    await app.until(`${VM_SAYS} === 'On, Light, 2 active'`, 15_000);
    assert.equal(await app.run(`!!document.querySelector('.us-page :is([data-vm], [data-vm-list], .pvm)')`), false, "its settings are not in Places");
    await app.run(`${VM_ROW}.click()`);
    await app.until(`location.hash === ${J(`#/settings/isolated-vms/${studio.id}`)} && ${SWITCH}?.getAttribute('aria-checked') === 'true'`, 15_000);

    step("Home server (Linux, no KVM): said on its row, and why on its page");
    await machine(app, "Home server");
    await app.until(`${VM_SAYS} === 'Unavailable'`, 15_000);
    await app.run(`${VM_ROW}.click()`);
    await app.until(`${VM}?.querySelector('.us-tog .us-row-s')?.textContent === 'This machine does not offer hardware virtualization'`, 15_000);

    step("Where new runs start: after the hub, the hub's groups, by name");
    await openSettings(app, "places");
    await app.until(`!!${DEF}`, 15_000);
    assert.equal(await app.run(`!!document.querySelector('.us-page section[aria-labelledby=hub-h] .us-rows > #pl-def')`), true, "a row of the hub's section");
    assert.equal(await app.run(`document.querySelector('#pl-def label').textContent.trim()`), "Where new runs start");
    await app.until(`${DEF}.querySelectorAll('optgroup').length === 3`, 15_000);
    const groups = await app.run(`[...${DEF}.querySelectorAll('optgroup')].map((g) => [g.label, [...g.querySelectorAll('option')].map((o) => o.textContent)])`);
    assert.deepEqual(groups.map(([g]) => g), ["Sandbox providers", "Isolated VMs on machines", "Machines (direct)"]);
    assert.ok(groups[0][1].includes("Home Offbox"), J(groups));
    assert.ok(groups[1][1].includes("Studio server, Isolated VM"), J(groups));
    assert.ok(!groups[1][1].some((o) => o.startsWith("Home server")), "no Isolated VM for a node that cannot run one");
    assert.ok(groups[2][1].includes("Studio server"), J(groups));
    assert.equal(await app.run(`${DEF}.options[0].textContent`), "Anywhere with room");

    step("choosing a target sets the workspace's default");
    await app.run(pick(DEF, `vm:${studio.id}`));
    assert.ok(await settle(() => ws(app.hub).default_target === `vm:${studio.id}`), `the default: ${J(ws(app.hub).default_target)}`);
    await app.until(`${DEF}.selectedOptions[0]?.textContent === 'Studio server, Isolated VM'`);

    step("its VMs turned off while two are up asks first, and says new runs fail");
    await openSettings(app, "isolated-vms", studio.id);
    await app.until(`${SWITCH}?.getAttribute('aria-checked') === 'true'`, 15_000);
    await app.run(`${SWITCH}.click()`);
    await app.until(`!!${CONFIRM}`);
    assert.match(await app.run(`${CONFIRM}.querySelector('p').textContent`), /New runs fail until you choose another place\.\s*$/);
    assert.equal(nodeOf(app.hub, studio.id).vm?.enabled !== false, true, "nothing changed while it asks");
    await app.run(`[...${CONFIRM}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Turn off').click()`);
    await app.until(`!${CONFIRM}`);
    assert.ok(await settle(() => nodeOf(app.hub, studio.id).vm?.enabled === false), "off");
    // The default is kept, never moved, and the machine's pages say so for as long as it is.
    assert.equal(ws(app.hub).default_target, `vm:${studio.id}`, "the default is kept");
    assert.equal(await app.until(`${VM}.querySelector('[role=status]')?.textContent.trim()`), "New runs fail while Isolated VMs are off.");
    await machine(app, "Studio server");
    await app.until(`${VM_SAYS} === 'Off, New runs fail'`, 15_000);

    step("turned on again: no question");
    await openSettings(app, "isolated-vms", studio.id);
    await app.until(`!!${SWITCH}`, 15_000);
    await app.run(`${SWITCH}.click()`);
    assert.ok(await settle(() => nodeOf(app.hub, studio.id).vm?.enabled === true), "on");
    assert.equal(await app.run(`!!${CONFIRM}`), false);

    step("Anywhere with room clears the default");
    await openSettings(app, "places");
    await app.until(`!!${DEF}`, 15_000);
    await app.run(pick(DEF, ""));
    assert.ok(await settle(() => !ws(app.hub).default_target), `cleared: ${J(ws(app.hub).default_target)}`);

    step("no mid-dot, no id and no tool's name anywhere in Places, nor on a machine's page");
    assert.deepEqual(await app.run(leaks(PART)), []);
    await machine(app, "Studio server");
    assert.deepEqual(await app.run(leaks(PART)), []);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a project's places and a thread's picker offer the same Isolated VMs and set their own target", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    const project = rows(app.hub, "project")[0];
    assert.ok(project, "the demo's project");
    const studio = rows(app.hub, "node").find((n) => n.name === "Studio server");

    step("Places for the project: one list, an Isolated VM switched on is its target, switched off clears it");
    await app.run(`window.__pill.go({ project: ${J(project.id)}, screen: { kind: "settings" } })`);
    // A project's settings are one page in Settings (UNIFIED_SPEC 7.12, Projects; `#/settings/projects/<project>`), its
    // places a section of it ("Places for <project>") where its tabs were.
    await app.until(`location.hash === ${J(`#/settings/projects/${project.id}`)} && [...(document.querySelector('.main .pjp')?.querySelectorAll('section > h2') ?? [])].some((h) => /^Places for /.test(h.textContent.trim()))`, 20_000);
    const vm = `[...document.querySelectorAll('.main .pjp .ppu > .ppr')].find((r) => r.querySelector('.ppb')?.textContent === 'Isolated VM' && r.querySelector('.ppn b')?.textContent.startsWith('Studio server'))`;
    await app.until(`!!${vm}`, 20_000);
    const sw = `${vm}.querySelector('[role=switch]')`;
    assert.equal(await app.run(`${sw}.getAttribute('aria-checked')`), "false");
    await app.run(`${sw}.click()`);
    assert.ok(await settle(() => rows(app.hub, "project").find((p) => p.id === project.id)?.target === `vm:${studio.id}`), `the project's target: ${J(rows(app.hub, "project").find((p) => p.id === project.id)?.target)}`);
    await app.until(`${sw}.getAttribute('aria-checked') === 'true'`);
    await app.run(`${sw}.click()`);
    assert.ok(await settle(() => !rows(app.hub, "project").find((p) => p.id === project.id)?.target), "cleared");
    assert.deepEqual(await app.run(leaks(`document.querySelector('.ppu').closest('section') ?? document.querySelector('.ppu')`)), []);

    step("a thread's picker: Where it runs, where new runs start first, the same groups; a choice sets the thread's target");
    // One with a composer (the picker is its): at Home, or a discussion with Hive; a project's task thread has none.
    const hiveRoles = new Set(rows(app.hub, "role").filter((r) => r.project_role === "hive").map((r) => r.id));
    const thread = rows(app.hub, "thread").find((t) => !t.parent && t.state !== "archived" && t.origin?.kind !== "routine" && (!t.project || hiveRoles.has(t.role)));
    assert.ok(thread, "a demo thread");
    await app.run(`window.__pill.go({ project: ${J(thread.project ?? null)}, screen: { kind: "thread", id: ${J(thread.id)} } })`);
    await app.until(`!!document.querySelector('.comp-r .pkc.plc')`, 20_000);
    await app.run(`document.querySelector('.comp-r .pkc.plc').click()`);
    const pop = `document.querySelector('.pkp')`;
    await app.until(`[...(${pop}?.querySelectorAll('.pkpl .pkh') ?? [])].some((h) => h.textContent === 'Where it runs')`, 15_000);
    const where = `[...${pop}.querySelectorAll('.pkpl')].find((p) => p.querySelector('.pkh')?.textContent === 'Where it runs')`;
    // The first choice is where new runs start, named (never a Default label).
    assert.equal(await app.run(`${where}.querySelector('[role=option] .pka').textContent`), "Where new runs start");
    assert.notEqual(await app.run(`${where}.querySelector('[role=option] .pkn').textContent`), "Default");
    const pickerGroups = await app.run(`[...${where}.querySelectorAll('.pkgl')].map((g) => g.textContent.trim())`);
    assert.ok(pickerGroups.includes("Isolated VMs on machines"), J(pickerGroups));
    assert.ok(pickerGroups.includes("Machines (direct)"), J(pickerGroups));
    assert.ok(!pickerGroups.some((g) => /node/i.test(g)), `no group header says node: ${J(pickerGroups)}`);
    assert.deepEqual(await app.run(leaks(pop)), []);
    await app.run(`[...${where}.querySelectorAll('[role=option]')].find((o) => o.querySelector('.pkn')?.textContent === 'Studio server, Isolated VM').click()`);
    assert.ok(await settle(() => rows(app.hub, "thread").find((t) => t.id === thread.id)?.target === `vm:${studio.id}`), `the thread's target: ${J(rows(app.hub, "thread").find((t) => t.id === thread.id)?.target)}`);

    step("in an Isolated VM the thread stays there: the picker goes, its chip locked and saying why");
    const locked = `document.querySelector('.comp-r .pkc.plc.pkc-lock[data-locked=vm]')`;
    await app.until(`!!${locked} && !${pop} && document.querySelectorAll('.comp-r .pkc.plc').length === 1`, 15_000);
    assert.deepEqual(await app.run(`[...${locked}.querySelectorAll('.pkcm, .u-mp-place-v')].map((e) => e.textContent)`), ["Studio server", "VM"], "its machine and the badge");
    await app.run(`${locked}.click()`);
    const why = `document.querySelector('.pkp.pkp-lock')`;
    await app.until(`!!${why}?.querySelector('.pklk')`, 15_000);
    assert.deepEqual(await app.run(`[...${why}.querySelectorAll('.pklk > div')].map((r) => [r.querySelector('dt').textContent.trim(), r.querySelector('dd').textContent.trim()])`), [
      ["Runs", "Studio server \u00b7 Isolated VM"],
      ["Move", "Stays in its Isolated VM"],
    ]);
    assert.equal(await app.run(`${why}.querySelectorAll('[role=option]').length`), 0, "nothing to pick");
    assert.doesNotMatch(await app.run(`${why}.textContent + ' ' + ${locked}.getAttribute('aria-label')`), /\b(vm|node|sandbox):|nod_/, "no id");
    cmd(app.hub, "thread.set_target", { thread: thread.id, target: null });
  } finally {
    await app.close();
  }
});
