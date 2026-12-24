// Pictures for Wave LAT-B (UI Quality Gate L2): a member's new discussion never flashes a place it does not run in (the
// project's "Cloud sandbox" in the header, "Any place" on the chip) between Send and the hub's row, nor after, while
// its first turn is dispatched. A project whose tasks run in a cloud sandbox (`sandbox:auto`, else Studio server's
// Isolated VM), in four setups (SETUPS): Hive on the offline Home server; Hive on the online Studio server, its first
// turn really dispatched while the page watches; the project's discussion target set to `sandbox:auto`, then to Studio
// server's VM. Each: the New discussion; the thread on the device's drawn row alone (`rev` 0, no role yet), the hub
// paused for the picture; then the hub's row (and its node). Every header and chip word drawn from Send on is kept
// (`seen`): one place throughout, the same as before Send, never "Any place". Then a task's page, unchanged.
// Desktop 1440x900 (mouse), tablet 834x1194 and phone 390x844 (touch, coarse pointer), Ink (dark) and Paper (light).
// Not a test: each picture is written to <folder> (the Studio frames as full-size PNGs, for the visual audit), and
// with --print also to stdout between markers. Exits 1 when the header or the chip said anything but its setup's place. Needs target/release/pill-hub.
// CHROME=… node test/lat-b-cloud-flash-shots.mjs <folder> [--print] [--only=desktop|tablet|phone] [--mode=ink|paper] [--setup=home|studio|dt-sandbox|dt-vm]

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "shots/lat-b-cloud-flash");
const print = process.argv.includes("--print");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
const modeOnly = process.argv.find((a) => a.startsWith("--mode="))?.slice(7);
const modes = ["ink", "paper"].filter((m) => !modeOnly || m === modeOnly);
mkdirSync(out, { recursive: true });
const notes = [];
const bad = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub], { timeout: 30_000 }).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub], { timeout: 30_000 }).toString()).result.map((r) => r.row);
const hubPid = () => Number(execFileSync("pgrep", ["-f", `${HUB} run`]).toString().trim().split("\n")[0]);

const CHIP = `document.querySelector('.comp .pkc.plc')`;
const HEAD = `document.querySelector('.th-q .exl .exl-t')`;
const text = (q) => `(${q})?.textContent.trim() ?? ''`;
const screenThread = `(() => { const s = (location.hash + location.pathname).match(/\\/t\\/(thr_[0-9A-Za-z]+)/); return s ? s[1] : ''; })()`;

/** A picture: the whole page, scaled down. */
/** A picture of the whole page: a small JPEG, or (`png`) the real pixels at full size for the visual audit. */
async function shot(app, name, format = "jpeg") {
  const w = await app.run(`innerWidth`);
  const h = await app.run(`innerHeight`);
  const png = format === "png";
  const g = await app.send("Page.captureScreenshot", png ? { format: "png", clip: { x: 0, y: 0, width: w, height: h, scale: 1 } } : { format: "jpeg", quality: 60, clip: { x: 0, y: 0, width: w, height: h, scale: w > 600 ? 0.5 : 0.7 } });
  const buf = Buffer.from(g.data, "base64");
  const file = `${name}.${png ? "png" : "jpg"}`;
  writeFileSync(join(out, file), buf);
  if (print) console.log(`=== SHOT ${file} ${buf.length}\n${g.data}\n=== END ${file}`);
}

// Every word the header badge and the place chip draw, each frame, from now until asked.
const WATCH = `(() => {
  window.__seen = { head: [], chip: [], log: [] };
  const t0 = performance.now();
  const add = (list, v) => {
    if (!v || list[list.length - 1] === v) return;
    list.push(v);
    __seen.log.push(Math.round(performance.now() - t0) + 'ms ' + location.hash.slice(0, 40) + ' ' + (list === __seen.head ? 'head' : 'chip') + '=' + v);
  };
  const tick = () => { add(__seen.head, ${text(HEAD)}); add(__seen.chip, ${text(CHIP)}); if (!window.__seenStop) requestAnimationFrame(tick); };
  window.__seenStop = false;
  window.__seenObs?.disconnect();
  window.__seenObs = new MutationObserver(() => { add(__seen.head, ${text(HEAD)}); add(__seen.chip, ${text(CHIP)}); });
  window.__seenObs.observe(document.body, { subtree: true, childList: true, characterData: true });
  requestAnimationFrame(tick);
  return true;
})()`;

// Each setup a new discussion is sent in. `hive`: the machine Hive is pinned to (Home server: the demo's stand-in that
// came and went, offline, so no turn is ever dispatched; Studio server: online, so the hub dispatches the first turn
// and the row takes a node while the page watches, Review 1 P2-2). `dt`: the project's discussion target (Review 1
// P2-1). `head` and `chip`: the words each must say throughout, before Send (the chip) to the end; the chip says a
// target as Places lists it (a machine's VM: "<machine>, Isolated VM"), the header in short ("Isolated VM").
const SETUPS = [
  { key: "home", hive: "Home server", dt: null, head: ["Home server"], chip: ["Home server"] },
  { key: "studio", hive: "Studio server", dt: null, head: ["Studio server", "Local"], chip: ["Studio server", "Local"], png: true, dispatch: true },
  { key: "dt-sandbox", hive: "Home server", dt: () => "sandbox:auto", head: ["Cloud sandbox"], chip: ["Cloud sandbox"] },
  { key: "dt-vm", hive: "Home server", dt: (studio) => `vm:${studio.id}`, head: ["Isolated VM"], chip: ["Studio server, Isolated VM"] },
];
const only2 = process.argv.find((a) => a.startsWith("--setup="))?.slice(8);

/** A new discussion sent in one setup: the new discussion, the thread on its drawn row (hub paused), then the hub's row. */
async function sendAndWatch(app, ctx, setup, tag) {
  const { project, nodes, hive, studio } = ctx;
  const pin = nodes.find((n) => n.name === setup.hive);
  const r = cmd(app.hub, "role.update", { role: hive.id, target: `node:${pin.id}` });
  const dt = setup.dt ? setup.dt(studio) : null;
  const d = cmd(app.hub, "project.set_discussion_target", { project, target: dt });
  notes.push(`${tag}: hive=node:${setup.hive} ok=${r.ok} discussion_target=${J(dt)} ok=${d.ok}${d.ok ? "" : ` ${J(d.reason ?? d.error ?? d).slice(0, 200)}`}`);
  const ext = setup.png ? "png" : "jpeg";

  // 1. /p/:project, New discussion before Send.
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "new" } })`);
  await app.until(`!!${CHIP} && !!document.querySelector('#msg')`, 20_000);
  await wait(800);
  const before = await app.run(text(CHIP));
  await shot(app, `${tag}-1-new-discussion`, ext);

  // 2. Sent with the hub stopped: /t/:thread on the device's drawn row alone.
  const words = `LAT-B ${tag}: where does this run?`;
  await app.run(`(() => { const t = document.querySelector('#msg'); t.focus(); t.value = ${J(words)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
  await wait(300);
  await app.run(WATCH);
  const pid = hubPid();
  process.kill(pid, "SIGSTOP");
  let id = "";
  try {
    await app.run(`document.querySelector('.comp').requestSubmit(); true`);
    await app.until(`!!${screenThread} && !!${HEAD} && !!${CHIP}`, 20_000);
    id = await app.run(screenThread);
    await wait(1200);
    const drawn = await app.run(`(() => { const r = __pill.the().row('thread', ${J(id)}); return { rev: r?.rev ?? null, role: r?.role ?? null, target: r?.target ?? null, head: ${text(HEAD)}, chip: ${text(CHIP)} }; })()`);
    notes.push(`${tag}: predicted ${J(drawn)}`);
    await shot(app, `${tag}-2-sent-predicted`, ext);
  } finally {
    process.kill(pid, "SIGCONT");
  }

  // 3. The hub's row in (and, on a machine online, its first turn dispatched there: the row takes a node).
  const row = (f) => `__pill.the().row('thread', ${J(id)})?.${f}`;
  await app.until(`Number(${row("rev")}) > 0 && !!${row("role")}`, 60_000);
  let node = "";
  if (setup.dispatch) {
    try {
      await app.until(`!!${row("node")}`, 45_000);
      node = await app.run(`String(${row("node")})`);
    } catch {
      node = "";
    }
  }
  await wait(1500);
  const seen = await app.run(`(window.__seenStop = true, window.__seenObs?.disconnect(), window.__seen)`);
  const after = await app.run(`({ head: ${text(HEAD)}, chip: ${text(CHIP)}, target: ${row("target")} ?? null, node: ${row("node")} ?? null })`);
  await shot(app, `${tag}-3-${setup.dispatch ? "dispatched" : "hydrated"}`, ext);
  notes.push(`${tag}: before=${J(before)} after=${J(after)} seen=${J(seen)}`);
  if (setup.dispatch) notes.push(`${tag}: ${node ? `first turn dispatched to ${node === pin.id ? setup.hive : node}` : "NO DISPATCH within 45s (node never set)"}`);

  // The hub may decline the discussion target for this thread (`check_for_thread`): its row then corrects the drawn
  // one, which is said, not counted as a flash.
  if (dt && after.target !== dt) {
    notes.push(`${tag}: hub declined discussion_target ${dt} (row target ${J(after.target)}): the drawn row was corrected`);
    return;
  }
  const one = (list, w) => list.length > 0 && list.every((v) => v === w);
  const ok =
    setup.head.includes(after.head) &&
    setup.chip.includes(after.chip) &&
    before === after.chip &&
    one(seen.head, after.head) &&
    one(seen.chip, after.chip);
  if (!ok) bad.push(`${tag}: ${J({ before, after, seen: { head: seen.head, chip: seen.chip } })}`);
  if (setup.dispatch && !node) bad.push(`${tag}: no dispatch, so the live setup was not exercised`);
}

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
].filter(([d]) => !only || d === only)) {
  const touch = device !== "desktop";
  const app = await openApp({ width, height, hover: !touch });
  try {
    const nodes = rows(app.hub, "node");
    const studio = nodes.find((n) => n.name === "Studio server");
    const hive = rows(app.hub, "role").find((r) => r.project_role === "hive" && r.scope?.kind === "project");
    const project = hive.scope.project;
    // Its tasks in a cloud sandbox where the hub takes one (as live), else Studio server's Isolated VM.
    let p = cmd(app.hub, "project.set_target", { project, target: "sandbox:auto" });
    let projectTarget = "sandbox:auto";
    if (!p.ok) {
      p = cmd(app.hub, "project.set_target", { project, target: `vm:${studio.id}` });
      projectTarget = `vm:${studio.id}`;
    }
    notes.push(`${device}: project.set_target ${projectTarget} ok=${p.ok}; nodes ${J(nodes.map((n) => [n.name, n.state ?? null]))}`);
    const task = rows(app.hub, "item").find((i) => i.project === project && i.outcome && i.state !== "closed" && i.state !== "dropped");
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: device === "phone" });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of modes) {
      const tag = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      for (const setup of SETUPS.filter((x) => !only2 || x.key === only2)) {
        try {
          await sendAndWatch(app, { project, nodes, hive, studio }, setup, `${tag}-${setup.key}`);
        } catch (e) {
          bad.push(`${tag}-${setup.key}: ${String(e.message ?? e).slice(0, 400)}`);
        }
      }
      // /p/:project/tasks/:task: the task's page, unchanged (where the project's tasks run).
      if (task) {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "outcome", id: ${J(task.outcome)}, item: ${J(task.id)} } })`);
        await wait(1500);
        notes.push(`${tag}: task ${task.id} badges=${J(await app.run(`[...document.querySelectorAll('.exl .exl-t')].map((e) => e.textContent.trim())`))}`);
        await shot(app, `${tag}-5-task`);
      } else notes.push(`${tag}: no open task in the seed`);
    }
    cmd(app.hub, "project.set_discussion_target", { project, target: null });
  } catch (e) {
    bad.push(`${device}: ${String(e.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), [...notes, ...bad.map((b) => `BAD ${b}`)].join("\n") + "\n");
console.log(notes.join("\n"));
if (bad.length) {
  console.error(`\nWrong place drawn:\n${bad.join("\n")}`);
  process.exit(1);
}
