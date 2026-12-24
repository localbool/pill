// Pictures of Add a channel's step 1 with a nameless plugin attached by hand beside providers all attached by hand
// (Wave A N1, UI Quality Gate L2/L3): the hub folds a nameless one only into a provider Pill ships, so beside "Relay
// (Acme)" and "Relay (Beta)" it is its own entry, which offered() drops as a bare fallback; removableFolded lists it
// under "Custom plugins", "Replaced by Relay with Acme or Beta", with its Remove. Then its question. Desktop 1440x900
// (mouse), tablet 834x1194 and phone 390x844 (touch, coarse pointer), Ink (dark) and Paper (light). Not a test: each
// picture is written to <folder>, and with --print also to stdout as a JPEG between markers. Needs
// target/release/pill-hub.
// CHROME=… node test/folded-bare-shots.mjs <folder> [--print] [--only=desktop|tablet|phone] [--mode=ink|paper]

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
const out = resolve(process.argv[2] ?? "shots/folded-bare");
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
const NOTE = "Replaced by Relay with Acme or Beta";

async function shot(app, name) {
  const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 70 });
  const buf = Buffer.from(g.data, "base64");
  writeFileSync(join(out, `${name}.jpg`), buf);
  if (print) console.log(`=== SHOT ${name}.jpg ${buf.length}\n${g.data}\n=== END ${name}.jpg`);
}

/** A copy of the chat fixture (no summary, tips or plans) under `name`, as `id` at `version`, attached on the hub by its CLI. */
function attachCopy(tmp, hub, id, name, version) {
  const dir = join(tmp, id);
  cpSync(FIX, dir, { recursive: true });
  writeFileSync(join(dir, "pill-plugin.json"), J({ ...manifest, id, name, version }));
  execFileSync(HUB, ["cmd", "plugin.attach", J({ kind: "channel", path: dir }), "--data", hub], { stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });
}

const tmp = mkdtempSync(join(tmpdir(), "pill-folded-bare-"));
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
    const bare = `dev.test.relay-${device}`;
    attachCopy(tmp, app.hub, `dev.test.relay-acme-${device}`, "Relay (Acme)", "1.0.0");
    attachCopy(tmp, app.hub, `dev.test.relay-beta-${device}`, "Relay (Beta)", "1.0.0");
    attachCopy(tmp, app.hub, bare, "Relay", "0.3.0");
    for (const mode of modes) {
      const tag = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "lines", add: true } })`);
      await app.until(`!!${removeOf(bare)}`, 30_000);
      // The service row reads its two providers; the bare one is no third choice.
      const relay = await app.run(`[...${WZ}.querySelectorAll('.uw-rows li')].map((li) => li.textContent.replace(/\\s+/g, ' ').trim()).find((t) => t.startsWith('Relay'))`);
      const row = await app.run(`${removeOf(bare)}.closest('li').textContent.replace(/\\s+/g, ' ').trim()`);
      if (!row.includes(NOTE)) throw new Error(`the bare row's note: ${row}`);
      await app.run(`${removeOf(bare)}.closest('ul').scrollIntoView({ block: 'center' })`);
      await wait(400);
      await shot(app, `${tag}-step1-bare`);
      const label = await app.run(`${removeOf(bare)}.getAttribute('aria-label')`);
      await app.run(`${removeOf(bare)}.click()`);
      await app.until(`!!${SHEET}`, 10_000);
      await wait(500);
      const title = await app.run(`${SHEET}.querySelector('.u-sheet-h > *')?.textContent`);
      await shot(app, `${tag}-confirm-bare`);
      await app.run(`${sheetButton("Cancel")}.click()`);
      await app.until(`!${SHEET}`, 10_000);
      notes.push(`${tag}: service=${J(relay)} row=${J(row)} label=${J(label)} title=${J(title)}`);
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
