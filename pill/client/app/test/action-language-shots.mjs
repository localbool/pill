#!/usr/bin/env node
// The action language's contact sheet (UI Quality Gate, layer 3; Wave AN-3): every touched thread state at Desktop
// (1440x900, mouse), Tablet (834x1194, finger) and Phone (390x844, finger), in Dark (ink) and Light (paper). A turn
// told in the action language (demo/seed.mjs `actionLanguageWork`): its run folded to what it did by kind, a run of one
// action as its own line, a run of plumbing alone; the run opened with its icons, a task's chip from its tool id and
// its "N internal steps" closed and open; an action's drawer with a harness's boilerplate gone; the sub-agent's card
// and its run as a screen with its own steps and plumbing; live work's strip with plumbing running after its command;
// and tool calls in the background: their lines, their group opened and a sheet, titled by what they do.
//
//   CHROME=/path/to/chrome node test/action-language-shots.mjs --out /tmp/al-shots [--stamp "<branch> <sha>"]

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/al-shots");
const STAMP = arg("--stamp", "");
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
/** A command to the hub, as the member or (`as`) from a thread's seat; a refusal is its answer, never a throw. */
const cmd = (hub, name, args, as = null) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub, ...(as ? ["--as-thread-id", as] : [])], { stdio: ["ignore", "pipe", "pipe"] }).toString());
  } catch (e) {
    return { ok: false, refused: `${e.stdout ?? ""}${e.stderr ?? ""}`.slice(0, 500) };
  }
};

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];

// The demo's cloud sandboxes (boat.dev) have no plugin on this machine, so a sandbox job fails at once. A stand-in
// plugin on the hub's PATH, put there once the seed has added the provider (whose `describe` it never answers), makes
// a sandbox that never comes up: the jobs it is asked for stay running, as long builds do.
const PLUGIN_DIR = mkdtempSync(join(tmpdir(), "al-shots-plugin-"));
process.env.PATH = `${PLUGIN_DIR}:${process.env.PATH ?? ""}`;
const app = await openApp({ width: 1440, height: 900, hover: true });
const plugIn = () => {
  writeFileSync(join(PLUGIN_DIR, "pill-sandbox-boat"), "#!/bin/sh\nexec sleep 3600\n");
  chmodSync(join(PLUGIN_DIR, "pill-sandbox-boat"), 0o755);
};
const base = `http://127.0.0.1:${app.port}/`;
const manifest = { stamp: STAMP, surfaces: [], shots: [], notes: [] };

// A task to file, so the narrated "Filed task" line's chip resolves to a real one.
const outcome = rows(app.hub, "outcome").find((o) => o.title === "Companion app v1" && !o.parent) ?? rows(app.hub, "outcome").find((o) => !o.parent);
let task = null;
if (outcome) {
  const filed = cmd(app.hub, "item.file", { project: outcome.project, outcome: outcome.id, title: "Ship the action language", closes_on: { kind: "manual" } });
  task = filed?.result?.output?.item ?? null;
}
if (!task) manifest.notes.push("no outcome in the seed: the Filed task chip names a task that does not resolve");

/** A new thread at Home, sent `text`, waited on until its turn has ended. */
async function threadWith(title, text, waitEnd = true) {
  const made = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(title)}, harness: "claude-code" }).answer`);
  if (!made.ok) throw new Error(J(made));
  const id = made.output.row.id;
  await app.until(`!!__pill.the().row('thread', ${J(id)})`);
  // Opened first: a thread's pieces are held only once it is drawn.
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
  await app.until(`!!document.querySelector('#th-title')`, 15_000);
  const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(id)}, text: ${J(text)} }).answer`);
  if (!sent.ok) throw new Error(J(sent));
  if (waitEnd) {
    await app.until(`(__pill.the().thread(${J(id)})?.pieces ?? []).some((p) => p.entry?.text === 'All set.')`, 60_000);
    await app.until(`!__pill.the().row('thread', ${J(id)})?.turn && __pill.the().row('thread', ${J(id)})?.state !== 'running'`, 60_000);
  }
  return id;
}

const AL = await threadWith("Action language", `Show me the action language ${task ?? ""}`.trim());
// Tool calls in the background, the thread's own (`by` the thread: a member's never shows). A thread's command on its
// machine is asked of the member first, and a yes runs it as the member's; a cloud sandbox job of its own, sending no
// folder, runs unasked (`job::sandbox_unasked`), on the demo's sandbox provider. Their jobs are the lines, the group and
// the sheet: one titled by what it does (in words), one by its raw command (as code), and one that ended.
const jobs = [];
// The first ends at once (no plugin yet: "Failed in the background"); the stand-in plugin goes in; the other two run on.
const JOB_COMMANDS = ["set -euo pipefail\nnpm run build", "CARGO_BUILD_JOBS=1 cargo test -p pill-hub --lib", "./scripts/release-notes.sh --draft"];
const provider = (rows(app.hub, "workspace")[0]?.sandbox_providers ?? [])[0]?.id ?? null;
if (!provider) manifest.notes.push("no sandbox provider in the seed: no background jobs");
for (const [i, command] of (provider ? JOB_COMMANDS : []).entries()) {
  const out = cmd(app.hub, "job.start", { thread: AL, command, sandbox: { upload: false, provider } }, AL);
  const id = out?.result?.output?.row?.id ?? out?.output?.row?.id ?? null;
  if (id) jobs.push(id);
  else manifest.notes.push(`job.start not taken (${command.split("\n")[0]}): ${J(out).slice(0, 300)}`);
  if (i === 0) {
    for (let k = 0; k < 20 && id && rows(app.hub, "job").find((j) => j.id === id)?.state !== "failed"; k++) await sleep(250);
    plugIn();
  }
}
// Each job as the thread's job rows say it, once the hub has placed or ended it.
for (let i = 0; i < 30; i++) {
  const mine = rows(app.hub, "job").filter((j) => jobs.includes(j.id));
  if (mine.length === jobs.length && mine.every((j) => j.state !== "queued" || j.placement)) break;
  await sleep(500);
}
manifest.jobs = rows(app.hub, "job").filter((j) => jobs.includes(j.id)).map((j) => ({ id: j.id, command: j.command, state: j.state, by: j.by?.kind ?? null }));

let touched = false;
async function frame(f, mode, thread, run = null) {
  if (!f.finger && touched) {
    await app.renew();
    touched = false;
  }
  await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.finger });
  if (f.finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    touched = true;
  }
  await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)}${run ? `, run: ${J(run)}` : ""} } })`);
  await app.until(run ? `!!document.querySelector('.th-run-flow')` : `!!document.querySelector('#th-title') && !!document.querySelector('.th article.ag')`, 20_000);
  await sleep(900);
}

/** Two animation frames: what a press scrolls or keeps in place (`keepRowInPlace`) has settled. */
const settle = () => app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
/** The words drawn inside the viewport now, not the whole page's: a shot is checked against what it shows. */
const VISIBLE_TEXT = `(() => {
  const vw = innerWidth, vh = innerHeight, out = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    if (!t.textContent.trim()) continue;
    const el = t.parentElement;
    if (!el || el.closest('[hidden], [aria-hidden="true"] .sr, .sr')) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue;
    const g = document.createRange(); g.selectNodeContents(t);
    if ([...g.getClientRects()].some((r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw)) out.push(t.textContent);
  }
  return out.join(' ').replace(/\\s+/g, ' ');
})()`;

let n = 0;
async function shot(surface, f, theme, words = []) {
  await settle();
  await sleep(400);
  const file = `${String(++n).padStart(3, "0")}-${surface}-${f.name}-${theme}.png`;
  await app.shot(join(OUT, file));
  const facts = await app.run(`(() => ({ pointer: matchMedia('(pointer: coarse)').matches ? '(pointer: coarse)' : '(pointer: fine)', text: ${VISIBLE_TEXT} }))()`);
  const said = words.filter((w) => facts.text.includes(w));
  manifest.shots.push({ file, surface, viewport: `${f.width}x${f.height}`, pointer: facts.pointer, theme, words: said, missing: words.filter((w) => !said.includes(w)), middot: facts.text.includes("·") });
  if (!manifest.surfaces.includes(surface)) manifest.surfaces.push(surface);
  console.log(`shot: ${file}`);
}

const turnOf = `[...document.querySelectorAll('.th article.ag')].find((a) => a.textContent.includes('Reads, edits and tests are done'))`;
const center = async (sel) => {
  await settle();
  const ok = await app.run(`(() => { const e = ${sel}; e?.scrollIntoView({ block: 'center' }); return !!e; })()`);
  await settle();
  return ok;
};
const click = async (sel) => {
  const ok = await app.run(`(() => { const e = ${sel}; if (!e) return false; e.click(); return true; })()`);
  await settle();
  return ok;
};
const firstFold = `${turnOf}?.querySelector('.btw:not(.btw-one):not([data-internal]) .wkh .fold')`;

for (const [mode, theme] of MODES) {
  for (const f of FRAMES) {
    // 1. Folded: the run's line by kind, the one-action run as its line, plumbing alone as its own fold, the sub-agent.
    await frame(f, mode, AL);
    await center(`${turnOf}?.querySelector('.btw')`);
    await shot("work-folded", f, theme, ["Read 4 files, edited 2 files, ran tests", "Posted to waves/active", "2 internal steps", "Audit the summaries"]);

    // 2. Opened: icons by kind, the task's chip, "1 internal step"... closed, then open.
    await click(firstFold);
    await app.until(`!!${turnOf}?.querySelector('.btw .wl .al-int')`, 10_000).catch(() => manifest.notes.push(`${f.name}-${theme}: no internal steps row`));
    await sleep(800);
    await center(`${turnOf}?.querySelector('.btw .wl')`);
    await shot("work-expanded", f, theme, ["Read blocks.ts", "Filed task", "internal steps"]);
    await click(`${turnOf}?.querySelector('.btw .wl .al-int > .alh')`);
    await center(`${turnOf}?.querySelector('.btw .wl .al-int')`);
    await shot("work-internal-open", f, theme, ["Loaded the Pill tools", "Renewed the claim"]);

    // 3. A drawer: "Ran node tests", its command, no harness boilerplate.
    await click(`[...${turnOf}.querySelectorAll('.btw .wl > .al > .alh')].find((b) => b.textContent.includes('Ran node tests'))`);
    await app.until(`!![...${turnOf}.querySelectorAll('.ald-cmd')].length`, 10_000).catch(() => manifest.notes.push(`${f.name}-${theme}: drawer did not load`));
    await center(`${turnOf}?.querySelector('.ald-cmd')`);
    await shot("action-drawer", f, theme, ["node --test test/action-language.test.mjs"]);

    // 4. Plumbing alone, opened directly to its steps: its own frame, the drawer above folded away, so the press's
    // keep-in-place has nothing else to hold.
    await frame(f, mode, AL);
    await click(`${turnOf}?.querySelector('.btw[data-internal] .wkh .fold')`);
    await app.until(`!!${turnOf}?.querySelector('.btw[data-internal] .wl')`, 5_000).catch(() => manifest.notes.push(`${f.name}-${theme}: internal steps did not open`));
    await center(`${turnOf}?.querySelector('.btw[data-internal]')`);
    await shot("internal-only-open", f, theme, ["2 internal steps", "Waited on the build"]);

    // 5. Background: its lines in the flow, its group opened, and a job's sheet.
    if (jobs.length) {
      await frame(f, mode, AL);
      await center(`[...document.querySelectorAll('.th .bgl')].at(-1)`);
      await shot("background-lines", f, theme, ["Started in the background: Run Rust tests for pill-hub", "Failed in the background: Build the web app"]);
      if (await click(`document.querySelector('.tray .tray-h[aria-expanded="false"]')`)) {
        await sleep(500);
        await center(`document.querySelector('.tray')`);
        await shot("background-tray", f, theme, ["Run Rust tests for pill-hub", "./scripts/release-notes.sh --draft"]);
      } else manifest.notes.push(`${f.name}-${theme}: no background group to open`);
      if (await click(`[...document.querySelectorAll('.th .bgl .act-b')].find((b) => b.textContent.includes('Run Rust tests'))`)) {
        await sleep(900);
        await shot("job-sheet", f, theme, ["Run Rust tests for pill-hub", "cargo test -p pill-hub --lib"]);
        await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      } else manifest.notes.push(`${f.name}-${theme}: no background line to open`);
    }

    // 6. The sub-agent's run as a screen: its steps by kind, its plumbing tucked away.
    await frame(f, mode, AL, "run_al1");
    await shot("run-screen-folded", f, theme, ["Read a file, searched, ran tests"]);
    await click(`document.querySelector('.th-run-flow .btw .wkh .fold')`);
    await sleep(500);
    await click(`document.querySelector('.th-run-flow .al-int > .alh')`);
    await center(`document.querySelector('.th-run-flow .btw')`);
    await shot("run-screen-open", f, theme, ["Read blocks.ts", "1 internal step", "Loaded the file tools"]);
  }
}

// 7. Live work: the strip draws the command that runs and its Stop, never the plumbing running after it
// (`plumbingAtWork`, held open). One per frame, each a fresh live turn, shot once the plumbing is in.
for (const [mode, theme] of MODES) {
  for (const f of FRAMES) {
    const live = await threadWith(`Live ${f.name} ${theme}`, "Show me plumbing at work", false);
    await app.until(`(__pill.the().thread(${J(live)})?.pieces ?? []).some((p) => p.entry?.label === 'Waiting on the build')`, 30_000).catch(() => manifest.notes.push(`${f.name}-${theme}: the plumbing never came`));
    await frame(f, mode, live);
    await app.until(`[...document.querySelectorAll('.live .arun .one')].some((e) => e.textContent === 'Running Rust tests')`, 15_000).catch(() => manifest.notes.push(`${f.name}-${theme}: no live command drawn`));
    await center(`document.querySelector('.live')`);
    await shot("live-strip", f, theme, ["Running Rust tests", "Stop"]);
    const strip = await app.run(`document.querySelector('.live')?.textContent ?? ''`);
    if (strip.includes("Waiting on the build") || /Thinking/.test(strip)) manifest.notes.push(`${f.name}-${theme}: the live strip said ${J(strip)}`);
  }
}

writeFileSync(join(OUT, "manifest.json"), `${J(manifest, null, 1)}\n`);
if (STAMP) writeFileSync(join(OUT, "STAMP"), `${STAMP}\n`);
console.log(`shots: ${n} in ${OUT}`);
await app.close?.();
process.exit(0);
