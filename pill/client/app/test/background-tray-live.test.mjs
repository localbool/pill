// The background group's one line as a person watches it, against a real hub and the stand-in node (demo/seed.mjs
// `backgroundWait`): a turn held by one sub-agent with another beside it says "Waiting on 2 in the background" once,
// in the group, with no line at the live end and no Thinking; once the first is done the group says "1 in the
// background" and the live strip is back; once the turn ends, the second still running, "Waiting on 1 in the
// background", and still no line above the hairline. A helper thread (no composer) keeps its Stop beside the line.
// Opening or reloading a thread that already waits says nothing (the pane's baseline, once its rows are in); a change
// seen live after it still is said.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { FOOT } from "./background-tray-foot.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const ASK = "Show me a background wait";
const step = (what) => console.log(`step: ${what}`);

/** A command to the hub, as the member or (`as`) from a thread's seat; a refusal is its answer, never a throw. */
const cmd = (hub, name, args, as = null) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub, ...(as ? ["--as-thread-id", as] : [])], { stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 }).toString());
  } catch (e) {
    return { ok: false, refused: `${e.stdout ?? ""}${e.stderr ?? ""}`.slice(0, 800) };
  }
};
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;

/** What the app's announcer says politely now. */
const SAID = `document.querySelector('[data-announcer=polite]')?.textContent.trim() ?? null`;

/** The announcer stays empty for `ms` (read every 100ms); what it said otherwise, for the failure. */
async function saysNothingFor(app, ms) {
  const heard = await app.run(`new Promise((done) => {
    const heard = [];
    const t0 = performance.now();
    const look = () => {
      const now = ${SAID};
      if (now) heard.push(now);
      if (performance.now() - t0 >= ${ms}) done(heard);
      else setTimeout(look, 100);
    };
    look();
  })`);
  assert.deepEqual(heard, [], `nothing said for ${ms}ms: ${J(heard)}`);
}

/** Reloads the page and waits for the app to be up again (the old page is marked, so the wait never passes on it). */
async function reload(app) {
  await app.run(`(window.__beforeReload = true, location.reload(), true)`).catch(() => {});
  await app.until(`!window.__beforeReload && typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
}

async function openThread(app, id) {
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
  await app.until(`!!document.querySelector('#th-title')`, 15_000);
}

test("one line for the background group: waiting on 2, then 1 beside the turn, then waiting on 1 at rest", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Background wait", harness: "claude-code" }).answer`);
    assert.equal(made.ok, true, J(made));
    const thread = made.output.row.id;
    await app.until(`!!__pill.the().row('thread', ${J(thread)})`);
    await openThread(app, thread);
    const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(thread)}, text: ${J(ASK)} }).answer`);
    assert.equal(sent.ok, true, J(sent));

    step("1. one sub-agent holds the turn, one runs beside it: one line, nothing at the live end, no Thinking");
    await app.until(`(${FOOT}).line === 'Waiting on 2 in the background'`, 30_000);
    let f = await app.run(FOOT);
    assert.equal(f.waiting, true, J(f));
    assert.equal(f.groups, 1, J(f));
    assert.equal(f.icons, 1, `one icon on the line, the chevron: ${J(f)}`);
    assert.deepEqual(f.le, [], `no line of its own at the live end: ${J(f)}`);
    assert.deepEqual(f.live, [], `no live strip while the turn waits on the group: ${J(f)}`);
    assert.equal(f.said, 1, `the wait is said once: ${J(f)}`);
    assert.equal(f.stop, null, "a thread with a composer has its Stop there");
    // No live region in the group (ui-sdk keeps one live behind a modal): the app's one announcer says the wait.
    assert.equal(await app.run(`document.querySelectorAll('.th .th-foot [role], .th .th-foot [aria-live]').length`), 0);
    // Said once the count has rested a moment (`TRAY_SAY_MS`): the two sub-agents started together are said as one.
    await app.until(`document.querySelector('[data-announcer=polite]')?.textContent.trim() === 'Waiting on 2 in the background'`, 5_000);
    await app.run(`document.querySelector('.th .tray .tray-h').click()`);
    await app.until(`(${FOOT}).rows.length === 2`, 5_000);
    f = await app.run(FOOT);
    assert.deepEqual(f.rows.map((r) => r.slice(0, 2)), [["Map the module", "Waiting on it"], ["Audit the tests", "Running"]], J(f));
    assert.equal(f.rows[0][2], "Map the module, Sub-agent, Waiting on it");

    step("2. the first is done, the turn goes on: '1 in the background', and the live strip is back");
    await app.until(`(${FOOT}).line === '1 in the background'`, 45_000);
    f = await app.run(FOOT);
    assert.equal(f.waiting, false, J(f));
    assert.deepEqual(f.le, [], J(f));
    assert.ok(f.live.length >= 1, `the live strip resumes: ${J(f)}`);
    assert.equal(f.said, 1, J(f));
    assert.deepEqual(f.rows.map((r) => r.slice(0, 2)), [["Audit the tests", "Running"]], "the group stays open as it was left");

    step("3. the turn ends with the second still running: 'Waiting on 1 in the background', nothing above the hairline");
    await app.until(`!__pill.the().row('thread', ${J(thread)})?.turn && (${FOOT}).line === 'Waiting on 1 in the background'`, 60_000);
    f = await app.run(FOOT);
    assert.equal(f.waiting, true, J(f));
    assert.deepEqual(f.le, [], `no at-rest line in the flow: ${J(f)}`);
    assert.deepEqual(f.live, [], J(f));
    assert.equal(f.said, 1, J(f));
    assert.equal(await app.run(`document.querySelector('.th .th-foot .tray-n')?.hasAttribute('role')`), false);
  } finally {
    await app.close();
  }
});

test("opening or reloading a thread that already waits says nothing; a change seen live still is said", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Background wait, opened again", harness: "claude-code" }).answer`);
    assert.equal(made.ok, true, J(made));
    const thread = made.output.row.id;
    await app.until(`!!__pill.the().row('thread', ${J(thread)})`);
    await openThread(app, thread);
    const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(thread)}, text: ${J(ASK)} }).answer`);
    assert.equal(sent.ok, true, J(sent));
    await app.until(`(${FOOT}).line === 'Waiting on 2 in the background'`, 30_000);
    // The seed holds this wait for 25s (`BACKGROUND_WAIT_HOLD_MS`): steps 1 and 2 (two reloads and 2s of silence each)
    // fit well inside it, and step 2 also takes the wait already over ("1 in the background", not a wait: unsaid too),
    // so a slow runner never times out on it. A stale device copy reopened is held off by `trayReadyOf` (`live`), unit-tested.
    const t0 = Date.now();

    step("1. a fresh page, at Home: the thread opened while it already waits says nothing");
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await reload(app);
    assert.equal(await app.run(SAID), "", "a fresh page has said nothing");
    await openThread(app, thread);
    await app.until(`(${FOOT}).line === 'Waiting on 2 in the background'`, 15_000);
    await saysNothingFor(app, 2_000);

    step("2. reloaded on the thread: says nothing again");
    await reload(app);
    await app.until(`/^(Waiting on 2|1) in the background$/.test((${FOOT}).line ?? '')`, 15_000);
    await saysNothingFor(app, 2_000);
    console.log(`steps 1-2 took ${Date.now() - t0}ms of the 25s hold`);

    step("3. what changes live is said: '1 in the background' is not a wait; 'Waiting on 1' once the turn ends");
    await app.until(`(${FOOT}).line === '1 in the background'`, 45_000);
    assert.equal(await app.run(SAID), "", "no longer waiting: the line says so, unsaid");
    await app.until(`(${FOOT}).line === 'Waiting on 1 in the background'`, 60_000);
    await app.until(`${SAID} === 'Waiting on 1 in the background'`, 5_000);
  } finally {
    await app.close();
  }
});

test("a helper thread, with no composer, has its Stop beside the waiting line, never inside it", async (t) => {
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  try {
    const parent = madeId(cmd(app.hub, "thread.create", { project: null, title: "Plan the release", harness: "claude-code" }));
    assert.ok(parent, "the parent thread");
    /** A helper of the parent, opened here, sent the turn that waits on its group from the parent's seat. */
    const helperWaiting = async (title) => {
      const made = cmd(app.hub, "thread.create", { project: null, title, harness: "claude-code", parent: { thread: parent, as: "helper" } });
      const helper = madeId(made);
      assert.ok(helper, `the helper thread: ${J(made)}`);
      // Opened by its id: its row comes once the pane watches it (no list here names a helper of an unopened parent).
      await openThread(app, helper);
      await app.until(`__pill.the().row('thread', ${J(helper)})?.title === ${J(title)}`, 15_000);
      let sent = cmd(app.hub, "thread.send", { thread: helper, text: ASK }, parent);
      if (sent?.ok === false) sent = cmd(app.hub, "thread.send", { thread: helper, text: ASK });
      assert.notEqual(sent?.ok, false, J(sent));
      await app.until(`(${FOOT}).line === 'Waiting on 2 in the background' && !!(${FOOT}).stop`, 30_000);
      return app.run(FOOT);
    };
    const f = await helperWaiting("Check the release notes");
    assert.equal(await app.run(`!!document.querySelector('.th .comp')`), false, "a helper thread has no composer");
    assert.deepEqual({ text: f.stop.text, inBar: f.stop.inBar, nested: f.stop.nested }, { text: "Stop", inBar: true, nested: false }, J(f));
    assert.deepEqual(f.live, [], J(f));
    assert.deepEqual(f.le, [], J(f));

    step("on a phone, with a finger: the Stop is 44px tall");
    await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    // The old page is marked before it reloads, so the wait never passes on it (its __pill and .col still there).
    await app.run(`(window.__beforeReload = true, location.reload(), true)`).catch(() => {});
    await app.until(`!window.__beforeReload && typeof __pill !== 'undefined' && !!document.querySelector('.col') && matchMedia('(pointer: coarse)').matches`, 30_000);
    const phone = await helperWaiting("Check the changelog");
    assert.ok(phone.stop.height >= 44, J(phone));
    assert.equal(phone.stop.nested, false, J(phone));
  } finally {
    await app.close();
  }
});
