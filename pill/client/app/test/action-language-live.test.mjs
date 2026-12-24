// The action language as a person watches it (AN-3, AN-4), against a real hub and the stand-in node: the live strip
// draws the command that runs and its Stop, never the harness's own plumbing running after it (demo/seed.mjs
// `plumbingAtWork`), and once the turn ends, what it left running is settled ("Ran Rust tests", no spinner); a
// subagent at work (`liveAgent`) whose call the node closes as its turn ends is drawn done with it; a run that is one
// action for a while (its own line, no fold) keeps that line open, its drawer and all, when it grows into a fold
// (`growingRun`); and the background group and a job's sheet draw a job's title in words when it says what the job
// does, and as code when it is the command.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lastAgent = `[...document.querySelectorAll('.th article.ag')].at(-1)`;
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");

// The demo's cloud sandboxes have no plugin here, so a sandbox job would fail at once. A stand-in plugin on the hub's
// PATH, put there once the seed has added the provider (whose `describe` it never answers), makes a sandbox that
// never comes up: the jobs it is asked for stay running, as long builds do (as test/action-language-shots.mjs does).
const PLUGIN_DIR = mkdtempSync(join(tmpdir(), "al-live-plugin-"));
process.env.PATH = `${PLUGIN_DIR}:${process.env.PATH ?? ""}`;
const plugIn = () => {
  // Each one it starts says its process id, so the test can end it (`exec` keeps the id).
  writeFileSync(join(PLUGIN_DIR, "pill-sandbox-boat"), `#!/bin/sh\necho $$ >> '${join(PLUGIN_DIR, "pids")}'\nexec sleep 3600\n`);
  chmodSync(join(PLUGIN_DIR, "pill-sandbox-boat"), 0o755);
};
/** The stand-in plugin gone again: the next hub seeds its provider as the demo always does. */
const unplug = () => rmSync(join(PLUGIN_DIR, "pill-sandbox-boat"), { force: true });
/** Every stand-in plugin process ended and its folder gone, whatever a test left behind. */
after(() => {
  const pids = join(PLUGIN_DIR, "pids");
  if (existsSync(pids)) {
    for (const pid of readFileSync(pids, "utf8").split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 1)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
  rmSync(PLUGIN_DIR, { recursive: true, force: true });
});
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
/** A command to the hub from a thread's seat; a refusal is its answer, never a throw. */
const asThread = (hub, name, args, thread) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub, "--as-thread-id", thread], { stdio: ["ignore", "pipe", "pipe"] }).toString());
  } catch (e) {
    return { ok: false, refused: `${e.stdout ?? ""}${e.stderr ?? ""}`.slice(0, 500) };
  }
};

async function threadWith(app, title, text) {
  const made = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(title)}, harness: "claude-code" }).answer`);
  assert.equal(made.ok, true, J(made));
  const thread = made.output.row.id;
  await app.until(`!!__pill.the().row('thread', ${J(thread)})`);
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!document.querySelector('#th-title')`, 15_000);
  const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(thread)}, text: ${J(text)} }).answer`);
  assert.equal(sent.ok, true, J(sent));
  return thread;
}

/**
 * Every Stop drawn in the thread's pane, by where it stands: the composer's, the live strip's (`arun`, `tk`), or another.
 * A Stop is a button that says Stop (or Stopping) in its words or its label.
 */
const STOPS = `[...document.querySelectorAll('.app.r27>.th button')].filter((b) => b.getClientRects().length > 0 && /^Stop(ping)?( |$)/.test((b.getAttribute('aria-label') || b.textContent).trim())).map((b) => b.closest('form.comp') ? 'composer' : b.closest('.live .arun') ? 'arun' : b.closest('.live .tk') ? 'tk' : b.className)`;

/** Waits until the thread's turn has ended (a held turn is played for `LIVE_HOLD_MS`, 20 s). */
const ended = (app, thread) => app.until(`(() => { const r = __pill.the().row('thread', ${J(thread)}); return !!r && !r.turn && r.state !== 'running'; })()`, 60_000);

test("the live strip draws the running command and its Stop, never the plumbing; once the turn ends, the command is settled", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const thread = await threadWith(app, "Plumbing at work", "Show me plumbing at work");
    step("the plumbing is in: the strip still names the command");
    await app.until(`(__pill.the().thread(${J(thread)})?.pieces ?? []).some((p) => p.entry?.label === 'Waiting on the build')`, 30_000);
    await app.until(`[...document.querySelectorAll('.live .arun .one')].some((e) => e.textContent === 'Running Rust tests')`, 10_000);
    // A thread with a composer has one Stop, the composer's: the strip names the command and keeps no Stop of its own.
    await app.until(`!!document.querySelector('.app.r27>.th form.comp button[aria-label="Stop"]')`, 10_000);
    const strip = await app.run(`(() => { const l = document.querySelector('.live'); return { runs: [...l.querySelectorAll('.arun .one')].map((e) => e.textContent), stop: [...l.querySelectorAll('.arun button')].map((b) => b.textContent.trim()), stops: ${STOPS}, thinking: !!l.querySelector('.tk .pls') && l.querySelector('.tk .pls').textContent === 'Thinking', text: l.textContent }; })()`);
    assert.deepEqual(strip.runs, ["Running Rust tests"], J(strip));
    assert.deepEqual(strip.stop, [], J(strip));
    assert.deepEqual(strip.stops, ["composer"], `one Stop on screen, the composer's: ${J(strip)}`);
    assert.equal(strip.thinking, false, `no Thinking under a running command: ${J(strip)}`);
    assert.ok(!strip.text.includes("Waiting on the build"), `the plumbing is never the live end: ${J(strip)}`);

    step("the run's line counts no plumbing; opened, the plumbing waits folded at its foot");
    const fold = `${lastAgent}.querySelector('.btw:not(.btw-one) .wkh .fold')`;
    // The command still running counts (it is what the run does); the plumbing never does.
    assert.equal(await app.run(`${fold}.querySelector('.wkt').textContent`), "Read a file, ran tests");
    await app.run(`${fold}.click()`);
    await app.until(`!!${lastAgent}.querySelector('.btw .wl > .al-int')`, 5_000);
    const opened = await app.run(`(() => { const a = ${lastAgent}; return { lines: [...a.querySelectorAll('.btw .wl > .al:not(.al-int) .alt')].map((e) => e.textContent.trim()), internal: a.querySelector('.btw .wl > .al-int .alt')?.textContent, closed: a.querySelector('.btw .wl > .al-int > .alh')?.getAttribute('aria-expanded'), nested: !!a.querySelector('.btw .wl-int') }; })()`);
    assert.deepEqual(opened.lines.at(-1), "Read blocks.ts", J(opened));
    assert.ok(!opened.lines.includes("Waiting on the build") && !opened.lines.includes("Running Rust tests"), J(opened));
    assert.deepEqual([opened.internal, opened.closed, opened.nested], ["1 internal step", "false", false], J(opened));

    step("the turn ends with the command never returned: it is settled, no spinner left (AN-4)");
    await ended(app, thread);
    await app.until(`!document.querySelector('.live .arun')`, 10_000);
    await app.until(`!${lastAgent}.querySelector('.run.mv')`, 10_000);
    // Open (or still open), the run says the command in the past tense, its plumbing too.
    await app.run(`(() => { const f = ${fold}; if (f && f.getAttribute('aria-expanded') !== 'true') f.click(); return true; })()`);
    await app.until(`!!${lastAgent}.querySelector('.btw .wl > .al-int')`, 5_000);
    await app.run(`(() => { const h = ${lastAgent}.querySelector('.btw .wl > .al-int > .alh'); if (h && h.getAttribute('aria-expanded') !== 'true') h.click(); return true; })()`);
    await app.until(`!!${lastAgent}.querySelector('.btw .wl-int .alt')`, 5_000);
    const settled = await app.run(`(() => { const a = ${lastAgent}; return { line: a.querySelector('.btw .wkh .wkt')?.textContent, lines: [...a.querySelectorAll('.btw .wl > .al:not(.al-int) .alt')].map((e) => e.textContent.trim()), internal: [...a.querySelectorAll('.btw .wl-int .alt')].map((e) => e.textContent.trim()), spinners: a.querySelectorAll('.run.mv').length, running: a.querySelectorAll('[data-state="running"]').length, strip: !!document.querySelector('.live .arun') }; })()`);
    assert.equal(settled.line, "Read a file, ran tests", J(settled));
    assert.ok(settled.lines.includes("Ran Rust tests"), J(settled));
    // The command's line no longer runs (the thought's own heading, "Running the tests", is the agent's words, kept).
    assert.ok(!settled.lines.includes("Running Rust tests"), J(settled));
    assert.deepEqual(settled.internal, ["Waited on the build"], J(settled));
    assert.deepEqual([settled.spinners, settled.running, settled.strip], [0, 0, false], J(settled));
  } finally {
    await app.close();
  }
});

test("a thread with no composer (a helper) keeps the live strip's Stop beside the running command", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const parent = await threadWith(app, "Helper's parent", "Hello");
    await ended(app, parent);
    const made = JSON.parse(execFileSync(HUB, ["cmd", "thread.create", J({ project: null, title: "Plumbing in a helper", harness: "claude-code", parent: { thread: parent, as: "helper" } }), "--data", app.hub]).toString());
    const helper = made?.result?.output?.row?.id ?? made?.output?.row?.id ?? null;
    assert.ok(helper, `made a helper: ${J(made).slice(0, 500)}`);
    await app.until(`!!__pill.the().row('thread', ${J(helper)})`);
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(helper)} } })`);
    await app.until(`!!document.querySelector('#th-title')`, 15_000);
    step("the helper is read, never talked in: no composer");
    assert.equal(await app.run(`!!document.querySelector('.app.r27>.th form.comp')`), false, "a helper has no composer");
    const sent = asThread(app.hub, "thread.send", { thread: helper, text: "Show me plumbing at work" }, parent);
    assert.notEqual(sent.ok, false, J(sent));
    step("the command runs: the strip keeps its Stop, the one on screen");
    await app.until(`[...document.querySelectorAll('.live .arun .one')].some((e) => e.textContent === 'Running Rust tests')`, 30_000);
    const strip = await app.run(`(() => { const l = document.querySelector('.live'); return { stop: [...l.querySelectorAll('.arun button')].map((b) => b.textContent.trim()), stops: ${STOPS} }; })()`);
    assert.deepEqual(strip.stop, ["Stop"], J(strip));
    assert.deepEqual(strip.stops, ["arun"], J(strip));
    await ended(app, helper);
  } finally {
    await app.close();
  }
});

test("a subagent whose call the node closes as its turn ends is drawn done: no spinner, its last step in the past tense (AN-4)", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const thread = await threadWith(app, "Subagent at work", "Show me a subagent at work");
    step("while the turn runs, the card runs");
    const card = `${lastAgent}?.querySelector('.hb.sab')`;
    await app.until(`${card}?.getAttribute('data-state') === 'running' && !!${card}.querySelector('.run.mv')`, 30_000);
    await app.until(`${card}?.querySelector('.hb-l')?.textContent === 'Read src/part4.rs'`, 15_000);
    step("the node closes the subagent's call as done just before the turn ends: the card is drawn done");
    await ended(app, thread);
    await app.until(`${card}?.getAttribute('data-state') === 'done'`, 10_000);
    const done = await app.run(`(() => { const a = ${lastAgent}; const c = a.querySelector('.hb.sab'); return { state: c.getAttribute('data-state'), spinners: a.querySelectorAll('.run.mv').length, last: c.querySelector('.hb-l')?.textContent, name: c.querySelector('.hb-w b')?.textContent, strip: !!document.querySelector('.live .arun') }; })()`);
    assert.deepEqual(done, { state: "done", spinners: 0, last: "Read src/part4.rs", name: "Map the module", strip: false }, J(done));
  } finally {
    await app.close();
  }
});

test("a running job's title is drawn in words when it says what the job does, as code when it is the command (Tray, sheet)", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const thread = await threadWith(app, "Background jobs", "Look at the gateway");
    await ended(app, thread);
    const provider = (rows(app.hub, "workspace")[0]?.sandbox_providers ?? [])[0]?.id ?? null;
    assert.ok(provider, "the demo seeds a sandbox provider");
    plugIn();
    step("two jobs start in the background: one well known, one a script");
    const ids = [];
    for (const command of ["CARGO_BUILD_JOBS=1 cargo test -p pill-hub --lib", "./scripts/release-notes.sh --draft"]) {
      const out = asThread(app.hub, "job.start", { thread, command, sandbox: { upload: false, provider } }, thread);
      const id = out?.result?.output?.row?.id ?? out?.output?.row?.id ?? null;
      assert.ok(id, `job.start taken: ${J(out).slice(0, 400)}`);
      ids.push(id);
    }
    for (let i = 0; i < 30 && !rows(app.hub, "job").filter((j) => ids.includes(j.id)).every((j) => j.state === "running" || j.placement); i++) await sleep(500);

    step("the background group: words for the test run, code for the script");
    await app.until(`!!document.querySelector('.tray .tray-h')`, 20_000);
    await app.run(`(() => { const h = document.querySelector('.tray .tray-h'); if (h.getAttribute('aria-expanded') !== 'true') h.click(); return true; })()`);
    await app.until(`document.querySelectorAll('.tray .tray-r .tray-1').length >= 2`, 10_000);
    const tray = await app.run(`(() => [...document.querySelectorAll('.tray .tray-r .tray-1')].map((e) => ({ name: e.textContent, code: e.classList.contains('code'), font: getComputedStyle(e).fontFamily, title: e.getAttribute('title') })))()`);
    const named = tray.find((r) => r.name === "Run Rust tests for pill-hub");
    const raw = tray.find((r) => r.name === "./scripts/release-notes.sh --draft");
    assert.ok(named && raw, J(tray));
    assert.deepEqual([named.code, raw.code], [false, true], J(tray));
    assert.notEqual(named.font, raw.font, `prose and code read in different faces: ${J(tray)}`);
    assert.equal(raw.title, "./scripts/release-notes.sh --draft");

    step("the test run's sheet: its title in words, its command whole as code");
    // Opened from its row in the group, which opens what its line in the flow opens: the job's sheet.
    await app.run(`[...document.querySelectorAll('.tray .tray-r')].find((r) => r.querySelector('.tray-1')?.textContent === 'Run Rust tests for pill-hub').click()`);
    await app.until(`!!document.querySelector('.job-sheet .u-code')`, 10_000);
    const sheet = await app.run(`(() => { const s = document.querySelector('.job-sheet'); const h = s.querySelector('.u-sheet-h :first-child'); const c = s.querySelector('.u-code'); return { title: h?.textContent.trim(), titleFont: h ? getComputedStyle(h).fontFamily : '', command: c?.textContent.trim(), codeFont: getComputedStyle(c.querySelector('code, pre') ?? c).fontFamily }; })()`);
    assert.equal(sheet.title, "Run Rust tests for pill-hub", J(sheet));
    assert.ok(sheet.command.includes("CARGO_BUILD_JOBS=1 cargo test -p pill-hub --lib"), J(sheet));
    assert.notEqual(sheet.titleFont, sheet.codeFont, J(sheet));
  } finally {
    unplug();
    await app.close();
  }
});

test("a run of one action keeps its opened line, drawer and all, when it grows into a fold", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    await threadWith(app, "Growing run", "Show me a growing run");
    step("one action: its own line, no fold");
    const one = `${lastAgent}?.querySelector('.btw.btw-one .wl.wl-one > .al')`;
    await app.until(`!!${one} && ${one}.querySelector('.alt').textContent.trim() === 'Read blocks.ts'`, 30_000);
    assert.equal(await app.run(`!!${lastAgent}.querySelector('.btw .wkh')`), false, "no fold around one action");
    step("the reader opens it");
    await app.run(`${one}.querySelector('.alh').click()`);
    await app.until(`${one}?.hasAttribute('data-open') && !!${one}.querySelector('.ald-lead, .ald-s, .ald-out')`, 10_000);
    await app.run(`window.__line = ${one}; true`);
    step("the run grows: a fold, open, the same line still open with its drawer");
    await app.until(`!!${lastAgent}.querySelector('.btw .wkh .fold')`, 20_000);
    const grown = await app.run(`(() => { const a = ${lastAgent}; const f = a.querySelector('.btw .wkh .fold'); const line = [...a.querySelectorAll('.btw .wl > .al')].find((l) => l.querySelector('.alt')?.textContent.trim() === 'Read blocks.ts'); return { expanded: f.getAttribute('aria-expanded'), same: line === window.__line, open: line?.hasAttribute('data-open') ?? false, drawer: !!line?.querySelector('.ald'), one: !!a.querySelector('.btw-one') }; })()`);
    assert.deepEqual(grown, { expanded: "true", same: true, open: true, drawer: true, one: false }, J(grown));
    step("folded by the reader: it goes");
    await app.run(`${lastAgent}.querySelector('.btw .wkh .fold').click()`);
    await app.until(`${lastAgent}.querySelector('.btw .wkh .fold').getAttribute('aria-expanded') === 'false' && !${lastAgent}.querySelector('.btw .wl')`, 5_000);
  } finally {
    await app.close();
  }
});
