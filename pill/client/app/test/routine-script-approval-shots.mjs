// Pictures of a script routine approval with no reading rule (waves/active #19888, the 4-layer UI gate's layer 3): a
// routine proposed with a check and an 84-line script, (a) its row in the Inbox with its tick, (b) its ask in the
// Inbox with the script still folded ("Show all N lines") and "Approve and turn on" on, (c) its card in the thread that
// proposed it; on a desktop (1440 by 900), a tablet (834 by 1194, a finger) and a phone (390 by 844, a finger), in
// Dark and in Light. Not a test: a screen that does not open is still shot, and named in manifest.json with what was
// missing, beside what each picture's controls measured (the tick, the button's state and opacity, "Show all").
//
//   CHROME=… node test/routine-script-approval-shots.mjs <folder> [--modes dark,light] [--surfaces inbox-row,ask,thread-card] [--emit]
//
// Writes <surface>-<device>-<mode>.png and manifest.json. `--emit`: also prints each picture as a WebP line
// (`IMG:<name>.webp:<base64>`), for a sandbox whose output is where they can be read back.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const argv = process.argv.slice(2);
const flag = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const out = resolve(argv.find((a, i) => !a.startsWith("--") && !(i > 0 && ["--modes", "--surfaces"].includes(argv[i - 1]))) ?? "routine-script-approval-shots");
const EMIT = argv.includes("--emit");
const ONLY_MODES = flag("modes", "dark,light").split(",");
const SURFACES = flag("surfaces", "inbox-row,ask,thread-card").split(",");
mkdirSync(out, { recursive: true });

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
].filter((m) => ONLY_MODES.includes(m.name));

const SCRIPT = ["#!/usr/bin/env bash", "set -euo pipefail", ...Array.from({ length: 82 }, (_, i) => `mv -n ~/Downloads/batch-${String(i + 1).padStart(2, "0")}/*.pdf ~/Documents/Sorted/  # step ${i + 1}`)].join("\n");
const idOf = (v, prefix) => J(v).match(new RegExp(`"(${prefix}_[0-9A-HJKMNP-TV-Z]{26})"`))?.[1] ?? null;

/** The approve button's state as drawn, and the script's fold, in the given root. */
const MEASURE = (root) => `(() => {
  const r = document.querySelector(${J(root)});
  if (!r) return null;
  const pri = [...r.querySelectorAll('.btn.pri')].find((b) => /Approve and turn on/.test(b.textContent));
  const more = [...r.querySelectorAll('.u-code-more button')].map((b) => ({ text: b.textContent.trim(), expanded: b.getAttribute('aria-expanded') }));
  return {
    approve: pri ? { disabled: pri.disabled, ariaDisabled: pri.getAttribute('aria-disabled'), opacity: getComputedStyle(pri).opacity, inView: (() => { const x = pri.getBoundingClientRect(); return x.top >= 0 && x.bottom <= innerHeight; })() } : null,
    more,
    reasonLine: !!r.querySelector('.akv-scr, .rt-q[id]'),
  };
})()`;

const manifest = [];
const images = [];
const app = await openApp({ width: 1440, height: 900, scale: 1 });
await app.listen();
try {
  const project = app.world.projects[0];
  const go = (screen, p) => app.run(`__pill.go({ project: ${J(p ?? null)}, screen: ${J(screen)} })`);
  const wait = (expr, ms = 20_000) => app.until(expr, ms).then(() => true, () => false);
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  const shoot = async (file, measured, missing) => {
    await sleep(600);
    await app.shot(join(out, file));
    if (EMIT) {
      const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 55 });
      images.push([file.replace(/\.png$/, ".webp"), g.data]);
    }
    manifest.push({ file, measured, missing: missing || null });
    console.log(`${file}: ${J(measured)}${missing ? ` (missing: ${missing})` : ""}`);
  };

  // A routine proposed by an agent: a thread outside any project proposes a workspace routine (else the project's Hive).
  const routine = {
    scope: { kind: "workspace" },
    name: "Sort the downloads",
    note: "Moves finished PDFs out of Downloads every hour.",
    when: { kind: "every", interval: 3_600_000 },
    gate: { script: { kind: "inline", interpreter: "/bin/sh", content: 'test -n "$(ls ~/Downloads/*/*.pdf 2>/dev/null)" && echo go\n' } },
    does: { kind: "script", script: { kind: "inline", interpreter: "/bin/bash", content: SCRIPT } },
    settings: { ends: { kind: "never" }, limits: { per_day: 24 } },
  };
  let thread = null;
  let where = null;
  try {
    thread = idOf(cmd(app.hub, "thread.create", { title: "Downloads helper" }), "thr");
    cmd(app.hub, "routine.propose", routine, thread);
  } catch (e) {
    console.log(`workspace proposal refused (${String(e.message).slice(0, 300)}); trying the project's Hive`);
    const hive = rows(app.hub, "thread").find((t) => t.project === project && /hive/i.test(`${t.title ?? ""} ${t.role ?? ""}`)) ?? rows(app.hub, "thread").find((t) => t.project === project);
    thread = hive?.id ?? null;
    where = project;
    cmd(app.hub, "routine.propose", { ...routine, scope: { kind: "project", project } }, thread);
  }
  const ask = rows(app.hub, "ask").find((a) => a.thread === thread && a.state === "open")?.id ?? null;
  console.log(`proposed in ${thread}: ask ${ask}`);

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 0, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await reload();
      const at = `${device.name}-${mode.name}`;

      // (a) The Inbox row, with its tick.
      if (SURFACES.includes("inbox-row")) {
        await go({ kind: "needs" }, null);
        const row = `[data-ask-id="${ask}"]`;
        // The ask is non-blocking: its group may be folded, and a long group shows five rows before "Show N more".
        for (let i = 0; i < 3; i++) {
          await sleep(400);
          await app.run(`[...document.querySelectorAll('.main .fw[aria-expanded="false"]')].forEach((b) => b.click()); [...document.querySelectorAll('.main button')].filter((b) => /^Show \\d+ more$/.test(b.textContent.trim())).forEach((b) => b.click())`).catch(() => null);
        }
        let missing = (await wait(`!!document.querySelector(${J(row)})`)) ? null : "no row for the ask";
        const measured = await app
          .run(`(() => { const li = document.querySelector(${J(row)}); if (!li) return null; li.scrollIntoView({ block: 'center' }); const tick = li.querySelector('.apr, .mbi-tick'); return { text: li.innerText.replace(/\\s+/g, ' ').slice(0, 160), tick: tick ? { label: tick.getAttribute('aria-label') || tick.getAttribute('title'), disabled: tick.disabled } : null }; })()`)
          .catch(() => null);
        if (!missing && !measured?.tick) missing = "no tick on the row";
        await shoot(`inbox-row-${at}.png`, measured, missing);
      }

      // (b) The ask in the Inbox: the script folded, Approve on.
      if (SURFACES.includes("ask")) {
        await go({ kind: "needs", ask }, null);
        const missing = (await wait(`!!document.querySelector('.main.akv .akv-scb .btn.pri') && !!document.querySelector('.main.akv .akv-sc-s[data-slot="script"] .u-code-more button')`)) ? null : "no script card or bar";
        await app.run(`document.querySelector('.main.akv .akv-sc-s[data-slot="script"] .u-code-more')?.scrollIntoView({ block: 'center' })`).catch(() => null);
        await shoot(`ask-${at}.png`, await app.run(MEASURE(".main.akv")).catch(() => null), missing);
      }

      // (c) The card in the thread that proposed it.
      if (SURFACES.includes("thread-card")) {
        await go({ kind: "thread", id: thread }, where);
        const missing = (await wait(`!!document.querySelector('.ask-scp .akv-scb .btn.pri')`, 30_000)) ? null : "no script card in the thread";
        await app.run(`document.querySelector('.ask-scp .akv-scb')?.scrollIntoView({ block: 'end' })`).catch(() => null);
        await shoot(`thread-card-${at}.png`, await app.run(MEASURE(".ask-scp")).catch(() => null), missing);
      }
    }
  }
  const errors = app.said.filter((s) => s.level === "error" && !s.text.startsWith("[network]"));
  writeFileSync(join(out, "manifest.json"), J({ ask, thread, shots: manifest, errors }, null, 2));
  for (const [name, data] of images) console.log(`IMG:${name}:${data}`);
  console.log(`SHOTS ${manifest.length} pictures, ${manifest.filter((m) => m.missing).length} with something missing, ${errors.length} console errors`);
} finally {
  await app.close();
}
