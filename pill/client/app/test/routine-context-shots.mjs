// Pictures of a same-thread routine's context ceiling and the gate-first tip, for looking at by eye as the UI Quality
// Gate asks: a routine's page with its own ceiling and with the default (Wakes, "Rotate discussion at"), a new routine's
// form with the tip under "Check before each run", and the change form with the ceiling's field (as typed, and refused).
// Desktop (1440x900, a mouse), tablet (834x1194, a finger) and phone (390x844, a finger), each in Ink and Paper.
// Not a test: a step the build lacks is noted and skipped.
// CHROME=… node test/routine-context-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const notes = [];

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];

async function shoot(app, name) {
  await wait(350);
  const { data } = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`shot ${name}`);
}

async function mode(app, m) {
  await app.run(`(() => { document.documentElement.dataset.mode = ${J(m)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(m)})); return true; })()`);
  await wait(250);
}

async function attempt(name, fn) {
  try {
    await fn();
  } catch (e) {
    notes.push(`${name}: ${String(e.message).slice(0, 300)}`);
    console.log(`skip ${name}: ${String(e.message).slice(0, 300)}`);
  }
}

/** Scrolls the element's own scroller so it sits in the middle: the app's frame never moves. */
const center = (sel) => `(() => { const el = ${sel}; if (!el) throw new Error('not drawn: ' + ${J(sel)}); el.scrollIntoView({ block: 'center' }); return true; })()`;
const byText = (sel, text) => `[...document.querySelectorAll(${J(sel)})].find((e) => e.textContent.trim() === ${J(text)})`;
const press = (sel) => `(() => { const el = ${sel}; if (!el) throw new Error('no button'); el.click(); return true; })()`;

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, scale: 1 });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
    if (finger) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
    }
    const project = app.world.projects[0];
    // The seed's project routines keep one thread each: one is given its own ceiling, the next keeps the default.
    const same = rows(app.hub, "routine").filter((r) => r.scope?.project === project && r.does?.to?.kind === "same_thread");
    if (same.length < 2) throw new Error(`the seed has ${same.length} same-thread routines in the project`);
    const [own, deflt] = same;
    cmd(app.hub, "routine.update", { routine: own.id, settings: { ...own.settings, max_context_tokens: 64_000 } });
    const page = async (id) => {
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "runs", id: ${J(id)} } })`);
      await app.until(`!!document.querySelector('.rt-pg [data-sec="wakes"], .rt-pg section')`, 15_000);
      await wait(400);
    };
    for (const m of ["ink", "paper"]) {
      const tag = (s) => `${view}-${m}-${s}`;
      await attempt(tag("page-own"), async () => {
        await page(own.id);
        await mode(app, m);
        await app.run(center(`${byText(".rt-pg dt, .rt-pg .u-facts dt", "Rotate discussion at")}`));
        await shoot(app, tag("page-own"));
      });
      await attempt(tag("page-default"), async () => {
        await page(deflt.id);
        await mode(app, m);
        await app.run(center(`${byText(".rt-pg dt, .rt-pg .u-facts dt", "Rotate discussion at")}`));
        await shoot(app, tag("page-default"));
      });
      await attempt(tag("form-ceiling"), async () => {
        await page(own.id);
        await app.run(press(byText(".rt-pg button", "Change")));
        await app.until(`!!document.querySelector('.rt-formpg [data-field="maxContext"] input')`, 10_000);
        await mode(app, m);
        await app.run(center(`document.querySelector('.rt-formpg [data-field="maxContext"]')`));
        await shoot(app, tag("form-ceiling"));
        // Refused: under the least, then Save.
        await app.run(`(() => { const i = document.querySelector('.rt-formpg [data-field="maxContext"] input'); i.focus(); i.value = '500'; i.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
        await app.run(press(byText(".rt-formpg .rt-foot button, .u-pfoot .rt-foot button", "Save")));
        await wait(400);
        await app.run(center(`document.querySelector('.rt-formpg [data-field="maxContext"]')`));
        await shoot(app, tag("form-ceiling-refused"));
      });
      await attempt(tag("form-tip"), async () => {
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "runs" } })`);
        await app.until(`!!document.querySelector('.main.rt-host')`, 15_000);
        await wait(300);
        await app.run(press(`document.querySelector('.rt-host button[aria-label="New routine"]') ?? ${byText(".rt-host button", "New routine")}`));
        await app.until(`!!document.querySelector('.rt-formpg .u-note')`, 10_000);
        await mode(app, m);
        await app.run(center(`document.querySelector('.rt-formpg .u-note')`));
        await shoot(app, tag("form-tip"));
      });
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.length ? `shots done, ${notes.length} skipped:\n${notes.join("\n")}` : "shots done");
