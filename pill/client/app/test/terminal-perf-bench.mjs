// How smooth the Terminal is while it is typed into and its tools open and close, on a real hub and a real `pill-node`, in
// the built app at production density with a person's motion on: run on two builds, on one machine, and compared.
//   CHROME=… node test/terminal-perf-bench.mjs [out.json]
//   PILL_BENCH_DIST=<dist>: another build of the app; PILL_BENCH_ONLY=phone_dom_4x,…: some profiles alone;
//   PILL_BENCH_BUSY=1: the workspace at work meanwhile (threads taking turns, their rows drawn again beside the Terminal),
//   which differs from run to run; left out, it has come to rest first, and what is measured is the Terminal's own;
//   PILL_BENCH_CASES=deck_6x,…: some cases alone; PILL_BENCH_TRACE=<folder>: a Chrome trace of each, what invalidated what in it.
// - typing_45: a key to its echo, and to the frame it is painted in; burst_40: 40 keys with nothing between them, all there
//   and in order (`match`); find_6x, new_menu_6x, split_4x, session_sheet_4x, deck_6x: each opened and closed.
// - Each case: its wall time, what the page's work was made of (`metrics`, in ms and counts), its frames, its hottest functions.
// - `open_ms`, `raise_held_ms`, `lower_held_ms`, `toggle_held_ms` are timed from outside the page, each `held` one with the
//   fixed wait that follows the press in it (280, 220 and 240ms), as the first runs of this bench had them. What a person
//   waits for is timed in the page: `paint_ms` from the press to the frame that first shows it, `settled_ms` to the one it
//   stands still in, `fitted_ms` to the one the terminal has as many rows in as its new room takes (drawn by the page alone).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { demoAtRest, openApp } from "./browser.mjs";
import { cmd, liveNode, missing, sleep, withHubEnv } from "./integrations-live-node.mjs";
import { focusPane, key, sees, sized, textOf, typeLine, until } from "./terminal-page.mjs";
import { KEYBOARD, keyTap } from "./terminal-touch.mjs";

const J = JSON.stringify;
const why = missing();
if (why) throw new Error(why);
const some = (name) => (process.env[name] ?? "").split(",").filter(Boolean);
const ONLY = some("PILL_BENCH_ONLY");
const CASES = some("PILL_BENCH_CASES");
const TRACE = process.env.PILL_BENCH_TRACE ?? "";
const BUSY = !!process.env.PILL_BENCH_BUSY;
const st = (a) => {
  if (!a.length) return { n: 0, p50: 0, p95: 0, p99: 0, max: 0 };
  const s = [...a].sort((x, y) => x - y);
  const p = (q) => +s[Math.min(s.length - 1, Math.floor(s.length * q))].toFixed(2);
  return { n: s.length, p50: p(0.5), p95: p(0.95), p99: p(0.99), max: +s[s.length - 1].toFixed(2) };
};
const topP = (prof, limit = 14) => {
  const m = new Map();
  const ns = new Map(prof.nodes.map((x) => [x.id, x]));
  (prof.samples || []).forEach((id, i) => {
    const f = ns.get(id)?.callFrame;
    if (!f) return;
    const k = `${f.functionName || "(anon)"} ${(f.url || "").split("/").pop()}:${f.lineNumber}`;
    m.set(k, (m.get(k) ?? 0) + (prof.timeDeltas?.[i] ?? 0) / 1000);
  });
  return [...m]
    .filter(([k]) => !/^\((idle|program)\)/.test(k))
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([k, v]) => `${v.toFixed(1)}ms ${k}`);
};
const met = async (app) =>
  Object.fromEntries(
    (await app.send("Performance.getMetrics")).metrics
      .filter((x) => /^(Script|Layout|RecalcStyle|Task)Duration$|^(LayoutCount|RecalcStyleCount|Nodes)$/.test(x.name))
      .map((x) => [x.name, x.name.endsWith("Duration") ? x.value * 1000 : x.value]),
  );
const dMet = (a, b) => Object.fromEntries(Object.keys(b).map((k) => [k, k === "Nodes" ? b[k] : +(b[k] - (a[k] ?? 0)).toFixed(2)]));

/** A press's way to the screen, seen in the page: `ok()` first drawn, then `still()` (nothing of it moving); `fit` as the terminal's rows are more or fewer. */
const watchPress = (app, ok, still, type = "") =>
  app.run(`(() => {
    const w = (globalThis.__pw = { at: ${type ? 0 : "performance.now()"}, paint: 0, still: 0, fit: 0 });
    const rows = () => document.querySelectorAll(".tm-view[data-active] .xterm-rows > div").length, had = rows();
    ${type ? `window.addEventListener(${J(type)}, () => (w.at = performance.now()), { capture: true, once: true });` : ""}
    const ck = () => {
      if (w.at && !w.paint && (${ok})) w.paint = performance.now() - w.at;
      if (w.at && !w.fit && rows() !== had) w.fit = performance.now() - w.at;
      if (w.paint && !w.still && (${still})) w.still = performance.now() - w.at;
      if (w.still && (w.fit || performance.now() - w.at > w.still + 400)) return;
      if (globalThis.__pw === w) requestAnimationFrame(ck);
    };
    requestAnimationFrame(ck);
    return true;
  })()`);
const pressed = async (app, fit = false) => {
  await app.until(`!!globalThis.__pw?.still${fit ? " && !!__pw.fit" : ""}`, 5_000);
  return app.run("({ paint: __pw.paint, still: __pw.still, fit: __pw.fit })");
};

const rafOf = (g) => ({ ...st(g), ...Object.fromEntries([20, 33, 50].map((n) => [`gt${n}`, g.filter((x) => x > n).length])) });

async function meas(app, label, fn) {
  if (CASES.length && !CASES.includes(label)) return null;
  await app.run(
    "(()=>{const g=(globalThis.__rg=[]);let p=performance.now();globalThis.__ro=true;const f=(t)=>{if(!globalThis.__ro)return;g.push([p,t]);p=t;requestAnimationFrame(f);};requestAnimationFrame(f);return true;})()",
  );
  const events = [];
  let traced = null;
  if (TRACE) {
    traced = new Promise((yes) => app.on("Tracing.tracingComplete", yes));
    app.on("Tracing.dataCollected", (p) => void events.push(...p.value));
    await app.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { recordMode: "recordContinuously", includedCategories: ["devtools.timeline", "blink.user_timing", "disabled-by-default-devtools.timeline.invalidationTracking", "disabled-by-default-blink.debug"] } });
  }
  const m0 = await met(app);
  await app.send("Profiler.start");
  const from = await app.run("performance.now()");
  const t0 = performance.now();
  const extra = await fn();
  const wallMs = +(performance.now() - t0).toFixed(1);
  const to = await app.run("performance.now()");
  const { profile } = await app.send("Profiler.stop");
  const m1 = await met(app);
  const frames = await app.run("(globalThis.__ro=false,globalThis.__rg.slice(1))");
  // The case's own frames: the profiler starts and stops with the page held (up to 1.5 s of it at a quarter of the speed),
  // which the first runs of this bench counted as a frame of the case. `raf_as_first` is counted as they did.
  const g = frames.map(([a, b]) => Math.min(b, to) - Math.max(a, from)).filter((x) => x > 0);
  const whole = frames.map(([a, b]) => b - a);
  if (TRACE) {
    await app.send("Tracing.end");
    await traced;
    mkdirSync(TRACE, { recursive: true });
    writeFileSync(join(TRACE, `${app.profile}-${label}.json`), J({ traceEvents: events }));
  }
  return {
    label,
    wallMs,
    metrics: dMet(m0, m1),
    raf: rafOf(g),
    raf_as_first: rafOf(whole),
    top: topP(profile),
    ...(extra ? { extra } : {}),
  };
}

async function typeBench(app, k, n = 45, intervalMs = 16) {
  const [node, id] = k.split("/");
  await focusPane(app);
  await app.run(
    `(()=>{globalThis.__ea=[];globalThis.__oe?.();globalThis.__oe=__pill.the().onTerminalEvent((e)=>{if(e.node===${J(node)}&&e.terminal_id===${J(id)}&&e.event.kind==="data")__ea.push(performance.now());});return true;})()`,
  );
  const eL = [];
  const pL = [];
  for (let i = 0; i < n; i++) {
    const ch = String.fromCharCode(97 + (i % 26));
    const vk = 65 + (i % 26);
    const b = await app.run("__ea.length");
    const t0 = await app.run("performance.now()");
    await key(app, ch, `Key${ch.toUpperCase()}`, vk, 0, ch);
    const r = await app.run(
      `new Promise((res)=>{const s=${t0},dl=s+2000,ck=()=>{if(__ea.length>${b}){const e=__ea[${b}]-s;return requestAnimationFrame(()=>res({e,p:performance.now()-s}));}if(performance.now()>dl)return res({e:-1,p:-1});setTimeout(ck,2);};ck();})`,
    );
    if (r.e >= 0) {
      eL.push(r.e);
      pL.push(r.p);
    }
    if (intervalMs > 0) await sleep(intervalMs);
  }
  await app.run("(__oe?.(),true)");
  return { echo_ms: st(eL), paint_ms: st(pL) };
}

async function burstBench(app, k, n = 40) {
  await focusPane(app);
  const mark = "BRST";
  await app.send("Input.insertText", { text: mark });
  const chars = Array.from({ length: n }, (_, i) => String.fromCharCode(97 + (i % 26)));
  for (let i = 0; i < n; i++) {
    const ch = chars[i];
    const vk = 65 + (i % 26);
    await key(app, ch, `Key${ch.toUpperCase()}`, vk, 0, ch);
  }
  const end = "END4";
  await app.send("Input.insertText", { text: end });
  // A narrow pane wraps them: its rows are read as the one line they are.
  const whole = async () => ((await textOf(app, k)) ?? "").replace(/\r?\n/g, "");
  const txt = await until(async () => ((t) => (t.includes(end) ? t : ""))(await whole()), 5_000);
  const m = txt?.match(/BRST([a-z]*)END4/);
  const got = m ? m[1] : "";
  return { sent: n, got: got.length, match: got === chars.join("") };
}

const FIND_UP = '(!!document.querySelector(".tm-find input")?.getClientRects().length)';
/** The panes on screen, each fitted: as many as asked for, their rows the pane's own. */
const PANES = (n) => `(((p) => p.length === ${n} && p.every((e) => { const x = e.querySelector(".tm-x"), s = e.querySelector(".xterm-screen"); return s && s.offsetWidth > 0 && s.offsetWidth <= x.clientWidth && x.clientWidth - s.offsetWidth < 40; }))([...document.querySelectorAll(".tm-pane:not([hidden]) .tm-view")]))`;
/** The foot at \`panel\`, nothing of it sliding; and drawn there at all. */
const FOOT = (panel) => `(document.querySelector(".tm-foot")?.dataset.panel === "${panel}")`;
const FOOT_STILL = (panel) => `(${FOOT(panel)} && !document.querySelector(".tm-foot").dataset.moving)`;

async function suite(name, { width, height, finger, webgl, throttle = 1 }) {
  const app = await withHubEnv({ PILL_HUB_FEATURES: "terminal" }, () => openApp({ width, height, realistic: true, quiet: !BUSY, listen: true, webgl, dist: process.env.PILL_BENCH_DIST ?? "" }));
  app.profile = name;
  let node;
  const out = { name, width, height, finger, webgl, throttle, cases: [] };
  try {
    // Enable real user motion so transitions, Foot slide, and motion.ts run as a person has them.
    await app.run("(globalThis.__PILL_MOTION__=true,delete document.documentElement.dataset.uStill,true)");
    node = await liveNode(app);
    cmd(app.hub, "node.remote_commands_configure", { node: node.id, enabled: true });
    if (finger) {
      await sized(app, { width, height, finger: true });
      await app.run(KEYBOARD);
    }
    await app.send("Performance.enable");
    await app.send("Profiler.enable");
    await app.send("Profiler.setSamplingInterval", { interval: 200 });
    await app.run(`__pill.go({project:null,screen:{kind:"terminal",node:${J(node.id)}}})`);
    const k = await until(
      () => app.run('(()=>{const m=/^#\\/terminal\\/([^/?]+)\\/([^/?]+)/.exec(location.hash);return m?decodeURIComponent(m[1])+"/"+decodeURIComponent(m[2]):null;})()'),
      30_000,
    );
    await until(async () => (await textOf(app, k)) !== null, 20_000);
    await typeLine(app, 'i=0; while [ $i -lt 1000 ]; do printf "\\033[32m[%04d]\\033[0m realistic terminal output line\\n" $i; i=$((i+1)); done; echo READY_4');
    await sees(app, /READY_4/, 60_000);
    await typeLine(app, "stty raw -echo; cat");
    await sleep(400);
    out.info = await app.run(
      `({renderer:__pillTerminals?.[${J(k)}]?.renderer?.(),motion:!('uStill' in document.documentElement.dataset),nodes:document.querySelectorAll("*").length,xNodes:document.querySelectorAll(".tm-x *").length,sbNodes:document.querySelectorAll(".col *").length})`,
    );
    if (!BUSY) await demoAtRest(app, { ms: 240_000 });
    if (throttle > 1) await app.send("Emulation.setCPUThrottlingRate", { rate: throttle });

    out.cases.push(await meas(app, "typing_45", () => typeBench(app, k, 45, 16)));
    out.cases.push(await meas(app, "burst_40", () => burstBench(app, k, 40)));
    out.cases.push(
      await meas(app, "find_6x", async () => {
        const ts = [];
        const paint = [];
        const shut = [];
        for (let i = 0; i < 6; i++) {
          await watchPress(app, FIND_UP, FIND_UP);
          const t0 = performance.now();
          await app.run('document.querySelector(".tm-bar button[aria-label=\\"Find\\"]")?.click()');
          await app.until(FIND_UP, 5_000);
          ts.push(performance.now() - t0);
          paint.push((await pressed(app)).paint);
          if (i === 0) {
            await app.send("Input.insertText", { text: "realistic" });
            await sleep(80);
          }
          await sleep(80);
          await watchPress(app, `!${FIND_UP}`, `!${FIND_UP}`);
          await app.run('document.querySelector(".tm-find button[aria-label=\\"Close find\\"]")?.click()');
          shut.push((await pressed(app)).paint);
          await sleep(80);
        }
        return { open_ms: st(ts), open_paint_ms: st(paint), close_paint_ms: st(shut) };
      }),
    );
    if (!finger) {
      out.cases.push(
        await meas(app, "new_menu_6x", async () => {
          const ts = [];
          for (let i = 0; i < 6; i++) {
            const t0 = performance.now();
            await app.run('document.querySelector(".tm-tabs button[aria-label=\\"New terminal\\"]")?.click()');
            await app.until('!!document.querySelector(".u-menu:popover-open, [role=menu]")', 3_000).catch(() => {});
            ts.push(performance.now() - t0);
            await sleep(140);
            await key(app, "Escape", "Escape", 27, 0);
            await sleep(120);
          }
          return { open_ms: st(ts) };
        }),
      );
      out.cases.push(
        await meas(app, "split_4x", async () => {
          const ts = [];
          const paint = [];
          const settled = [];
          for (let i = 0; i < 4; i++) {
            // The first opens a second shell on the machine: its start is the machine's, and is waited for apart.
            const n = i % 2 ? 1 : 2;
            await watchPress(app, `document.querySelector(".tm-bar button[aria-label=\\"Split\\"]")?.getAttribute("aria-pressed") === "${n === 2}"`, PANES(n));
            const t0 = performance.now();
            await app.run('document.querySelector(".tm-bar button[aria-label=\\"Split\\"]")?.click()');
            await sleep(240);
            ts.push(performance.now() - t0);
            const w = await pressed(app);
            paint.push(w.paint);
            if (i > 0) settled.push(w.still);
          }
          return { toggle_held_ms: st(ts), toggle_paint_ms: st(paint), toggle_settled_ms: st(settled) };
        }),
      );
    } else {
      out.cases.push(
        await meas(app, "session_sheet_4x", async () => {
          const ts = [];
          for (let i = 0; i < 4; i++) {
            const t0 = performance.now();
            await app.run('document.querySelector(".tm-bar .tm-sess")?.click()');
            await app.until('!!document.querySelector(".tm-sheet")', 3_000).catch(() => {});
            ts.push(performance.now() - t0);
            await sleep(220);
            await key(app, "Escape", "Escape", 27, 0);
            await sleep(220);
          }
          return { open_ms: st(ts) };
        }),
      );
      await app.until('!!document.querySelector(".tm-foot")', 5_000);
      out.cases.push(
        await meas(app, "deck_6x", async () => {
          const up = [];
          const dn = [];
          const seen = { raise_paint_ms: [], raise_settled_ms: [], raise_fitted_ms: [], lower_paint_ms: [], lower_settled_ms: [], lower_fitted_ms: [] };
          for (let i = 0; i < 6; i++) {
            await watchPress(app, FOOT("deck"), FOOT_STILL("deck"), "touchstart");
            const t0 = performance.now();
            await keyTap(app, "controls");
            await app.until('document.querySelector(".tm-foot")?.dataset.panel==="deck"', 3_000);
            await sleep(280);
            up.push(performance.now() - t0);
            const r = await pressed(app, true);
            seen.raise_paint_ms.push(r.paint);
            seen.raise_settled_ms.push(r.still);
            seen.raise_fitted_ms.push(r.fit);
            await watchPress(app, FOOT("rest"), FOOT_STILL("rest"), "touchstart");
            const t1 = performance.now();
            await keyTap(app, "lower");
            await app.until('document.querySelector(".tm-foot")?.dataset.panel==="rest"', 3_000);
            await sleep(220);
            dn.push(performance.now() - t1);
            const l = await pressed(app, true);
            seen.lower_paint_ms.push(l.paint);
            seen.lower_settled_ms.push(l.still);
            seen.lower_fitted_ms.push(l.fit);
          }
          return { raise_held_ms: st(up), lower_held_ms: st(dn), ...Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, st(v)])) };
        }),
      );
    }
  } finally {
    await node?.stop().catch(() => {});
    await app.close().catch(() => {});
  }
  return out;
}

const all = [];
for (const [name, cfg] of [
  ["desktop_webgl_1x", { width: 1440, height: 900, finger: false, webgl: true, throttle: 1 }],
  ["desktop_dom_1x", { width: 1440, height: 900, finger: false, webgl: false, throttle: 1 }],
  ["phone_dom_4x", { width: 390, height: 844, finger: true, webgl: false, throttle: 4 }],
  ["tablet_dom_4x", { width: 834, height: 1194, finger: true, webgl: false, throttle: 4 }],
]) {
  if (ONLY.length && !ONLY.includes(name)) continue;
  const got = await suite(name, cfg);
  got.cases = got.cases.filter(Boolean);
  all.push(got);
}
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(all, null, 2));
console.log(JSON.stringify(all, null, 2));
