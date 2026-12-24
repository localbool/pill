// Pictures for the new discussion's place and its slow first message (UI Quality Gate L2): a project whose tasks run in
// an Isolated VM and whose Hive runs on a machine; its New discussion's place chip and list say Hive's machine. Then a
// Home first message (carrying a reference, so it waits for the hub) sent from Home's New screen, opened while the hub is
// stopped: "still sending" calmly at 10s while the line is open, the hub out of reach once the line drops; the hub let go
// again, the words clear. A project's New discussion opens its thread at once (Composer.tsx `atOnce`), so only Home's
// New screen shows the slow send (as test/composer-slow-send-browser.test.mjs).
// Desktop 1440x900 (mouse), tablet 834x1194 and phone 390x844 (touch, coarse pointer), Ink (dark) and Paper (light).
// Not a test: each picture is written to <folder>, and with --print also to stdout as a small JPEG between markers.
// Needs target/release/pill-hub.
// CHROME=… node test/composer-hive-target-shots.mjs <folder> [--print] [--only=desktop|tablet|phone] [--mode=ink|paper]

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { hubPid } from "./hub-pid.mjs";

const J = JSON.stringify;
const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "shots/composer-hive-target");
const print = process.argv.includes("--print");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
const modeOnly = process.argv.find((a) => a.startsWith("--mode="))?.slice(7);
const modes = ["ink", "paper"].filter((m) => !modeOnly || m === modeOnly);
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub], { timeout: 30_000 }).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub], { timeout: 30_000 }).toString()).result.map((r) => r.row);

const CHIP = `document.querySelector('.comp .pkc.plc')`;
const STILL = `document.querySelector('.cmp .cmpw.cmpi')`;
const ALERT = `document.querySelector('.cmp .cmpw[data-refused]')`;

/** A picture: the whole page, scaled down; or `box` (a selector), at full size with a margin round it. */
async function shot(app, name, box = "") {
  const w = await app.run(`innerWidth`);
  const h = await app.run(`innerHeight`);
  let clip = { x: 0, y: 0, width: w, height: h, scale: w > 600 ? 0.5 : 0.7 };
  if (box) {
    const r = await app.run(`(() => { const r = document.querySelector(${J(box)})?.getBoundingClientRect(); return r && { x: r.left, y: r.top, width: r.width, height: r.height }; })()`);
    if (r) {
      const x = Math.max(0, r.x - 24);
      const y = Math.max(0, r.y - 48);
      clip = { x, y, width: Math.min(w - x, r.width + 48), height: Math.min(h - y, r.height + 72), scale: 1 };
    }
  }
  const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 55, clip });
  const buf = Buffer.from(g.data, "base64");
  writeFileSync(join(out, `${name}.jpg`), buf);
  if (print) console.log(`=== SHOT ${name}.jpg ${buf.length}\n${g.data}\n=== END ${name}.jpg`);
}

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
].filter(([d]) => !only || d === only)) {
  const touch = device !== "desktop";
  const app = await openApp({ width, height, hover: !touch, scale: 1 });
  try {
    const nodes = rows(app.hub, "node");
    const studio = nodes.find((n) => n.name === "Studio server");
    const homeNode = nodes.find((n) => n.name === "Home server");
    const hive = rows(app.hub, "role").find((r) => r.project_role === "hive" && r.scope?.kind === "project");
    const project = hive.scope.project;
    const home = rows(app.hub, "thread").find((t) => !t.project && !t.parent && !t.origin?.hidden && t.state !== "archived");
    // Its tasks in Studio server's Isolated VM; its Hive on Home server; its discussions set nowhere of their own.
    const p = cmd(app.hub, "project.set_target", { project, target: `vm:${studio.id}` });
    const h = cmd(app.hub, "role.update", { role: hive.id, target: `node:${homeNode.id}` });
    notes.push(`${device}: project.set_target ok=${p.ok} role.update ok=${h.ok} discussion_target=${J(rows(app.hub, "project").find((x) => x.id === project)?.discussion_target ?? null)}`);
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: device === "phone" });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of modes) {
      const tag = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });

      // 1. The place chip of a project's New discussion: Hive's machine, not the project's VM.
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "new" } })`);
      await app.until(`!!${CHIP} && !!document.querySelector('#msg')`, 20_000);
      await wait(800);
      const chip = await app.run(`${CHIP}.textContent.trim()`);
      await shot(app, `${tag}-1-new-discussion-place`);
      await app.run(`${CHIP}.click()`);
      await wait(700);
      const first = await app.run(`document.querySelector('.pkp.plp .pkn')?.textContent.trim() ?? ''`);
      await shot(app, `${tag}-2-place-list`);
      await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.activeElement?.blur(); true`);
      await wait(300);
      notes.push(`${tag}: chip=${J(chip)} firstChoice=${J(first)} (Home server expected, not Isolated VM)`);

      // 2. A Home first message the hub does not answer: the hub stopped (its socket still open) before Home's New screen
      // opens, so its composer opens afresh and waits on the hub. Another screen first, so that composer mounts anew.
      await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(home.id)} } })`);
      await app.until(`!!document.querySelector('.th #msg')`, 20_000);
      const pid = hubPid(app.hub);
      process.kill(pid, "SIGSTOP");
      let t0 = Date.now();
      try {
        await app.run(`__pill.go({ project: null, screen: { kind: "new" } })`);
        await app.until(`!!document.querySelector('#nt-t') && !!document.querySelector('.th.fresh .comp #msg')`, 20_000);
        const words = `Look at [[pill:ref:thread:${home.id}]] please`;
        await app.run(`(() => { const t = document.querySelector('#msg'); t.focus(); t.value = ${J(words)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
        await app.until(`document.querySelectorAll('#msg .ich').length === 1`, 10_000);
        t0 = Date.now();
        await app.run(`document.querySelector('.comp').requestSubmit(); true`);
        await app.until(`!!${STILL}`, 20_000);
        const at = Date.now() - t0;
        const line = await app.run(`__pill.the().status.line`);
        await wait(300);
        await shot(app, `${tag}-3-still-sending`, ".cmp");
        const look = await app.run(`(() => { const e = ${STILL}; const s = getComputedStyle(e); const r = e.getBoundingClientRect(); return { text: e.textContent.trim(), color: s.color, left: r.left, right: r.right, vw: innerWidth, alert: !!${ALERT} }; })()`);
        notes.push(`${tag}: still-sending at ${at}ms line=${line} ${J(look)}`);
        await app.until(`!!${ALERT}`, 60_000);
        const at2 = Date.now() - t0;
        await wait(300);
        await shot(app, `${tag}-4-unreached`, ".cmp");
        const look2 = await app.run(`(() => { const e = ${ALERT}; const s = getComputedStyle(e); return { text: e.textContent.trim(), color: s.color, line: __pill.the().status.line, still: !!${STILL} }; })()`);
        notes.push(`${tag}: unreached at ${at2}ms ${J(look2)}`);
      } finally {
        process.kill(pid, "SIGCONT");
      }
      await app.until(`!${STILL} && !${ALERT}`, 60_000);
      notes.push(`${tag}: cleared once the hub answered`);
    }
  } catch (e) {
    notes.push(`${device}: ${String(e.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
