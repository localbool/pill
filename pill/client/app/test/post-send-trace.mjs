// Where post-send-probe.mjs's Scenario B long tasks go: the same send (`@Tester inspect the demo <run>` in Cobalt open
// questions, under --realistic), on one viewport, with a Chrome trace and a V8 CPU profile over its 10 s window, and
// every main-thread task of 50 ms and more broken down: what ran in it (trace events' self time by name, the script
// called, layouts with their object counts) and which functions the profiler caught in it; and, over the whole window,
// where the page's script spent its time (`windowSelf`, `busyMs`, `markEntitiesMs`) and its tasks of 16 ms and more.
// The probe's own snapshots (an accessibility tree and a screenshot every 2 s) are made too, and a task inside one is
// marked `inSnapshot`: its full style recalc is the probe's, not the app's. Not a test.
//
// CHROME=… node test/post-send-trace.mjs [--runs 3] [--vp tablet|desktop] [--dist <dir>] [--json <file>]

import { writeFileSync } from "node:fs";
import { PHONE_MAX, openApp } from "./browser.mjs";

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const RUNS = Number(arg("runs", "3"));
const VP = arg("vp", "tablet");
const DIST = arg("dist", "");
const OUT = arg("json", "");
const WINDOW_MS = 10_000;
const LONG_MS = 50;

// The CDP socket browser.mjs opens, captured so the trace's events (which it does not keep) are heard too.
const events = [];
const RealWS = globalThis.WebSocket;
globalThis.WebSocket = class extends RealWS {
  constructor(...a) {
    super(...a);
    this.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data));
      if (m.method?.startsWith("Tracing.")) events.push(m);
    });
  }
};

const BOOT = `(() => {
  const r = (window.__resp = { on: false, maxLag: 0, long: [] });
  let last = performance.now();
  const tick = () => { const now = performance.now(); const lag = now - last - 50; if (r.on && lag > r.maxLag) r.maxLag = lag; last = now; setTimeout(tick, 50); };
  setTimeout(tick, 50);
  try { new PerformanceObserver((l) => { if (!r.on) return; for (const e of l.getEntries()) r.long.push({ start: e.startTime, dur: e.duration }); }).observe({ type: 'longtask', buffered: false }); } catch {}
})();`;

async function key(app, k) {
  const code = { Enter: 13 }[k] ?? 0;
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code: k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code });
}

const VPS = { desktop: { width: 1440, height: 900, touch: false }, tablet: { width: 834, height: 1194, touch: true } };
const vp = VPS[VP];
if (!vp || !Number.isInteger(RUNS) || RUNS <= 0) {
  console.error("bad --vp or --runs");
  process.exit(2);
}

/** The trace's main-thread tasks of 50 ms and more, each broken down. */
function analyse(trace, profile) {
  const names = new Map();
  for (const e of trace) if (e.ph === "M" && e.name === "thread_name") names.set(`${e.pid}:${e.tid}`, e.args?.name);
  // The page's renderer main thread: the CrRendererMain with the most task time.
  const busy = new Map();
  for (const e of trace) {
    if (e.ph !== "X" || !e.dur) continue;
    const k = `${e.pid}:${e.tid}`;
    if (names.get(k) !== "CrRendererMain") continue;
    if (e.name === "RunTask" || e.name === "ThreadControllerImpl::RunTask") busy.set(k, (busy.get(k) ?? 0) + e.dur);
  }
  const main = [...busy.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!main) return { error: "no renderer main thread in the trace" };
  const ev = trace.filter((e) => e.ph === "X" && `${e.pid}:${e.tid}` === main && e.dur !== undefined).sort((a, b) => a.ts - b.ts || b.dur - a.dur);
  const tasks = ev.filter((e) => (e.name === "RunTask" || e.name === "ThreadControllerImpl::RunTask") && e.dur >= LONG_MS * 1000);
  // Top-level only (a RunTask nested in another is part of it).
  const top = [];
  for (const t of tasks) if (!top.length || t.ts >= top[top.length - 1].ts + top[top.length - 1].dur) top.push(t);

  // The profile's samples on the trace's clock (both TimeTicks, in µs).
  const nodes = new Map((profile?.nodes ?? []).map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile?.nodes ?? []) for (const c of n.children ?? []) parent.set(c, n.id);
  const sampleAt = [];
  if (profile) {
    let t = profile.startTime;
    for (let i = 0; i < profile.samples.length; i++) {
      t += profile.timeDeltas[i];
      sampleAt.push([t, profile.samples[i]]);
    }
  }
  const frame = (n) => {
    const c = n.callFrame;
    const file = (c.url || "").split("/").pop();
    return `${c.functionName || "(anonymous)"} ${file}:${c.lineNumber + 1}:${c.columnNumber + 1}`;
  };
  const interval = profile && profile.samples.length > 1 ? (profile.endTime - profile.startTime) / profile.samples.length : 0;

  // The probe's own snapshot windows (user timing marks around them): a task inside one is the probe's.
  const marks = trace.filter((e) => e.name === "probe-snapshot" || e.name === "probe-snapshot-end").sort((a, b) => a.ts - b.ts);
  const snaps = [];
  for (let i = 0; i < marks.length; i++) if (marks[i].name === "probe-snapshot") snaps.push([marks[i].ts, marks.find((m, j) => j > i && m.name === "probe-snapshot-end")?.ts ?? Infinity]);
  const out = top.map((t) => {
    const end = t.ts + t.dur;
    const inSnapshot = snaps.some(([a, b]) => t.ts < b && end > a);
    const inner = ev.filter((e) => e !== t && e.ts >= t.ts && e.ts + e.dur <= end);
    // Self time by name: each event's time less its direct children's.
    const self = new Map();
    const stack = [];
    const all = [t, ...inner];
    const childSum = new Map();
    for (const e of all) {
      while (stack.length && e.ts >= stack[stack.length - 1].ts + stack[stack.length - 1].dur) stack.pop();
      if (stack.length) childSum.set(stack[stack.length - 1], (childSum.get(stack[stack.length - 1]) ?? 0) + e.dur);
      stack.push(e);
    }
    for (const e of all) {
      const label = e.name === "EventDispatch" ? `EventDispatch(${e.args?.data?.type})` : e.name === "TimerFire" ? "TimerFire" : e.name;
      self.set(label, (self.get(label) ?? 0) + Math.max(0, e.dur - (childSum.get(e) ?? 0)));
    }
    const calls = inner
      .filter((e) => e.name === "FunctionCall" || e.name === "EvaluateScript" || e.name === "v8.callFunction" || e.name === "FireAnimationFrame" || e.name === "TimerFire" || e.name === "EventDispatch" || e.name === "RunMicrotasks" || e.name === "FireIdleCallback" || e.name === "ResizeObserver" || e.name === "IntersectionObserverController::computeIntersections")
      .map((e) => ({ name: e.name, ms: +(e.dur / 1000).toFixed(1), fn: e.args?.data?.functionName, url: (e.args?.data?.url || "").split("/").pop(), line: e.args?.data?.lineNumber, type: e.args?.data?.type }))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 12);
    const layouts = inner
      .filter((e) => e.name === "Layout" || e.name === "UpdateLayoutTree" || e.name === "Paint" || e.name === "PrePaint" || e.name === "Layerize" || e.name === "UpdateLayer")
      .map((e) => ({ name: e.name, ms: +(e.dur / 1000).toFixed(1), dirty: e.args?.beginData?.dirtyObjects, total: e.args?.beginData?.totalObjects, elements: e.args?.elementCount }))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 8);
    // The profiler's samples in the task: self and inclusive time by function.
    const selfFn = new Map();
    const totalFn = new Map();
    let samples = 0;
    for (const [at, id] of sampleAt) {
      if (at < t.ts || at > end) continue;
      samples++;
      let n = nodes.get(id);
      if (!n) continue;
      selfFn.set(frame(n), (selfFn.get(frame(n)) ?? 0) + 1);
      const seen = new Set();
      for (let x = n; x; x = nodes.get(parent.get(x.id))) {
        const f = frame(x);
        if (seen.has(f)) continue;
        seen.add(f);
        totalFn.set(f, (totalFn.get(f) ?? 0) + 1);
      }
    }
    const ms = (k) => +((k * interval) / 1000).toFixed(1);
    const rank = (m, k) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map(([f, c]) => [f, ms(c)]);
    return {
      ms: +(t.dur / 1000).toFixed(1),
      at: +((t.ts - top[0].ts) / 1000).toFixed(0),
      inSnapshot,
      selfByEvent: [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => [k, +(v / 1000).toFixed(1)]),
      calls,
      layouts,
      samples,
      selfFns: rank(selfFn, 25),
      totalFns: rank(totalFn, 40),
    };
  });
  // The whole window: where the page's script spent its time, and the main thread's tasks of 16 ms and more.
  const wSelf = new Map();
  const wTotal = new Map();
  const from = ev[0]?.ts ?? -Infinity;
  for (const [at, id] of sampleAt) {
    if (at < from) continue;
    const n = nodes.get(id);
    if (!n || n.callFrame.functionName === "(idle)" || n.callFrame.functionName === "(root)") continue;
    wSelf.set(frame(n), (wSelf.get(frame(n)) ?? 0) + 1);
    const seen = new Set();
    for (let x = n; x; x = nodes.get(parent.get(x.id))) {
      const f = x.callFrame.functionName || "(anonymous)";
      if (seen.has(f)) continue;
      seen.add(f);
      wTotal.set(f, (wTotal.get(f) ?? 0) + 1);
    }
  }
  const wms = (k) => +((k * interval) / 1000).toFixed(1);
  const tasks16 = ev.filter((e) => (e.name === "RunTask" || e.name === "ThreadControllerImpl::RunTask") && e.dur >= 16000);
  return {
    thread: main,
    snapshots: snaps.length,
    tasksOver16: tasks16.length,
    taskMsOver16: +(tasks16.reduce((a, e) => a + e.dur, 0) / 1000).toFixed(1),
    busyMs: wms([...wSelf.values()].reduce((a, b) => a + b, 0)),
    markEntitiesMs: wms(wTotal.get("markEntities") ?? 0),
    windowSelf: [...wSelf.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([f, c]) => [f, wms(c)]),
    longTasks: out,
  };
}

const app = await openApp({ realistic: true, listen: true, width: vp.width, height: vp.height, ...(DIST ? { dist: DIST } : {}) });
const results = [];
try {
  await app.send("Page.addScriptToEvaluateOnNewDocument", { source: BOOT });
  const T = app.world.realistic?.threads ?? {};
  const cobalt = T["Cobalt open questions"];
  const project = app.world.realistic?.projects?.Cobalt;
  if (!cobalt || !project) throw new Error("no Cobalt open questions");
  let settled = false;
  for (const end = Date.now() + 600_000; !(settled = app.demoLog().includes("realistic: settled")) && Date.now() < end; ) await wait(1000);
  console.log(`trace: settled=${settled} ${await app.cdp("Browser.getVersion").then((v) => v.product)}`);
  await app.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: 2, mobile: vp.width <= PHONE_MAX });
  await app.send("Emulation.setTouchEmulationEnabled", vp.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Profiler.enable");
  await app.send("Profiler.setSamplingInterval", { interval: 250 });
  for (let i = 0; i < RUNS; i++) {
    const label = `${VP}-${i + 1}`;
    const mode = i % 2 ? "paper" : "ink";
    await app.run(`(window.__stale = true, location.href = location.origin + '/?mode=${mode}', true)`).catch(() => {});
    await app.until(`!window.__stale && typeof __pill !== 'undefined' && !!document.querySelector('.col') && !!window.__resp`, 30_000);
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(cobalt)} } })`);
    await app.until(`!!document.querySelector('#msg')`, 30_000);
    await wait(1500);
    await app.run(`(() => { const t = document.querySelector('#msg'); t.focus(); return true; })()`);
    await app.send("Input.insertText", { text: "@Tes" });
    await app.until(`[...document.querySelectorAll('[data-slot=trigger-menu-content] [role=option]:not([hidden])')].some((o) => o.textContent.includes('Tester'))`, 10_000);
    await key(app, "Enter");
    await app.until(`[...document.querySelectorAll('.mns .mnl')].some((e) => e.textContent === '@Tester')`, 5_000);
    const words = `inspect the demo ${label}`;
    await app.send("Input.insertText", { text: words });
    const at = vp.touch ? await app.run(`(() => { const b = document.querySelector('button.snd[aria-label="Send"]').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`) : null;
    events.length = 0;
    // The profiler first: its own start (a long task of its own) lands before the trace does.
    await app.send("Profiler.start");
    await wait(500);
    await app.send("Tracing.start", {
      transferMode: "ReportEvents",
      traceConfig: { recordMode: "recordContinuously", includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "v8.execute", "blink.user_timing", "toplevel", "blink", "v8", "__metadata", "disabled-by-default-devtools.timeline.frame"] },
    });
    await app.run(`(window.__resp.maxLag = 0, window.__resp.long = [], window.__resp.on = true)`);
    if (vp.touch) {
      await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y }] });
      await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else await key(app, "Enter");
    // Some of the probe's own round trips, as it makes them (a snapshot and a screenshot every 2 s), so the same work
    // lands in the window; marked in the trace's user timing.
    const t0 = Date.now();
    while (Date.now() - t0 < WINDOW_MS) {
      await wait(2000);
      await app.run(`performance.mark('probe-snapshot')`).catch(() => {});
      await app.send("Accessibility.getFullAXTree", {}).catch(() => {});
      await app.send("Page.captureScreenshot", { format: "png" }).catch(() => {});
      await app.run(`performance.mark('probe-snapshot-end')`).catch(() => {});
    }
    const r = await app.run(`(window.__resp.on = false, { maxLag: Math.round(window.__resp.maxLag), long: window.__resp.long.map((l) => Math.round(l.dur)) })`);
    const { profile } = await app.send("Profiler.stop");
    await app.send("Tracing.end");
    for (const end = Date.now() + 30_000; !events.some((e) => e.method === "Tracing.tracingComplete") && Date.now() < end; ) await wait(100);
    const trace = events.filter((e) => e.method === "Tracing.dataCollected").flatMap((e) => e.params.value);
    const res = { label, mode, ...r, traceEvents: trace.length, sent: await app.run(`[...document.querySelectorAll('.me')].pop()?.textContent?.includes(${J(words)}) ?? false`), ...analyse(trace, profile) };
    console.log("TRACE " + J(res));
    results.push(res);
  }
} finally {
  const errors = app.said.filter((s) => s.level === "error").slice(0, 10);
  if (errors.length) console.log("PAGE-ERRORS " + J(errors));
  await app.close();
}
if (OUT) writeFileSync(OUT, J(results, null, 1));
