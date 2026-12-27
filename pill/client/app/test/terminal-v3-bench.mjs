// How quick the Terminal is, on a real hub and a real `pill-node`, in the built app: run on two builds and compared.
//   CHROME=… node test/terminal-v3-bench.mjs [out.json]
// - a tab gone back to (A, B, A), 500 KiB of small chunks kept in A: from the click to its pane whole and laid out, and to
//   that frame painted, with what the page's work was made of;
// `PILL_BENCH_DOM`: drawn by the DOM, as on an iPhone, and not by WebGL, which a machine with no GPU draws in software.
// - A put back from another screen: 500 KiB given again, to its last word drawn and nothing of it still to come;
// - a key to its echo: typed into the page's own field, 200 of them, into `cat`;
// - xterm.js's DOM renderer, a frame of coloured rows scrolled a line, with its contrast held at 4.5:1 and left alone, on
//   a processor slowed four times.

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { openApp } from "./browser.mjs";
import { cmd, liveNode, missing, sleep, withHubEnv } from "./integrations-live-node.mjs";
import { sees, textOf, typeLine, until } from "./terminal-page.mjs";

const J = JSON.stringify;
const why = missing();
if (why) throw new Error(why);
const stats = (ms) => ((s) => ({ n: s.length, p50: +s[Math.floor(s.length * 0.5)].toFixed(2), p95: +s[Math.min(s.length - 1, Math.floor(s.length * 0.95))].toFixed(2) }))([...ms].sort((a, b) => a - b));
const out = {};
const app = await withHubEnv({ PILL_HUB_FEATURES: "terminal" }, () => openApp({ width: 1440, height: 900, listen: true, webgl: !process.env.PILL_BENCH_DOM }));
let node;
try {
  node = await liveNode(app);
  cmd(app.hub, "node.remote_commands_configure", { node: node.id, enabled: true });
  const open = async (was) => {
    await app.run(`__pill.go({ project: null, screen: { kind: "terminal", node: ${J(node.id)} } })`);
    const k = await until(() => app.run(`(() => { const m = /^#\\/terminal\\/([^/?]+)\\/([^/?]+)/.exec(location.hash); const k = m && decodeURIComponent(m[1]) + '/' + decodeURIComponent(m[2]); return k && k !== ${J(was ?? "")} ? k : null; })()`), 30_000);
    await until(async () => (await textOf(app, k)) !== null, 20_000);
    return k;
  };
  const a = await open();
  await app.run(`(globalThis.__chunks = 0, __pill.the().onTerminalEvent((e) => { if (e.event.kind === 'data') __chunks++; }), true)`);
  await typeLine(app, "i=0; while [ $i -lt 4000 ]; do printf '%0124d\\n' $i; i=$((i+1)); sleep 0.001; done; echo ALL_$((5+5))");
  await sees(app, /ALL_10/, 90_000);
  out.chunks = await app.run("__chunks");
  const b = await open(a);
  await sees(app, /\S/);
  await sleep(500);
  const shown = (k) => `(() => { const v = document.querySelector('.tm-view[data-active]'), t = globalThis.__pillTerminals?.[${J(k)}]; if (!v || v.dataset.node + '/' + v.dataset.terminal !== ${J(k)} || !v.getClientRects().length || !t || t.replaying()) return false; return ${k === a ? "t.scroll().end > 3900" : "true"}; })()`;
  /** From `act` (in the page) to `k` whole and laid out, and to when that frame has been painted. */
  const switched = (act, k) => app.run(`new Promise((done, no) => { const t0 = performance.now(); ${act}; let ready = 0; const look = () => { if (${shown(k)}) { void document.querySelector('.tm-view[data-active]').offsetHeight; ready ||= performance.now() - t0; return requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => done([ready, performance.now() - t0]); c.port2.postMessage(0); }); } if (performance.now() - t0 > 20000) return no(new Error('never shown')); const c = new MessageChannel(); c.port1.onmessage = look; c.port2.postMessage(0); }; queueMicrotask(look); })`);
  const spent = async () => Object.fromEntries((await app.send("Performance.getMetrics")).metrics.filter((m) => /^(Script|Layout|RecalcStyle|Task)Duration$/.test(m.name)).map((m) => [m.name, m.value * 1000]));
  /** From `act` (in the page) to the frame after `k` is whole on screen. */
  const timed = (act, k) => app.run(`new Promise((done, no) => { const t0 = performance.now(); ${act}; const look = () => { if (${shown(k)}) return requestAnimationFrame(() => done(performance.now() - t0)); if (performance.now() - t0 > 20000) return no(new Error('never shown')); requestAnimationFrame(look); }; look(); })`);
  const tab = (k) => `[...document.querySelectorAll('.tm-tab')][${k === a ? 0 : 1}].querySelector('.tm-tab-b').click()`;
  await app.send("Performance.enable");
  const [ready, painted, work] = [[], [], []];
  for (let i = 0; i < 24; i++) {
    await switched(tab(b), b);
    await sleep(400);
    const was = await spent();
    const [r, p] = await switched(tab(a), a);
    const now = await spent();
    ready.push(r);
    painted.push(p);
    work.push(Object.fromEntries(Object.keys(now).map((k) => [k, now[k] - was[k]])));
    await sleep(400);
  }
  out.tab_back_ready_ms = stats(ready);
  out.tab_back_painted_ms = stats(painted);
  out.tab_back_work_ms = Object.fromEntries(Object.keys(work[0]).map((k) => [k, stats(work.map((w) => w[k])).p50]));
  // Where the script's share goes, by function.
  await app.send("Profiler.enable");
  await app.send("Profiler.setSamplingInterval", { interval: 200 });
  await app.send("Profiler.start");
  for (let i = 0; i < 10; i++) for (const k of [b, a]) (await switched(tab(k), k), await sleep(150));
  const { profile } = await app.send("Profiler.stop");
  const self = new Map();
  const at = new Map(profile.nodes.map((n) => [n.id, n]));
  profile.samples.forEach((id, i) => {
    const f = at.get(id).callFrame;
    const name = `${f.functionName || "(anonymous)"} ${f.url.split("/").pop()}:${f.lineNumber}:${f.columnNumber}`;
    self.set(name, (self.get(name) ?? 0) + profile.timeDeltas[i] / 1000);
  });
  out.tab_top = [...self].filter(([n]) => !/^\((idle|program)\)/.test(n)).sort((x, y) => y[1] - x[1]).slice(0, 14).map(([n, ms]) => `${(ms / 20).toFixed(2)} ${n}`);
  const attach = [];
  for (let i = 0; i < 16; i++) {
    await app.run(`(__pill.go({ project: null, screen: { kind: "none" } }), true)`);
    await until(() => app.run("!document.querySelector('.tm-view')"), 5_000, 20);
    attach.push(await timed(`__pill.go({ project: null, screen: { kind: "terminal", node: ${J(a.split("/")[0])}, session: ${J(a.split("/")[1])} } })`, a));
    await sleep(200);
  }
  out.attach_500k_ms = stats(attach);
  await typeLine(app, "clear; stty raw -echo; cat");
  await sleep(700);
  out.key_echo_ms = stats(await app.run(`(async () => {
    const [node, id] = ${J(a.split("/"))}, ta = document.querySelector('.tm-view[data-active] .xterm-helper-textarea'), took = [];
    ta.focus();
    let heard = null;
    const off = __pill.the().onTerminalEvent((e) => { if (e.node === node && e.terminal_id === id && e.event.kind === 'data') heard?.(performance.now()); });
    for (let i = 0; i < 200; i++) {
      const echo = new Promise((yes) => (heard = yes)), t0 = performance.now();
      document.execCommand('insertText', false, 'k');
      took.push((await echo) - t0);
      await new Promise((r) => setTimeout(r, 8));
    }
    off();
    return took;
  })()`));

  // The DOM renderer alone, as a phone has it.
  const src = readFileSync(createRequire(import.meta.url).resolve("@xterm/xterm"), "utf8");
  await app.run(`(() => { const m = { exports: {} }; new Function('module', 'exports', 'define', ${J(src)})(m, m.exports, undefined); globalThis.__XT = m.exports.Terminal ?? globalThis.Terminal; return !!__XT; })()`);
  await app.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  for (const ratio of process.env.PILL_BENCH_TABS ? [] : [4.5, 1, 4.5, 1]) {
    const took = await app.run(`(async () => {
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;inset:0 auto auto 0;width:380px;height:640px;z-index:99999;background:#1D1E1B';
      document.body.append(host);
      const t = new __XT({ allowProposedApi: true, cols: 48, rows: 40, fontSize: 13, scrollback: 10000, minimumContrastRatio: ${ratio}, theme: { background: '#1D1E1B', foreground: '#F4F4F1' } });
      t.open(host);
      let s = '';
      for (let i = 0; i < 1500; i++) { for (let c = 0; c < 12; c++) s += '\\x1b[' + (c % 3 ? '3' + ((i + c) % 8) : '38;2;' + ((i * 7) % 256) + ';' + ((c * 40) % 256) + ';' + ((i * 3) % 256)) + 'mw' + ((i + c) % 90 + 10) + ' '; s += '\\x1b[0m\\r\\n'; }
      await new Promise((r) => t.write(s, r));
      const took = [];
      for (let i = 0; i < 220; i++) {
        await new Promise((done) => {
          let t0 = 0;
          requestAnimationFrame(() => (t0 = performance.now()));
          const d = t.onRender(() => { d.dispose(); void host.offsetHeight; if (i >= 20) took.push(performance.now() - t0); done(); });
          t.scrollLines(-3);
        });
      }
      t.dispose();
      host.remove();
      return took;
    })()`);
    (out.dom_frame_ms ??= []).push({ contrast: ratio, ...stats(took) });
  }
} finally {
  await node?.stop().catch(() => {});
  await app.close();
}
console.log(J(out, null, 2));
if (process.argv[2]) writeFileSync(process.argv[2], J(out));
