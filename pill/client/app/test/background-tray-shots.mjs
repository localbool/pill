#!/usr/bin/env node
// The background group's one line, as a contact sheet (UI Quality Gate, layer 3): Desktop (1440x900, mouse), Tablet
// (834x1194, finger) and Phone (390x844, finger), in Dark (ink) and Light (paper). Each frame plays the turn that waits
// on its background group (demo/seed.mjs `backgroundWait`) in a thread with a composer and, beside it, in a helper
// thread with none, and shoots: (b) one sub-agent holding the turn with one beside it, "Waiting on 2 in the
// background", folded and opened; (d) the helper thread's line with its Stop beside it; (c) the first done and the turn
// going on, "1 in the background" with the live strip; and (a) the turn over with the second still running, "Waiting on
// 1 in the background" and nothing above the hairline.
//
// Each shot is the thread's foot and what is above it (the pane's width, its last 420px), drawn at 1x as WebP, so the
// whole sheet fits in a job's output; `--pack` prints it there as one base64 tar (between BEGIN and END lines).
//
//   CHROME=/path/to/chrome node test/background-tray-shots.mjs --out /tmp/bt-shots [--stamp "<branch> <sha>"] [--pack]

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { FOOT } from "./background-tray-foot.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/bt-shots");
const STAMP = arg("--stamp", "");
const PACK = argv.includes("--pack");
/** The most base64 a job's output keeps of the sheet, with room for the rest of what the job says. */
const BUDGET = 440_000;
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const ASK = "Show me a background wait";
const cmd = (hub, name, args, as = null) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub, ...(as ? ["--as-thread-id", as] : [])], { stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 }).toString());
  } catch (e) {
    return { ok: false, refused: `${e.stdout ?? ""}${e.stderr ?? ""}`.slice(0, 500) };
  }
};
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];

const app = await openApp({ width: 1440, height: 900, hover: true, scale: 1 });
const base = `http://127.0.0.1:${app.port}/`;
const manifest = { stamp: STAMP, shots: [], notes: [] };

let touched = false;
async function frame(f, mode) {
  if (!f.finger && touched) {
    await app.renew();
    touched = false;
  }
  await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.finger });
  if (f.finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    touched = true;
  }
  await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
}
const go = async (id) => {
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
  await app.until(`!!document.querySelector('#th-title') && __pill.the().row('thread', ${J(id)})?.title === document.querySelector('#th-title')?.textContent`, 15_000).catch(() => app.until(`!!document.querySelector('#th-title')`, 10_000));
};
const settle = () => app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);

/** The pane's last 420px (its foot and the live end above it), as WebP at two qualities. */
const CLIP = `(() => {
  const th = document.querySelector('section.th') ?? document.querySelector('.th');
  const r = (th ?? document.body).getBoundingClientRect();
  const x = Math.max(0, Math.floor(r.left)), w = Math.min(innerWidth, Math.ceil(r.right)) - x;
  const bottom = Math.min(innerHeight, Math.ceil(r.bottom));
  const h = innerWidth <= 600 ? bottom : Math.min(420, bottom);
  return { x, y: bottom - h, width: w, height: h, pointer: matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine' };
})()`;
let n = 0;
async function shot(state, f, theme, expect) {
  await settle();
  await sleep(500);
  const clip = await app.run(CLIP);
  const facts = await app.run(FOOT);
  const file = `${String(++n).padStart(2, "0")}-${state}-${f.name}-${theme}`;
  for (const [q, tag] of [[62, "hi"], [38, "lo"]]) {
    const g = await app.send("Page.captureScreenshot", { format: "webp", quality: q, clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 } });
    writeFileSync(join(OUT, `${file}.${tag}.webp`), Buffer.from(g.data, "base64"));
  }
  const bad = [];
  for (const [k, v] of Object.entries(expect)) if (J(facts[k]) !== J(v)) bad.push(`${k}: ${J(facts[k])} (wanted ${J(v)})`);
  manifest.shots.push({ file, state, viewport: `${f.width}x${f.height}`, pointer: clip.pointer, theme, line: facts.line, waiting: facts.waiting, le: facts.le, live: facts.live, rows: facts.rows.map((r) => r.slice(0, 2)), stop: facts.stop, bad });
  console.log(`shot: ${file}${bad.length ? `  MISMATCH ${bad.join("; ")}` : ""}`);
}

for (const [mode, theme] of MODES) {
  for (const f of FRAMES) {
    await frame(f, mode);
    const made = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(`Background wait ${f.name} ${theme}`)}, harness: "claude-code" }).answer`);
    if (!made.ok) throw new Error(J(made));
    const thread = made.output.row.id;
    const parent = madeId(cmd(app.hub, "thread.create", { project: null, title: `Plan the release ${f.name} ${theme}`, harness: "claude-code" }));
    const helper = parent ? madeId(cmd(app.hub, "thread.create", { project: null, title: "Check the release notes", harness: "claude-code", parent: { thread: parent, as: "helper" } })) : null;
    if (!helper) manifest.notes.push(`${f.name}-${theme}: no helper thread`);
    await app.until(`!!__pill.the().row('thread', ${J(thread)})`);
    await go(thread);
    const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(thread)}, text: ${J(ASK)} }).answer`);
    if (!sent.ok) throw new Error(J(sent));
    if (helper) {
      let s = cmd(app.hub, "thread.send", { thread: helper, text: ASK }, parent);
      if (s?.ok === false) s = cmd(app.hub, "thread.send", { thread: helper, text: ASK });
      if (s?.ok === false) manifest.notes.push(`${f.name}-${theme}: the helper was not sent: ${J(s).slice(0, 300)}`);
    }

    // (b) Held by one, one beside it: folded, then opened.
    await app.until(`(${FOOT}).line === 'Waiting on 2 in the background'`, 30_000).catch(() => manifest.notes.push(`${f.name}-${theme}: never 'Waiting on 2'`));
    await shot("b-waiting-2-folded", f, theme, { line: "Waiting on 2 in the background", waiting: true, le: [], live: [], said: 1 });
    await app.run(`document.querySelector('.tray .tray-h')?.click()`);
    await app.until(`(${FOOT}).rows.length === 2`, 5_000).catch(() => manifest.notes.push(`${f.name}-${theme}: the group did not open`));
    await shot("b-waiting-2-open", f, theme, { line: "Waiting on 2 in the background", rows: [["Map the module", "Waiting on it", "Map the module, Sub-agent, Waiting on it"], ["Audit the tests", "Running", "Audit the tests, Sub-agent, Running"]] });

    // (d) The helper thread: no composer, its Stop beside the line.
    if (helper) {
      await go(helper);
      await app.until(`(${FOOT}).line === 'Waiting on 2 in the background' && !!(${FOOT}).stop`, 15_000).catch(() => manifest.notes.push(`${f.name}-${theme}: the helper's line or Stop never came`));
      await shot("d-helper-stop", f, theme, { line: "Waiting on 2 in the background", waiting: true, le: [], live: [] });
      await go(thread);
    }

    // (c) The first done, the turn going on.
    await app.until(`(${FOOT}).line === '1 in the background' && (${FOOT}).live.length > 0`, 45_000).catch(() => manifest.notes.push(`${f.name}-${theme}: never '1 in the background' with the live strip`));
    await shot("c-cleared-1", f, theme, { line: "1 in the background", waiting: false, le: [], said: 1 });

    // (a) The turn over, the second still running.
    await app.until(`!__pill.the().row('thread', ${J(thread)})?.turn && (${FOOT}).line === 'Waiting on 1 in the background'`, 60_000).catch(() => manifest.notes.push(`${f.name}-${theme}: never at rest on 'Waiting on 1'`));
    await shot("a-rest-waiting-1", f, theme, { line: "Waiting on 1 in the background", waiting: true, le: [], live: [], said: 1 });
  }
}

writeFileSync(join(OUT, "manifest.json"), `${J(manifest, null, 1)}\n`);
if (STAMP) writeFileSync(join(OUT, "STAMP"), `${STAMP}\n`);
console.log(`MANIFEST ${J(manifest)}`);
console.log(`shots: ${n} in ${OUT}; mismatches: ${manifest.shots.filter((s) => s.bad.length).length}; notes: ${manifest.notes.length}`);

if (PACK) {
  // The higher quality while the sheet fits, else the lower, else the lower for as many as fit (Dark, then Light).
  const files = manifest.shots.map((s) => s.file);
  const size = (tag, list) => list.reduce((a, f) => a + statSync(join(OUT, `${f}.${tag}.webp`)).size, 0);
  let tag = size("hi", files) * 1.37 < BUDGET ? "hi" : "lo";
  let list = files;
  while (list.length && size(tag, list) * 1.37 >= BUDGET) list = list.slice(0, -1);
  const dropped = files.filter((f) => !list.includes(f));
  const names = list.map((f) => `${f}.${tag}.webp`);
  const tar = execFileSync("tar", ["-C", OUT, "-cf", "-", "manifest.json", ...names], { maxBuffer: 64 << 20 });
  console.log(`PACK quality=${tag} files=${names.length} dropped=${J(dropped)} bytes=${tar.length}`);
  console.log("BEGIN-BT-SHOTS");
  const b64 = tar.toString("base64");
  for (let i = 0; i < b64.length; i += 4096) console.log(b64.slice(i, i + 4096));
  console.log("END-BT-SHOTS");
}
await app.close?.();
process.exit(0);
