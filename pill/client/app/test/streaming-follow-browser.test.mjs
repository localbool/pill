// Streaming output and a streaming thread followed to their ends, in a real browser against a real hub, at a computer's
// 1440x900 with a mouse, an iPad's 834x1194 and a phone's 390x844 with a finger, in Ink and Paper (wave
// streaming-scroll-follow). A job's output (the job sheet's "A command", jobs/Output.tsx) is at its end the moment it is
// opened mid-run, and stays there through every piece; scrolled up in it, it never moves (no write to its scroll at all)
// as pieces come; scrolled back down, it follows again. A thread's reply streaming in is followed the same way; scrolled
// up, the line read never moves and Jump to latest is offered; scrolled back down to the end, it follows again.
// The stand-in node streams a job's output for `stand-in:stream` (crates/sync/examples/stand_in_node.rs).
// `SHOTS_DIR=<folder>`: each mode's pictures are saved there (PNG, and a small WebP beside it in `webp/`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const cli = (hub, args) => {
  try {
    return JSON.parse(execFileSync(HUB, [...args, "--data", hub]).toString());
  } catch (e) {
    try {
      return JSON.parse(String(e.stdout));
    } catch {
      return { ok: false, error: String(e.stderr || e.message).slice(0, 400) };
    }
  }
};
const rows = (hub, kind) => cli(hub, ["get", "rows", JSON.stringify({ kind })]).result.map((r) => r.row);
const cmd = (hub, name, args, as = null) => cli(hub, ["cmd", name, JSON.stringify(args), ...(as ? ["--as-thread-id", as] : [])]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const madeThread = (out) => out?.result?.output?.thread ?? out?.result?.output?.row?.id ?? null;
const STREAM_LONG = "show me a long stream 600";
const MSGS = `document.querySelector('.th .msgs')`;
const PRE = `document.querySelector('.job-sheet .jop')`;
const SHOTS = process.env.SHOTS_DIR ? resolve(process.env.SHOTS_DIR) : null;
if (SHOTS) mkdirSync(join(SHOTS, "webp"), { recursive: true });

const ONLY = (process.env.SHOTS_DEVICES ?? "").split(",").filter(Boolean);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((d) => !ONLY.length || ONLY.includes(d.name));

/**
 * In the page, on a scroller: every write the app makes to its scroll counted (`writes`), and each frame as it is about
 * to be drawn (after layout and the app's own watches) sampled into `frames`: its gap to the end, its scroll, its height,
 * where the element held (`hold`) is on screen, and whether Jump to latest is offered.
 */
const probe = (name, sel) => `(() => {
  const s = ${sel};
  if (!s) return false;
  const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  const p = (window[${J(name)}] = { writes: 0, frames: [], on: false, held: null });
  Object.defineProperty(s, 'scrollTop', { configurable: true, get() { return d.get.call(this); }, set(v) { p.writes++; d.set.call(this, v); } });
  p.state = () => ({ gap: s.scrollHeight - s.clientHeight - d.get.call(s), top: d.get.call(s), h: s.scrollHeight, view: s.clientHeight, writes: p.writes, jump: !!document.querySelector('.th .desk-dn') });
  // The element at the top of the box, as deep as it goes: what the reader reads there.
  p.hold = () => {
    const top = s.getBoundingClientRect().top;
    let n = [...s.children].find((c) => c.getBoundingClientRect().bottom > top + 1);
    for (let i = 0; n && i < 12; i++) {
      const c = [...n.children].find((c) => { const r = c.getBoundingClientRect(); return r.height > 0 && r.bottom > top + 1; });
      if (!c) break;
      n = c;
    }
    p.held = n ?? null;
    return !!n;
  };
  // The scroll at rest (a finger's fling coasted out): unchanged for six frames in a row.
  p.still = () => new Promise((done) => { let last = null, same = 0, n = 0; (function look() { const now = d.get.call(s); same = now === last ? same + 1 : 0; last = now; if (same >= 6 || ++n > 300) return done(same >= 6); requestAnimationFrame(look); })(); });
  p.heldY = () => (p.held && p.held.isConnected ? p.held.getBoundingClientRect().top - s.getBoundingClientRect().top : null);
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:0;top:0;height:1px;width:1px;opacity:0;pointer-events:none';
  document.body.append(box);
  new ResizeObserver(() => { if (p.on && s.isConnected) p.frames.push({ ...p.state(), y: p.heldY() }); }).observe(box);
  (function tick() { if (!box.isConnected) return; box.style.width = box.style.width === '1px' ? '2px' : '1px'; requestAnimationFrame(tick); })();
  return true;
})()`;
const sample = async (app, name, ms) => {
  await app.run(`(window[${J(name)}].frames = [], window[${J(name)}].on = true)`);
  await sleep(ms);
  return app.run(`(window[${J(name)}].on = false, window[${J(name)}].frames.slice())`);
};
const center = (app, sel) => app.run(`(() => { const r = ${sel}.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
/** The part of `sel` a finger lands on, down its middle: from the first point to the last not covered by what lies over it. */
async function reach(app, sel) {
  const at = await app.run(`(() => {
    const s = ${sel}, r = s.getBoundingClientRect(), x = Math.round(r.left + r.width / 2);
    const on = (y) => { const e = document.elementFromPoint(x, y); return !!e && s.contains(e); };
    let top = Math.ceil(r.top), end = Math.floor(r.bottom) - 1;
    while (top < end && !on(top)) top++;
    while (end > top && !on(end)) end--;
    return { x, y: Math.round((top + end) / 2), h: end - top };
  })()`);
  assert.ok(at.h > 40, `room for a finger on ${sel}: ${J(at)}`);
  return at;
}
/** The reader's own scroll over `sel`: a wheel (a mouse) or a finger's drag (a touch screen). `dy` > 0 scrolls down. */
async function scroll(app, d, sel, dy) {
  if (!d.finger) {
    const at = await center(app, sel);
    // A mouse's ticks (120 each) for a short way; a trackpad's quick sweep (600 a frame) for a long one.
    const tick = Math.abs(dy) > 600 ? 600 : 120;
    const ticks = Math.max(1, Math.ceil(Math.abs(dy) / tick));
    for (let i = 0; i < ticks; i++) {
      await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.x, y: at.y, deltaX: 0, deltaY: Math.sign(dy) * Math.min(tick, Math.abs(dy) - i * tick) });
      await sleep(16);
    }
    return;
  }
  // A finger dragged across the box (a finger moving down the screen scrolls it up), in drags no longer than the part of
  // it a finger lands on: scrolled up, the Desk's band (Jump to latest, Desk.tsx `over`) lies over the thread's foot, and
  // a drag begun on the band scrolls nothing.
  const at = await reach(app, sel);
  const most = Math.max(40, Math.floor(at.h * 0.9));
  let left = Math.abs(dy);
  while (left > 0) {
    const run = Math.min(left, most);
    const y0 = dy < 0 ? at.y - run / 2 : at.y + run / 2;
    const way = dy < 0 ? 1 : -1;
    await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: Math.round(y0), id: 1 }] });
    // A quick swipe: a few moves, as fast as the finger goes.
    for (let i = 1; i <= 3; i++) await app.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: at.x, y: Math.round(y0 + (way * run * i) / 3), id: 1 }] });
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    left -= run;
  }
}

/** The job's sheet opened from its line in the thread (or from Lineage, where the thread lists it). */
async function openSheet(app, job) {
  await app.until(
    `(() => {
      const b = document.querySelector('.th .msgs .bgl[data-k*="${job}"] .act-b') || document.querySelector('li.lnr[data-key="job:${job}"] .lnr-b');
      if (b) { b.click(); return true; }
      const l = document.querySelector('button.lnc');
      if (l && l.getAttribute('aria-pressed') !== 'true') l.click();
      return false;
    })()`,
    20_000,
  );
}

for (const d of DEVICES) {
  test(`streaming job output and a streaming thread are followed to their ends, held still scrolled up, followed again back at the end (${d.name} ${d.width}x${d.height})`, { timeout: 600_000 }, async (t) => {
    const app = await openApp({ width: d.width, height: d.height, hover: !d.finger, remoteCommands: true, signal: t.signal });
    const notes = [];
    const threads = [];
    const jobs = [];
    try {
      const project = app.world.projects[0];
      for (const mode of ["ink", "paper"]) {
        const tag = `${d.name} ${mode}`;
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col')`, 30_000);
        await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: app.scale, mobile: d.width <= 600 });
        if (d.finger) {
          await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
          await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
        }
        const shot = async (name) => {
          if (!SHOTS) return;
          await sleep(250);
          const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${name}.png`;
          await app.shot(join(SHOTS, file));
          const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 60, clip: { x: 0, y: 0, width: d.width, height: d.height, scale: 0.5 } });
          writeFileSync(join(SHOTS, "webp", file.replace(/\.png$/, ".webp")), Buffer.from(g.data, "base64"));
        };

        step(`${tag}: a thread whose reply streams, opened at its end`);
        const title = `Streaming follow ${mode}`;
        cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
        let id;
        for (let i = 0; i < 100 && !id; i++) {
          id = rows(app.hub, "thread").find((t) => t.project === project && t.title === title)?.id;
          if (!id) await sleep(200);
        }
        assert.ok(id, `${tag}: the thread made`);
        threads.push(id);
        cmd(app.hub, "thread.send", { thread: id, text: STREAM_LONG });
        await app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } }), true)`);
        await app.until(`!!${MSGS} && ${MSGS}.querySelectorAll(':scope > [data-k]').length > 1`, 60_000);
        await app.until(`(() => { const s = ${MSGS}; return s.scrollHeight > s.clientHeight + 600 && s.scrollHeight - s.clientHeight - s.scrollTop <= 2; })()`, 90_000);
        assert.ok(await app.run(probe("__th", MSGS)), "probe on the thread");

        step(`${tag}: at the end, the reply followed in every frame`);
        let fs = await sample(app, "__th", 2000);
        assert.ok(fs.length > 10, `${tag}: frames ${fs.length}`);
        assert.ok(fs.at(-1).h > fs[0].h, `${tag}: the reply grew: ${fs[0].h} -> ${fs.at(-1).h}`);
        const off = fs.filter((f) => f.gap > 2 || f.jump);
        assert.deepEqual(off.slice(0, 5), [], `${tag}: thread at its end in every frame (${off.length} of ${fs.length} off)`);
        await shot("01-thread-streaming-at-end");

        step(`${tag}: scrolled up, the line read never moves as the reply streams below`);
        await scroll(app, d, MSGS, -Math.round(d.height * 0.6));
        await sleep(200);
        await app.run(`window.__th.still()`);
        console.log(`${tag}: scrolled up: ${J(await app.run(`window.__th.state()`))}`);
        assert.ok(await app.run(`window.__th.hold()`), "an element held");
        fs = await sample(app, "__th", 2500);
        const moved = fs.filter((f) => f.y === null || Math.abs(f.y - fs[0].y) > 2);
        assert.deepEqual(moved.slice(0, 5), [], `${tag}: the line read stays put (${moved.length} of ${fs.length} moved)`);
        assert.ok(fs.at(-1).jump, `${tag}: Jump to latest offered`);
        assert.ok(fs.at(-1).gap > 40, `${tag}: still scrolled up: ${fs.at(-1).gap}`);
        await shot("02-thread-scrolled-up-jump-to-latest");

        step(`${tag}: scrolled back down to the end, followed again`);
        // Swiped (or wheeled) down until the end is reached, however fast the reply grows meanwhile.
        let back = false;
        for (const until = Date.now() + 45_000; Date.now() < until; ) {
          const gap = await app.run(`window.__th.state().gap`);
          if ((back = gap <= 2)) break;
          await scroll(app, d, MSGS, Math.min(gap + 400, 3000));
          if (d.finger) console.log(`${tag}: swiped down: ${J(await app.run(`window.__th.state()`))}`);
        }
        assert.ok(back, `${tag}: scrolled back down to the thread's end: ${J(await app.run(`window.__th.state()`))}`);
        await sleep(800);
        fs = await sample(app, "__th", 2000);
        const off2 = fs.filter((f) => f.gap > 2 || f.jump);
        assert.deepEqual(off2.slice(0, 5), [], `${tag}: followed again (${off2.length} of ${fs.length} off)`);

        if (process.env.STREAM_THREAD_ONLY) {
          cmd(app.hub, "thread.interrupt", { thread: id });
          continue;
        }
        step(`${tag}: a job streaming its output, the thread's own, its sheet opened mid-run`);
        // The thread's own command, as an agent's tool call in the background is (never the member's own run, the
        // terminal's): from the seat of a thread holding no message yet, on the Home server, a remote command on the
        // Studio server (the stand-in that streams it), covered by a standing approval (demo/seed.mjs `remoteCommands`).
        cmd(app.hub, "thread.interrupt", { thread: id });
        const { studio, home } = app.world.remote ?? {};
        const homePlace = rows(app.hub, "place").find((p) => p.node === home)?.id;
        assert.ok(studio && homePlace, `${tag}: the Studio server and the Home server's place: ${J({ studio, home, homePlace })}`);
        cmd(app.hub, "node.remote_commands_configure", { node: studio, enabled: true });
        const gate = `job.remote:${studio}:${project}`;
        if (!rows(app.hub, "rule").some((r) => r.state === "active" && r.kind?.standing?.gate === gate))
          cmd(app.hub, "rule.add", { scope: { kind: "project", project }, text: "Run remote commands on Studio server without asking", kind: { kind: "standing", standing: { gate } } });
        const jtitle = `Streaming job ${mode}`;
        let jid = madeThread(cmd(app.hub, "thread.create", { project, title: jtitle, harness: "claude-code", place: homePlace }));
        for (let i = 0; i < 100 && !jid; i++) {
          jid = rows(app.hub, "thread").find((t) => t.project === project && t.title === jtitle)?.id;
          if (!jid) await sleep(200);
        }
        assert.ok(jid, `${tag}: the job's thread made`);
        threads.push(jid);
        const ran = cmd(app.hub, "job.start", { thread: jid, command: "stand-in:stream 5000", node: studio }, jid);
        assert.ok(ran.ok !== false && !ran.error, `${tag}: job.start: ${J(ran).slice(0, 300)}`);
        let job;
        for (let i = 0; i < 150 && !job; i++) {
          job = rows(app.hub, "job").find((j) => j.thread === jid && String(j.command).startsWith("stand-in:stream") && j.state === "running");
          if (!job) await sleep(200);
        }
        assert.ok(job, `${tag}: the job running: ${J(rows(app.hub, "job").filter((j) => j.thread === jid)).slice(0, 400)}; job.start said ${J(ran).slice(0, 300)}; asks: ${J(rows(app.hub, "ask").filter((a) => a.thread === jid).map((a) => [a.state, a.gate, a.title]))}`);
        jobs.push(job.id);
        console.log(`${tag}: job ${job.id} by ${J(job.by ?? null)}`);
        await app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(jid)} } }), true)`);
        // A backlog far taller than the box before it is opened.
        await sleep(4000);
        await openSheet(app, job.id);
        await app.until(`!!${PRE} && ${PRE}.scrollHeight > ${PRE}.clientHeight + 200`, 20_000);
        await app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
        const first = await app.run(`(() => { const s = ${PRE}; return { gap: s.scrollHeight - s.clientHeight - s.scrollTop, h: s.scrollHeight, view: s.clientHeight }; })()`);
        assert.ok(first.gap <= 2, `${tag}: opened mid-run at the end of its output at once: ${J(first)}`);
        assert.ok(await app.run(probe("__jo", PRE)), "probe on the output");

        step(`${tag}: the output followed through every piece`);
        fs = await sample(app, "__jo", 2500);
        assert.ok(fs.at(-1).h > fs[0].h + 100, `${tag}: the output grew: ${fs[0].h} -> ${fs.at(-1).h}`);
        const offJ = fs.filter((f) => f.gap > 2);
        assert.deepEqual(offJ.slice(0, 5), [], `${tag}: output at its end in every frame (${offJ.length} of ${fs.length} off)`);
        await shot("03-job-sheet-streaming-at-end");

        step(`${tag}: scrolled up in the output, nothing moves it as pieces come`);
        await scroll(app, d, PRE, -160);
        await sleep(200);
        await app.run(`window.__jo.still()`);
        const before = await app.run(`window.__jo.state()`);
        assert.ok(before.gap > 40, `${tag}: scrolled up in the output: ${J(before)}`);
        await app.run(`window.__jo.hold()`);
        fs = await sample(app, "__jo", 2500);
        assert.ok(fs.at(-1).h > before.h, `${tag}: still streaming below`);
        assert.equal(fs.at(-1).writes, before.writes, `${tag}: no write to the output's scroll while scrolled up`);
        // The line read moves only as the reader's own scroll does (none, once at rest), never by a write of the app's.
        const jumped = fs.filter((f) => f.y === null || Math.abs(f.y - fs[0].y + (f.top - fs[0].top)) > 1 || Math.abs(f.top - before.top) > 1);
        assert.deepEqual(jumped.slice(0, 5), [], `${tag}: the output's line read stays put (${jumped.length} of ${fs.length})`);

        step(`${tag}: scrolled back down to the output's end, followed again`);
        back = false;
        for (const until = Date.now() + 45_000; Date.now() < until; ) {
          const gap = await app.run(`window.__jo.state().gap`);
          if ((back = gap <= 2)) break;
          await scroll(app, d, PRE, Math.min(gap + 300, 3000));
        }
        assert.ok(back, `${tag}: scrolled back down to the output's end: ${J(await app.run(`window.__jo.state()`))}`);
        await sleep(700);
        fs = await sample(app, "__jo", 2000);
        const offJ2 = fs.filter((f) => f.gap > 2);
        assert.ok(fs.at(-1).h > fs[0].h, `${tag}: still streaming`);
        assert.deepEqual(offJ2.slice(0, 5), [], `${tag}: output followed again (${offJ2.length} of ${fs.length} off)`);

        cmd(app.hub, "job.stop", { job: job.id });
        cmd(app.hub, "thread.interrupt", { thread: id });
        await app.run(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
        await sleep(500);
      }
    } catch (e) {
      notes.push(String(e?.message ?? e));
      if (SHOTS) await app.shot(join(SHOTS, `${d.name}-failure.png`)).catch(() => {});
      throw e;
    } finally {
      for (const j of jobs) cmd(app.hub, "job.stop", { job: j });
      for (const t of threads) cmd(app.hub, "thread.interrupt", { thread: t });
      if (notes.length) console.log(`notes: ${J(notes)}`);
      await app.close();
    }
  });
}
