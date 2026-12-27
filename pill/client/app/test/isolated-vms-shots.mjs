// Pictures of Settings, Isolated VMs in every state it has (wiki design/isolated-vms-settings/screens, section 11,
// and 21 to 24 from polish-round-1), from the real app on the demo's own hub at production density (`--realistic`):
// desktop, tablet and phone, Dark and Light.
//
//   CHROME=… node test/isolated-vms-shots.mjs [folder]    (PILL_IVM_ONLY=5,13 takes those states alone)
//
// A page longer than the screen is taken again at its end (`…-end.png`). Exits 1 when a state could not be drawn.

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";
import { machine, nodeOf, only, open, settle, show, vm } from "./isolated-vms-world.mjs";

const OUT = resolve(process.argv[2] || "/tmp/ivm-shots");
mkdirSync(OUT, { recursive: true });
const ONLY = (process.env.PILL_IVM_ONLY || "").split(",").map(Number).filter(Boolean);
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SIZES = { D: { name: "desktop", width: 1440, height: 900 }, T: { name: "tablet", width: 834, height: 1194, finger: true }, P: { name: "phone", width: 390, height: 844, finger: true } };
const MODES = { dark: "ink", light: "paper" };
const PAGE = `document.querySelector('.us-page:not(.us-root)')`;
const ROW = (name) => `[...(${PAGE}?.querySelectorAll('.us-row') ?? [])].find((r) => r.querySelector('.us-row-n')?.textContent.trim() === ${J(name)})`;
const SCROLLER = `(() => { let e = document.querySelector('.us-page .us-col'); while (e && !(e.scrollHeight > e.clientHeight + 8 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement; return e; })()`;
const failed = [];
let taken = 0;

process.env.PILL_HUB_TAILSCALE_URL = "https://test.tailnet.ts.net";
const app = await openApp({ realistic: true, hover: true });
const hub = app.hub;
const click = (sel) => app.run(`(${sel}.click(), true)`);
const button = (words, root = PAGE) => click(`[...${root}.querySelectorAll('button, [role=radio]')].find((b) => b.textContent.trim() === ${J(words)} && b.getClientRects().length)`);
const configure = async (id, args) => {
  cmd(hub, "node.vm_configure", { node: id, ...args });
  await wait(400);
};
const START = { max_vms: 2, memory_mb: 2048, cpus: 2, idle_sleep_ms: 300_000, network: { on: true, lan: true, tailnet: false } };

/** One state, at each of `sizes` in Dark and Light: `at` its page, `act` what is done on it, `reset` undone after each. */
async function state(n, name, sizes, at, { act = null, reset = null, rtl = false, end = true } = {}) {
  if (ONLY.length && !ONLY.includes(n)) return;
  for (const s of sizes)
    for (const [mode, ink] of Object.entries(MODES)) {
      const file = `${String(n).padStart(2, "0")}-${name}-${SIZES[s].name}-${mode}`;
      try {
        await show(app, { ...SIZES[s], mode: ink, rtl });
        await open(app, ...at);
        if (act) await act(s);
        await wait(450);
        await app.shot(join(OUT, `${file}.png`));
        taken++;
        if (end && (await app.run(`!document.querySelector('.pcf, .u-menu-sheet') && !!${SCROLLER}`))) {
          await app.run(`(() => { const e = ${SCROLLER}; e.scrollTop = e.scrollHeight; return true; })()`);
          await wait(250);
          await app.shot(join(OUT, `${file}-end.png`));
          taken++;
        }
      } catch (e) {
        failed.push(`${file}: ${e.message.slice(0, 300)}`);
      }
      if (reset) await reset(s).catch((e) => failed.push(`${file}, put back: ${e.message.slice(0, 200)}`));
    }
  console.log(`state ${n}: ${name}`);
}
const search = async (s) => {
  if (s === "P") await open(app, "");
  await app.run(`(() => { const i = [...document.querySelectorAll('.us-side input, .us-root input')].find((x) => x.getClientRects().length); i.focus(); i.value = 'memory'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await wait(300);
};
const dialog = (words) => app.until(`document.querySelector('.pcf h2')?.textContent.startsWith(${J(words)})`);
const stop = async (s, label) => {
  await app.run(`(${PAGE}.querySelector('[aria-label=${J(`${s === "P" ? "More for" : "Stop"} ${label}`)}]').click(), true)`);
  if (s === "P") {
    await app.until(`!!document.querySelector('.u-menu-sheet [role=menuitem]')`);
    await click(`document.querySelector('.u-menu-sheet [role=menuitem]')`);
  }
  await dialog("Stop the VM");
};

try {
  const studio = rows(hub, "node").find((n) => n.name === "Studio server").id;
  if (!(await settle(() => !!nodeOf(hub, studio).capacity && nodeOf(hub, studio).microvm?.available === true, 30_000))) throw new Error("the Studio server never said what it has");

  // Three machines and more: on, over its limit, offline.
  const over = await machine(hub, "Old laptop", { gb: 16, cpus: 8, caps: { max_vms: 5, memory_mb: 4096, cpus: 4 }, vms: [vm("Release notes for the spring launch"), vm("Nightly index", "sleeping")] });
  await state(13, "overview", "DTP", ["isolated-vms"]);
  await state(14, "machine-from-overview", "DTP", ["isolated-vms", studio]);
  await state(17, "places-row-over", "DTP", ["places", over.id], { end: false });
  await state(18, "settings-list-fault", "DP", ["isolated-vms"], { act: (s) => (s === "P" ? open(app, "") : null), end: false });
  await state(19, "search-three", "DP", ["isolated-vms"], { act: search, end: false });
  // The overview with a default: one chosen, then one that is offline and turned off.
  cmd(hub, "workspace.set_target", { target: `vm:${studio}` });
  await state(24, "overview-default-chosen", "DTP", ["isolated-vms"], { end: false });
  const away = await machine(hub, "Travel laptop", { gb: 32, cpus: 12 });
  away.leave();
  cmd(hub, "workspace.set_target", { target: `vm:${away.id}` });
  await configure(away.id, { enabled: false });
  await state(23, "overview-default-broken", "DTP", ["isolated-vms"], { end: false });
  cmd(hub, "workspace.set_target", { target: null });

  // One machine.
  over.leave();
  only(hub, [studio]);
  await state(1, "one-light", "DTP", ["isolated-vms"]);
  await configure(studio, { max_vms: 2, memory_mb: 4096, cpus: 2 });
  await state(2, "one-balanced", "DP", ["isolated-vms"], { end: false });
  await configure(studio, { max_vms: 3, memory_mb: 8192, cpus: 2 });
  await state(2, "one-heavy", "DP", ["isolated-vms"], { end: false });
  await state(3, "custom-open", "DTP", ["isolated-vms"], { act: () => click(ROW("Custom limits")) });
  await configure(studio, { max_vms: 4, memory_mb: 1024, cpus: 1 });
  await state(4, "custom-chip", "DP", ["isolated-vms"]);
  await configure(studio, START);
  await state(17, "places-row-on", "DTP", ["places", studio], { end: false });
  await state(18, "settings-list", "DP", ["isolated-vms"], { act: (s) => (s === "P" ? open(app, "") : null), end: false });
  await state(19, "search-one", "DP", ["isolated-vms"], { act: search, end: false });
  await configure(studio, { network: { on: true, lan: true, tailnet: true } });
  await state(10, "tailscale-on", "DP", ["isolated-vms"]);
  await configure(studio, { network: { on: false, lan: true, tailnet: false } });
  await state(10, "network-off", "DP", ["isolated-vms"]);
  await configure(studio, START);
  cmd(hub, "reach.set", { target: { kind: "node_vm", node: studio }, reach: { projects: { kind: "all" }, threads: { kind: "all_outside" }, except: [rows(hub, "project").find((p) => p.state !== "archived").id] }, force: false });
  await state(11, "access-custom", "DP", ["isolated-vms"]);
  cmd(hub, "reach.set", { target: { kind: "node_vm", node: studio }, inherit: true, force: true });
  const elsewhere = () => cmd(hub, "workspace.set_target", { target: `node:${studio}` });
  elsewhere();
  await state(12, "default-elsewhere", "DP", ["isolated-vms"], { end: false });
  await state(12, "default-undo-toast", "DP", ["isolated-vms"], {
    end: false,
    act: async () => {
      await app.until(`/Current default/.test(${ROW("Use Isolated VMs by default")}?.textContent ?? '')`, 15_000);
      await click(`${ROW("Use Isolated VMs by default")}.querySelector('[role=switch]')`);
      await app.until(`/Default changed/.test(document.querySelector('.u-toasts')?.textContent ?? '')`);
    },
    reset: async () => (elsewhere(), wait(400)),
  });
  await state(16, "dialog-stop", "DP", ["isolated-vms"], { act: (s) => stop(s, "Proxy client address") });
  cmd(hub, "workspace.set_target", { target: `vm:${studio}` });
  await state(16, "dialog-turn-off", "DP", ["isolated-vms"], {
    act: async () => {
      await click(`${ROW("Isolated VMs")}.querySelector('[role=switch]')`);
      await dialog("Turn off");
    },
  });
  await configure(studio, { enabled: false });
  await state(6, "off-default", "DP", ["isolated-vms"]);
  cmd(hub, "workspace.set_target", { target: null });
  await state(6, "off", "DP", ["isolated-vms"]);

  // One machine of another kind each time.
  const alone = async (n, name, sizes, label, { gone = false, ...spec }, opts) => {
    if (ONLY.length && !ONLY.includes(n)) return;
    const m = await machine(hub, label, spec);
    if (gone) m.leave();
    only(hub, [m.id]);
    await state(n, name, sizes, ["isolated-vms"], opts);
    m.leave();
  };
  await alone(5, "over-limit", "DTP", "Old laptop", { gb: 16, cpus: 8, caps: { max_vms: 5, memory_mb: 4096, cpus: 4 }, vms: [vm("Release notes for the spring launch")] });
  await alone(21, "offline-preset", "DTP", "Travel laptop", { gb: 32, cpus: 12, gone: true });
  await alone(22, "offline-over-limit", "DTP", "Lost laptop", { gb: 16, cpus: 8, caps: { max_vms: 5, memory_mb: 4096, cpus: 4 }, gone: true });
  await alone(8, "under-6-gb", "DP", "Old mini", { gb: 5940 / 1024, cpus: 4, os: "Debian 13" });
  await alone(7, "unavailable", "DP", "Home server", { reason: "This machine does not offer hardware virtualization", os: "Ubuntu 24.04" });
  await alone(7, "not-enough-memory", "DP", "Tiny box", { gb: 4, cpus: 4, os: "Debian 13" });
  await alone(8, "two-presets", "DP", "MacBook Air", { gb: 8, cpus: 8 });
  await alone(9, "capacity-unknown", "D", "Mac mini", {});
  await alone(20, "longest-rtl", "P", "Workshop build server on the second floor", { gb: 512, cpus: 128, caps: { max_vms: 16, memory_mb: 16384, cpus: 4 }, vms: [vm("Reconcile the quarterly billing export with every regional ledger"), vm("Nightly index", "sleeping"), vm("Usage rollups", "booting")] }, { rtl: true });
  only(hub);
  await state(15, "no-machines", "DP", ["isolated-vms"]);
} catch (e) {
  failed.push(e.stack ?? String(e));
} finally {
  await app.close();
}
console.log(`${taken} pictures in ${OUT}`);
if (failed.length) {
  console.error(`not drawn:\n${failed.join("\n")}`);
  process.exitCode = 1;
}
