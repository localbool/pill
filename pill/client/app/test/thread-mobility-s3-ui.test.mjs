// Thread Mobility Slice 3, drawn (a hub, its stand-in Studio server with an Isolated VM, and a headless browser): a
// machine's page sets its Isolated VM's access apart from the machine (Same as this machine, Personal & Home only in one
// pick, Custom), and Places' list says it in a token; a sandbox provider's page sets whose work it runs (Everywhere,
// Personal & Home only, Custom) and its row says it as a chip; a thread on a machine offers "Where it runs" mid-thread
// while an Isolated VM's thread shows it locked with a short reason; a task's one-off target is a badge by name; the
// hub's own machine, named by its container, is "Pill hub" in a contact's conversation and page and on a task's row. Each
// surface at Desktop 1440x900 (a mouse), Tablet 834x1194 and Phone 390x844 (a finger), in ink and in paper: nothing
// wider than the screen, never "Node", never an id. @2x screenshots to PILL_S3_SHOTS (default /tmp/mobility-s3-shots).
// And an Isolated VM's place chip where its row is tight, from 320 to 1440: its machine's name and a "VM" badge that never
// goes, locked or on a new thread; what gives way beside it, and in what order.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp, openAppWithRoom, openComposer } from "./browser.mjs";
import { M as MODEL, stageModels } from "./speed-seed.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const FAKE = resolve(here, "fixtures/pill-sandbox-fake");
const SHOTS = process.env.PILL_S3_SHOTS || "/tmp/mobility-s3-shots";
const J = JSON.stringify;
const live = !!process.env.CHROME;
const step = (what) => console.log(`step: ${what}`);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  } catch (e) {
    return JSON.parse(String(e.stdout || "{}") || "{}");
  }
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const settle = async (ok, ms = 15_000) => {
  for (let i = 0; i < ms / 100 && !ok(); i++) await pause(100);
  return ok();
};

const VIEWS = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  { name: "dark", mode: "ink" },
  { name: "light", mode: "paper" },
];
/** The task's page: its panel beside the outcome on a wide screen, the page it is pushed to on a phone. */
const TASK = `(document.querySelector('.pn.it') ?? document.querySelector('.tk-target')?.closest('.pn, section, main, [role=main]') ?? document.querySelector('.tk-target')?.parentElement?.parentElement?.parentElement)`;
const RAW_ID = "/\\b[a-z]{2,8}_[0-9A-HJKMNP-TV-Z]{20,}\\b/";

async function at(app, v, mode, height = v.height) {
  await app.send("Emulation.setTouchEmulationEnabled", v.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: v.finger ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
  await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height, deviceScaleFactor: 2, mobile: v.width <= 600 });
  if (mode) {
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
    await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  }
}

async function openPlaces(app, ...path) {
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "places"${path.length ? `, path: ${J(path)}` : ""} } })`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 20_000);
}

/** A machine's own page in Isolated VMs, where who may use them is set. */
async function openVms(app, node) {
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "isolated-vms", path: [${J(node)}] } })`);
  await app.until(`location.hash.endsWith(${J(`/isolated-vms/${node}`)}) && !!document.querySelector('.us-page #us-t')?.textContent`, 20_000);
}

async function openThread(app, thread) {
  await app.run(`__pill.go({ project: ${J(thread.project ?? null)}, screen: { kind: "thread", id: ${J(thread.id)} } })`);
  await app.until(`!!document.querySelector('#th-title') && !!document.querySelector('.comp:not([data-parked] *)')`, 25_000);
}

/** The page as a person reads it: never "Node", never an id, never wider than the screen. */
const CLEAN = (root) => `(() => {
  const r = ${root};
  if (!r) return { missing: true };
  const text = r.innerText;
  const words = (text.match(/\\bNodes?\\b/g) ?? []);
  const ids = (text.match(${RAW_ID}g) ?? []);
  const labels = [...r.querySelectorAll('[aria-label],[title]')].flatMap((e) => [e.getAttribute('aria-label') ?? '', e.getAttribute('title') ?? '']).filter((l) => /\\bNodes?\\b/.test(l) || ${RAW_ID}.test(l));
  return { words, ids, labels, wide: document.documentElement.scrollWidth > innerWidth + 1 };
})()`;
function clean(m, what) {
  assert.ok(!m.missing, `${what}: drawn`);
  assert.deepEqual(m.words, [], `${what}: "Node" shown`);
  assert.deepEqual(m.ids, [], `${what}: an id shown`);
  assert.deepEqual(m.labels, [], `${what}: "Node" or an id in a label`);
  assert.equal(m.wide, false, `${what}: wider than the screen`);
}

/**
 * The locked chip at rest (on a phone the open sheet covers the composer): seen, not hidden or faded out; whether its
 * name is cut short; and its padding, from its lock to one edge and from its name to the other.
 */
const REST = `(() => {
  const c = document.querySelector('.comp:not([data-parked] *) .pkc-lock'), n = c.querySelector('.u-mp-place-n'), r = c.getBoundingClientRect();
  return {
    seen: c.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && r.width > 0,
    cut: n.scrollWidth > n.clientWidth,
    start: Math.round(c.querySelector('svg').getBoundingClientRect().left - r.left),
    end: Math.round(r.right - [...c.children].filter((e) => e.getClientRects().length).at(-1).getBoundingClientRect().right),
  };
})()`;
/** An Isolated VM's ends in its badge, as far from the pill's end as from its top. */
const EVEN_VM = (v) => (v.name === "phone" ? { start: 12, end: 9 } : { start: 8, end: 7 });
/** Even: its lock (2px of air of its own) 8 from the edge and its name 10, a phone's 4 wider each side. */
const EVEN = (v) => (v.name === "phone" ? { start: 12, end: 14 } : { start: 8, end: 10 });

/** A ledger choice in a section, set as a person picks it (its native select over the row). */
const choose = (sec, row, value) => `(() => {
  const li = [...document.querySelectorAll(${J(sec)} + ' li')].find((l) => (l.querySelector('.us-row-n')?.textContent ?? '').trim() === ${J(row)});
  const s = li?.querySelector('select');
  if (!s) return false;
  s.scrollIntoView({ block: 'center' });
  s.value = ${J(value)};
  s.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`;
const valueOf = (sec, row) => `(() => {
  const li = [...document.querySelectorAll(${J(sec)} + ' li')].find((l) => (l.querySelector('.us-row-n')?.textContent ?? '').trim() === ${J(row)});
  return li?.querySelector('select')?.value ?? null;
})()`;
/**
 * Picks `value` once the row's last write has answered: a choice waits while one is out (a pick made then is put back,
 * Form.tsx `LChoice`), and the hub's own rows show a write before its answer is back on the page. Picked as soon as it
 * has, before the row's echo, on purpose: the change is still sent. The row keeps the value picked from then on (`kept`).
 */
async function pick(app, sec, row, value) {
  const li = `[...document.querySelectorAll(${J(sec)} + ' li')].find((l) => (l.querySelector('.us-row-n')?.textContent ?? '').trim() === ${J(row)})`;
  return app.run(`new Promise((done) => {
    const t0 = performance.now();
    const look = () => {
      const li = ${li};
      if (li && !li.querySelector('[aria-busy=true]')) {
        const picked = ${choose(sec, row, value)};
        const seen = (window.__picked = []);
        const watch = () => {
          if (window.__picked !== seen) return;
          const now = ${valueOf(sec, row)};
          if (now !== null && now !== seen.at(-1)) seen.push(now);
          requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
        done(picked);
      } else if (performance.now() - t0 > 15000) done(false);
      else setTimeout(look, 0);
    };
    look();
  })`);
}
/** The last row picked showed only the value picked since: never the old one again between the hub's answer and its echo. */
const kept = async (app, value) => assert.deepEqual(await app.run(`window.__picked`), [value], `the row keeps what was picked: ${value}`);
const rowNames = (sec) => `[...document.querySelectorAll(${J(sec)} + ' li .us-row-n')].map((e) => e.textContent.trim())`;

/** The whole page in one shot: the frame made as tall as what it scrolls, shot, then put back. */
async function tall(app, v, file, scroller = ".us-page .us-col") {
  const need = await app.run(`(() => {
    let s = document.querySelector(${J(scroller)});
    while (s && !(['auto', 'scroll'].includes(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight + 1)) s = s.parentElement;
    const extra = s ? s.scrollHeight - s.clientHeight : document.documentElement.scrollHeight - innerHeight;
    if (s) s.scrollTop = 0;
    scrollTo(0, 0);
    return Math.ceil(innerHeight + Math.max(0, extra));
  })()`);
  const h = Math.min(Math.max(v.height, need), 6000);
  if (h > v.height) await at(app, v, null, h);
  await pause(350);
  await app.shot(join(SHOTS, file));
  if (h > v.height) await at(app, v, null);
  await pause(200);
}

test("Thread Mobility S3: Isolated VM and provider access, the mid-thread picker and its lock, a task's one-off target; three screens, ink and paper", { skip: !live && "CHROME is not set", timeout: 1_500_000 }, async (t) => {
  mkdirSync(SHOTS, { recursive: true });
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  const dir = mkdtempSync(join(tmpdir(), "pill-s3-"));
  try {
    const studio = rows(app.hub, "node").find((n) => n.name === "Studio server");
    assert.ok(studio, "the demo's Studio server");
    assert.ok(await settle(() => rows(app.hub, "node").find((n) => n.id === studio.id)?.microvm?.available === true, 30_000), "Studio server can run a VM");

    // A provider whose sandboxes take jobs: its page has Access.
    const plugin = join(dir, "pill-sandbox-fake");
    copyFileSync(FAKE, plugin);
    chmodSync(plugin, 0o755);
    assert.equal(cmd(app.hub, "sandbox_provider.add", { kind: "custom", name: "Home Offbox", plugin }).ok, true, "the provider is added");
    const provider = rows(app.hub, "workspace")[0].sandbox_providers.find((p) => p.name === "Home Offbox");
    assert.ok(provider, "the provider row");
    const providerReach = () => rows(app.hub, "workspace")[0].sandbox_providers.find((p) => p.id === provider.id)?.reach ?? null;
    const vmReach = () => rows(app.hub, "node").find((n) => n.id === studio.id)?.vm_reach ?? null;

    // A member's own thread at Home, on Studio: free to move. A project's discussion set to Studio's Isolated VM: locked.
    const hiveRoles = new Set(rows(app.hub, "role").filter((r) => r.project_role === "hive").map((r) => r.id));
    const all = rows(app.hub, "thread").filter((t) => t.state !== "archived" && t.origin?.kind !== "routine");
    const homeThread = all.find((t) => !t.project && !t.parent && t.origin?.kind === "member");
    const discussion = all.find((t) => t.project && hiveRoles.has(t.role) && !t.parent);
    assert.ok(homeThread && discussion, "demo work");
    assert.equal(cmd(app.hub, "thread.set_target", { thread: homeThread.id, target: `node:${studio.id}` }).ok, true);


    const VM = `[data-vm-reach="${studio.id}"]`;
    const PROV = `[data-provider-reach="${provider.id}"]`;

    step("desktop ink: an Isolated VM's access, Same as this machine -> Personal & Home only -> Same as this machine -> Custom -> Personal & Home: None");
    await at(app, VIEWS[0], "ink");
    await openVms(app, studio.id);
    await app.until(`!!document.querySelector(${J(VM)})`, 20_000);
    assert.equal(await app.run(`document.querySelector(${J(VM)}).dataset.secName`), "Who can use these VMs");
    // The machine's own Access stays on its page in Places, whose Isolated VMs row leads here.
    await openPlaces(app, studio.id);
    await app.until(`!!document.querySelector('.us-page section[data-sec-name="Access"]')`, 20_000);
    assert.equal(await app.run(`!!document.querySelector(${J(VM)})`), false, "set in one place alone");
    await app.run(`([...document.querySelectorAll('.us-page section[data-sec-name="Machine"] button.us-row')].find((r) => r.querySelector('.us-row-n')?.textContent === 'Isolated VMs').click(), true)`);
    await app.until(`!!document.querySelector(${J(VM)})`, 20_000);
    assert.equal(await app.run(valueOf(VM, "Access")), "inherit");
    assert.deepEqual(await app.run(rowNames(VM)), ["Access"], "following the machine: only Access");
    assert.deepEqual(await app.run(`[...document.querySelector(${J(VM)}).querySelectorAll('option')].map((o) => o.textContent.trim())`), ["Same as this machine", "Personal & Home only", "Custom"]);
    // Two clicks: Access, then Personal & Home only.
    assert.equal(await pick(app, VM, "Access", "home"), true);
    const said = `(() => ({ asked: document.querySelector('.u-confirm')?.textContent ?? '', toast: [...document.querySelectorAll('[class*=u-toast]')].map((t) => t.textContent.trim()).filter(Boolean).join(' | ') }))()`;
    assert.ok(await settle(() => vmReach()?.projects?.kind === "none" && vmReach()?.threads?.kind === "all_outside"), `kept to Personal & Home: ${J(vmReach())} ${J(await app.run(said))}`);
    await app.until(`${valueOf(VM, "Access")} === 'home' && ${valueOf(VM, "Projects")} === 'none' && ${valueOf(VM, "Personal & Home")} === 'all_outside'`, 15_000);
    assert.equal(await pick(app, VM, "Access", "inherit"), true);
    assert.ok(await settle(() => vmReach() === null), `back to the machine's: ${J(vmReach())}`);
    await app.until(`${valueOf(VM, "Access")} === 'inherit'`, 15_000);
    assert.equal(await pick(app, VM, "Access", "custom"), true);
    assert.ok(await settle(() => vmReach() !== null && vmReach().projects?.kind === "all"), `its own, starting as the machine's: ${J(vmReach())}`);
    await app.until(`${valueOf(VM, "Access")} === 'custom' && ${rowNames(VM)}.includes('Projects')`, 15_000);
    // Its own rows, set row by row: Personal & Home: None keeps it to projects' work.
    assert.equal(await pick(app, VM, "Personal & Home", "none"), true);
    assert.ok(await settle(() => vmReach()?.threads?.kind === "none" && vmReach()?.projects?.kind === "all"), `Personal & Home: None: ${J(vmReach())}`);
    clean(await app.run(CLEAN(`document.querySelector('.us-page')`)), "machine page");

    step("a project's discussion stands on the Isolated VM with nowhere isolated to go: narrowing past it asks first, says it stays blocked there, and Cancel changes nothing; three screens, ink and paper");
    assert.equal(cmd(app.hub, "thread.set_target", { thread: discussion.id, target: `vm:${studio.id}` }).ok, true);
    const before = J(vmReach());
    const question = `(() => { const d = document.querySelector('.u-confirm'); return { title: d.querySelector('h2, [id]')?.textContent ?? '', text: d.textContent, buttons: [...d.querySelectorAll('button')].map((b) => b.textContent.trim()) }; })()`;
    const press = (words) => app.run(`[...document.querySelectorAll('.u-confirm button')].find((b) => b.textContent.trim() === ${J(words)}).click(); true`);
    for (const v of VIEWS)
      for (const { name: theme, mode } of MODES) {
        const tag = `${v.name}-${theme}`;
        await at(app, v, mode);
        await openVms(app, studio.id);
        await app.until(`!!document.querySelector(${J(VM)}) && ${valueOf(VM, "Access")} === 'custom'`, 20_000);
        assert.equal(await pick(app, VM, "Access", "home"), true, `${tag}: Personal & Home only`);
        await app.until(`!!document.querySelector('.u-confirm')`, 15_000).catch(async (e) => assert.fail(`${tag}: ${e.message}: ${J(await app.run(said))}`));
        await pause(400);
        const asked = await app.run(question);
        assert.match(asked.text, /Isolated VM on Studio server is in use/, `${tag}: ${J(asked)}`);
        // N1-b: forcing would take the discussion out of its Isolated VM (nowhere isolated to fall back on), so the hub
        // keeps where it runs, and the question says it stays blocked there rather than going back to its default.
        assert.match(asked.text, /is set to run there and will stay blocked there until moved\./, `${tag}: ${J(asked)}`);
        assert.doesNotMatch(asked.text, /would go back to/, `${tag}: ${J(asked)}`);
        assert.ok(asked.buttons.includes("Cancel") && asked.buttons.includes("Save anyway"), `${tag}: ${J(asked)}`);
        assert.ok(!asked.buttons.includes("Clear where it runs"), `${tag}: ${J(asked)}`);
        assert.doesNotMatch(asked.text, /\b[a-z]{2,8}_[0-9A-HJKMNP-TV-Z]{20,}\b/, `${tag}: the question names no id`);
        clean(await app.run(CLEAN(`document.querySelector('.u-confirm')`)), `${tag} the question`);
        await app.shot(join(SHOTS, `00-vm-access-in-use-${tag}.png`));
        await press("Cancel");
        await app.until(`!document.querySelector('.u-confirm')`, 10_000);
        await app.until(`${valueOf(VM, "Access")} === 'custom'`, 10_000);
        await pause(500);
        assert.equal(J(vmReach()), before, `${tag}: nothing changed`);
      }
    // Back where the steps after work: Desktop, ink, the machine's page.
    await at(app, VIEWS[0], "ink");
    await openVms(app, studio.id);
    await app.until(`!!document.querySelector(${J(VM)}) && ${valueOf(VM, "Access")} === 'custom'`, 20_000);

    step("the question's yes (Review 1 P2-4, N1-b): Save anyway sends the reach forced; the new reach holds and the discussion keeps where it runs");
    const targetOf = (id) => rows(app.hub, "thread").find((t) => t.id === id)?.target ?? null;
    assert.equal(targetOf(discussion.id), `vm:${studio.id}`, "control: still set to run there");
    assert.equal(await pick(app, VM, "Access", "home"), true);
    await app.until(`!!document.querySelector('.u-confirm')`, 15_000).catch(async (e) => assert.fail(`${e.message}: ${J(await app.run(said))}`));
    await press("Save anyway");
    await app.until(`!document.querySelector('.u-confirm')`, 15_000);
    assert.ok(await settle(() => vmReach()?.projects?.kind === "none" && vmReach()?.threads?.kind === "all_outside"), `Personal & Home only holds: ${J(vmReach())}`);
    await pause(500);
    assert.equal(targetOf(discussion.id), `vm:${studio.id}`, "kept, failing closed: clearing it would take it out of its Isolated VM");
    await app.until(`${valueOf(VM, "Access")} === 'home'`, 15_000);

    step("back to Same as this machine past a thread set to run there: inherit:true sent forced on Save anyway; the thread keeps where it runs");
    // A Personal & Home thread set to run in the VM (the VM reaches it now), and the machine kept to projects' work: the
    // VM following the machine again would leave that thread out.
    assert.equal(cmd(app.hub, "thread.set_target", { thread: homeThread.id, target: `vm:${studio.id}` }).ok, true);
    const studioPlace = rows(app.hub, "place").find((pl) => pl.node === studio.id);
    assert.ok(studioPlace, "Studio's place");
    const placeSet = (reach) => cmd(app.hub, "reach.set", { target: { kind: "place", place: studioPlace.id }, reach, force: true });
    assert.equal(placeSet({ projects: { kind: "all" }, threads: { kind: "none" } }).ok, true, "the machine kept to projects' work");
    assert.equal(await pick(app, VM, "Access", "inherit"), true);
    await app.until(`!!document.querySelector('.u-confirm')`, 15_000).catch(async (e) => assert.fail(`${e.message}: ${J(await app.run(said))}`));
    assert.match(await app.run(`document.querySelector('.u-confirm').textContent`), /is set to run there and will stay blocked there until moved\./);
    await press("Save anyway");
    await app.until(`!document.querySelector('.u-confirm')`, 15_000);
    assert.ok(await settle(() => vmReach() === null), `follows the machine again (inherit): ${J(vmReach())}`);
    await pause(500);
    assert.equal(targetOf(homeThread.id), `vm:${studio.id}`, "kept, failing closed: clearing it would take it out of its Isolated VM");
    await app.until(`${valueOf(VM, "Access")} === 'inherit'`, 15_000);

    // Put back for the steps after: the machine everywhere, the home thread on Studio (moved by the member: no reach
    // clears a kept thread), then the VM's own reach All projects with Personal & Home: None, unforced (it leaves out
    // no thread set to run there now), and the discussion, kept above, still in the VM.
    assert.equal(placeSet({ projects: { kind: "all" }, threads: { kind: "all_outside" } }).ok, true);
    assert.equal(cmd(app.hub, "thread.set_target", { thread: homeThread.id, target: `node:${studio.id}` }).ok, true);
    const vmOwn = cmd(app.hub, "reach.set", { target: { kind: "node_vm", node: studio.id }, reach: { projects: { kind: "all" }, threads: { kind: "none" } } });
    assert.equal(vmOwn.ok, true, `the VM's own reach, unforced: ${J(vmOwn)}`);
    assert.equal(targetOf(discussion.id), `vm:${studio.id}`, "the discussion is in the VM still");
    await app.until(`${valueOf(VM, "Access")} === 'custom' && ${valueOf(VM, "Personal & Home")} === 'none'`, 15_000);

    // A task in an outcome, set once to Studio's Isolated VM (filed now: a project's task set to run there is work the
    // hub keeps the VM's reach covering, which no force answers, so the steps above that narrow it come first).
    const outcome = rows(app.hub, "outcome").find((o) => o.project && o.state !== "closed");
    assert.ok(outcome, "an outcome");
    const filed = cmd(app.hub, "item.file", { project: outcome.project, outcome: outcome.id, title: "Rebuild the index on the VM", target: `vm:${studio.id}`, auto_dispatch: false });
    assert.equal(filed.ok, true, `the task is filed: ${J(filed)}`);
    const item = rows(app.hub, "item").find((i) => i.title === "Rebuild the index on the VM");
    assert.equal(item?.target, `vm:${studio.id}`, "its one-off target");


    step("Places: the machine's row says its Isolated VM's access in a token");
    await openPlaces(app);
    await app.until(`[...document.querySelectorAll('#pl-nodes .pacc[data-acc=vm]')].some((e) => e.textContent.includes('Isolated VM · All projects'))`, 20_000);
    clean(await app.run(CLEAN(`document.querySelector('.us-page')`)), "Places");

    step("a provider's access: Everywhere -> Personal & Home only -> Everywhere -> Personal & Home only");
    await openPlaces(app, "sandboxes", provider.id);
    await app.until(`!!document.querySelector(${J(PROV)})`, 20_000);
    assert.equal(await app.run(valueOf(PROV, "Mode")), "inherit");
    assert.deepEqual(await app.run(`[...document.querySelector(${J(PROV)}).querySelectorAll('option')].map((o) => o.textContent.trim()).slice(0, 3)`), ["Everywhere", "Personal & Home only", "Custom"]);
    assert.equal(await pick(app, PROV, "Mode", "home"), true);
    assert.ok(await settle(() => providerReach()?.projects?.kind === "none"), `the provider kept to Personal & Home: ${J(providerReach())}`);
    await app.until(`!document.querySelector(${J(PROV)} + ' [aria-busy=true]')`, 15_000);
    await pause(300);
    await kept(app, "home");
    // Picked again and again, each as soon as the one before it has answered: the hub ends at the last, every time.
    for (let n = 0; n < 5; n++) {
      assert.equal(await pick(app, PROV, "Mode", "inherit"), true);
      assert.equal(await pick(app, PROV, "Mode", "home"), true);
      assert.equal(await pick(app, PROV, "Mode", "inherit"), true);
      assert.ok(await settle(() => providerReach() === null), `picked back as soon as the pick before it answered (${n}): ${J(providerReach())}`);
      await pause(300);
      await kept(app, "inherit");
      assert.equal(await pick(app, PROV, "Mode", "home"), true);
      assert.ok(await settle(() => providerReach()?.projects?.kind === "none"), `and kept to Personal & Home again (${n}): ${J(providerReach())}`);
    }
    assert.equal(await pick(app, PROV, "Mode", "inherit"), true);
    assert.ok(await settle(() => providerReach() === null), `the provider serves every work again: ${J(providerReach())}`);
    await app.until(`${valueOf(PROV, "Mode")} === 'inherit'`, 15_000);
    // The provider's forced path (Review 1 P2-4, Review 2 R1): now that MOBILITY-S2 landed, setting a project's
    // discussion to run in a thread-capable provider's sandboxes succeeds and narrowing the provider's reach to
    // Personal & Home asks first. With nowhere isolated to fall back on, forcing keeps it there (N1-b): "Save anyway".
    const onProvider = cmd(app.hub, "thread.set_target", { thread: discussion.id, target: `sandbox:${provider.id}` });
    assert.equal(onProvider.ok, true, `setting discussion to provider sandbox must succeed post-S2: ${J(onProvider)}`);
    assert.equal(await pick(app, PROV, "Mode", "home"), true);
    step("the provider's question: Save anyway, sent forced; the discussion keeps where it runs");
    await app.until(`!!document.querySelector('.u-confirm')`, 15_000).catch(async (e) => assert.fail(`${e.message}: ${J(await app.run(said))}`));
    assert.match(await app.run(`document.querySelector('.u-confirm').textContent`), /Home Offbox is in use[\s\S]*is set to run there and will stay blocked there until moved\./);
    await press("Save anyway");
    await app.until(`!document.querySelector('.u-confirm')`, 15_000);
    assert.ok(await settle(() => providerReach()?.projects?.kind === "none"), `the provider kept to Personal & Home: ${J(providerReach())}`);
    await pause(500);
    assert.equal(targetOf(discussion.id), `sandbox:${provider.id}`, "kept, failing closed: clearing it would take it out of its sandbox");
    assert.equal(cmd(app.hub, "thread.set_target", { thread: discussion.id, target: `vm:${studio.id}` }).ok, true, "put back in the VM");
    assert.ok(await settle(() => providerReach()?.projects?.kind === "none"));
    clean(await app.run(CLEAN(`document.querySelector('.us-page')`)), "provider page");
    await openPlaces(app, "sandboxes");
    await app.until(`[...document.querySelectorAll('.sbx-chip')].some((c) => c.textContent.includes('Access') && c.textContent.includes('Personal & Home'))`, 20_000);

    step("the composer: a thread on Studio offers Where it runs mid-thread; the Isolated VM's discussion is locked, with why");
    // The demo's own threads stand on Studio and the others are in reach: the thread is never held to Studio by the page.
    await openThread(app, homeThread);
    await app.until(`!!document.querySelector('.comp:not([data-parked] *) .pkc.plc') && !document.querySelector('.comp:not([data-parked] *) .pkc-lock')`, 20_000);
    await app.run(`document.querySelector('.comp:not([data-parked] *) .pkc.plc').click(); true`);
    await app.until(`[...document.querySelectorAll('.pkp.plp .pkh')].some((h) => h.textContent === 'Where it runs') && !!document.querySelector('.pkp.plp [role=listbox]')`, 15_000);
    await app.run(`document.querySelector('.comp:not([data-parked] *) .pkc.plc').click(); true`);
    await app.until(`!document.querySelector('.pkp.plp')`, 10_000);
    await openThread(app, discussion);
    await app.until(`!!document.querySelector('.comp:not([data-parked] *) .pkc-lock[data-locked=vm]')`, 20_000);
    const lock = await app.run(`(() => { const c = document.querySelector('.comp:not([data-parked] *) .pkc-lock'); return { label: c.getAttribute('aria-label'), text: c.textContent.trim(), icon: c.querySelector('use')?.getAttribute('href') }; })()`);
    assert.equal(lock.text, "Studio serverVM", "its machine, then the badge");
    assert.equal(lock.icon, "#i-lock");
    assert.match(lock.label, /^Where it runs: Studio server · Isolated VM, locked\. Stays in its Isolated VM$/);
    await app.run(`document.querySelector('.comp:not([data-parked] *) .pkc-lock').click(); true`);
    await app.until(`!!document.querySelector('.pkp-lock .pklk')`, 10_000);
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.pkp-lock .pklk dd')].map((d) => d.textContent.trim())`), ["Studio server · Isolated VM", "Stays in its Isolated VM"]);
    assert.equal(await app.run(`document.querySelectorAll('.pkp-lock [role=listbox]').length`), 0, "nothing to pick");
    await app.run(`document.querySelector('.comp:not([data-parked] *) .pkc-lock').click(); true`);
    await app.until(`!document.querySelector('.pkp-lock')`, 10_000);

    step("the task's one-off target: a badge by name");
    await app.run(`__pill.go({ project: ${J(item.project)}, screen: { kind: "outcome", id: ${J(item.outcome)}, item: ${J(item.id)} } })`);
    await app.until(`!!document.querySelector('.tk-target .exl-t')`, 25_000);
    assert.equal(await app.run(`document.querySelector('.tk-target .exl-t').textContent`), "Studio server · Isolated VM");
    assert.equal(await app.run(`document.querySelector('.tk-target .tk-once').textContent`), "One-off");
    assert.equal(await app.run(`document.querySelector('.tk-target').closest('.tkfd')?.querySelector('dt')?.textContent`), "Where it runs");
    clean(await app.run(CLEAN(TASK)), "task");

    step("every surface on three screens, ink and paper: drawn whole, clean, shot");
    for (const v of VIEWS)
      for (const { name: theme, mode } of MODES) {
        const tag = `${v.name}-${theme}`;
        await at(app, v, mode);

        await openPlaces(app);
        await app.until(`!!document.querySelector('#pl-nodes .pacc[data-acc=vm]')`, 20_000);
        clean(await app.run(CLEAN(`document.querySelector('.us-page')`)), `${tag} Places`);
        await tall(app, v, `01-places-${tag}.png`);

        await openVms(app, studio.id);
        await app.until(`!!document.querySelector(${J(VM)}) && ${rowNames(VM)}.includes('Projects')`, 20_000);
        clean(await app.run(CLEAN(`document.querySelector('.us-page')`)), `${tag} machine page`);
        if (v.finger) {
          const small = await app.run(`[...document.querySelectorAll(${J(VM)} + ' li .us-row')].filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 44).length`);
          assert.equal(small, 0, `${tag}: the Isolated VM's rows are a finger's 44`);
        }
        await tall(app, v, `02-machine-vm-access-${tag}.png`);

        await openPlaces(app, "sandboxes");
        await app.until(`[...document.querySelectorAll('.sbx-chip')].some((c) => c.textContent.includes('Access'))`, 20_000);
        clean(await app.run(CLEAN(`document.querySelector('.us-page, .sbxa')`)), `${tag} Cloud sandboxes`);
        await tall(app, v, `03-sandboxes-${tag}.png`);

        await openPlaces(app, "sandboxes", provider.id);
        await app.until(`!!document.querySelector(${J(PROV)})`, 20_000);
        clean(await app.run(CLEAN(`document.querySelector('.us-page, .sbxa')`)), `${tag} provider page`);
        await tall(app, v, `04-provider-access-${tag}.png`);

        await openThread(app, homeThread);
        await app.until(`!!document.querySelector('.comp:not([data-parked] *) .pkc.plc')`, 20_000);
        await openComposer(app);
        await app.run(`document.querySelector('.comp:not([data-parked] *) .pkc.plc').click(); true`);
        await app.until(`!!document.querySelector('.pkp.plp [role=listbox]')`, 15_000);
        await pause(300);
        clean(await app.run(CLEAN(`document.querySelector('.pkp.plp')`)), `${tag} Where it runs`);
        await app.shot(join(SHOTS, `05-composer-mobility-${tag}.png`));
        await app.run(`document.querySelector('.comp:not([data-parked] *) .pkc.plc').click(); true`);
        await app.until(`!document.querySelector('.pkp.plp')`, 10_000);

        await openThread(app, discussion);
        await app.until(`!!document.querySelector('.comp:not([data-parked] *) .pkc-lock')`, 20_000);
        await openComposer(app);
        const fit = await app.run(`(() => { const c = document.querySelector('.comp:not([data-parked] *) .pkc-lock'), r = c.getBoundingClientRect(); return { inside: r.left >= 0 && r.right <= innerWidth, h: Math.round(r.height) }; })()`);
        assert.equal(fit.inside, true, `${tag}: the locked chip inside the screen`);
        if (v.finger) assert.ok(fit.h >= 40, `${tag}: the locked chip takes a finger: ${fit.h}`);
        await pause(300);
        await app.shot(join(SHOTS, `06-composer-locked-vm-rest-${tag}.png`));
        assert.deepEqual(await app.run(REST), { seen: true, cut: false, ...EVEN_VM(v) }, `${tag}: the Isolated VM's chip at rest`);
        await app.run(`document.querySelector('.comp:not([data-parked] *) .pkc-lock').click(); true`);
        await app.until(`!!document.querySelector('.pkp-lock .pklk')`, 10_000);
        await pause(300);
        clean(await app.run(CLEAN(`document.querySelector('.pkp-lock')`)), `${tag} locked`);
        await app.shot(join(SHOTS, `06-composer-locked-vm-${tag}.png`));
        await app.run(`document.querySelector('.comp:not([data-parked] *) .pkc-lock').click(); true`);
        await app.until(`!document.querySelector('.pkp-lock')`, 10_000);

        await app.run(`__pill.go({ project: ${J(item.project)}, screen: { kind: "outcome", id: ${J(item.outcome)}, item: ${J(item.id)} } })`);
        await app.until(`!!document.querySelector('.tk-target .exl-t')`, 25_000);
        await app.run(`document.querySelector('.tk-target').scrollIntoView({ block: 'center' }); true`);
        await pause(300);
        const badge = await app.run(`(() => { const b = document.querySelector('.tk-target'), r = b.getBoundingClientRect(); return { inside: r.left >= 0 && r.right <= innerWidth + 1, oneLineBadge: b.querySelector('.exl').getBoundingClientRect().height <= 24 }; })()`);
        assert.deepEqual(badge, { inside: true, oneLineBadge: true }, `${tag}: the badge`);
        clean(await app.run(CLEAN(TASK)), `${tag} task`);
        await app.shot(join(SHOTS, `07-task-target-${tag}.png`));
      }

    step("a Home thread in the Isolated VM, on a phone: its lock beside the model's chip, the one place the two share a row");
    assert.equal(cmd(app.hub, "reach.set", { target: { kind: "node_vm", node: studio.id }, reach: { projects: { kind: "all" }, threads: { kind: "all_outside" } } }).ok, true, "the VM reaches Home again");
    const intoVm = cmd(app.hub, "thread.set_target", { thread: homeThread.id, target: `vm:${studio.id}` });
    assert.equal(intoVm.ok, true, `the Home thread set to the VM: ${J(intoVm)}`);
    for (const { name: theme, mode } of MODES) {
      const v = VIEWS[2], tag = `${v.name}-${theme}`;
      await at(app, v, mode);
      await openThread(app, homeThread);
      await app.until(`!!document.querySelector('.comp:not([data-parked] *) .pkc-lock[data-locked=vm]') && !!document.querySelector('.comp:not([data-parked] *) .u-mp-chip')`, 20_000);
      await openComposer(app);
      await pause(300);
      await app.shot(join(SHOTS, `08-composer-locked-vm-beside-model-${tag}.png`));
      const { cut, ...rest } = await app.run(REST);
      assert.deepEqual(rest, { seen: true, ...EVEN_VM(v) }, `${tag}: the lock beside the model's chip`);
      // A long name may end in an ellipsis here, never past the chip's edge: the chip's own name and its sheet say it whole.
      const row = await app.run(`(() => {
        const c = document.querySelector('.comp:not([data-parked] *) .pkc-lock'), n = c.querySelector('.u-mp-place-n'), m = document.querySelector('.comp:not([data-parked] *) .u-mp-chip'), a = m.getBoundingClientRect(), b = c.getBoundingClientRect();
        return { apart: a.right <= b.left || b.right <= a.left, inside: Math.min(a.left, b.left) >= 0 && Math.max(a.right, b.right) <= innerWidth, ends: getComputedStyle(n).textOverflow, whole: c.getAttribute('aria-label').includes('Studio server · Isolated VM'), shown: n.clientWidth, name: n.scrollWidth, model: m.textContent.trim() };
      })()`);
      step(`${tag}: ${row.shown} of the name's ${row.name}px shown beside ${row.model}${cut ? ", cut short" : ""}`);
      assert.deepEqual([row.apart, row.inside, row.ends, row.whole], [true, true, "ellipsis", true], `${tag}: ${J(row)}`);
    }
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The page's workspace row naming `node` as the hub's own machine, as a hub in a container with its own node says it. */
const LOCAL_NODE = (node) => `(() => {
  const subs = new Set();
  const note = (sub, what) => { if (what?.row?.kind === 'workspace') subs.add(sub); };
  const Real = globalThis.Worker;
  globalThis.Worker = class extends Real {
    constructor(...a) {
      super(...a);
      this.addEventListener('message', (ev) => {
        const d = ev.data;
        if (d?.op !== 'values' || !Array.isArray(d.values)) return;
        for (const v of d.values) if (subs.has(v.sub) && v.value && typeof v.value === 'object' && !Array.isArray(v.value)) v.value.local_node = ${J(node)};
      });
    }
    postMessage(m, ...rest) {
      if (m?.op === 'sub') note(m.sub, m.what);
      if (m?.op === 'subs') for (const x of m.subs ?? []) note(x.sub, x.what);
      return super.postMessage(m, ...rest);
    }
  };
})()`;

test("a contact on the hub's own machine, named by its container: their conversation is locked as Pill hub, Where it runs says Pill hub, and so does a task to run there; three screens, ink and paper", { skip: !live && "CHROME is not set", timeout: 600_000 }, async (t) => {
  mkdirSync(SHOTS, { recursive: true });
  const RAW = "box-node-04518fd945048e5b";
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const studio = rows(app.hub, "node").find((n) => n.name === "Studio server");
    assert.ok(studio, "the demo's Studio server");
    // Noor's conversation: set to a place on that machine (`place:`), which its lock says by the machine it lives on.
    // The hub writes where a contact's runs on the row with their first message, a little after its first turn.
    const noor = rows(app.hub, "contact").find((c) => c.name === "Noor");
    const talk = () => rows(app.hub, "thread").find((t) => t.origin?.kind === "channel" && t.origin.contact === noor?.id);
    assert.ok(await settle(() => talk()?.node === studio.id && /^place:/.test(talk()?.runs_at ?? ""), 60_000), `Noor's conversation lives there, set to a place: ${J(talk())}`);
    assert.equal(cmd(app.hub, "node.rename", { node: studio.id, name: RAW }).ok, true);
    // The hub names a machine's place after the machine, and renames it with it: Noor is set to that place.
    const own = rows(app.hub, "place").find((p) => p.node === studio.id);
    assert.equal(own?.name, RAW, "the machine's place is named by its container too");
    const place = own.id;
    const moved = cmd(app.hub, "assistant.contact.update", { contact: noor.id, runs_at: `place:${place}` });
    assert.equal(moved.ok, true, `Noor is set to run there: ${J(moved)}`);
    // A task no thread has claimed, to run at that place, alone in an outcome of its own: its row says where.
    const project = rows(app.hub, "project")[0].id;
    assert.equal(cmd(app.hub, "outcome.create", { project, title: "Move the nightly backup" }).ok, true);
    const outcome = rows(app.hub, "outcome").find((o) => o.title === "Move the nightly backup");
    const filed = cmd(app.hub, "item.file", { project, outcome: outcome.id, title: "Copy the backups over", place, auto_dispatch: false });
    assert.equal(filed.ok, true, `the task is filed: ${J(filed)}`);
    const task = rows(app.hub, "item").find((i) => i.title === "Copy the backups over");
    assert.equal(task?.place, place, "to run at that place");
    const CHOICE = `document.getElementById(${J(`place-${noor.id}-sel`)})`;
    const openNoor = async () => {
      await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "approved", sel: ${J(noor.id)} } })`);
      await app.until(`!!${CHOICE} && !${CHOICE}.disabled`, 25_000);
    };
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: LOCAL_NODE(studio.id) });
    // A blank page first: the app's own address again would only change its hash, and load nothing anew.
    await app.send("Page.navigate", { url: "about:blank" });
    for (const v of VIEWS)
      for (const { name: theme, mode } of MODES) {
        const tag = `${v.name}-${theme}`;
        await at(app, v, mode);
        await openThread(app, talk());
        await app.until(`!!document.querySelector('.comp:not([data-parked] *) .pkc-lock[data-locked=contact]')`, 20_000);
        await openComposer(app);
        // At rest first: on a phone the open sheet covers the composer.
        await pause(300);
        await app.shot(join(SHOTS, `08-composer-locked-contact-rest-${tag}.png`));
        assert.deepEqual(await app.run(REST), { seen: true, cut: false, ...EVEN(v) }, `${tag}: the chip at rest`);
        await app.run(`document.querySelector('.comp:not([data-parked] *) .pkc-lock').click(); true`);
        await app.until(`!!document.querySelector('.pkp-lock .pklk')`, 10_000);
        await pause(300);
        await app.shot(join(SHOTS, `08-composer-locked-contact-${tag}.png`));
        const said = await app.run(`(() => { const c = document.querySelector('.comp:not([data-parked] *) .pkc-lock'), r = c.getBoundingClientRect(); return { chip: c.textContent.trim(), label: c.getAttribute('aria-label'), rows: [...document.querySelectorAll('.pkp-lock .pklk dd')].map((d) => d.textContent.trim()), inside: r.left >= 0 && r.right <= innerWidth }; })()`);
        assert.deepEqual(said, { chip: "Pill hub", label: "Where it runs: Pill hub, locked. Set by the contact", rows: ["Pill hub", "Set by the contact"], inside: true }, tag);
        clean(await app.run(CLEAN(`document.querySelector('.pkp-lock')`)), `${tag} locked`);

        // Their page's Where it runs: the place they are set to, and every choice on that machine, by the same name.
        await openNoor();
        await app.run(`${CHOICE}.scrollIntoView({ block: 'center' }); true`);
        await pause(300);
        await app.shot(join(SHOTS, `09-contact-where-it-runs-${tag}.png`));
        const where = await app.run(`(() => {
          const s = ${CHOICE}, r = s.getBoundingClientRect(), say = (v) => [...s.options].find((o) => o.value === v)?.textContent ?? null;
          return { set: s.value, says: s.selectedOptions[0]?.textContent ?? null, machine: say(${J(`node:${studio.id}`)}), vm: say(${J(`vm:${studio.id}`)}), raw: document.querySelector('.asx [data-sec=place]').textContent.includes(${J(RAW)}), seen: s.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && r.width > 0, inside: r.left >= 0 && r.right <= innerWidth };
        })()`);
        assert.deepEqual(where, { set: `place:${place}`, says: "Pill hub", machine: "Pill hub", vm: "Pill hub, Isolated VM", raw: false, seen: true, inside: true }, `${tag}: Where it runs`);
        clean(await app.run(CLEAN(`document.querySelector('.asx [data-sec=place]')`)), `${tag} Where it runs`);

        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "outcome", id: ${J(outcome.id)} } })`);
        // A task no one holds is under Queued, drawn folded: opened, as a person opens it.
        await app.until(`!!document.querySelector('#og-next-b')`, 25_000);
        await app.run(`(() => { const b = document.querySelector('#og-next-b'); if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true; })()`);
        const ROW = `document.querySelector('[data-item=${J(task.id)}] .exl')`;
        await app.until(`!!${ROW}`, 25_000);
        const row = await app.run(`(() => { const e = ${ROW}; return { word: e.querySelector('.exl-t').textContent, tip: e.title, label: e.getAttribute('aria-label') }; })()`);
        assert.deepEqual(row, { word: "Local", tip: "Local (Pill hub)", label: "Local (Pill hub)" }, `${tag}: the task's row`);
      }

    // Set to the machine itself, and to its Isolated VM, as picked in that select: the closed select says each.
    await at(app, VIEWS[0], "ink");
    for (const [target, says] of [[`node:${studio.id}`, "Pill hub"], [`vm:${studio.id}`, "Pill hub, Isolated VM"]]) {
      await openNoor();
      await app.run(`(() => { const s = ${CHOICE}; s.value = ${J(target)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      assert.ok(await settle(() => rows(app.hub, "contact").find((c) => c.id === noor.id)?.access?.runs_at === target), `${target}: ${J(rows(app.hub, "contact").find((c) => c.id === noor.id)?.access)}`);
      await app.until(`${CHOICE}?.value === ${J(target)} && ${CHOICE}.selectedOptions[0].textContent === ${J(says)}`, 15_000);
    }
  } finally {
    await app.close();
  }
});

/**
 * The composer's choice row, as drawn: the locked place's name and how much of it is short of whole (what it needs, laid
 * out free of the row, less what it has: to a fraction of a pixel, as the ellipsis is), and the same of the model's name
 * beside it, or what stands for it. Null while no lock is there.
 */
const LOCK_ROW = `(() => {
  const c = document.querySelector('.comp:not([data-parked] *) .pkc-lock');
  if (!c) return null;
  const n = c.querySelector('.u-mp-place-n'), vm = c.querySelector(':scope > .u-mp-place-v'), lk = c.querySelector(':scope > .u-ic'), row = c.parentElement, m = row.querySelector(':scope > .u-mp-chip'), mn = m?.querySelector('.u-mp-chip-n');
  const on = (e) => !!e?.getClientRects().length, w = (e) => e.getBoundingClientRect().width;
  // Measured in the chip itself, never in the row, whose children are watched.
  const short = (e) => {
    const k = e.cloneNode(true);
    k.style.cssText = 'position:absolute;visibility:hidden;width:max-content;max-width:none;overflow:visible';
    e.parentElement.append(k);
    const need = w(k);
    k.remove();
    return Math.max(0, Math.round((need - w(e)) * 100) / 100);
  };
  const drawn = [...c.children].filter(on);
  const r = c.getBoundingClientRect(), end = row.getBoundingClientRect().right;
  return {
    shown: on(c), kind: c.dataset.locked, said: on(n) ? n.textContent : '', badge: on(vm) ? vm.textContent.trim() : null, lock: on(lk), nameW: on(n) ? w(n) : 0, cut: on(n) ? short(n) : 0,
    start: drawn.length ? Math.round(drawn[0].getBoundingClientRect().left - r.left) : 0, end: drawn.length ? Math.round(r.right - drawn.at(-1).getBoundingClientRect().right) : 0,
    model: !on(m) ? null : !on(mn) ? 'mark' : parseFloat(getComputedStyle(mn).fontSize) ? mn.textContent : mn.dataset.short, modelW: on(mn) ? w(mn) : 0, modelCut: on(mn) && parseFloat(getComputedStyle(mn).fontSize) ? short(mn) : 0,
    unpicked: mn?.dataset.short !== undefined,
    extras: on(m) ? [...m.querySelectorAll('.u-mp-chip-e, .u-mp-chip-s > span')].filter(on).map((e) => e.textContent) : [],
    pill: on(row.querySelector('.vcd-pill')), past: Math.max(...[...row.children].filter(on).map((e) => e.getBoundingClientRect().right)) - end,
    label: c.getAttribute('aria-label'), title: c.getAttribute('title'), phone: !!document.querySelector('.app.phn'),
  };
})()`;
/**
 * A new thread's row, its place an Isolated VM and not locked yet: how far it is stepped in, the machine's name and how
 * much of it is short of whole, the badge, each chip's arrow, the server's mark a plain machine has, and the model's name.
 * Null while no such chip is there.
 */
const NEW_ROW = `(() => {
  const c = document.querySelector('.comp:not([data-parked] *) .pkc.plc:not(.pkc-lock)');
  if (!c) return null;
  const n = c.querySelector('.u-mp-place-n'), vm = c.querySelector(':scope > .u-mp-place-v'), row = c.parentElement, m = row.querySelector(':scope > .u-mp-chip'), mn = m?.querySelector('.u-mp-chip-n');
  const on = (e) => !!e?.getClientRects().length, box = (e) => e.getBoundingClientRect();
  const short = (e) => { const r = document.createRange(); r.selectNodeContents(e); return Math.max(0, Math.round((box(r).width - box(e).width) * 100) / 100); };
  const r = box(c), b = on(vm) ? box(vm) : null;
  return {
    fit: row.dataset.pkFit, mark: row.dataset.pkMark !== undefined, said: on(n) ? n.textContent : '', cut: on(n) ? short(n) : 0, badge: b ? vm.textContent.trim() : null, clipped: b ? vm.scrollWidth > vm.clientWidth || b.left < r.left || b.right > r.right : null,
    arrow: on(c.querySelector(':scope > .u-ic:last-child')), server: on(c.querySelector(':scope > .u-mp-place-i')), width: Math.round(r.width), off: b ? Math.round(Math.abs(b.left - r.left - (r.right - b.right))) : null,
    model: on(mn) ? mn.textContent : 'mark', modelW: on(mn) ? box(mn).width : 0, modelCut: on(mn) ? short(mn) : 0, modelArrow: on(m?.querySelector(':scope > .u-ic:last-child')),
    past: Math.max(...[...row.children].filter(on).map((e) => box(e).right)) - box(row).right, label: c.getAttribute('aria-label'),
  };
})()`;
/** What holds of it at any width, `finger`: a touch screen or a phone, whose pill is wider. */
function steps(m, name, finger, what) {
  const said = `${what}: ${J(m)}`;
  assert.ok(m, said);
  assert.deepEqual([m.badge, m.clipped, m.server], ["VM", false, false], `the badge is always there, and whole, in the place of the server's mark: ${said}`);
  assert.equal(m.label, `Where it runs: ${name}, Isolated VM`, `read whole: ${said}`);
  assert.ok(m.past <= 1, `nothing past the row's end: ${said}`);
  // 0: all of it. 1: both arrows go, before a letter of the name. 2: the name goes whole, for the badge alone in its pill.
  if (m.fit === "0" || m.fit === "1") assert.deepEqual([m.said, m.cut <= 1, m.arrow, m.modelArrow], [name, true, m.fit === "0", m.fit === "0"], `step ${m.fit}: ${said}`);
  else assert.deepEqual([m.said, m.arrow, m.modelArrow, m.width, m.off <= 1], ["", false, false, finger ? 44 : 40, true], `step ${m.fit}: ${said}`);
  // 3: only then the model's name, and never to a stub.
  assert.ok(m.modelCut <= 1 || (m.fit === "3" && m.modelW >= 63), `the model's name goes last, and is never a stub: ${said}`);
}
/**
 * From now on, while `window.__unnamed`, the page is told a machine's row with no name, as if it had not come yet: the hub's
 * own words for a target it is asked for say the machine first. `NAMED` ends that, and the row comes.
 */
const UNNAMED = (id) => `(() => {
  const p = __pill.the(), take = p.take.bind(p), of = (w) => !!w && w.key.endsWith(${J(`:node:${id}`)});
  window.__unnamed = true;
  p.take = (v) => take(window.__unnamed && v.value && of(p.bySub.get(v.sub)) ? { ...v, value: { ...v.value, name: '' } } : v);
  window.__again = () => { let told = 0; for (const w of [...p.watched.values()]) if (of(w) && w.has) { window.__row_of ??= w.value; p.take({ sub: w.sub, value: { ...window.__row_of }, pending: w.pending }); told++; } return told; };
  return window.__again();
})()`;
const NAMED = `((window.__unnamed = false), window.__again())`;
/** The composer's words, as typed. */
const TYPE = (text) => `(() => { const e = document.querySelector('.cmp:not([data-parked] *) #msg'); e.focus(); e.value = ${J(text)}; e.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;
/**
 * From now on the page is told the thread waits in the queue, whatever the hub says of its state: with a turn of it open
 * in the transcript, a turn its node runs ahead of the queue (`thread/ranAhead.ts`). The turn itself is a real one.
 */
const AHEAD = (id) => `(() => {
  const p = __pill.the(), take = p.take.bind(p), of = (w) => !!w && w.key.endsWith(${J(`:thread:${id}`)});
  p.take = (v) => take(v.value && of(p.bySub.get(v.sub)) ? { ...v, value: { ...v.value, state: 'queued' } } : v);
  for (const w of [...p.watched.values()]) if (of(w) && w.has) p.take({ sub: w.sub, value: w.value, pending: w.pending, ...(w.cut ? { cut: true } : {}) });
  return true;
})()`;
/** The things that hold at any width: `whole` is the place's full name, `why` why it stays. */
function holds(m, { whole, why }, what) {
  const said = `${what}: ${J(m)}`;
  assert.ok(m?.shown, said);
  assert.equal(m.badge, "VM", `the badge is always there, and whole: ${said}`);
  assert.ok(m.said === whole.replace(" · Isolated VM", "") || (m.said === "" && !m.lock), `the machine's name, or the badge alone: ${said}`);
  assert.ok(!m.cut || (!m.lock && m.nameW >= 40), `the lock goes before the name is cut, and the name is never a stub: ${said}`);
  assert.ok(!m.modelCut || (!m.unpicked && m.modelW >= 64), `the model's name is never a stub, and the words for none picked never cut: ${said}`);
  assert.ok(m.past <= 0.5, `nothing past the row's end: ${said}`);
  assert.deepEqual({ start: m.start, end: m.end }, !m.said ? { start: 7, end: 7 } : m.lock ? EVEN_VM({ name: m.phone ? "phone" : "" }) : m.phone ? { start: 12, end: 9 } : { start: 10, end: 7 }, `padded evenly: ${said}`);
  assert.equal(m.label, `Where it runs: ${whole}, locked. ${why}`, `read whole: ${said}`);
  assert.equal(m.title, m.phone ? null : whole, `its tooltip says the badge in full, never on a phone: ${said}`);
}

test("a locked place in a tight row keeps its VM badge: the model beside it steps in, then its lock, and its machine's name last; from 360 to 1440, ink and paper", { skip: !live && "CHROME is not set", timeout: 1_200_000 }, async (t) => {
  // With the redesigned composer, as on Redpill: its @ button takes a finger's width of a tablet's row.
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "composer_ux_v2" });
  let app, router = null;
  try {
    app = await openAppWithRoom({ width: 1440, height: 900, hover: true, signal: t.signal });
  } finally {
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  }
  try {
    const NAME = "Studio server", LONG = "Priya's MacBook Pro 16-inch", VM_WHY = "Stays in its Isolated VM", BY_CONTACT = "Set by the contact";
    const sized = (width) => ({ name: width <= 600 ? "phone" : "", width, height: width <= 600 ? 844 : width < 1440 ? 1194 : 900, finger: width < 1440 });
    const WIDTHS = [360, 375, 390, 393, 412, 415, 430, 744, 834, 1440].map(sized);
    const wide = (w) => WIDTHS.find((v) => v.width === w);
    const studio = rows(app.hub, "node").find((n) => n.name === NAME);
    assert.ok(studio, "the demo's Studio server");
    assert.ok(await settle(() => rows(app.hub, "node").find((n) => n.id === studio.id)?.microvm?.available === true, 30_000), "Studio server can run a VM");
    const VM = `vm:${studio.id}`, ON = `node:${studio.id}`;
    const made = (args) => {
      const a = cmd(app.hub, "thread.create", { harness: "claude-code", ...args });
      assert.equal(a.ok, true, J(a));
      return rows(app.hub, "thread").find((x) => x.title === args.title);
    };
    const to = (thread, target) => {
      const a = cmd(app.hub, "thread.set_target", { thread: thread.id, target });
      assert.equal(a.ok, true, J(a));
    };
    const project = rows(app.hub, "project")[0].id;
    const inProject = made({ title: "Locked in a project", project });
    // The demo's own: made while the provider Codex runs on was on, which the seed's end switches off.
    const atHome = rows(app.hub, "thread").find((x) => x.title === "Weekend plans");
    assert.equal(atHome?.model, "GPT-6 Sol", J(atHome));
    to(inProject, VM);
    to(atHome, VM);
    const noor = rows(app.hub, "contact").find((c) => c.name === "Noor");
    const talk = () => rows(app.hub, "thread").find((x) => x.origin?.kind === "channel" && x.origin.contact === noor?.id);
    assert.ok(await settle(() => !!talk()?.runs_at, 60_000), `Noor's conversation: ${J(talk())}`);
    const set = cmd(app.hub, "assistant.contact.update", { contact: noor.id, runs_at: VM });
    assert.equal(set.ok, true, `Noor set to the VM: ${J(set)}`);
    assert.ok(await settle(() => talk()?.runs_at === VM), `and their conversation with them: ${J(talk())}`);

    /** At a width, the composer open and its chips at rest: the row, once it reads the same twice. */
    const look = async (v, read = LOCK_ROW) => {
      if (v) await at(app, v, null);
      await openComposer(app);
      let last = null;
      for (let i = 0; i < 20; i++) {
        await pause(120);
        const m = await app.run(read);
        if (m && J(m) === J(last)) return m;
        last = m;
      }
      return last;
    };
    /** Every width between two, its row read by `read` and held to `check`: every fault said, not the first alone. */
    const sweep = async (what, from, until, read, check) => {
      const faults = [];
      for (let width = from; width <= until; width++) {
        const { height } = sized(width);
        await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= 600 });
        // Fitted in the frame it is laid out in: read two frames after the page has the width.
        await app.until(`innerWidth === ${width}`, 5_000);
        await app.run(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
        const m = await app.run(read);
        try {
          check(m, width);
        } catch (e) {
          faults.push(e.message);
        }
      }
      assert.equal(faults.length, 0, `${what}, ${from} to ${until}: ${faults.length} widths: ${faults.slice(0, 6).join("\n")}`);
    };
    const locked = (label) => app.until(`(document.querySelector('.comp:not([data-parked] *) .pkc-lock')?.getAttribute('aria-label') ?? '').includes(${J(`${label}, locked`)})`, 20_000);
    const of = (name, why = VM_WHY) => ({ whole: `${name} · Isolated VM`, why });

    for (const name of [NAME, LONG]) {
      if (name !== NAME) assert.equal(cmd(app.hub, "node.rename", { node: studio.id, name }).ok, true);
      for (const { name: theme, mode } of MODES) {
        await at(app, WIDTHS[0], mode);
        for (const [what, thread, why] of [["project", inProject, VM_WHY], ["home", atHome, VM_WHY], ["contact", talk(), BY_CONTACT]]) {
          step(`${name}, ${theme}, ${what}`);
          await openThread(app, thread);
          await locked(`${name} · Isolated VM`);
          const got = {};
          for (const v of WIDTHS) {
            const m = (got[v.width] = await look(v));
            if (v.width === 834) assert.ok(await app.run(`!!document.querySelector('.comp:not([data-parked] *) .comp-at')?.getClientRects().length`), "the @ button stands in a tablet's row");
            holds(m, of(name, why), `${name} ${theme} ${what} ${v.width}`);
          }
          assert.deepEqual([got[1440].lock, got[1440].cut, got[1440].modelCut], [true, 0, 0], `${theme} ${what}: whole on a desktop: ${J(got[1440])}`);
          if (name !== NAME) continue;
          // What the owner is shown: the short name is whole on every one of these, the badge with it.
          if (what === "project") assert.deepEqual(WIDTHS.map((v) => [got[v.width].lock, got[v.width].cut]), WIDTHS.map(() => [true, 0]), `${theme}: ${J(got)}`);
          else assert.deepEqual([375, 390, 393, 412, 415, 430, 744, 834].map((w) => got[w].cut), Array(8).fill(0), `${theme} ${what}: ${J(got)}`);
          // The lock steps aside for the model's name, and is back once the model is down to its mark.
          if (what === "home") assert.deepEqual([got[390].model, got[390].lock, got[834].model, got[834].modelCut], ["mark", true, "GPT-6 Sol", 0], `${theme}: ${J(got)}`);
          if (what === "contact") assert.deepEqual([390, 393, 412, 744, 834].map((w) => got[w].model), ["Model", "Model", "Model", "Choose a model", "Choose a model"], `${theme}: ${J(got)}`);
        }
      }
    }
    assert.equal(cmd(app.hub, "node.rename", { node: studio.id, name: NAME }).ok, true);

    step("at every width a phone and a tablet have: no name cut by a pixel, or by less than one");
    for (const [what, thread, why, ranges] of [["project", inProject, VM_WHY, [[320, 480], [601, 900]]], ["home", atHome, VM_WHY, [[320, 480], [601, 900]]], ["contact", talk(), BY_CONTACT, [[320, 480], [601, 900]]]])
      for (const [from, until] of ranges) {
        await at(app, sized(from), null);
        await openThread(app, thread);
        await locked(`${NAME} · Isolated VM`);
        await look();
        await sweep(what, from, until, LOCK_ROW, (m, width) => holds(m, of(NAME, why), `${what} ${width}`));
      }

    step("a new thread set to start in an Isolated VM, not locked yet: both arrows go, then the machine's name for the badge alone, and the model's name last");
    {
      const was = rows(app.hub, "workspace")[0].default_target ?? null;
      const starts = (target) => {
        const a = cmd(app.hub, "workspace.set_target", { target });
        assert.equal(a.ok, true, J(a));
      };
      starts(VM);
      const open = async () => {
        await app.run(`__pill.go({ project: null, screen: { kind: "new" } })`);
        await app.until(`!!document.querySelector('.comp:not([data-parked] *) .pkc.plc:not(.pkc-lock) > .u-mp-place-v') && !!document.querySelector('.comp:not([data-parked] *) .u-mp-chip')`, 20_000);
      };
      for (const { name: theme, mode } of MODES) {
        await at(app, wide(1440), mode);
        await open();
        const got = {};
        for (const v of WIDTHS) steps((got[v.width] = await look(v, NEW_ROW)), NAME, v.finger, `new thread ${theme} ${v.width}`);
        assert.deepEqual([390, 834, 1440].map((w) => [got[w].said, got[w].modelCut <= 1]), [["", true], [NAME, true], [NAME, true]], `${theme}: ${J(got)}`);
        assert.equal(got[1440].fit, "0", `${theme}: with room for it, all of it: ${J(got[1440])}`);
      }
      const seen = new Set();
      for (const [from, until] of [[320, 480], [601, 900]]) {
        await at(app, sized(from), null);
        await open();
        await look(null, NEW_ROW);
        await sweep("new thread", from, until, NEW_ROW, (m, width) => (seen.add(m?.fit), steps(m, NAME, true, `new thread ${width}`)));
      }
      assert.ok(["1", "2"].every((n) => seen.has(n)), `each step is come to: ${[...seen]}`);

      step("its machine's row in after the hub's own words for the place: said by its badge from then on, and its chips fitted for that");
      const LATE = [700, 744, 768, 810, 834, 900].map(sized), whole = {}, before = {};
      for (const v of LATE) whole[v.width] = await look(v, NEW_ROW);
      for (const v of LATE) {
        await at(app, v, null);
        assert.ok((await app.run(UNNAMED(studio.id))) > 0, "the machine's row is watched");
        await app.until(`!document.querySelector('.comp:not([data-parked] *) .pkc.plc > .u-mp-place-v')`, 5_000);
        before[v.width] = await look(null, NEW_ROW);
        await app.run(NAMED);
        await app.until(`!!document.querySelector('.comp:not([data-parked] *) .pkc.plc > .u-mp-place-v')`, 5_000);
        assert.deepEqual(await look(null, NEW_ROW), whole[v.width], `${v.width}: as if its row had been there: before it, ${J(before[v.width])}`);
      }
      assert.ok(LATE.some((v) => before[v.width].fit !== whole[v.width].fit), `control: the longer words are fitted otherwise at one of these: ${J([before, whole])}`);
      starts(was);
    }

    step("a spoken draft's pill comes and goes: the chips step in for it, and are as they were once it is gone");
    for (const [what, thread] of [["project", inProject], ["home", atHome]])
      for (const v of [wide(390), wide(430), wide(834)]) {
        await at(app, v, null);
        await openThread(app, thread);
        await locked(`${NAME} · Isolated VM`);
        const was = await look();
        await app.run(`__pill.dictation.stage('recording', { levels: 'demo' }).then(() => true)`);
        await app.until(`!!document.querySelector('form.comp.comp-rec')`, 5_000);
        await app.run(`__pill.dictation.stage(null, { text: 'and then post the summary' }).then(() => true)`);
        await app.until(`!!document.querySelector('.comp:not([data-parked] *) .vcd-pill')`, 5_000);
        const spoken = await look();
        assert.equal(spoken.pill, true);
        assert.equal(await app.run(`!!document.querySelector('.comp-run:not([data-parked] *)')`), false, "no turn runs: with one, a phone puts where it runs away for Steer");
        holds(spoken, of(NAME), `${what} ${v.width} with a spoken draft`);
        await app.run(`(document.querySelector('.comp:not([data-parked] *) .vcd-x').click(), true)`);
        await app.until(`!document.querySelector('.comp:not([data-parked] *) .vcd-pill')`, 5_000);
        await app.run(TYPE(""));
        assert.deepEqual(await look(), was, `${what} ${v.width}: as it was`);
      }

    step("left and come back to: the kept pane's chips stand as they were; what changed meanwhile is fitted on the way back");
    await at(app, wide(390), null);
    const other = made({ title: "Gone to meanwhile", project });
    for (const thread of [inProject, atHome]) {
      await openThread(app, thread);
      await locked(`${NAME} · Isolated VM`);
      const was = await look();
      await app.run(`(window.__lock = document.querySelector('.comp:not([data-parked] *) .pkc-lock'), true)`);
      await openThread(app, other);
      await app.until(`!!window.__lock.closest('[data-parked]')`, 10_000);
      await openThread(app, thread);
      await app.until(`!window.__lock.closest('[data-parked]')`, 10_000);
      assert.equal(await app.run(`window.__lock === document.querySelector('.comp:not([data-parked] *) .pkc-lock')`), true, "the very chip that was left");
      assert.deepEqual(await look(), was, "as it was");
      await openThread(app, other);
      await app.until(`!!window.__lock.closest('[data-parked]')`, 10_000);
      assert.equal(cmd(app.hub, "node.rename", { node: studio.id, name: LONG }).ok, true);
      await app.until(`window.__lock.getAttribute('aria-label').includes(${J(LONG)})`, 15_000);
      await openThread(app, thread);
      holds(await look(), of(LONG), "renamed while it was out of sight");
      assert.equal(cmd(app.hub, "node.rename", { node: studio.id, name: NAME }).ok, true);
      await locked(`${NAME} · Isolated VM`);
      assert.deepEqual(await look(), was, "and as it was again");
    }

    step("gone back to at the same size, a locked row is not fitted again: its lock comes back with its pane, and that is no change");
    for (const v of [wide(1440), wide(390)]) {
      await at(app, v, null);
      await openThread(app, atHome);
      await locked(`${NAME} · Isolated VM`);
      const was = await look();
      await app.run(`(() => { const row = document.querySelector('.comp:not([data-parked] *) .pkc-lock').parentElement; window.__row = row; window.__tried = 0; window.__fits = new MutationObserver((l) => (window.__tried += l.length)); window.__fits.observe(row, { attributes: true, attributeFilter: ['data-pk-fit'] }); return true; })()`);
      await openThread(app, other);
      await app.until(`!!window.__row.closest('[data-parked]')`, 10_000);
      await pause(300);
      await openThread(app, atHome);
      await app.until(`!window.__row.closest('[data-parked]')`, 10_000);
      await pause(300);
      assert.equal(await app.run(`(window.__fits.disconnect(), window.__tried)`), 0, `${v.width}: nothing tried`);
      assert.deepEqual(await look(), was, `${v.width}: as it was`);
    }

    // Only now: it lets the message the Home thread above has waiting go, and its turn runs from here on.
    assert.equal(cmd(app.hub, "account.turn_on", { account: "OpenRouter" }).ok, true, "Codex has its provider again, for the threads made below");

    step("moved into an Isolated VM while it is open: the place chip gives way to the lock, fitted at once");
    const moving = made({ title: "Moved while open", harness: "codex", model: "GPT-6 Sol" });
    to(moving, ON);
    for (const v of [wide(390), wide(834)]) {
      await at(app, v, null);
      await openThread(app, moving);
      await app.until(`!!document.querySelector('.comp:not([data-parked] *) .pkc.plc:not(.pkc-lock)')`, 20_000);
      await openComposer(app);
      to(moving, VM);
      await locked(`${NAME} · Isolated VM`);
      const m = await look();
      holds(m, of(NAME), `moved at ${v.width}`);
      assert.equal(m.cut, 0, `${v.width}: ${J(m)}`);
      to(moving, ON);
      await app.until(`!!document.querySelector('.comp:not([data-parked] *) .pkc.plc:not(.pkc-lock)')`, 20_000);
      assert.equal(await app.run(`document.querySelectorAll('.comp:not([data-parked] *) [data-pk-lock]').length`), 0, "nothing of the lock's fitting is left on the row");
    }

    step("a phone while a turn runs: words to steer take the lock's room, and once they are cleared it is as it was");
    await at(app, wide(390), null);
    for (const [what, args] of [["project", { project }], ["home", { harness: "codex", model: "GPT-6 Sol" }]]) {
      const running = made({ title: `Steered, ${what}`, ...args });
      await openThread(app, running);
      assert.equal(cmd(app.hub, "thread.send", { thread: running.id, text: "show me live work" }).ok, true);
      await app.until(`!!document.querySelector('.comp-run:not([data-parked] *) .stp')`, 40_000);
      to(running, VM);
      await locked(`${NAME} · Isolated VM`);
      const was = await look();
      holds(was, of(NAME), `${what}, running`);
      await app.run(TYPE("Leave out the excess"));
      await app.until(`!!document.querySelector('.comp:not([data-parked] *) .snd-st')?.getClientRects().length`, 5_000);
      const steering = await look();
      assert.equal(steering.shown, false, `${what}: where it runs waits: ${J(steering)}`);
      assert.ok(steering.model === null || steering.model === "mark" || !steering.modelCut || steering.modelW >= 64, `${what}: the model beside Steer is no stub: ${J(steering)}`);
      await app.run(TYPE(""));
      await app.until(`!!document.querySelector('.comp:not([data-parked] *) .pkc-lock')?.getClientRects().length`, 5_000);
      assert.equal(await app.run(`!!document.querySelector('.comp-run:not([data-parked] *)')`), true, "the turn runs still");
      assert.deepEqual(await look(), was, `${what}: as it was`);
    }

    step("a phone while a turn runs ahead of the queue: the lock goes for words and comes back with the row's width the same, and its chips are fitted both times");
    {
      const ahead = made({ title: "Run ahead", harness: "codex", model: "GPT-6 Sol" });
      await at(app, wide(390), null);
      await openThread(app, ahead);
      // The stand-in's turn held open longest (demo/seed.mjs `INTEGRATION_ICONS_LIVE_ASK`).
      assert.equal(cmd(app.hub, "thread.send", { thread: ahead.id, text: "show me an integration at work" }).ok, true);
      await app.until(`!!document.querySelector('.comp-run:not([data-parked] *) .stp')`, 40_000);
      to(ahead, VM);
      await locked(`${NAME} · Isolated VM`);
      await app.run(AHEAD(ahead.id));
      await app.until(`!!document.querySelector('.comp-run:not([data-parked] *) .stp')`, 40_000);
      const lockThere = `!!document.querySelector('.comp:not([data-parked] *) .pkc-lock')?.getClientRects().length`;
      for (const width of [390, 430]) {
        await at(app, wide(width), null);
        const was = await look();
        holds(was, of(NAME), `run ahead, ${width}`);
        const rowW = `document.querySelector('.comp:not([data-parked] *) .pkc-lock').parentElement.getBoundingClientRect().width`;
        const whole = async (what) => {
          const m = await look();
          assert.equal(await app.run(`!!document.querySelector('.comp-run:not([data-parked] *) .stp') && !document.querySelector('.comp:not([data-parked] *) :is(.snd-w, .snd-st)')`), true, "Stop, and no Queue or Steer: the turn runs ahead of the queue");
          assert.deepEqual([m.shown, m.model, m.modelCut], [false, "GPT-6 Sol", 0], `${width}, ${what}: the lock away, the model says its whole name: ${J(m)}`);
        };
        const before = await app.run(rowW);
        await app.run(TYPE("Leave out the excess"));
        await app.until(`!(${lockThere})`, 5_000);
        await whole("typed");
        assert.equal(await app.run(rowW), before, `${width}: the row's width is as it was, so only the lock's going says to fit`);
        await app.run(TYPE(""));
        await app.until(lockThere, 5_000);
        assert.deepEqual(await look(), was, `${width}, typed and cleared: as it was`);

        await app.run(`__pill.dictation.stage('recording', { levels: 'demo' }).then(() => true)`);
        await app.until(`!!document.querySelector('form.comp.comp-rec')`, 5_000);
        await app.run(`__pill.dictation.stage(null, { text: 'and then post the summary' }).then(() => true)`);
        await app.until(`!!document.querySelector('.comp:not([data-parked] *) .vcd-pill') && !(${lockThere})`, 5_000);
        await look();
        await app.run(`(document.querySelector('.comp:not([data-parked] *) .vcd-x').click(), true)`);
        await app.until(`!document.querySelector('.comp:not([data-parked] *) .vcd-pill')`, 5_000);
        await whole("spoken, its mark taken off");
        await app.run(TYPE(""));
        await app.until(lockThere, 5_000);
        assert.deepEqual(await look(), was, `${width}, spoken and cleared: as it was`);

        await app.run(TYPE("Leave out the excess"));
        await app.until(`!(${lockThere})`, 5_000);
        await at(app, wide(width === 390 ? 430 : 390), null);
        await look();
        await at(app, wide(width), null);
        await whole("turned and turned back");
        await app.run(TYPE(""));
        await app.until(lockThere, 5_000);
        assert.deepEqual(await look(), was, `${width}, turned and cleared: as it was`);
      }
    }

    step("a model with an effort and a speed: their words go before its name does");
    // Last: it puts Codex on pill-router, which does not serve the model above.
    ({ router } = await stageModels(app.hub));
    const quick = made({ title: "Quick and thorough", harness: "codex", model: MODEL.three, effort: "high", speed: "fast" });
    to(quick, VM);
    for (const { mode } of MODES) {
      await at(app, wide(1440), mode);
      await openThread(app, quick);
      await locked(`${NAME} · Isolated VM`);
      await app.until(`!!document.querySelector('.comp:not([data-parked] *) .u-mp-chip-e') && !!document.querySelector('.comp:not([data-parked] *) .u-mp-chip-s')`, 15_000);
      const got = {};
      for (const v of WIDTHS) holds((got[v.width] = await look(v)), of(NAME), `effort and speed, ${v.width}`);
      assert.equal(got[1440].extras.length, 2, `both said where there is room: ${J(got[1440])}`);
      for (const m of Object.values(got)) if (m.modelCut) assert.deepEqual(m.extras, [], `never beside a cut name: ${J(m)}`);
    }
  } finally {
    router?.close();
    await app.close();
  }
});
