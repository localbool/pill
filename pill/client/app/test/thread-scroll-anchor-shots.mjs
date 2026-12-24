// Pictures for the 4-layer UI gate's visual audit of the long-thread scroll anchor fix (sync engine's window front
// anchor, thread/follow.ts, thread/virtual.ts): a long thread (a window of 200 pieces and more) held at its end after
// bursts of live work, on a desktop's 1440x900 with a mouse, an iPad's 834x1194 and a phone's 390x844 with a finger,
// Ink and Paper each; and the same thread scrolled up mid-thread before and after live bursts (Ink on the desktop, Ink
// and Paper on every surface); parked there through 500 live pieces (far past the window's cap: the turn read is kept,
// the reader-aware front cut), back at the end (the window cut back to its bound), and scrolled up above a long reply
// as it streams (measured once a frame, never once a piece). On the app as a person meets it (demo/run.mjs: a real hub,
// a stand-in node).
//
//   CHROME=<headless chrome> node test/thread-scroll-anchor-shots.mjs [--out <dir>]
//
// Writes <dir>/<nn>-<state>-<surface>.png and <dir>/manifest.json (default dir: qa-shots/thread-scroll-anchor). Exit 1
// on any step that throws.

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const at = process.argv.indexOf("--out");
const OUT = resolve(at > 0 ? process.argv[at + 1] : join(here, "../qa-shots/thread-scroll-anchor"));
mkdirSync(OUT, { recursive: true });
const HUB = resolve(here, "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MSGS = `document.querySelector('.th .msgs')`;
const BURST = (n) => `show me a long run of work ${n}`;
const STREAM = (n) => `show me a long stream ${n}`;
const SURFACES = [
  { name: "desktop-ink", width: 1440, height: 900, finger: false, mode: "ink", up: true },
  { name: "desktop-paper", width: 1440, height: 900, finger: false, mode: "paper", up: true },
  { name: "ipad-ink", width: 834, height: 1194, finger: true, mode: "ink", up: true },
  { name: "ipad-paper", width: 834, height: 1194, finger: true, mode: "paper", up: true },
  { name: "phone-ink", width: 390, height: 844, finger: true, mode: "ink", up: true },
  { name: "phone-paper", width: 390, height: 844, finger: true, mode: "paper", up: true },
];
const manifest = { tool: "thread-scroll-anchor-shots", shots: [], notes: [] };

const STATE = (id) => `(() => {
  const s = ${MSGS}, w = __pill.the().thread(${J(id)});
  const top = s.getBoundingClientRect().top;
  const read = [...s.querySelectorAll(':scope > [data-k]')].find((a) => a.getBoundingClientRect().bottom > top + 1);
  return { top: Math.round(s.scrollTop), gap: Math.round(s.scrollHeight - s.clientHeight - s.scrollTop), jump: !!document.querySelector('.th .desk-dn'), after: w?.after ?? null, last: w?.last ?? null, pieces: w?.pieces?.length ?? 0, read: read?.dataset.k ?? null, readY: read ? Math.round(read.getBoundingClientRect().top - top) : null, pointer: matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine', mode: document.documentElement.dataset.mode };
})()`;
const STILL = `new Promise((done) => {
  const s = ${MSGS};
  let last = null, same = 0, n = 0;
  (function look() {
    const now = JSON.stringify([s.scrollTop, s.scrollHeight]);
    same = now === last ? same + 1 : 0;
    last = now;
    if (same >= 8 || ++n > 600) return done(same >= 8);
    requestAnimationFrame(look);
  })();
})`;

async function burst(app, id, n) {
  const before = Number(rows(app.hub, "thread").find((x) => x.id === id)?.last_seq ?? 0);
  cmd(app.hub, "thread.send", { thread: id, text: BURST(n) });
  for (let i = 0; ; i++) {
    const t = rows(app.hub, "thread").find((x) => x.id === id);
    if (t && Number(t.last_seq ?? 0) >= before + n && !t.turn && t.state !== "running") break;
    if (i > 240) throw new Error(`the burst of ${n} was not told in time`);
    await sleep(250);
  }
  await app.until(`(() => { const w = __pill.the().thread(${J(id)}); return !!w && w.last >= ${before + n}; })()`, 15_000);
  await sleep(400);
  await app.run(STILL);
}

async function wheel(app, deltaY) {
  const p = await app.run(`(() => { const r = ${MSGS}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: p.x, y: p.y, deltaX: 0, deltaY });
}

const app = await openApp({ long: 1, entries: 400, width: 1440, height: 900, hover: true });
let code = 0;
let n = 0;
try {
  const id = app.world.long[0];
  for (let i = 0; ; i++) {
    const t = rows(app.hub, "thread").find((x) => x.id === id);
    if (t && Number(t.last_seq ?? 0) > 400 && !t.turn && t.state !== "running") break;
    if (i > 600) throw new Error("the long history was not told in time");
    await sleep(500);
  }
  const base = await app.run("location.origin + location.pathname");
  const shot = async (state, s) => {
    await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
    await sleep(500);
    const file = `${String(++n).padStart(2, "0")}-${state}-${s.name}.png`;
    await app.shot(join(OUT, file));
    const facts = await app.run(STATE(id));
    manifest.shots.push({ file, state, surface: s.name, viewport: `${s.width}x${s.height}`, ...facts });
    console.log(`shot: ${file} ${J(facts)}`);
    return facts;
  };
  for (const s of SURFACES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: s.width, height: s.height, deviceScaleFactor: 2, mobile: s.finger });
    if (s.finger) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
    }
    await app.send("Page.navigate", { url: `${base}${s.mode === "paper" ? "?mode=paper" : ""}` });
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(s.mode)}`, 30_000);
    await app.run(`(__pill.go({ project: __pill.the().row('thread', ${J(id)})?.project ?? null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
    await app.until(`${MSGS} && ${MSGS}.querySelectorAll(':scope > [data-k]').length > 0 && ${MSGS}.scrollHeight - ${MSGS}.clientHeight - ${MSGS}.scrollTop <= 2`, 30_000);
    await app.run(STILL);
    await burst(app, id, 40);
    await burst(app, id, 30);
    const pinned = await shot("pinned-after-bursts", s);
    if (pinned.gap > 1 || pinned.jump) manifest.notes.push(`${s.name}: not at its end after bursts: ${J(pinned)}`);
    if (!s.up) continue;
    for (let i = 0; i < 2; i++) {
      await wheel(app, -Math.round(s.height * 0.9));
      await sleep(250);
    }
    await app.run(STILL);
    const before = await shot("scrolled-up-before-bursts", s);
    await burst(app, id, 40);
    await burst(app, id, 30);
    const after = await shot("scrolled-up-after-bursts", s);
    if (before.read !== after.read || Math.abs((before.readY ?? 0) - (after.readY ?? 0)) > 1) manifest.notes.push(`${s.name}: what was read moved: ${J({ before, after })}`);
    // Parked there through 500 live pieces: far past the window's cap, so a cut to its newest 300 would take the turn read.
    await burst(app, id, 250);
    await burst(app, id, 250);
    const parked = await shot("parked-after-500-live", s);
    if (after.read !== parked.read || Math.abs((after.readY ?? 0) - (parked.readY ?? 0)) > 1) manifest.notes.push(`${s.name}: what was read moved through 500 live pieces: ${J({ after, parked })}`);
    // Back at the end by the reader's wheel: the window held for the reader is cut back to its bound.
    for (let i = 0; i < 80; i++) {
      if ((await app.run(STATE(id))).gap <= 2) break;
      await wheel(app, 400);
      await sleep(60);
    }
    await app.run(STILL);
    await sleep(1_000);
    const back = await shot("back-at-end", s);
    if (back.gap > 2 || back.jump) manifest.notes.push(`${s.name}: not at its end: ${J({ parked, back })}`);
    // A long reply streaming, the reader scrolled up a little above it.
    const h0 = await app.run(`${MSGS}.scrollHeight`);
    cmd(app.hub, "thread.send", { thread: id, text: STREAM(600) });
    await app.until(`(() => { const s = ${MSGS}; return s.scrollHeight > ${h0} + 900 && s.scrollHeight - s.clientHeight - s.scrollTop <= 2; })()`, 60_000);
    for (let i = 0; i < 2; i++) {
      await wheel(app, -Math.round(s.height * 0.35));
      await sleep(150);
    }
    await sleep(600);
    const streaming = await shot("streaming-scrolled-up", s);
    await sleep(1_500);
    const still = await app.run(STATE(id));
    if (streaming.read !== still.read || Math.abs((streaming.readY ?? 0) - (still.readY ?? 0)) > 1) manifest.notes.push(`${s.name}: what was read moved as the reply streamed: ${J({ streaming, still })}`);
    if (!still.jump) manifest.notes.push(`${s.name}: Jump to latest not offered above a streaming reply: ${J(still)}`);
    cmd(app.hub, "thread.interrupt", { thread: id });
    for (let i = 0; i < 100; i++) {
      const t = rows(app.hub, "thread").find((x) => x.id === id);
      if (t && t.state !== "running" && !t.turn) break;
      await sleep(200);
    }
    await sleep(400);
  }
} catch (e) {
  code = 1;
  manifest.notes.push(String(e?.stack ?? e));
  console.error(e);
} finally {
  writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));
  await app.close();
}
process.exit(code);
