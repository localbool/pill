// Sidebar sections (wave SB-WAIT-1), Settings → General, under a slow line (UI Quality Gate L2b): a real hub and a
// real Chrome, with the test's own proxy between them (latency-proxy.mjs) holding `member.set_ui_prefs` on its way to
// the hub, or refusing it.
//
//   0. At first: Working on, Waiting off, Hide snoozed off; nothing kept; no Waiting fold, Snoozed shown.
//   1. Waiting held 1000ms: on at once and never back; Home's Waiting fold comes mid-flight, closed, holding the two
//      threads a wake is set for (and the list no longer does); kept through a reload.
//   2. Working off, held 1000ms: Cobalt's Working fold goes mid-flight.
//   3. Hide snoozed held 1000ms: Home's Snoozed fold goes mid-flight; ⌘K still finds and opens the snoozed thread.
//   4. Waiting off, refused after 600ms: the switch goes back on, the refusal is said, the Waiting fold stays.
//   5. Settings' search finds each switch by its own words; all off again leaves nothing kept.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { createLatencyProxy } from "./latency-proxy.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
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
const hubCmd = async (hub, name, args) => {
  const out = await hubCli(hub, ["cmd", name, J(args)]);
  assert.notEqual(out?.ok, false, `${name}: ${J(out).slice(0, 600)}`);
  return out;
};
const made = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? null;
const hubRows = async (hub, kind) => {
  const out = await hubCli(hub, ["get", "rows", J({ kind })]);
  return Array.isArray(out?.result) ? out.result.map((r) => r.row) : [];
};

// ------------------------------------------------------------------ the page

/** A switch of "Sidebar sections" by its spoken name. */
const SW = (spoken) => `document.querySelector('section[aria-labelledby=us-ss] [role=switch][aria-label=${J(spoken)}]')`;
const TOASTS = `[...document.querySelectorAll('.u-toasts .u-toast-item:not([data-leaving]) .u-toast-t')].map((e) => e.textContent.trim()).filter(Boolean)`;
const WHERE = `(document.querySelector('.col.us-sidecol') ? 'settings' : document.querySelector('nav.col')?.getAttribute('aria-label') ?? null)`;
const FOLD = (name) => `document.querySelector('nav.col section.tfl[aria-label=${name}]')`;
const HAS = (name) => `!!${FOLD(name)}`;
/** The titles in the list itself (not a fold). */
const LIST = `[...document.querySelectorAll('nav.col li.trw')].filter((r) => !r.closest('section.tfl')).map((r) => r.textContent)`;
const inList = (title) => `${LIST}.some((t) => t.includes(${J(title)}))`;
const foldCount = (name) => `(${FOLD(name)}?.querySelector('.rc')?.textContent ?? null)`;
const PROBE = (spoken) =>
  `() => ({ where: ${WHERE}, sw: ${SW(spoken)}?.getAttribute('aria-checked') ?? null, working: ${HAS("Working")}, waiting: ${HAS("Waiting")}, waitingOpen: ${FOLD("Waiting")}?.querySelector('.fh')?.getAttribute('aria-expanded') ?? null, waitingN: ${foldCount("Waiting")}, snoozed: ${HAS("Snoozed")}, n: document.querySelectorAll('nav.col li.trw').length, waitsInList: ${inList("Juniper waits")}, toasts: ${TOASTS} })`;

const sampleAfter = (app, probe, action) =>
  app.run(`(() => {
    clearInterval(window.__smp?.tick);
    const probe = ${probe};
    const s = (window.__smp = { rows: [] });
    const take = () => { try { s.rows.push({ t: Date.now(), ...probe() }); } catch (e) { s.rows.push({ t: Date.now(), err: String(e) }); } };
    const at = Date.now();
    (${action})();
    s.tick = setInterval(take, 50);
    return at;
  })()`);
const stopSamples = (app) => app.run(`(() => { clearInterval(window.__smp?.tick); return window.__smp?.rows ?? []; })()`);
const brief = (rows) => J(rows.slice(0, 6));

let app;
let proxy;
let s;

const go = (project, screen = { kind: "none" }) => app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
async function openGeneral() {
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "general" } })`);
  await app.until(`!!${SW("Show waiting section")} && !${SW("Show waiting section")}.disabled`, 15_000);
}
const kept = async () => (await hubRows(app.hub, "member")).find((m) => m.id === app.me)?.ui_prefs;
const keptUntil = async (what, test, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const p = await kept();
    if (test(p)) return p;
    if (Date.now() > end) throw new Error(`the hub never kept ${what}: ${J(p)}`);
    await sleep(100);
  }
};
const noToasts = () => app.until(`${TOASTS}.length === 0`, 15_000);

/** Two Home threads a wake is set for (Waiting), one ready, one snoozed. */
async function seed(hub) {
  const cobalt = (await hubRows(hub, "project")).find((p) => p.name === "Cobalt")?.id;
  assert.ok(cobalt, "the demo's Cobalt");
  const id = async (name, args) => {
    const r = made(await hubCmd(hub, name, args));
    assert.ok(r, `${name} ${J(args)}`);
    return r;
  };
  const later = Date.now() + 7 * 86_400_000;
  const t = { ready: "Juniper ready", waits1: "Juniper waits one", waits2: "Juniper waits two", nap: "Juniper nap" };
  await id("thread.create", { title: t.ready, harness: "claude-code" });
  for (const title of [t.waits1, t.waits2]) {
    const waits = await id("thread.create", { title, harness: "claude-code" });
    await hubCmd(hub, "wake.set", { target: { kind: "thread", thread: waits }, due_at: later });
  }
  const nap = await id("thread.create", { title: t.nap, harness: "claude-code" });
  await hubCmd(hub, "thread.snooze", { thread: nap, until: later });
  return { cobalt, t };
}

// The app outlives `before`, whose own `t.signal` node:test never aborts, not even as the hook times out: the launch takes
// this one, aborted by `after`, which runs even then (browser-launch-cleanup.test.mjs).
const stop = new AbortController();
before(async () => {
  app = await openApp({ width: 1440, height: 900, listen: true, signal: stop.signal });
  s = await seed(app.hub);
  proxy = await createLatencyProxy(app.port);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${proxy.port}/` });
  await app.until(`location.port === ${J(String(proxy.port))} && typeof __pill !== 'undefined' && !!document.querySelector('.col') && __pill.the().status.caughtUp && !document.querySelector('.scr.app.isync')`, 60_000);
  assert.ok(proxy.lines() >= 1, "the page's feed runs through the proxy");
  app.me = await app.run(`__pill.the().until((s) => !!s.member).then((s) => s.member)`);
  assert.ok(app.me, "the page's member");
});

after(async () => {
  await proxy?.close().catch(() => {});
  await app?.close();
  stop.abort();
});

test("0: at first Working on, Waiting off, the rest on; nothing kept; no Waiting fold, Snoozed shown", async () => {
  await openGeneral();
  const look = await app.run(`(() => { const sec = document.querySelector('section[aria-labelledby=us-ss]'); return { h: sec.querySelector('h2').textContent, names: [...sec.querySelectorAll('.us-row-n')].map((e) => e.textContent.trim()), checked: [...sec.querySelectorAll('[role=switch]')].map((b) => b.getAttribute('aria-checked')) }; })()`);
  assert.deepEqual(look, { h: "Sidebar", names: ["Working", "Waiting", "Snoozed", "Settled outcomes", "Settled threads", "Settled discussions"], checked: ["true", "false", "true", "true", "true", "true"] }, J(look));
  const order = await app.run(`[...document.querySelectorAll('.us-page section.us-sec')].map((x) => x.dataset.secName)`);
  assert.equal(order[order.indexOf("Sidebar") + 1], "This device", J(order));
  assert.equal(await kept(), undefined, "nothing kept by default");
  await go(null);
  await app.until(`${WHERE} === 'Home' && ${HAS("Snoozed")} && ${inList(s.t.waits1)} && ${inList(s.t.waits2)}`, 15_000);
  assert.equal(await app.run(HAS("Waiting")), false, "no Waiting fold while it is off");
});

test("1: Waiting held 1000ms: on at once, never back; Home's Waiting fold comes mid-flight, closed, with both; kept through a reload", async () => {
  await openGeneral();
  proxy.hold("member.set_ui_prefs", { delayMs: 1000 });
  await sampleAfter(app, PROBE("Show waiting section"), `() => ${SW("Show waiting section")}.click()`);
  const cmd = await proxy.seen("member.set_ui_prefs");
  assert.deepEqual(cmd.args, { show_waiting_section: true }, J(cmd));
  await sleep(250);
  step("to Home while the command is held");
  await go(null);
  await app.until(`${WHERE} === 'Home' && ${HAS("Waiting")}`, 5_000);
  assert.equal(cmd.forwardedAt, undefined, "still held when Home draws its Waiting fold");
  await keptUntil("show_waiting_section", (p) => p?.show_waiting_section === true);
  await sleep(500);
  const rows = await stopSamples(app);
  assert.ok(cmd.forwardedAt - cmd.heldAt >= 980, `held ${cmd.forwardedAt - cmd.heldAt}ms`);
  const inSettings = rows.filter((r) => r.where === "settings" && r.sw !== null);
  assert.ok(inSettings.length >= 3, `sampled in Settings: ${inSettings.length}`);
  assert.deepEqual(inSettings.filter((r) => r.sw !== "true"), [], `the switch snapped back: ${brief(inSettings)}`);
  const home = rows.filter((r) => r.where === "Home" && r.waiting);
  assert.ok(home.filter((r) => r.t < cmd.forwardedAt).length >= 3, `Waiting drawn mid-flight: ${brief(rows.filter((r) => r.where === "Home"))}`);
  assert.deepEqual(home.filter((r) => r.waitingN !== "2" || r.waitingOpen !== "false" || r.waitsInList || !r.snoozed), [], `Waiting: 2, closed, out of the list, Snoozed kept: ${brief(home)}`);
  assert.deepEqual(await kept(), { show_waiting_section: true });

  step("open it: the two waiting threads, the ready one still in the list");
  await app.run(`${FOLD("Waiting")}.querySelector('.fh').click()`);
  await app.until(`${FOLD("Waiting")}.querySelectorAll('li.trw').length === 2`, 5_000);
  assert.ok(await app.run(inList(s.t.ready)), "the ready thread stays in the list");

  step("a reload: still on, the fold still there");
  await app.send("Page.navigate", { url: `http://127.0.0.1:${proxy.port}/?r=${Date.now()}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && __pill.the().status.caughtUp`, 60_000);
  await go(null);
  await app.until(`${WHERE} === 'Home' && ${HAS("Waiting")} && ${foldCount("Waiting")} === '2'`, 15_000);
  await openGeneral();
  assert.equal(await app.run(`${SW("Show waiting section")}.getAttribute('aria-checked')`), "true");
});

test("2: Working off, held 1000ms: Cobalt's Working fold goes mid-flight", async () => {
  await go(s.cobalt);
  await app.until(`${WHERE} === 'Cobalt' && document.querySelectorAll('nav.col li.trw').length > 0`, 15_000);
  const hadWorking = await app.run(HAS("Working"));
  await openGeneral();
  proxy.hold("member.set_ui_prefs", { delayMs: 1000 });
  await sampleAfter(app, PROBE("Show working section"), `() => ${SW("Show working section")}.click()`);
  const cmd = await proxy.seen("member.set_ui_prefs");
  assert.deepEqual(cmd.args, { hide_working_section: true }, J(cmd));
  await sleep(200);
  await go(s.cobalt);
  await app.until(`${WHERE} === 'Cobalt' && document.querySelectorAll('nav.col li.trw').length > 0`, 5_000);
  assert.equal(cmd.forwardedAt, undefined, "still held");
  await keptUntil("hide_working_section", (p) => p?.hide_working_section === true);
  await sleep(500);
  const rows = await stopSamples(app);
  assert.deepEqual(rows.filter((r) => r.where === "settings" && r.sw !== null && r.sw !== "false"), [], "the switch never snapped back");
  const cobalt = rows.filter((r) => r.where === "Cobalt" && r.n > 0);
  assert.ok(cobalt.filter((r) => r.t < cmd.forwardedAt).length >= 3, `Cobalt sampled mid-flight: ${brief(cobalt)}`);
  assert.deepEqual(cobalt.filter((r) => r.working), [], `Working showed (it had one: ${hadWorking}): ${brief(cobalt)}`);
  assert.deepEqual(await kept(), { show_waiting_section: true, hide_working_section: true });
});

test("3: Snoozed off, held 1000ms: Home's Snoozed fold goes mid-flight; ⌘K still finds and opens the snoozed thread", async () => {
  await openGeneral();
  proxy.hold("member.set_ui_prefs", { delayMs: 1000 });
  await sampleAfter(app, PROBE("Show snoozed threads"), `() => ${SW("Show snoozed threads")}.click()`);
  const cmd = await proxy.seen("member.set_ui_prefs");
  assert.deepEqual(cmd.args, { hide_snoozed_threads: true }, J(cmd));
  await sleep(200);
  await go(null);
  await app.until(`${WHERE} === 'Home' && ${HAS("Waiting")}`, 5_000);
  assert.equal(cmd.forwardedAt, undefined, "still held");
  await keptUntil("hide_snoozed_threads", (p) => p?.hide_snoozed_threads === true);
  await sleep(500);
  const rows = await stopSamples(app);
  assert.deepEqual(rows.filter((r) => r.where === "settings" && r.sw !== null && r.sw !== "false"), [], "the switch never snapped back");
  const home = rows.filter((r) => r.where === "Home" && r.waiting);
  assert.ok(home.filter((r) => r.t < cmd.forwardedAt).length >= 3, `Home sampled mid-flight: ${brief(home)}`);
  assert.deepEqual(home.filter((r) => r.snoozed), [], `Snoozed showed: ${brief(home)}`);
  assert.equal(await app.run(inList(s.t.nap)), false, "the snoozed thread is in no list");

  step("⌘K finds the snoozed thread and opens it");
  await app.run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }))`);
  await app.until(`!!document.querySelector('.pal input')`);
  await app.run(`(() => { const i = document.querySelector('.pal input'); i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${J(s.t.nap)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const HIT = `[...document.querySelectorAll('.pal .rr')].find((r) => r.querySelector('.rn')?.firstChild?.textContent === ${J(s.t.nap)})`;
  await app.until(`!!${HIT}`, 10_000).catch(async (e) => {
    throw new Error(`${e.message}: search showed ${J(await app.run(`[...document.querySelectorAll('.pal .rr .rn')].map((e) => e.textContent)`))}`);
  });
  await app.run(`${HIT}.click()`);
  await app.until(`!document.querySelector('.pal') && document.querySelector('#th-title')?.textContent === ${J(s.t.nap)}`, 15_000);
});

test("4: Waiting off, refused after 600ms: the switch goes back on, the refusal is said, the Waiting fold stays", async () => {
  await noToasts();
  await openGeneral();
  proxy.hold("member.set_ui_prefs", { delayMs: 600, refuse: { reason: "revoked member cannot update UI preferences" } });
  await sampleAfter(app, PROBE("Show waiting section"), `() => ${SW("Show waiting section")}.click()`);
  const cmd = await proxy.seen("member.set_ui_prefs");
  assert.deepEqual(cmd.args, { show_waiting_section: false });
  await app.until(`${SW("Show waiting section")}.getAttribute('aria-checked') === 'true' && ${TOASTS}.length > 0`, 10_000);
  await sleep(300);
  const rows = await stopSamples(app);
  assert.ok(cmd.refusedAt - cmd.heldAt >= 580, `refused after ${cmd.refusedAt - cmd.heldAt}ms`);
  const waited = rows.filter((r) => r.t < cmd.refusedAt - 20);
  assert.deepEqual(waited.filter((r) => r.sw !== "false"), [], `off while it waited: ${brief(waited)}`);
  const back = rows.filter((r) => r.t > cmd.refusedAt + 150);
  assert.ok(back.length > 0 && back.every((r) => r.sw === "true"), `back on once refused: ${brief(back)}`);
  assert.equal((await kept())?.show_waiting_section, true, "the hub never heard of it");
  await go(null);
  await app.until(`${WHERE} === 'Home' && ${HAS("Waiting")}`, 10_000);
});

test("5: Settings' search finds each switch by its own words; all off again leaves nothing kept", async () => {
  await openGeneral();
  const INPUT = `document.querySelector('.us-side input[aria-label="Search settings"]')`;
  const NAMES = `[...document.querySelectorAll('.us-side .us-side-row')].map((b) => b.querySelector('.us-side-t')?.textContent.trim())`;
  const SPOKEN = ["Show working section", "Show waiting section", "Show snoozed threads"];
  for (const [words, only] of [["waiting", "Show waiting section"], ["running", "Show working section"], ["snoozed", "Show snoozed threads"]]) {
    await app.run(`(() => { const i = ${INPUT}; i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${J(words)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await app.until(`${NAMES}.includes(${J(only)})`, 10_000);
    const names = await app.run(NAMES);
    assert.deepEqual(SPOKEN.filter((n) => names.includes(n)), [only], `${words}: ${J(names)}`);
  }
  await app.run(`(() => { const i = ${INPUT}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ''); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);

  step("all off again: nothing kept, the folds as at first");
  for (const [spoken, want] of [["Show working section", "true"], ["Show waiting section", "false"], ["Show snoozed threads", "true"]]) {
    await openGeneral();
    if ((await app.run(`${SW(spoken)}.getAttribute('aria-checked')`)) !== want) await app.run(`${SW(spoken)}.click()`);
    await app.until(`${SW(spoken)}.getAttribute('aria-checked') === ${J(want)} && ${SW(spoken)}.getAttribute('aria-busy') === null`, 10_000);
  }
  await keptUntil("nothing", (p) => p === undefined);
  await go(null);
  await app.until(`${WHERE} === 'Home' && ${HAS("Snoozed")} && !${HAS("Waiting")} && ${inList(s.t.waits1)}`, 15_000);

  const errors = app.said.filter((x) => (x.level === "error" && !x.text.startsWith("[network]")) || /PRIMITIVE_IN_EFFECT_CALLBACK|CLEANUP_IN_FORBIDDEN_SCOPE/.test(x.text));
  assert.deepEqual(errors, [], "no errors on the console");
});
