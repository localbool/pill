// Pictures of Add a channel after an attach that answered once its form was left (UI Quality Gate L2/L3): step 1 with
// the late plugin listed among the services, and the Attach a plugin form it came from. Desktop 1440x900 (mouse),
// tablet 834x1194 and phone 390x844 (touch, coarse pointer), Ink (dark) and Paper (light). Not a test: each picture is
// written to <folder>, and with --print also to stdout as a small JPEG between markers (a sandbox's only way out).
// Needs target/release/pill-hub (the plugin is removed between modes).
// CHROME=… node test/late-attach-shots.mjs <folder> [--print] [--only=desktop|tablet|phone] [--mode=ink|paper]

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "shots/late-attach");
const print = process.argv.includes("--print");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
const modeOnly = process.argv.find((a) => a.startsWith("--mode="))?.slice(7);
const modes = ["ink", "paper"].filter((m) => !modeOnly || m === modeOnly);
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));

const tmp = mkdtempSync(join(tmpdir(), "pill-late-attach-"));
const good = join(tmp, "chat");
cpSync(resolve(HERE, "../../../crates/plugin/tests/fixtures/chat"), good, { recursive: true });
const GOOD = JSON.parse(readFileSync(join(good, "pill-plugin.json"), "utf8"));

const WZ = `document.querySelector('.asx .uw')`;
const ROW = `${WZ}?.querySelector('[data-uw-focus="attach-row"]')`;
const FORM = `${WZ}?.querySelector('.uw-attach form.apf')`;
const button = (words) => `[...(${WZ}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === ${J(words)})`;
const LISTED = `[...(${WZ}?.querySelectorAll('.uw-choose .u-row .u-row-n') ?? [])].some((n) => n.textContent.trim() === ${J(GOOD.name)})`;

async function shot(app, name) {
  const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 60 });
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
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: device === "phone" });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of modes) {
      const tag = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      // Each mode takes the late path afresh: the plugin a previous mode attached is removed on the hub first.
      if (mode !== modes[0]) execFileSync(HUB, ["cmd", "plugin.remove", J({ plugin: GOOD.id }), "--data", app.hub], { stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "lines", add: true } })`);
      await app.until(`!!${ROW}`, 15_000);
      // The form, the plugin checked and ready to attach.
      await app.run(`${ROW}.click()`);
      await app.until(`!!${FORM}`, 15_000);
      await app.run(`(() => { const i = ${FORM}.querySelector('.fld input'); i.value = ${J(good)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await app.run(`${button("Validate")}.click()`);
      await app.until(`!!${FORM}.querySelector('.apv[data-ok]')`, 90_000);
      await wait(400);
      await shot(app, `${tag}-attach-form`);
      // Attach, then Cancel while the hub still probes it: step 1 lists it once the hub answers, the page unmoved.
      await app.run(`(() => { ${button("Attach")}.click(); ${button("Cancel")}.click(); })()`);
      await app.until(`!${FORM}`, 10_000);
      const before = await app.run(LISTED);
      await app.until(LISTED, 90_000);
      const moved = await app.run(`!!${WZ}.querySelector('.uw-connect')`);
      await app.run(`[...${WZ}.querySelectorAll('.uw-choose .u-row')].find((r) => r.querySelector('.u-row-n')?.textContent.trim() === ${J(GOOD.name)})?.scrollIntoView({ block: 'center' })`);
      await wait(400);
      await shot(app, `${tag}-step1-listed`);
      notes.push(`${tag}: listedBeforeAnswer=${before} listed=true movedToConnect=${moved}`);
    }
  } catch (e) {
    notes.push(`${device}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}
rmSync(tmp, { recursive: true, force: true });
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
