// Whether the page keeps answering once a message is sent (#15020, #15067), for the record: the realistic workspace,
// a message sent as a person sends it, and for 10 s after it the page's event loop (a 50 ms timer's drift, the long
// tasks, the frames and resize callbacks it asks for) and the browser's own round trips to it (Runtime.evaluate every
// 100 ms; a full accessibility snapshot and a screenshot every 2 s, as a QA agent's snapshot reads it), each given up
// on after 3 s (10 s for a snapshot). Not a test.
//
//   A: a phone (390x844, a finger), Dark and Light, a plain message in a Home thread.
//   B: a desktop (1440x900) and a tablet (834x1194, a finger), `@Tester inspect the demo <run>` in Cobalt open
//      questions: a role tagged, its thread started and its card mounted in the thread.
//
// CHROME=… node test/post-send-probe.mjs [--runs 3] [--only A|B]
// Prints one `RUN {…}` line per run and a `SUMMARY {…}` line. Exits 1 when no run was made, the realistic threads
// never settled, or any run failed: not made (`error`), its message not the thread's last or no reply after it, its
// send not done in 10 s, a timer late by 250 ms or more, or a round trip given up on or refused. Exits 2 on a bad
// argument.

import { PHONE_MAX, openApp } from "./browser.mjs";

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const RUNS_ARG = arg("runs", "3");
const RUNS = Number(RUNS_ARG);
if (!Number.isInteger(RUNS) || RUNS <= 0) {
  console.error(`--runs: a whole number above 0, not ${J(RUNS_ARG ?? null)}`);
  process.exit(2);
}
const ONLY = arg("only", "");
if (ONLY !== "" && ONLY !== "A" && ONLY !== "B") {
  console.error(`--only: A or B, not ${J(ONLY ?? null)}`);
  process.exit(2);
}
const SEND_MS = 10_000;
const WINDOW_MS = 10_000;

/** In every document before the app's own: the event loop's drift, long tasks, frames and resize callbacks, counted. */
const BOOT = `(() => {
  const r = (window.__resp = { on: false, since: 0, maxLag: 0, lags250: 0, ticks: 0, long: 0, longMs: 0, longMax: 0, raf: 0, ro: 0, roEntries: 0, mo: 0 });
  let last = performance.now();
  const tick = () => {
    const now = performance.now();
    const lag = now - last - 50;
    if (r.on) { r.ticks++; if (lag > r.maxLag) r.maxLag = lag; if (lag >= 250) r.lags250++; }
    last = now;
    setTimeout(tick, 50);
  };
  setTimeout(tick, 50);
  try { new PerformanceObserver((l) => { if (!r.on) return; for (const e of l.getEntries()) { r.long++; r.longMs += e.duration; r.longMax = Math.max(r.longMax, e.duration); } }).observe({ type: 'longtask', buffered: false }); } catch {}
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (fn) => { if (r.on) r.raf++; return raf(fn); };
  const RO = window.ResizeObserver;
  window.ResizeObserver = class extends RO { constructor(cb) { super((entries, o) => { if (r.on) { r.ro++; r.roEntries += entries.length; } return cb(entries, o); }); } };
  const MO = window.MutationObserver;
  window.MutationObserver = class extends MO { constructor(cb) { super((recs, o) => { if (r.on) r.mo++; return cb(recs, o); }); } };
})();`;

/** A CDP call given up on after `ms`: `ok` with its time, `timeout` when it never came back, `rejected` when refused. */
async function timed(app, method, params, ms) {
  const t0 = performance.now();
  const how = await Promise.race([app.send(method, params).then(() => "ok", () => "rejected"), wait(ms).then(() => "timeout")]);
  return { how, ms: how === "ok" ? performance.now() - t0 : null };
}

async function typed(app, text) {
  await app.run(`(() => { const t = document.querySelector('#msg'); t.focus(); return true; })()`);
  await app.send("Input.insertText", { text });
}
async function key(app, k) {
  const code = { Enter: 13 }[k] ?? 0;
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code: k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
}
/** Where to tap `selector`: its middle, found before the tap so the tap itself is all that is timed. */
async function tapAt(app, selector) {
  const at = await app.run(`(() => { const b = document.querySelector(${J(selector)})?.getBoundingClientRect(); return b && b.width ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null; })()`);
  if (!at) throw new Error(`nothing to tap: ${selector}`);
  return at;
}
async function tap(app, at) {
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y }] });
  await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

async function viewport(app, { width, height, touch }) {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= PHONE_MAX });
  await app.send("Emulation.setTouchEmulationEnabled", touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
}

/** A run that could not be made (no thread, no list): said, and counted as a failed run, the others still made. */
const tried = (scenario, label, f) =>
  f().catch((e) => ({ scenario, label, error: String(e?.message ?? e).slice(0, 600), maxTickLagMs: null, cdpTimeouts: 0, cdpRejections: 0, snapshotTimeouts: 0, sent: false, replied: false, sendResult: null }));

/** One send and the 10 s after it. */
async function probe(app, { scenario, label, thread, project, mode, touch, mention }) {
  await app.run(`(window.__stale = true, location.href = location.origin + '/?mode=${mode}', true)`).catch(() => {});
  await app.until(`!window.__stale && typeof __pill !== 'undefined' && !!document.querySelector('.col') && !!window.__resp`, 30_000);
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!document.querySelector('#msg')`, 30_000);
  await wait(1500);
  const before = await app.run(`({ me: document.querySelectorAll('.me').length, ag: document.querySelectorAll('.ag').length, hb: document.querySelectorAll('.hb').length })`);
  if (mention) {
    await typed(app, "@Tes");
    await app.until(`[...document.querySelectorAll('[data-slot=trigger-menu-content] [role=option]:not([hidden])')].some((o) => o.textContent.includes('Tester'))`, 10_000);
    await key(app, "Enter");
    await app.until(`[...document.querySelectorAll('.mns .mnl')].some((e) => e.textContent === '@Tester')`, 5_000);
  }
  // Words of this run's own, so no run is taken for an earlier one's message or reply.
  const words = mention ? `inspect the demo ${label}` : `Post-send probe ${label}: what is left to do here?`;
  if (mention) await app.send("Input.insertText", { text: words });
  else await typed(app, words);
  const at = touch ? await tapAt(app, 'button.snd[aria-label="Send"]') : null;
  await app.run(`(Object.assign(window.__resp, { maxLag: 0, lags250: 0, ticks: 0, long: 0, longMs: 0, longMax: 0, raf: 0, ro: 0, roEntries: 0, mo: 0 }), window.__resp.since = performance.now(), window.__resp.on = true)`);
  const t0 = performance.now();
  // The send itself, given up on after 10 s: a page that hangs on it is a stall to record, not a probe that hangs. The
  // round trips below are timed from the press, alongside it.
  const sending = Promise.race([(touch ? tap(app, at) : key(app, "Enter")).then(() => "ok", (e) => `failed: ${String(e?.message ?? e).slice(0, 200)}`), wait(SEND_MS).then(() => "timeout")]);
  // The browser's round trips to the page, for the window: a quick evaluate every 100 ms, and every 2 s a snapshot.
  const evals = [];
  const snaps = [];
  const pings = (async () => {
    while (performance.now() - t0 < WINDOW_MS) {
      evals.push(await timed(app, "Runtime.evaluate", { expression: "performance.now()", returnByValue: true }, 3000));
      await wait(100);
    }
  })();
  const snapshots = (async () => {
    while (performance.now() - t0 < WINDOW_MS) {
      await wait(2000);
      snaps.push({ ax: await timed(app, "Accessibility.getFullAXTree", {}, 10_000), shot: await timed(app, "Page.captureScreenshot", { format: "png" }, 10_000) });
    }
  })();
  const [sendResult] = await Promise.all([sending, pings, snapshots]);
  // The counts, over the window they were counted in (on to off, by the page's own clock).
  const r = await Promise.race([app.run(`(window.__resp.on = false, { ...window.__resp, elapsed: performance.now() - window.__resp.since })`).catch(() => null), wait(10_000).then(() => null)]);
  const after = await Promise.race([app.run(`({ me: document.querySelectorAll('.me').length, ag: document.querySelectorAll('.ag').length, hb: document.querySelectorAll('.hb').length, lastMe: [...document.querySelectorAll('.me')].pop()?.textContent?.slice(0, 200) ?? '', lastAg: [...document.querySelectorAll('.ag')].pop()?.textContent?.slice(0, 80) ?? '', replyAfter: (() => { const m = [...document.querySelectorAll('.me')].pop(), a = [...document.querySelectorAll('.ag')].pop(); return !!(m && a && m.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING); })() })`).catch(() => null), wait(10_000).then(() => null)]);
  const ok = evals.filter((e) => e.how === "ok").map((e) => e.ms);
  const snapCalls = snaps.flatMap((s) => [s.ax, s.shot]);
  const snapTimes = snapCalls.filter((s) => s.how === "ok").map((s) => s.ms);
  const sec = r ? r.elapsed / 1000 : null;
  return {
    scenario,
    label,
    mode,
    touch,
    mention,
    maxTickLagMs: r ? Math.round(r.maxLag) : null,
    lagsOver250: r?.lags250 ?? null,
    longTasks: r?.long ?? null,
    longTaskMs: r ? Math.round(r.longMs) : null,
    longTaskMaxMs: r ? Math.round(r.longMax) : null,
    windowMs: r ? Math.round(r.elapsed) : null,
    rafPerSec: sec ? +(r.raf / sec).toFixed(1) : null,
    resizeCallbacksPerSec: sec ? +(r.ro / sec).toFixed(1) : null,
    mutationCallbacksPerSec: sec ? +(r.mo / sec).toFixed(1) : null,
    sendResult,
    cdpEvals: evals.length,
    cdpTimeouts: evals.filter((e) => e.how === "timeout").length,
    cdpRejections: [...evals, ...snapCalls].filter((e) => e.how === "rejected").length,
    cdpMaxEvalMs: ok.length ? Math.round(Math.max(...ok)) : null,
    cdpP50EvalMs: ok.length ? Math.round(ok.sort((a, b) => a - b)[ok.length >> 1]) : null,
    snapshots: snaps.length,
    snapshotTimeouts: snapCalls.filter((s) => s.how === "timeout").length,
    snapshotMaxMs: snapTimes.length ? Math.round(Math.max(...snapTimes)) : null,
    // The long list draws only what is near the screen, so counts of turns say little: the sent words are the last
    // message, and a reply came after it.
    sent: !!after?.lastMe?.includes(words),
    replied: !!after?.replyAfter,
    before,
    after,
  };
}

const app = await openApp({ realistic: true, listen: true, width: 390, height: 844 });
const results = [];
let settled = false;
let chrome = null;
try {
  await app.send("Page.addScriptToEvaluateOnNewDocument", { source: BOOT });
  const T = app.world.realistic?.threads ?? {};
  const home = ["Running plan", "Book club pick", "Laptop upgrade"].map((t) => T[t]).filter(Boolean);
  const cobalt = T["Cobalt open questions"];
  if (!home.length || !cobalt || !app.world.realistic.projects?.Cobalt) throw new Error(`the realistic threads are not there: ${J(Object.keys(T))}`);
  // Every realistic thread's first turn told: none of them is still running when a message is sent to it.
  for (const end = Date.now() + 600_000; !(settled = app.demoLog().includes("realistic: settled")) && Date.now() < end; ) await wait(1000);
  if (!settled) console.log("probe: the realistic threads had not settled after 10 minutes");
  chrome = await app.cdp("Browser.getVersion").then((v) => v.product).catch(() => null);
  console.log(`probe: ${chrome}, ${RUNS} runs each`);
  if (ONLY !== "B")
    for (const mode of ["ink", "paper"]) {
      await viewport(app, { width: 390, height: 844, touch: true });
      for (let i = 0; i < RUNS; i++) {
        const label = `phone-${mode}-${i + 1}`;
        const res = await tried("A", label, () => probe(app, { scenario: "A", label, thread: home[i % home.length], project: null, mode, touch: true, mention: false }));
        console.log("RUN " + J(res));
        results.push(res);
      }
    }
  if (ONLY !== "A")
    for (const [name, vp] of [
      ["desktop", { width: 1440, height: 900, touch: false }],
      ["tablet", { width: 834, height: 1194, touch: true }],
    ]) {
      await viewport(app, vp);
      for (let i = 0; i < RUNS; i++) {
        const label = `${name}-${i + 1}`;
        const res = await tried("B", label, () => probe(app, { scenario: "B", label, thread: cobalt, project: app.world.realistic.projects.Cobalt, mode: i % 2 ? "paper" : "ink", touch: vp.touch, mention: true }));
        console.log("RUN " + J(res));
        results.push(res);
      }
    }
} finally {
  const errors = app.said.filter((s) => s.level === "error").slice(0, 10);
  if (errors.length) console.log("PAGE-ERRORS " + J(errors));
  await app.close();
}
const by = (s) => results.filter((r) => r.scenario === s);
const sum = (rs) =>
  rs.length
    ? {
        runs: rs.length,
        maxTickLagMs: Math.max(...rs.map((r) => r.maxTickLagMs ?? Infinity)),
        longTasks: rs.reduce((a, r) => a + (r.longTasks ?? 0), 0),
        longTaskMaxMs: Math.max(...rs.map((r) => r.longTaskMaxMs ?? 0)),
        cdpMaxEvalMs: Math.max(...rs.map((r) => r.cdpMaxEvalMs ?? Infinity)),
        cdpTimeouts: rs.reduce((a, r) => a + r.cdpTimeouts, 0),
        cdpRejections: rs.reduce((a, r) => a + r.cdpRejections, 0),
        snapshotMaxMs: Math.max(...rs.map((r) => r.snapshotMaxMs ?? Infinity)),
        snapshotTimeouts: rs.reduce((a, r) => a + r.snapshotTimeouts, 0),
        maxRafPerSec: Math.max(...rs.map((r) => r.rafPerSec ?? 0)),
        maxResizeCallbacksPerSec: Math.max(...rs.map((r) => r.resizeCallbacksPerSec ?? 0)),
        sent: rs.every((r) => r.sent),
        replied: rs.every((r) => r.replied),
        sendsNotDone: rs.filter((r) => r.sendResult !== "ok").length,
        errors: rs.filter((r) => r.error).length,
      }
    : null;
const summary = { chrome, settled, runs: results.length, A: sum(by("A")), B: sum(by("B")) };
console.log("SUMMARY " + J(summary));
const failed = (r) => !!r.error || !r.sent || !r.replied || r.sendResult !== "ok" || r.maxTickLagMs === null || r.maxTickLagMs >= 250 || r.cdpTimeouts > 0 || r.cdpRejections > 0 || r.snapshotTimeouts > 0;
process.exit(!settled || results.length === 0 || results.some(failed) ? 1 : 0);
