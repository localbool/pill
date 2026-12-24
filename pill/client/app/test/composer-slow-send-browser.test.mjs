// The composer's wiring on a real demo hub (thread/Composer.tsx, thread/slowSend.ts, thread/execLocation.ts): a
// project's New discussion says where its Hive runs, not where its tasks do; and a Home first message the hub does not
// answer (the hub paused, `SIGSTOP`, its socket still open) says nothing for 10s, then "still sending" calmly with the
// draft kept, then that the hub cannot be reached, and both clear once the hub answers (`SIGCONT`).
// Needs target/release/pill-hub and the stand-in node (`npm -C ../sync run stand-in`), CHROME, and Linux's /proc.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { hubPid } from "./hub-pid.mjs";

const J = JSON.stringify;
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub], { timeout: 30_000 }).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub], { timeout: 30_000 }).toString()).result.map((r) => r.row);
const step = (what) => console.log(`step: ${what}`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// The words slowSend.ts says (kept in step with it by composer-hive-target-slow-send.test.mjs).
const STILL_SENDING = "Taking longer than usual — still sending…";
const UNREACHED = "Can't reach the hub. Your message is kept.";

const CHIP = `document.querySelector('.comp .pkc.plc')`;
const STILL = `document.querySelector('.cmp .cmpw.cmpi')`;
const ALERT = `document.querySelector('.cmp .cmpw[data-refused]')`;
const shown = `(() => ({ still: ${STILL}?.textContent.trim() ?? null, alert: ${ALERT}?.textContent.trim() ?? null, chips: document.querySelectorAll('#msg .ich').length, line: __pill.the().status.line }))()`;

let app;
let project;
let home;

// The app outlives `before`, whose own `t.signal` node:test never aborts, not even as the hook times out: the launch takes
// this one, aborted by `after`, which runs even then (browser-launch-cleanup.test.mjs).
const stop = new AbortController();
before(async () => {
  app = await openApp({ width: 1440, height: 900, hover: true, signal: stop.signal });
  const nodes = rows(app.hub, "node");
  const studio = nodes.find((n) => n.name === "Studio server");
  const homeNode = nodes.find((n) => n.name === "Home server");
  assert.ok(studio && homeNode, "the demo's machines");
  const hive = rows(app.hub, "role").find((r) => r.project_role === "hive" && r.scope?.kind === "project");
  assert.ok(hive, "a project's Hive (by its project role)");
  project = hive.scope.project;
  home = rows(app.hub, "thread").find((t) => !t.project && !t.parent && !t.origin?.hidden && t.state !== "archived");
  assert.ok(home, "a Home thread to refer to");
  // Its tasks in Studio server's Isolated VM; its Hive on Home server; its discussions set nowhere of their own.
  assert.notEqual(cmd(app.hub, "project.set_target", { project, target: `vm:${studio.id}` }).ok, false);
  assert.notEqual(cmd(app.hub, "role.update", { role: hive.id, target: `node:${homeNode.id}` }).ok, false);
  assert.equal(rows(app.hub, "project").find((x) => x.id === project)?.discussion_target ?? null, null);
  await app.until(`__pill.the().status.caughtUp`, 30_000);
});

after(async () => {
  await app?.close();
  stop.abort();
});

async function newDiscussion() {
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "new" } })`);
  await app.until(`!!${CHIP} && !!document.querySelector('#msg')`, 20_000);
}

test("a project's New discussion: the place chip says Hive's machine (Home server), not the project's Isolated VM", async () => {
  await newDiscussion();
  await app.until(`/Home server/.test(${CHIP}.textContent)`, 15_000).catch(() => {});
  const chip = await app.run(`${CHIP}.textContent.trim()`);
  console.log(`chip=${J(chip)}`);
  assert.match(chip, /Home server/);
  assert.doesNotMatch(chip, /Isolated VM|Studio server/);
});

// Only a Home first message whose hub is not known to be set up waits on the hub before anything opens
// (Composer.tsx `atOnce`): a project's discussion, a model picked or a hub known ready opens its thread at once. A
// composer that opens while the hub is paused never hears `hub.status`, as when the hub stalls just as the app opens.
test("a slow first message while the hub is paused: nothing before 10s, still sending with the draft kept, then out of reach; cleared on the hub's answer", async () => {
  // Another screen first, so the New discussion's composer opens afresh (and asks `hub.status`) once the hub is paused.
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(home.id)} } })`);
  await app.until(`!!document.querySelector('.th #msg')`, 20_000);
  const pid = hubPid(app.hub);
  process.kill(pid, "SIGSTOP");
  let t0 = Date.now();
  try {
    step("the hub paused, its socket still open: Home's New discussion, a first message carrying a reference");
    await app.run(`__pill.go({ project: null, screen: { kind: "new" } })`);
    // Home's new thread is its own screen (App.tsx `section.th.fresh`, `#nt-t`): a composer of its own, opened afresh.
    await app.until(`!!document.querySelector('#nt-t') && !!document.querySelector('.th.fresh .comp #msg')`, 20_000).catch(async (e) => {
      const why = await app.run(`({ hash: location.hash, h1: document.querySelector('h1')?.textContent ?? null, fresh: !!document.querySelector('.th.fresh'), msg: document.querySelectorAll('#msg').length, line: __pill.the().status.line })`).catch(() => ({}));
      throw new Error(`${e.message}: ${J(why)}`);
    });
    const words = `Look at [[pill:ref:thread:${home.id}]] please`;
    await app.run(`(() => { const t = document.querySelector('#msg'); t.focus(); t.value = ${J(words)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
    await app.until(`document.querySelectorAll('#msg .ich').length === 1`, 10_000);
    assert.deepEqual(await app.run(`[!!${STILL}, !!${ALERT}]`), [false, false], "nothing said before the send");
    t0 = Date.now();
    await app.run(`document.querySelector('.comp').requestSubmit(); true`);

    step("before 10s: nothing said, the draft kept");
    await wait(8_000);
    const early = await app.run(shown);
    console.log(`at ${Date.now() - t0}ms: ${J(early)}`);
    assert.equal(early.still, null, "no still sending before 10s");
    assert.equal(early.alert, null, "no refusal before 10s");
    assert.equal(early.chips, 1, "the draft's reference chip is kept while it waits");

    step("at 10s: still sending, calmly, with the draft kept");
    await app.until(`!!${STILL} || !!${ALERT}`, 20_000);
    const at = Date.now() - t0;
    const slow = await app.run(shown);
    console.log(`still-sending path: at=${at}ms now.line=${slow.line} ${J(slow)}`);
    assert.ok(at >= 9_500, `said at ${at}ms, not before 10s`);
    assert.equal(slow.still, STILL_SENDING, `the line ${slow.line}: still sending, not a fault`);
    assert.equal(slow.alert, null, "no refusal while it is still sending");
    assert.equal(slow.chips, 1, "the draft's reference chip is kept");

    step("past 45s: the hub out of reach");
    await app.until(`!!${ALERT}`, 60_000);
    const at2 = Date.now() - t0;
    const gone = await app.run(shown);
    console.log(`unreached path: at=${at2}ms now.line=${gone.line} ${J(gone)}`);
    assert.equal(gone.alert, UNREACHED);
    assert.equal(gone.still, null, "still sending is gone once out of reach");
    assert.equal(gone.chips, 1, "the draft's reference chip is still kept");
  } finally {
    process.kill(pid, "SIGCONT");
  }

  step("the hub answers: both cleared");
  await app.until(`!${STILL} && !${ALERT}`, 60_000);
  console.log(`cleared at ${Date.now() - t0}ms: ${J(await app.run(`(() => ({ ...${shown}, why: document.querySelector('.comp .why')?.textContent ?? '', screen: __pill.the && location.hash }))()`))}`);
});
