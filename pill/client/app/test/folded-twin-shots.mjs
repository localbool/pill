// Pictures of Add a channel's folded duplicates under one name (UI Quality Gate L2/L3): the question for one of two
// same-name copies, named with its version, and that question once the hub refused it (a channel runs on it now),
// the refusal kept in it and the list read again behind it. Desktop 1440x900 (mouse), tablet 834x1194 and phone
// 390x844 (touch, coarse pointer), Ink (dark) and Paper (light). Not a test: each picture is written to <folder>, and
// with --print also to stdout as a JPEG between markers. Needs target/release/pill-hub.
// CHROME=… node test/folded-twin-shots.mjs <folder> [--print] [--only=desktop|tablet|phone] [--mode=ink|paper]

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const FIX = resolve(HERE, "../../../crates/plugin/tests/fixtures/chat");
const out = resolve(process.argv[2] ?? "shots/folded-twin");
const print = process.argv.includes("--print");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
const modeOnly = process.argv.find((a) => a.startsWith("--mode="))?.slice(7);
const modes = ["ink", "paper"].filter((m) => !modeOnly || m === modeOnly);
mkdirSync(out, { recursive: true });
const notes = [];
let failed = false;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const manifest = JSON.parse(readFileSync(join(FIX, "pill-plugin.json"), "utf8"));

const WZ = `document.querySelector('.asx .uw')`;
const SHEET = `document.querySelector('.u-confirm')`;
const removeOf = (id) => `${WZ}?.querySelector(${J(`[data-uw-focus="folded-${id}"]`)})`;
const sheetButton = (words) => `[...${SHEET}.querySelectorAll('.u-sheet-f button')].find((b) => b.textContent.trim() === ${J(words)})`;

async function shot(app, name) {
  const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 70 });
  const buf = Buffer.from(g.data, "base64");
  writeFileSync(join(out, `${name}.jpg`), buf);
  if (print) console.log(`=== SHOT ${name}.jpg ${buf.length}\n${g.data}\n=== END ${name}.jpg`);
}

/** A copy of the chat fixture under `name`, as `id` at `version`, attached on the hub by its CLI. */
function attachCopy(tmp, hub, id, name, version) {
  const dir = join(tmp, id);
  cpSync(FIX, dir, { recursive: true });
  writeFileSync(join(dir, "pill-plugin.json"), J({ ...manifest, id, name, version }));
  execFileSync(HUB, ["cmd", "plugin.attach", J({ kind: "channel", path: dir }), "--data", hub], { stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });
}

const tmp = mkdtempSync(join(tmpdir(), "pill-folded-twin-"));
for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
].filter(([d]) => !only || d === only)) {
  const touch = device !== "desktop";
  const app = await openApp({ width, height, hover: !touch, plugins: true, scale: 1 });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: device === "phone" });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const rows = JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind: "plugin" }), "--data", app.hub]).toString()).result.map((r) => r.row);
    const shipped = rows.find((p) => (!p.kind || p.kind === "channel") && p.source?.kind === "built_in");
    if (!shipped) throw new Error("the hub ships no channel plugin");
    // One copy folded under the built-in's name for every mode: the twin each mode adds shares it.
    attachCopy(tmp, app.hub, `dev.test.folded-${device}`, shipped.name, manifest.version);
    for (const mode of modes) {
      const tag = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      const twin = { id: `dev.test.twin-${device}-${mode}`, version: mode === "ink" ? "0.2.0" : "0.3.0" };
      attachCopy(tmp, app.hub, twin.id, shipped.name, twin.version);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "lines", add: true } })`);
      await app.until(`!!${removeOf(twin.id)}`, 30_000);
      await app.run(`${removeOf(twin.id)}.closest('ul').scrollIntoView({ block: 'center' })`);
      await wait(400);
      await shot(app, `${tag}-step1-twins`);
      const labels = await app.run(`[...${WZ}.querySelectorAll('.uw-folded button')].map((b) => b.getAttribute('aria-label'))`);
      await app.run(`${removeOf(twin.id)}.click()`);
      await app.until(`!!${SHEET}`, 10_000);
      await wait(500);
      const title = await app.run(`${SHEET}.querySelector('.u-sheet-h > *')?.textContent`);
      await shot(app, `${tag}-confirm-twin`);
      // A channel runs on it now: Remove plugin is refused, the refusal kept in the question, the list read again behind it.
      execFileSync(HUB, ["cmd", "channel.add", J({ name: `Twin ${device} ${mode}`, plugin: twin.id, assistant: true }), "--data", app.hub], { stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });
      await app.run(`${sheetButton("Remove plugin")}.click()`);
      await app.until(`!!${SHEET}?.querySelector('.u-note.fault[role=alert]')?.textContent.trim() && !${removeOf(twin.id)}`, 15_000);
      await wait(500);
      const why = await app.run(`${SHEET}.querySelector('.u-note.fault')?.textContent.trim()`);
      // The refusal names the plugin as the member knows it, never by its internal id.
      if (!why?.includes(` runs on ${shipped.name}.`) || why.toLowerCase().includes(twin.id)) throw new Error(`refusal names the plugin by its id: ${why}`);
      await shot(app, `${tag}-confirm-refused`);
      await app.run(`${sheetButton("Cancel")}.click()`);
      await app.until(`!${SHEET}`, 10_000);
      notes.push(`${tag}: labels=${J(labels)} title=${J(title)} why=${J(why)} twinRowGone=true`);
    }
  } catch (e) {
    failed = true;
    notes.push(`${device}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}
rmSync(tmp, { recursive: true, force: true });
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
if (failed) process.exit(1);
