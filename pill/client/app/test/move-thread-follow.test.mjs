// Move to follows the thread (waves/active #30753; T11 with OPT-1's follow, as a moved View's): a real hub and a real
// Chrome, the page's feed through the latency proxy (latency-proxy.mjs) so a `thread.move` can be held or refused.
// Picking a place in the thread's Move to window moves it at once and takes the screen with it, over the same history
// entry: the thread stays open (the same pane, never mounted again) at its address in the new place, the rail and the
// sidebar are that place's with the thread current, and the toast says "Moved to <place>" with Undo and no Open.
//
//   Desktop (1440x900):
//   1. Home → a project; 2. a project → another; 3. a project → Home.
//   4. Undo while the screen still shows the thread where it went: the screen goes back with it, "Moved back to …", no Open.
//   5. Undo from another screen: the thread goes back where it was, the screen stays put, and "Moved back to …" offers Open.
//   6. A move held, then refused: the screen follows at once, and goes back with the thread once refused, said as a fault.
//   7. A move held, then refused after the screen went elsewhere: the screen is left where it is.
//   Tablet (834x1194, a finger) and phone (390x844, a finger):
//   8. Home → a project: the address is the thread's in the project, the thread stays open with the drawer shut, and
//      Back never lands on the address the thread had before (the entry was written over): the phone's header Back (the
//      app's one Back, #31374) says "Back to Home" and steps to Home's list, the tablet's browser Back to Home.
//
//   Continue in <place>? (#30792), desktop:
//   9. A thread that ended any other way is never asked (checked in 1); one stopped before it finished is, once moved:
//      its last message shown, Resend last message sends it again as it was, and the sheet closes.
//   10. Resume where left off sends "Resume where you left off."; 11. Not now sends nothing.
//   12. A refused move of a stopped thread: back where it was, and never asked.
//   The stopped threads are made first, each sent its message and stopped from the page while the stand-in node is
//   fresh (each holds its turn open until stopped), then handed out one per test.
//   13. Undo while the question is up: put away, the screen back where the thread was, nothing sent (#31550 M7).
//   14. Undo refused while the screen follows the thread back: forward again to where it went, said as a fault.
//   Tablet and phone (in 8): asked too, its actions 44px under a finger, full width with the primary on top on a phone.
//
// `MOVE_SHOTS=<folder>`: Dark and Light pictures of each width just after a Home thread is moved into a project (the
// phone's with its drawer open too), for Step 3's visual audit; left out, none are taken.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp, synced } from "./browser.mjs";
import { createLatencyProxy } from "./latency-proxy.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const SHOTS = process.env.MOVE_SHOTS ? resolve(process.env.MOVE_SHOTS) : "";
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (what) => console.log(`step: ${what}`);

/** The hub's own program, never blocking: the proxy's held frames are timers in this process. */
const hubCli = (hub, args) =>
  new Promise((done) => {
    execFile(HUB, [...args, "--data", hub], { maxBuffer: 64 << 20 }, (err, stdout, stderr) => {
      try {
        done(JSON.parse(String(stdout)));
      } catch {
        done({ ok: false, error: String(stderr || err?.message || "").slice(0, 400) });
      }
    });
  });
const hubCmd = (hub, name, args) => hubCli(hub, ["cmd", name, J(args)]);
const hubRows = async (hub, kind) => {
  const out = await hubCli(hub, ["get", "rows", J({ kind })]);
  return Array.isArray(out?.result) ? out.result.map((r) => r.row) : [];
};
const madeId = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? out?.result?.row?.id ?? out?.row?.id ?? null;

/** A thread's address in a place: a project's, or Home's (`null`). */
/** A place's own screen (its sidebar's, nothing open): `#/p/<project>/`, or Home's `#/`. */
const placeAt = (project) => (project ? `#/p/${encodeURIComponent(project)}/` : "#/");
const threadAt = (project, id) => (project ? `#/p/${encodeURIComponent(project)}/t/${encodeURIComponent(id)}` : `#/t/${encodeURIComponent(id)}`);

let app;
let proxy;
/** The seeded projects the moves go between: `{ id, name }`. */
let A;
let B;
let made = 0;

/** The page through the proxy, at an address, once its copy has caught up. */
async function load(hash = "#/", mode = "ink") {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${proxy.port}/?mode=${mode}${hash}` });
  await app.until(`location.port === ${J(String(proxy.port))} && typeof __pill !== 'undefined' && !!document.querySelector('.scr.app') && __pill.the().status.caughtUp && !document.querySelector('.scr.app.isync') && document.querySelector('.scr.app').dataset.mode === ${J(mode)}`, 60_000);
}

/** The page at a width, with a mouse or a finger, loaded again at Home. */
async function at(width, height, finger, mode = "ink") {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
  await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await load("#/", mode);
  if (finger) assert.equal(await app.run(`matchMedia('(any-hover: none) and (pointer: coarse)').matches`), true, `${width}: a touch screen`);
}

/** A new thread made on the hub, Home's or a project's, once the page holds it. */
async function thread(project) {
  const title = `Follow the move ${++made}`;
  const out = await hubCmd(app.hub, "thread.create", { title, harness: "claude-code", ...(project ? { project } : {}) });
  const id = madeId(out);
  assert.ok(id, `thread.create: ${J(out).slice(0, 400)}`);
  await synced(app, id);
  return { id, title };
}

/** The hub's own word on where a thread is: its project, or null for Home. */
const hubProject = async (id) => (await hubRows(app.hub, "thread")).find((t) => t.id === id)?.project ?? null;
async function hubSays(id, project, ms = 10_000) {
  const end = Date.now() + ms;
  let now;
  while ((now = await hubProject(id)) !== project && Date.now() < end) await sleep(100);
  assert.equal(now, project, `the hub has ${id} in ${project ?? "Home"}`);
}

/**
 * Opens a thread from its place's own screen, as a person does (an entry of its own, opened from that place), and
 * keeps its pane and the history's length to hold the move to.
 */
async function openIn(project, t) {
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "none" } })`);
  await app.until(`location.hash === ${J(placeAt(project))}`, 10_000);
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(t.id)} } })`);
  await app.until(`location.hash === ${J(threadAt(project, t.id))} && document.querySelector('.th #th-title')?.textContent.includes(${J(t.title)}) && !!document.querySelector('.th header [aria-label=More]')`, 20_000);
  await app.run(`(window.__pane = document.querySelector('.th'), window.__hlen = history.length, true)`);
}

/** Opens the thread's Move to from its More and picks a place by its name. */
async function moveTo(name) {
  await app.run(`document.querySelector('.th header [aria-label=More]').click()`);
  await app.until(`[...document.querySelectorAll('[role=menuitem]')].some((m) => m.textContent.trim() === 'Move to')`, 5_000);
  await app.run(`[...document.querySelectorAll('[role=menuitem]')].find((m) => m.textContent.trim() === 'Move to').click()`);
  const row = `[...document.querySelectorAll('.mvt-sheet button.mvt-r')].find((b) => b.querySelector('.mvt-n')?.textContent.trim() === ${J(name)})`;
  await app.until(`!!${row} && !${row}.disabled`, 10_000);
  await app.run(`${row}.click()`);
}

/** A toast action's own words: its full label where it draws one, never the key it says beside them (`<kbd>`). */
const ACT_LABEL = `((b) => (b.querySelector('.u-toast-a-full')?.textContent ?? [...b.childNodes].filter((n) => !(n.nodeType === 1 && n.matches('kbd, .u-toast-k'))).map((n) => n.textContent).join('')).trim())`;

/** The newest toast up for a thread (its title under the words): its words, tone and actions. */
const TOAST = (title, text) =>
  `[...document.querySelectorAll('.u-toast-item:not([data-leaving])')].filter((e) => e.querySelector('.u-toast-s')?.textContent.trim() === ${J(title)}${text ? ` && e.querySelector('.u-toast-t')?.textContent.trim().startsWith(${J(text)})` : ""}).at(-1)`;
const toastOf = (title, text) =>
  app.run(`(() => { const e = ${TOAST(title, text)}; if (!e) return null; return { text: e.querySelector('.u-toast-t').textContent.trim(), tone: e.querySelector('.u-toast-card')?.dataset.tone ?? '', acts: [...new Set([...e.querySelectorAll('.u-toast-a')].map(${ACT_LABEL}))] }; })()`);
async function toastSays(title, text, ms = 10_000) {
  await app.until(`!!${TOAST(title, text)}`, ms).catch(async () => assert.fail(`no toast "${text}" for ${title}: ${J(await app.run(`[...document.querySelectorAll('.u-toast-item:not([data-leaving])')].map((e) => e.textContent.trim())`))}`));
  return toastOf(title, text);
}
const pressIn = (title, text, label) => app.run(`[...(${TOAST(title, text)}).querySelectorAll('.u-toast-a')].find((b) => (${ACT_LABEL})(b) === ${J(label)}).click()`);

/** The screen as it stands: its address, the rail's current place, the column's place and current rows, the pane. */
const screen = (project, t) =>
  app.run(`(() => {
    const rail = ${project ? `document.querySelector('.rail [data-project=${J(project)}]')` : `document.querySelector('.rail .hmi[aria-label=Home]')`};
    const app = document.querySelector('.scr.app');
    return {
      hash: location.hash,
      rail: rail?.getAttribute('aria-current') ?? null,
      col: document.querySelector('.col')?.getAttribute('aria-label') ?? null,
      current: [...document.querySelectorAll('.col button.row[aria-current="true"]')].some((b) => b.textContent.includes(${J(t.title)})),
      open: document.querySelector('.th #th-title')?.textContent.includes(${J(t.title)}) ?? false,
      samePane: document.querySelector('.th') === window.__pane,
      entries: history.length - window.__hlen,
      drawer: app.classList.contains('side'),
      sheet: !!document.querySelector('.mvt-sheet button.mvt-r'),
    };
  })()`);

/** Waits for the address, then says the screen. */
async function landsAt(project, t, ms = 3_000) {
  const want = threadAt(project, t.id);
  await app.until(`location.hash === ${J(want)}`, ms).catch(async () => assert.fail(`not at ${want}: ${await app.run("location.hash")}`));
  // The rail and the column draw the new place on the next flush.
  await app.until(`(() => { const r = ${project ? `document.querySelector('.rail [data-project=${J(project)}]')` : `document.querySelector('.rail .hmi[aria-label=Home]')`}; return !r || r.getAttribute('aria-current') === 'page'; })()`, 3_000).catch(() => {});
  return screen(project, t);
}

/** Desktop: the screen follows the thread, whole. */
async function followed(project, name, t, s) {
  assert.equal(s.hash, threadAt(project, t.id), "the thread's address in its new place");
  assert.equal(s.rail, "page", `the rail's ${name} is current`);
  assert.equal(s.col, name, `the column is ${name}'s`);
  await app.until(`[...document.querySelectorAll('.col button.row[aria-current="true"]')].some((b) => b.textContent.includes(${J(t.title)}))`, 5_000).catch(async () => assert.fail(`${name}'s column lists the thread, current: ${J(await app.run(`[...document.querySelectorAll('.col button.row')].map((b) => [b.textContent.trim().slice(0, 40), b.getAttribute('aria-current')])`))}`));
  assert.ok(s.open && s.samePane, "the same pane, still open: never mounted again");
  assert.equal(s.entries, 0, "written over the same entry: no new one");
  assert.equal(s.sheet, false, "the window closed");
}


/** What asks the stand-in node for a turn played piece by piece and held open (demo/run.mjs `LIVE_ASK`). */
const LIVE_ASK = "show me live work";

/** The hub's row of a thread. */
const hubThread = async (id) => (await hubRows(app.hub, "thread")).find((x) => x.id === id) ?? {};

/** A new thread whose turn was stopped before it finished: sent a message, its turn held open, then interrupted. */
async function stoppedThread(project, text) {
  let last = null;
  // A stop landing while the node takes the message up can leave it queued (bugs/triage #42920): never one of those,
  // made afresh instead, so the pool holds only threads whose message is in the transcript.
  for (let fresh = 0; fresh < 3; fresh++) {
    const t = await thread(project);
    await openIn(project, t);
    // Sent from the thread as the member sends it, then stopped. The stand-in node's live work can finish its steps
    // before a press reaches it (the turn then ends `completed`): sent again until a stop lands.
    let how = "";
    let queued = 0;
    for (let i = 0; i < 4 && how !== "interrupted" && !queued; i++) {
      const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(t.id)}, text: ${J(text)} }).answer`);
      assert.equal(sent?.ok, true, `thread.send: ${J(sent)}`);
      how = await stopInPage(t, text);
      const page = await app.run(`((__pill.the().row('thread', ${J(t.id)})?.queued) ?? []).length`);
      queued = Math.max(page, ((await hubThread(t.id)).queued ?? []).length);
    }
    if (how === "interrupted" && !queued) return { ...t, said: text };
    last = { id: t.id, how, queued };
  }
  assert.fail(`never stopped before it finished, with nothing left queued: ${J(last)}`);
}

/**
 * The open thread's turn (its message `text`) taken up, then Stop pressed as soon as there is one, again if a press came
 * before the node took the turn up, until the turn has ended: how it ended (`interrupted` once a stop landed). Nothing
 * is left running for a later test.
 */
async function stopInPage(t, text) {
  const copy = `__pill.the().row('thread', ${J(t.id)})`;
  // Its turn taken up (the transcript's own copy of the message drawn, never a pending one, and the row running): the
  // node has the message out of the queue, so a press stops this turn and the end read after is this turn's.
  await app.until(`[...document.querySelectorAll('.th article.me[data-k]')].some((a) => a.textContent.includes(${J(text)})) && ((r) => !!r && r.state === 'running')(${copy})`, 30_000).catch(() => {});
  // Queued is not ended: its message still waits to be taken up.
  const ended = `((r) => !!r && !r.turn && r.state !== 'running' && r.state !== 'queued')(${copy})`;
  for (let i = 0; i < 60 && !(await app.run(ended)); i++) {
    // Stop by its name: the composer's icon-only Stop (`aria-label`) first, else any drawn, enabled Stop in the thread.
    await app.run(`(document.querySelector('.th form.comp button[aria-label="Stop"]:not(:disabled)') ?? [...document.querySelectorAll('.th button')].find((b) => (b.getAttribute('aria-label') || b.textContent).trim() === 'Stop' && !b.disabled && b.getClientRects().length > 0))?.click() ?? true`);
    await sleep(250);
  }
  await app.until(ended, 15_000).catch(async () => {
    const page = await app.run(`((r) => r && { state: r.state, turn: r.turn ?? null, last_turn: r.last_turn ?? null })(${copy})`);
    const hub = await hubThread(t.id);
    assert.fail(`never ended: page ${J(page)}, hub ${J({ state: hub.state, turn: hub.turn ?? null, last_turn: hub.last_turn ?? null })}`);
  });
  return app.run(`(${copy})?.last_turn?.how ?? ''`);
}

/** Stopped threads made while the stand-in node is fresh, each moved by one test (`stoppedNext`). */
const stoppedPool = [];
/** The next stopped Home thread, opened at Home, its last message drawn (as the member sees it before moving it). */
async function stoppedNext() {
  const t = stoppedPool.shift();
  assert.ok(t, "a stopped thread left in the pool");
  await openIn(null, t);
  // The transcript's own copy (`[data-k]`, read from the thread's turns, as Move to reads it), never a pending one.
  await app.until(`[...document.querySelectorAll('.th article.me[data-k]')].some((a) => a.textContent.includes(${J(t.said)}))`, 30_000).catch(async () =>
    assert.fail(`its last message never drawn: ${J(await app.run(`({ hash: location.hash, me: [...document.querySelectorAll('.th article.me')].map((a) => [a.dataset.k ?? a.dataset.pending ?? '', a.textContent.trim().slice(0, 60)]) })`))}`),
  );
  await app.until(`((r) => !!r && !r.turn && r.last_turn?.how === 'interrupted')(__pill.the().row('thread', ${J(t.id)}))`, 30_000);
  await app.run(`(window.__pane = document.querySelector('.th'), window.__hlen = history.length, true)`);
  return t;
}


/** The Continue sheet as drawn: its title, lead, preview and actions (in the order they stand, top to bottom, then left to right). */
const RS = `document.querySelector('.mvr-sheet')`;
const resumeSheet = () =>
  app.run(`(() => {
    const s = ${RS};
    if (!s) return null;
    const box = s.getBoundingClientRect();
    const buttons = [...s.querySelectorAll('.u-sheet-f .u-btn')].map((b) => { const r = b.getBoundingClientRect(); return { text: b.textContent.trim(), pri: b.classList.contains('pri'), h: Math.round(r.height), w: Math.round(r.width), top: Math.round(r.top), left: Math.round(r.left) }; });
    return { title: s.querySelector('.u-sheet-h h2, .u-sheet-h [id]')?.textContent.trim() ?? s.querySelector('.u-sheet-h')?.textContent.trim(), lead: s.querySelector('.mvr-lead')?.textContent.trim() ?? null, preview: s.querySelector('.mvr-txt')?.textContent.trim() ?? null, why: s.querySelector('.mvr-why')?.textContent.trim() ?? null, width: Math.round(box.width), buttons };
  })()`);
async function asked(name) {
  await app.until(`!!${RS} && ${RS}.querySelectorAll('.u-sheet-f .u-btn').length >= 2`, 10_000).catch(async () => assert.fail(`not asked to continue in ${name}: ${J(await app.run(`[...document.querySelectorAll('.u-sheet')].map((e) => e.className)`))}`));
  await sleep(250);
  const s = await resumeSheet();
  assert.equal(s.title, `Continue in ${name}?`, J(s));
  assert.equal(s.lead, "This thread was stopped before it finished.", J(s));
  return s;
}
const pressSheet = (label) => app.run(`[...${RS}.querySelectorAll('.u-sheet-f .u-btn')].find((b) => b.textContent.trim() === ${J(label)}).click()`);
const sheetGone = (ms = 5_000) => app.until(`!${RS}`, ms);
/** The sends (`thread.send`, `thread.send_attached`) the page made after the `n`th command. */
const sendsSince = (n, id) => proxy.commands.slice(n).filter((c) => (c.name === "thread.send" || c.name === "thread.send_attached") && c.args?.thread === id);

async function shot(name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await sleep(450);
  await app.shot(join(SHOTS, `${name}.png`));
  step(`picture: ${name}.png`);
}

// The app outlives `before`, whose own `t.signal` node:test never aborts, not even as the hook times out: the launch takes
// this one, aborted by `after`, which runs even then (browser-launch-cleanup.test.mjs).
const stop = new AbortController();
before(async () => {
  app = await openApp({ width: 1440, height: 900, signal: stop.signal });
  proxy = await createLatencyProxy(app.port);
  const projects = await hubRows(app.hub, "project");
  const named = (id) => ({ id, name: projects.find((p) => p.id === id)?.name ?? "" });
  [A, B] = app.world.projects.slice(0, 2).map(named);
  assert.ok(A?.name && B?.name, `two seeded projects: ${J([A, B])}`);
  await load();
  assert.ok(proxy.lines() >= 1, "the page's feed runs through the proxy");
  // Every stopped thread the tests move, made now, one at a time, each stopped before the next is sent.
  for (let i = 0; i < 10; i++) stoppedPool.push(await stoppedThread(null, `${LIVE_ASK}, then ship fix ${i + 1}`));
  await load();
});

after(async () => {
  await proxy?.close().catch(() => {});
  await app?.close();
  stop.abort();
});

test("1: desktop, Home → a project: at the thread's address in the project at once, the rail and column its own, the pane kept, Undo and no Open", async () => {
  const t = await thread(null);
  await openIn(null, t);
  await moveTo(A.name);
  const s = await landsAt(A.id, t);
  await followed(A.id, A.name, t, s);
  const said = await toastSays(t.title, `Moved to ${A.name}`);
  assert.deepEqual(said.acts, ["Undo"], `Undo, and no Open: ${J(said)}`);
  await shot("desktop-dark");
  await hubSays(t.id, A.id);
  await sleep(500);
  assert.equal(await app.run(`!!${RS}`), false, "a thread that was never stopped is not asked to continue");
  // The browser's Back steps to the screen the thread was opened from, never to its old address.
  await app.run("history.back()");
  await app.until(`location.hash !== ${J(threadAt(A.id, t.id))}`, 5_000);
  assert.notEqual(await app.run("location.hash"), threadAt(null, t.id), "Back never lands on the address it had");
});

test("2: desktop, a project → another: followed to the other", async () => {
  const t = await thread(A.id);
  await openIn(A.id, t);
  await moveTo(B.name);
  await followed(B.id, B.name, t, await landsAt(B.id, t));
  const said = await toastSays(t.title, `Moved to ${B.name}`);
  assert.deepEqual(said.acts, ["Undo"], J(said));
  await hubSays(t.id, B.id);
});

test("3: desktop, a project → Home: followed to Home", async () => {
  const t = await thread(A.id);
  await openIn(A.id, t);
  await moveTo("Home");
  await followed(null, "Home", t, await landsAt(null, t));
  const said = await toastSays(t.title, "Moved to Home");
  assert.deepEqual(said.acts, ["Undo"], J(said));
  await hubSays(t.id, null);
});

test("4: desktop, Undo on the thread where it went: the screen goes back with it at once, and no Open", async () => {
  const t = await thread(null);
  await openIn(null, t);
  await moveTo(A.name);
  await landsAt(A.id, t);
  await toastSays(t.title, `Moved to ${A.name}`);
  await pressIn(t.title, `Moved to ${A.name}`, "Undo");
  await followed(null, "Home", t, await landsAt(null, t, 1_000));
  const said = await toastSays(t.title, "Moved back to Home");
  assert.notEqual(said.tone, "fault", J(said));
  assert.deepEqual(said.acts, [], `no Open: the thread is open where it went back to: ${J(said)}`);
  await hubSays(t.id, null);
  assert.equal(await app.run("location.hash"), threadAt(null, t.id));
});

test("5: desktop, Undo from another screen: the thread goes back, the screen stays put, and the toast offers Open", async () => {
  const t = await thread(null);
  await openIn(null, t);
  await moveTo(A.name);
  await landsAt(A.id, t);
  await toastSays(t.title, `Moved to ${A.name}`);
  await hubSays(t.id, A.id);
  step("elsewhere: the project's Inbox");
  await app.run(`__pill.go({ project: ${J(A.id)}, screen: { kind: "needs" } })`);
  await app.until(`location.hash.startsWith(${J(`#/p/${A.id}/`)}) && !location.hash.includes('/t/')`, 5_000);
  const away = await app.run("location.hash");
  await pressIn(t.title, `Moved to ${A.name}`, "Undo");
  const said = await toastSays(t.title, "Moved back to Home");
  assert.deepEqual(said.acts, ["Open"], `Open, as the screen is elsewhere: ${J(said)}`);
  await hubSays(t.id, null);
  await sleep(300);
  assert.equal(await app.run("location.hash"), away, "the screen was not taken");
  await pressIn(t.title, "Moved back to Home", "Open");
  await app.until(`location.hash === ${J(threadAt(null, t.id))}`, 5_000);
});

test("6: desktop, a move held then refused: followed at once, then back with the thread, said as a fault", async () => {
  const t = await thread(null);
  await openIn(null, t);
  proxy.hold("thread.move", { delayMs: 1200, refuse: { reason: "That project takes no more threads" } });
  await moveTo(A.name);
  const cmd = await proxy.seen("thread.move");
  assert.equal(cmd.args?.thread, t.id, J(cmd));
  assert.equal(cmd.args?.project, A.id, J(cmd));
  const s = await landsAt(A.id, t, 1_000);
  assert.equal(cmd.refusedAt, undefined, "followed while it was on its way");
  await followed(A.id, A.name, t, s);
  const said = await toastSays(t.title, "Couldn't move this thread", 5_000);
  assert.equal(said.tone, "fault", J(said));
  assert.equal(said.text, "Couldn't move this thread. That project takes no more threads.", "one sentence, its stop given back");
  assert.deepEqual(said.acts, [], J(said));
  assert.ok(cmd.refusedAt && cmd.forwardedAt === undefined, `refused by the proxy, never sent: ${J(cmd)}`);
  await followed(null, "Home", t, await landsAt(null, t, 2_000));
  assert.equal(await hubProject(t.id), null, "the hub never moved it");
});

test("7: desktop, a move refused once the screen went elsewhere: the screen is left where it is", async () => {
  const t = await thread(null);
  await openIn(null, t);
  proxy.hold("thread.move", { delayMs: 1500, refuse: { reason: "That project takes no more threads. Choose another one." } });
  await moveTo(A.name);
  const cmd = await proxy.seen("thread.move");
  await landsAt(A.id, t, 1_000);
  await app.run(`__pill.go({ project: ${J(B.id)}, screen: { kind: "none" } })`);
  await app.until(`location.hash === ${J(placeAt(B.id))}`, 5_000);
  const said = await toastSays(t.title, "Couldn't move this thread", 5_000);
  assert.equal(said.tone, "fault", J(said));
  assert.equal(said.text, "Couldn't move this thread. That project takes no more threads. Choose another one.", "two sentences, one stop at the end");
  assert.ok(cmd.refusedAt, J(cmd));
  await sleep(400);
  assert.equal(await app.run("location.hash"), placeAt(B.id), "not taken back to the thread");
  assert.equal(await hubProject(t.id), null, "the hub never moved it");
});

test("9: desktop, a stopped thread moved: asked to continue there, and Resend last message sends it again as it was", async () => {
  const t = await stoppedNext();
  const text = t.said;
  await moveTo(A.name);
  // Followed (as 1 holds whole; the project's list is long by now, so the row may sit under its fold).
  const at9 = await landsAt(A.id, t);
  assert.ok(at9.rail === "page" && at9.open && at9.samePane && at9.entries === 0, J(at9));
  await hubSays(t.id, A.id);
  const s = await asked(A.name);
  assert.equal(s.preview, text, J(s));
  assert.deepEqual(s.buttons.map((b) => [b.text, b.pri]), [["Not now", false], ["Resume where left off", false], ["Resend last message", true]], J(s));
  await shot("desktop-resume-dark");
  const n = proxy.commands.length;
  await pressSheet("Resend last message");
  await sheetGone();
  const sent = sendsSince(n, t.id);
  assert.equal(sent.length, 1, J(sent));
  assert.equal(sent[0].name, "thread.send", J(sent));
  assert.equal(sent[0].args.text, text, "the same words");
  assert.equal(await app.run("location.hash"), threadAt(A.id, t.id), "still on the thread where it went");
  // Its words ask the stand-in node for work held open again: stopped here, so nothing runs on into later tests.
  await stopInPage(t, text);
});

test("10: desktop, Resume where left off sends the word to pick up where it stopped", async () => {
  const t = await stoppedNext();
  await moveTo(B.name);
  await landsAt(B.id, t);
  await asked(B.name);
  const n = proxy.commands.length;
  await pressSheet("Resume where left off");
  await sheetGone();
  const sent = sendsSince(n, t.id);
  assert.deepEqual(sent.map((c) => [c.name, c.args.text]), [["thread.send", "Resume where you left off."]], J(sent));
});

test("11: desktop, Not now closes the question and sends nothing", async () => {
  const t = await stoppedNext();
  await moveTo(A.name);
  await landsAt(A.id, t);
  await asked(A.name);
  const n = proxy.commands.length;
  await pressSheet("Not now");
  await sheetGone();
  await sleep(500);
  assert.deepEqual(sendsSince(n, t.id), [], "nothing sent");
  assert.equal(await app.run("location.hash"), threadAt(A.id, t.id));
});

test("12: desktop, a stopped thread's move refused: back where it was, and never asked", async () => {
  const t = await stoppedNext();
  proxy.hold("thread.move", { delayMs: 900, refuse: { reason: "That project takes no more threads" } });
  await moveTo(A.name);
  await landsAt(A.id, t, 1_000);
  await toastSays(t.title, "Couldn't move this thread", 5_000);
  await landsAt(null, t, 2_000);
  await sleep(600);
  assert.equal(await app.run(`!!${RS}`), false, "never asked after a refusal");
  assert.equal(await hubProject(t.id), null);
});

test("13: desktop, Undo while Continue is asked: the question put away, the screen back where the thread was, nothing sent", async () => {
  const t = await stoppedNext();
  await moveTo(A.name);
  await landsAt(A.id, t);
  await asked(A.name);
  const n = proxy.commands.length;
  await pressIn(t.title, `Moved to ${A.name}`, "Undo");
  await sheetGone(2_000);
  await landsAt(null, t, 1_000);
  await hubSays(t.id, null);
  await sleep(400);
  assert.deepEqual(sendsSince(n, t.id), [], "nothing sent");
  assert.equal(await app.run(`!!${RS}`), false, "not asked again");
});

test("14: desktop, Undo refused while the screen follows the thread back: forward again to where it went, said as a fault", async () => {
  const t = await thread(null);
  await openIn(null, t);
  await moveTo(A.name);
  await landsAt(A.id, t);
  await toastSays(t.title, `Moved to ${A.name}`);
  await hubSays(t.id, A.id);
  proxy.hold("thread.move", { delayMs: 900, refuse: { reason: "That place takes no more threads. Try again." } });
  await pressIn(t.title, `Moved to ${A.name}`, "Undo");
  const cmd = await proxy.seen("thread.move");
  assert.equal(cmd.args?.project, undefined, `the way back is Home's: ${J(cmd)}`);
  // Back at once with the thread, while the way back is on its way.
  await landsAt(null, t, 1_000);
  assert.equal(cmd.refusedAt, undefined, "followed back while it was on its way");
  // Refused: the thread stays where it went, and so does the screen.
  const FAULT = `[...document.querySelectorAll('.u-toast-item:not([data-leaving])')].find((e) => e.querySelector('.u-toast-t')?.textContent.trim().startsWith("Couldn't move this thread out") && e.querySelector('.u-toast-card')?.dataset.tone === 'fault')`;
  await app.until(`!!${FAULT}`, 5_000);
  assert.equal(await app.run(`${FAULT}.querySelector('.u-toast-t').textContent.trim()`), "Couldn't move this thread out. That place takes no more threads. Try again.", "two sentences, one stop at the end");
  const s = await landsAt(A.id, t, 2_000);
  assert.ok(s.open && s.samePane && s.entries === 0, J(s));
  assert.equal(await hubProject(t.id), A.id, "the hub keeps it where it went");
});

test("desktop, Light: the same move, for its picture (MOVE_SHOTS only)", { skip: !SHOTS && "no MOVE_SHOTS folder" }, async () => {
  await at(1440, 900, false, "paper");
  const t = await thread(null);
  await openIn(null, t);
  await moveTo(A.name);
  await followed(A.id, A.name, t, await landsAt(A.id, t));
  await toastSays(t.title, `Moved to ${A.name}`);
  await shot("desktop-light");
  await hubSays(t.id, A.id);
  const r = await stoppedNext();
  await moveTo(A.name);
  await landsAt(A.id, r);
  await asked(A.name);
  await shot("desktop-resume-light");
  await pressSheet("Not now");
  await sheetGone();
});

for (const [label, width, height] of [
  ["tablet", 834, 1194],
  ["phone", 390, 844],
]) {
  test(`8: ${label} (${width}x${height}, a finger), Home → a project: the thread stays open in the project, and Back never returns to its old address`, async () => {
    const phone = width <= 600;
    for (const mode of SHOTS ? ["ink", "paper"] : ["ink"]) {
      await at(width, height, true, mode);
      const t = await thread(null);
      await openIn(null, t);
      assert.equal((await screen(null, t)).drawer, false, "the thread is shown, the drawer shut");
      await moveTo(A.name);
      const s = await landsAt(A.id, t);
      assert.equal(s.hash, threadAt(A.id, t.id), J(s));
      assert.ok(s.open && s.samePane, `the same pane, still open: ${J(s)}`);
      assert.equal(s.drawer, false, "the drawer stays shut on the thread");
      assert.equal(s.entries, 0, "written over the same entry");
      if (!phone) assert.equal(s.rail, "page", `the rail's ${A.name} is current`);
      const said = await toastSays(t.title, `Moved to ${A.name}`);
      assert.deepEqual(said.acts, ["Undo"], J(said));
      await shot(`${label}-${mode === "ink" ? "dark" : "light"}`);
      await hubSays(t.id, A.id);
      // The phone's header Back is the app's one Back (#31374): a step back through the history, as the browser's.
      const bk = `document.querySelector('.th header .bk')`;
      if (phone) {
        step("phone: the header's Back says where it goes and steps to Home, never to #/t/<id>");
        assert.equal(await app.run(`${bk}?.getAttribute('aria-label')`), "Back to Home", "Back names where it goes");
        await app.run(`${bk}.click()`);
      } else {
        step(`${label}: the browser's Back steps to Home, never to #/t/<id>`);
        await app.run("history.back()");
      }
      await app.until(`location.hash !== ${J(threadAt(A.id, t.id))}`, 5_000);
      await sleep(200);
      const back = await app.run("location.hash");
      assert.notEqual(back, threadAt(null, t.id), "Back never lands on the address it had");
      assert.equal(back, "#/", "Back steps to the screen it was opened from");
      if (phone) {
        await app.until(`document.querySelector('.scr.app').classList.contains('side')`, 5_000);
        await app.until(`document.querySelector('.col')?.getAttribute('aria-label') === 'Home'`, 5_000).catch(async () => assert.fail(`Home's list: ${await app.run(`document.querySelector('.col')?.getAttribute('aria-label')`)}`));
        await shot(`phone-home-${mode === "ink" ? "dark" : "light"}`);
      }

      step(`${label}: a stopped thread asks to continue, its actions within a finger's reach`);
      const r = await stoppedNext();
      await moveTo(A.name);
      await landsAt(A.id, r);
      const q = await asked(A.name);
      assert.equal(q.buttons.length, 3, J(q));
      for (const b of q.buttons) assert.ok(b.h >= 44, `${b.text}: ${b.h}px tall under a finger`);
      if (phone) {
        const byTop = [...q.buttons].sort((a, b) => a.top - b.top);
        assert.equal(byTop[0].text, "Resend last message", `the primary on top: ${J(byTop)}`);
        for (const b of q.buttons) assert.ok(b.w >= q.width - 48, `${b.text}: full width (${b.w} of ${q.width})`);
      }
      await shot(`${label}-resume-${mode === "ink" ? "dark" : "light"}`);
      await pressSheet("Not now");
      await sheetGone();
    }
  });
}
