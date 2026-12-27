// Machines for Settings, Isolated VMs, on the demo's real hub: each paired as a person's is and played on its own line,
// with the memory, CPUs and VMs it is given (the demo's own Studio server has 32 GB, 10 CPUs and two VMs). It keeps the
// settings the hub sends it and drops a VM it is told to stop, then says so, as a node does. Used by
// isolated-vms.test.mjs and isolated-vms-shots.mjs.

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { HUB, cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const GB = 1024;
export const nodeOf = (hub, id) => rows(hub, "node").find((n) => n.id === id) ?? {};
export const settle = async (ok, ms = 15_000) => {
  for (let i = 0; i < ms / 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
  return ok();
};
/** A VM up now: its state and, for one with nothing to do, since when. */
export const vm = (label, state = "running", idle = false) => ({ id: `vm-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, label, started_at: Date.now() - 18 * 60_000, state, ...(idle ? { idle_since: Date.now() - 60_000 } : {}) });

/**
 * A machine paired with the hub. `gb` and `cpus`: what it has, unsaid when left out. `vms`: up now. `reason`: it cannot
 * run any, and why. `caps`: set before it says what it has, as a member's from an earlier release are, so they may ask
 * for more than it gives. `leave()`: it goes offline.
 */
export async function machine(hub, name, { gb, cpus, vms = [], reason = null, caps = null, os = "macOS 26.1" } = {}) {
  const paired = JSON.parse(execFileSync(HUB, ["pair", name, "--data", hub]).toString());
  if (!paired.node || !paired.key) throw new Error(`${name} was not paired: ${J(paired)}`);
  if (caps) cmd(hub, "node.vm_configure", { node: paired.node, ...caps });
  const report = { available: !reason, ...(reason ? { reason } : {}), driver: reason ? "none" : "mock", active_vms: vms };
  const ws = new WebSocket(`ws://${readFileSync(join(hub, "nodes.addr"), "utf8").trim()}/`);
  const send = (frame) => ws.readyState === 1 && ws.send(J(frame));
  await new Promise((ok, no) => {
    const late = setTimeout(() => no(new Error(`${name}: no welcome`)), 20_000);
    ws.addEventListener("open", () =>
      send({
        frame: "hello", wire: 1, protocol_version: 1, features: ["microvm"], node: paired.node, key: paired.key, engine: "stand-in", version: "0.1.0", binary_version: "0.1.0", os,
        carries: { harnesses: [{ name: "claude-code", installed: true, version: "1" }] },
        microvm: report,
        ...(gb ? { capacity: { total_ram_mb: Math.round(gb * GB), total_cpus: cpus } } : {}),
      }),
    );
    ws.addEventListener("close", (e) => no(new Error(`${name}: the line closed: ${e.code} ${e.reason}`)));
    ws.addEventListener("message", ({ data }) => {
      const f = JSON.parse(String(data));
      if (f.frame === "welcome") return void (clearTimeout(late), ok());
      if (f.frame === "settings") {
        report.settings = f.vm ?? undefined;
        if (f.vm?.enabled === false) report.active_vms = [];
        send({ frame: "vm", ...report });
      }
      if (f.frame === "vm_stop") {
        report.active_vms = report.active_vms.filter((v) => v.id !== f.vm);
        send({ frame: "vm", ...report });
      }
      if (typeof f.id === "string") send({ frame: "applied", id: f.id, ok: true });
    });
  });
  if (!(await settle(() => nodeOf(hub, paired.node).microvm?.available === !reason && (!gb || !!nodeOf(hub, paired.node).capacity)))) throw new Error(`${name} did not say what it is: ${J(nodeOf(hub, paired.node))}`);
  return {
    id: paired.node,
    name,
    /** The VMs up on it change (`vms`), as its node says it. */
    says: (vms) => ((report.active_vms = vms), send({ frame: "vm", ...report })),
    leave: () => ws.close(),
  };
}

/** Every machine of the demo's removed but `keep` (their ids), as Places' Remove does. */
export function only(hub, keep = []) {
  for (const n of rows(hub, "node")) if (!n.revoked && !keep.includes(n.id)) cmd(hub, "node.revoke", { node: n.id });
}

/** The app at `width`, in Dark or Light, under a mouse or a finger. */
export async function show(app, { width, height, finger = false, mode = "ink", rtl = false }) {
  await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: finger ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}&load=${Date.now()}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main') && __pill.the().status?.caughtUp === true`, 30_000);
  if (rtl) await app.run(`(document.documentElement.dir = 'rtl', true)`);
}

/** A Settings page (`isolated-vms`, `isolated-vms/<node>`), once it says its name and what the machine can give is read. */
export async function open(app, area, ...path) {
  await app.run(`(__pill.go(${J({ project: null, screen: { kind: "settings-page", ...(area ? { area } : {}), ...(path.length ? { path } : {}) } })}), true)`);
  await app.until(area ? `!!document.querySelector('.us-page:not(.us-root) #us-t')?.textContent && !document.querySelector('.us-page .u-sk')` : `!!document.querySelector('.us-root, .us-side')`, 20_000);
  await new Promise((r) => setTimeout(r, 300));
}
