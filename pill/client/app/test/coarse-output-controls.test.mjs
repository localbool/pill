// What a finger presses under a command's output (Copy, Stop) and in a thread's Terminal drawer (Clear, Close, Run, the
// command line itself): 44px on an iPad as on a phone, the rows no taller than that, what is painted still 32
// (design/canvas.css). The command sheet's Copy is the same press, in a foot that keeps its room and stays level with it
// (design/thread-unified.css). A mouse keeps its compact 32. And a command run there is marked with one `$`, as the line
// it was typed on is, over the same first letter, and copied without it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cmd, openAppWithRoom, rows } from "./browser.mjs";
import { forcedColors } from "./ring.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const near = (a, b) => Math.abs(a - b) < 0.75;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A thread with one command run in its reply, and the Terminal, which lists it, open on two more: one done, one still running. */
async function open(app) {
  const project = app.world.projects[0];
  const thread = (await app.run(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Canvas", harness: "claude-code" }).answer`))?.output?.row?.id;
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!document.querySelector('.th #msg')`, 20_000);
  await app.run(`__pill.the().send("thread.send", { thread: ${J(thread)}, text: "Show me the canvas" }).answer`);
  const block = `[...document.querySelectorAll('.th .cbk')].at(-1)`;
  await app.until(`!!${block}?.querySelector('.cbp')`, 40_000);
  await app.run(`${block}.querySelector('.cbp').click()`);
  await app.until(`!!${block}.querySelector('.jo[data-state=done] .joa>.ib')`, 20_000);
  await app.run(`document.querySelector('.thh [aria-label=More]').click()`);
  const item = `[...document.querySelectorAll('[data-slot=menu-content]:popover-open .mi')].find((m) => m.textContent.trim() === 'Terminal')`;
  await app.until(`!!${item}`, 8_000);
  await app.run(`${item}.click()`);
  await app.until(`!!document.querySelector('.term .tri input')`, 8_000);
  const type = (words) => app.run(`(() => { const i = document.querySelector('.term .tri input'); i.value = ${J(words)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.form.requestSubmit(); return true; })()`);
  await type("npm run check");
  // Ended, not only printed: its last words can be drawn before its end is, and until then it has a Stop of its own.
  const stand = (...states) => app.until(`${J(states.join())} === [...document.querySelectorAll('.trj .jo')].map((o) => o.dataset.state + ':' + [...o.querySelectorAll('.joa>button')].map((b) => (b.classList.contains('ib') ? 'copy' : 'stop')).join('+')).join()`, 20_000);
  await stand("done:copy", "done:copy");
  // Before it prints, Stop has no Copy after it: measured the moment it is drawn so, as the first words come 250ms in.
  await app.run(`(() => {
    const look = () => {
      const stop = document.querySelector('.trj .jo[data-state=running] .joa>.btn:only-child');
      if (stop) (window.__quiet = stop.closest('.jos').getBoundingClientRect().right - stop.getBoundingClientRect().right), seen.disconnect();
    };
    const seen = new MutationObserver(look);
    seen.observe(document.querySelector('.term'), { subtree: true, childList: true, attributes: true, attributeFilter: ['data-state'] });
    return true;
  })()`);
  await type("stand-in:stream 600");
  await stand("done:copy", "done:copy", "running:stop+copy");
  return block;
}

/** Every control there: its press, and what it paints (an icon's disc, a word's pill). */
const measure = (app, block) =>
  app.run(`(() => {
    const own = (e) => {
      const r = e.getBoundingClientRect(), s = getComputedStyle(e), px = (k) => parseFloat(s[k]) || 0;
      const clip = s.backgroundClip, edge = (a) => (clip === 'border-box' ? 0 : px('border' + a + 'Width')) + (clip === 'content-box' ? px('padding' + a) : 0);
      return { name: e.getAttribute('aria-label') || e.textContent.trim() || e.tagName, icon: e.classList.contains('ib'), field: e.tagName === 'INPUT', w: r.width, h: r.height, painted: r.height - edge('Top') - edge('Bottom') };
    };
    const all = (root, sel) => [...root.querySelectorAll(sel)].map(own);
    const h = (sel) => document.querySelector(sel).getBoundingClientRect().height;
    const copy = document.querySelector('.trj .jo[data-state=running] .joa>.ib'), c = getComputedStyle(copy);
    const ends = copy.closest('.jos').getBoundingClientRect().right - copy.getBoundingClientRect().right + (c.backgroundClip === 'content-box' ? parseFloat(c.paddingRight) : 0);
    return { ends, quiet: window.__quiet ?? null, reply: all(${block}, '.jos button'), drawer: all(document.querySelector('.term'), 'button, input'), head: h('.term .trh'), line: h('.term .tri'), foot: h('.trj .jos'), wide: document.documentElement.scrollWidth - innerWidth };
  })()`);

/**
 * The command sheet, open on a command that is a thread's own: Lineage never lists the member's. It is run from the seat
 * of a thread with no message yet, on the Studio server (the machine that answers here), under a standing approval.
 */
async function openSheet(app) {
  const project = app.world.projects[0];
  const { studio, home } = app.world.remote;
  const place = rows(app.hub, "place").find((p) => p.node === home)?.id;
  assert.ok(place, "the Home server's place");
  cmd(app.hub, "node.remote_commands_configure", { node: studio, enabled: true });
  cmd(app.hub, "rule.add", { scope: { kind: "project", project }, text: "Run remote commands on Studio server without asking", kind: { kind: "standing", standing: { gate: `job.remote:${studio}:${project}` } } });
  cmd(app.hub, "thread.create", { project, title: "Lint", harness: "claude-code", place });
  let thread, job;
  for (let i = 0; i < 100 && !thread; i++) (thread = rows(app.hub, "thread").find((r) => r.project === project && r.title === "Lint")?.id) || (await sleep(200));
  assert.ok(thread, "its thread");
  const ran = execFileSync(HUB, ["cmd", "job.start", J({ thread, command: "npm run lint", node: studio }), "--as-thread-id", thread, "--data", app.hub]).toString();
  for (let i = 0; i < 100 && !job; i++) (job = rows(app.hub, "job").find((r) => r.thread === thread && r.state === "done")?.id) || (await sleep(200));
  assert.ok(job, `its command, done: ${ran.slice(0, 300)}`);
  await app.run(`(document.querySelector('.term button[aria-label="Close the terminal"]')?.click(), __pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } }), true)`);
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
  await app.until(`!!document.querySelector('.job-sheet .jop+.jos>.joa>.ib')`, 15_000);
  return app.run(`(() => {
    const f = document.querySelector('.job-sheet .jos'), b = f.querySelector('.joa>.ib'), r = b.getBoundingClientRect(), s = getComputedStyle(f), c = getComputedStyle(b);
    const middle = (e) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; };
    return { name: b.getAttribute('aria-label'), w: r.width, h: r.height, painted: c.backgroundClip === 'content-box' ? r.height - parseFloat(c.paddingTop) - parseFloat(c.paddingBottom) : r.height, room: [s.paddingTop, s.paddingBottom].map(parseFloat), word: f.querySelector('.jst').textContent, off: middle(f.querySelector('.jst')) - middle(b) };
  })()`);
}

/** Stop, alone at the foot's end while nothing is printed, is painted as far from the edge as Copy's disc is after it. */
const stopHolds = (m) => assert.ok(near(m.ends, 8) && m.quiet !== null && near(m.quiet, m.ends), `Stop alone ends where Copy does: ${J({ stop: m.quiet, copy: m.ends })}`);

/** Its foot: the state's words level with the copy button's middle, whatever its size, and room above and below them. */
function footHolds(sheet, press) {
  assert.ok(sheet.name === "Copy output" && near(sheet.w, press) && near(sheet.h, press) && near(sheet.painted, 32), J(sheet));
  assert.ok(sheet.word === "Exit 0" && near(sheet.off, 0), `its words are level with its copy button: ${J(sheet)}`);
  assert.ok(sheet.room.every((p) => p >= 4), `it keeps its room: ${J(sheet)}`);
}

async function finger(app, width, height) {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= 600 });
  await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  assert.equal(await app.run(`matchMedia('(any-hover: none) and (pointer: coarse)').matches`), true, "the page is a touch screen");
}

const NAMES = ["Clear", "Close the terminal", "Copy output", "Copy output", "Stop", "Copy output", "INPUT", "Run"];

for (const [what, width, height, phone] of [
  ["an iPad", 834, 1194, false],
  ["a phone", 390, 844, true],
]) {
  test(`${what} by touch: an output's and the Terminal's controls are 44px, painted 32, in rows no taller than they are`, async (t) => {
    const app = await openAppWithRoom({ width, height, remoteCommands: true, signal: t.signal });
    try {
      await finger(app, width, height);
      const block = await open(app);
      assert.equal(await app.run(`document.querySelector('.app.r27').classList.contains('phn')`), phone);
      const m = await measure(app, block);
      assert.deepEqual(m.drawer.map((c) => c.name), NAMES);
      assert.equal(m.reply.length, 1, J(m.reply));
      for (const c of [...m.reply, ...m.drawer]) {
        assert.ok(c.h >= 44 && c.w >= 44, `${c.name}: ${J(c)}`);
        if (!c.field) assert.ok(near(c.painted, 32), `${c.name} is painted 32: ${J(c)}`);
      }
      // 44, and the one line each of the first two has.
      assert.ok(near(m.head, 45) && near(m.line, 45) && near(m.foot, 44), J(m));
      stopHolds(m);
      assert.ok(m.wide <= 0, "nothing wider than the screen");
      // A clear edge is never a border on an icon's button: High Contrast draws one.
      await forcedColors(app, true);
      assert.deepEqual(await app.run(`[...document.querySelectorAll('.term .ib, .jos .ib')].map((e) => getComputedStyle(e).borderTopWidth).filter((w) => w !== '0px')`), []);
      await forcedColors(app, false);

      // The same output in the command sheet.
      footHolds(await openSheet(app), 44);
    } finally {
      await app.close();
    }
  });
}

test("a desktop with a mouse: the same controls keep their compact 32px; each command has one prompt, never copied", async (t) => {
  const app = await openAppWithRoom({ width: 1440, height: 900, hover: true, remoteCommands: true, signal: t.signal });
  try {
    assert.equal(await app.run(`matchMedia('(any-hover: hover) and (pointer: fine)').matches`), true, "a mouse");
    const block = await open(app);
    const m = await measure(app, block);
    assert.deepEqual(m.drawer.map((c) => c.name), NAMES);
    for (const c of [...m.reply, ...m.drawer].filter((c) => !c.field)) assert.ok(near(c.h, 32) && near(c.painted, 32), `${c.name}: ${J(c)}`);
    assert.ok(near(m.head, 41) && near(m.line, 41) && near(m.foot, 40), J(m));
    stopHolds(m);

    const said = await app.run(`[...document.querySelectorAll('.term .trc')].map((p) => {
      const s = getSelection(); s.selectAllChildren(p); const copied = s.toString().trim(); s.removeAllRanges();
      const drawn = ['::before', '::after'].map((k) => getComputedStyle(p, k).content).filter((c) => c !== 'none' && c !== 'normal');
      return { words: p.textContent, drawn, copied, at: p.querySelector('code').getBoundingClientRect().left };
    })`);
    assert.deepEqual(said.map((s) => [s.words, s.drawn, s.copied]), ["npm test", "npm run check", "stand-in:stream 600"].map((c) => [`$${c}`, [], c]));
    const typed = await app.run(`document.querySelector('.term .tri input').getBoundingClientRect().left + parseFloat(getComputedStyle(document.querySelector('.term .tri input')).paddingLeft)`);
    for (const s of said) assert.ok(Math.abs(s.at - typed) <= 2.5, `a command starts where the line's words do: ${s.at} and ${typed}`);

    footHolds(await openSheet(app), 32);
  } finally {
    await app.close();
  }
});
