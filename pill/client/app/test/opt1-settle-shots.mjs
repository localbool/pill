// OPT-1 screenshots (4-Layer UI Quality Gate, Layer 2): Settle said at once, and Settle refused, on a real hub through
// the latency proxy, on every surface the gate names: Desktop 1440×900, Tablet 834×1194 and Phone 390×844 (both coarse),
// each Dark and Light. Run on its own (not a test):
//
//   CHROME=… node test/opt1-settle-shots.mjs <folder>
//
// For each surface and mode it writes `settle-undo-<device>-<mode>.png` (the thread gone from the list and the Undo toast
// up while the settle is still held on its way to the hub) and `settle-refused-<device>-<mode>.png` (the thread back in
// the list and the same toast turned to a fault), and prints what each picture shows as one JSON line.

import { mkdirSync } from "node:fs";
import { execFile } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { createLatencyProxy } from "./latency-proxy.mjs";

const out = resolve(process.argv[2] ?? "opt1-shots");
mkdirSync(out, { recursive: true });
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hubCli = (hub, args) =>
  new Promise((done) => {
    execFile(HUB, [...args, "--data", hub], { maxBuffer: 64 << 20 }, (err, stdout) => {
      try {
        done(JSON.parse(String(stdout)));
      } catch {
        done({ ok: false, error: String(err?.message ?? "") });
      }
    });
  });
const hubRows = async (hub, kind) => {
  const o = await hubCli(hub, ["get", "rows", J({ kind })]);
  return Array.isArray(o?.result) ? o.result.map((r) => r.row) : [];
};

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const MODES = ["dark", "light"];
const LISTED = `[...document.querySelectorAll('.col section[aria-label=Discussions] .row .one')].map((e) => e.textContent)`;
const TOASTS = `[...document.querySelectorAll('.u-toasts .u-toast-item:not([data-leaving])')].map((e) => ({ t: e.querySelector('.u-toast-t')?.textContent.trim() ?? '', tone: e.querySelector('.u-toast-card')?.dataset.tone ?? null }))`;

const app = await openApp({ width: 1440, height: 900 });
const proxy = await createLatencyProxy(app.port);
await app.send("Page.navigate", { url: `http://127.0.0.1:${proxy.port}/` });
const ready = `location.port === ${J(String(proxy.port))} && typeof __pill !== 'undefined' && !!document.querySelector('.col') && __pill.the().status.caughtUp && !document.querySelector('.scr.app.isync')`;
await app.until(ready, 60_000);

/** A project whose discussions are listed, and the one to settle. */
async function pick() {
  const threads = await hubRows(app.hub, "thread");
  for (const p of (await hubRows(app.hub, "project")).filter((x) => x.state === "active")) {
    if (threads.filter((t) => t.project === p.id && t.state !== "archived").length < 3) continue;
    await app.run(`(__pill.go({ project: ${J(p.id)}, screen: { kind: "none" } }), true)`);
    const l = await app.until(`(() => { const l = (${LISTED}).filter((t) => !/^(Show \\d+ more|Show less)$/.test(t)); return l.length >= 3 && l; })()`, 15_000).catch(() => null);
    if (!l) continue;
    const title = l[1];
    const row = threads.find((t) => t.project === p.id && t.title === title);
    if (row) return { project: p.id, title, id: row.id };
  }
  throw new Error("no project with discussions listed");
}

const facts = () => app.run(`({ listed: ${LISTED}, toasts: ${TOASTS}, coarse: matchMedia('(pointer: coarse)').matches, theme: document.documentElement.dataset.theme ?? localStorage.getItem('pill.theme') })`);
let failed = 0;
for (const device of DEVICES) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 0, mobile: device.mobile });
  await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  for (const mode of MODES) {
    await app.run(`(localStorage.setItem("pill.theme", ${J(mode)}), true)`);
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until(ready, 60_000);
    const d = await pick();
    const settle = `document.querySelector('.col [aria-label="Settle ${d.title}"]').click()`;

    // Said at once: the settle held long enough to be pictured on its way.
    proxy.hold("thread.archive", { delayMs: 4_000 });
    await app.run(settle);
    await app.until(`!(${LISTED}).includes(${J(d.title)}) && ${TOASTS}.some((x) => x.t === ${J(`Settled “${d.title}”`)})`, 5_000);
    await sleep(350);
    const held = await proxy.seen("thread.archive");
    const undoFacts = { ...(await facts()), heldStill: held.forwardedAt === undefined };
    await app.shot(join(out, `settle-undo-${device.name}-${mode}.png`));
    console.log(`SHOT settle-undo-${device.name}-${mode} ${J(undoFacts)}`);
    if (!undoFacts.heldStill || undoFacts.listed.includes(d.title)) failed++;
    for (let i = 0; i < 200 && !held.forwardedAt; i++) await sleep(50);
    await sleep(500);
    await hubCli(app.hub, ["cmd", "thread.unarchive", J({ thread: d.id })]);
    await app.run(`document.querySelectorAll('.u-toasts .u-toast-item:not([data-leaving]) .u-toast-x').forEach((x) => x.click())`);
    await app.until(`(${LISTED}).includes(${J(d.title)}) && ${TOASTS}.length === 0`, 15_000).catch(() => {});

    // Refused: back in the list, the same toast a fault.
    proxy.hold("thread.archive", { delayMs: 600, refuse: { reason: "Settling is held by the test" } });
    await app.run(settle);
    await app.until(`(${LISTED}).includes(${J(d.title)}) && ${TOASTS}.some((x) => x.t === ${J(`Couldn't settle “${d.title}”`)} && x.tone === 'fault')`, 10_000);
    await sleep(350);
    const refusedFacts = await facts();
    await app.shot(join(out, `settle-refused-${device.name}-${mode}.png`));
    console.log(`SHOT settle-refused-${device.name}-${mode} ${J(refusedFacts)}`);
    await app.run(`document.querySelectorAll('.u-toasts .u-toast-item:not([data-leaving]) .u-toast-x').forEach((x) => x.click())`);
    await sleep(600);
  }
}
await proxy.close();
await app.close();
if (failed) {
  console.log(`${failed} picture(s) did not show the settle still held`);
  process.exit(1);
}
