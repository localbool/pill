// Pictures of the wide board under a finger (UI Quality Gate L2): every control 44 on a board 860 and over, the bar
// holding them on one line; a stream row 44 tall with its time, author and replies 44 targets and its labels, channel
// and Details words (a tap on them opens the thread); the thread's drawer, Claimed and a filter's chip with 44 targets;
// Inspect under a board of 960 a drawer, docked in three columns at 960 and over; a mouse's compact sizes; a phone's
// one flowing line and its thread sheet. iPad landscape 1194x834 by touch (Stream filtered, Stream with a thread open,
// Inspect shut, Inspect on Claimed), 1366x1024 by touch (Inspect docked), desktop 1440x900 with a mouse (Stream
// filtered, Inspect docked), phone 390x844 by touch (Stream, a thread's sheet); Ink (dark) and Paper (light). Each
// picture is the whole window, a WebP at 1x (small enough to hand on); what each measured is written to notes.txt
// beside them. Not a test.
// CHROME=… [SHOT_MODES=ink|paper] node test/coarse-board-wide-shots.mjs <folder> [ipad-1194|ipad-1366|desktop-1440|phone-390 ...]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/coarse-board-stream-drawer");
const only = process.argv.slice(3);
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const TASK = "Cursor pagination for board reads";

const measure = `(() => {
  const r = (v) => Math.round(v);
  const box = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { l: r(b.left), w: r(b.width), h: r(b.height) }; };
  const seen = (s) => [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length && getComputedStyle(e).visibility === 'visible').map((e) => e.getBoundingClientRect()).filter((b) => b.bottom > 0 && b.top < innerHeight);
  const min = (s, both) => { const hs = seen(s).map((b) => r(Math.min(b.height, both ? b.width : Infinity))); return hs.length ? Math.min(...hs) : null; };
  const i = document.querySelector('.s10m .ab-insp'), cs = getComputedStyle(i);
  const bodies = [...document.querySelectorAll('.s10m .ab-stream .ab-log .ab-row .ab-body')].map((e) => e.getBoundingClientRect().width).sort((a, b) => a - b);
  const rows = seen('.s10m .ab-stream .ab-log .ab-row').map((b) => r(b.height));
  const count = (s) => document.querySelectorAll('.s10m .ab-stream .ab-log ' + s).length;
  return {
    board: r(document.querySelector('.s10m').getBoundingClientRect().width),
    cols: getComputedStyle(document.querySelector('.s10m .ab-app')).gridTemplateColumns,
    bar: box('.s10m .ab-bar')?.h, stream: box('.s10m .ab-stream')?.w, body: r(bodies[bodies.length >> 1] ?? 0),
    rows: rows.length ? { n: rows.length, min: Math.min(...rows), at44: rows.filter((h) => h === 44).length } : null,
    inRow: { controls: count(':is(button.ab-lbl, a.ab-chn, button.ab-data)'), words: count(':is(span.ab-lbl, span.ab-chn, span.ab-data)') },
    insp: { ...box('.s10m .ab-insp'), floats: cs.position === 'absolute', shown: cs.visibility === 'visible' },
    min44: Object.fromEntries(['.ab-bar .ab-btn', '.ab-seg>[data-slot=segmented-control-item]', '.ab-search input', '.ab-pick', '.ab-tab', '.ab-acts .ab-btn', '.ab-addl input'].map((s) => [s, min('.s10m ' + s, false)]).filter(([, v]) => v !== null)),
    min44x44: Object.fromEntries(['.ab-bar .ab-ib', '.ab-x', '.ab-mini', '.ab-chip', '.ab-stream .ab-ts a', '.ab-stream a.ab-who', '.ab-stream .ab-rep', '.ab-insp button.ab-lbl', '.ab-insp .ab-meta .ab-rep', '.ab-insp .ab-chn', '.ab-insp a.ab-who', '.ab-insp .ab-ts a', '.ab-insp button.ab-data', '.ab-tlink'].map((s) => [s, min('.s10m ' + s, true)]).filter(([, v]) => v !== null)),
    overflowX: document.documentElement.scrollWidth - innerWidth, vw: innerWidth, vh: innerHeight,
  };
})()`;

const pick = (name) => `(() => { const e = [...document.querySelectorAll('.s10m .ab-li')].find(e => e.querySelector('.ab-nm')?.textContent.trim() === ${J(name)}); if (!e) return false; e.click(); return true; })()`;
const escape = `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`;
const toInspect = async (app) => {
  if (await app.run(`!!document.querySelector('.s10m.ab-b')`)) return;
  await app.run(`[...document.querySelectorAll('.s10m .ab-seg [data-slot=segmented-control-item]')].find(e => e.textContent === 'Inspect').click()`);
  await app.until(`!!document.querySelector('.s10m.ab-b')`, 10_000);
};
/** A thread with labels and replies, opened by a tap on its first label (a row's words under a finger), or on the row
 *  itself with a mouse (where a label is the filter's button). */
const openLabelled = async (app) => {
  await app.until(pick("All channels"), 10_000);
  await app.until(`!!document.querySelector('.s10m .ab-log .ab-row .ab-chn')`, 10_000);
  await app.run(`(() => { const r = [...document.querySelectorAll('.s10m .ab-log .ab-row:not(.reply)')].find(r => r.querySelector('.ab-lbl') && r.querySelector('.ab-rep')); (r.querySelector('span.ab-lbl') ?? r).click(); })()`);
  await app.until(`!!document.querySelector('.s10m .ab-insp.open .ab-meta .ab-chn')`, 10_000);
};
const STEPS = {
  // a filter's chip beside search: a label pressed in the thread it came from, then the drawer shut
  "stream-chips": async (app) => {
    await openLabelled(app);
    await app.run(`document.querySelector('.s10m .ab-insp.open .ab-blk button.ab-lbl').click()`);
    await app.run(escape);
    await app.until(`!!document.querySelector('.s10m .ab-chips .ab-chip') && !document.querySelector('.s10m .ab-insp.open')`, 10_000);
  },
  "stream-thread": async (app) => {
    await app.run(`[...document.querySelectorAll('.s10m .ab-chips .ab-chip')].forEach(c => c.click())`);
    await app.until(`!document.querySelector('.s10m .ab-chips .ab-chip')`, 5_000);
    await openLabelled(app);
  },
  stream: async (app) => {
    await app.until(pick("All channels"), 10_000).catch(() => {});
  },
  "thread-sheet": async (app) => {
    await app.run(`(() => { const r = [...document.querySelectorAll('.s10m .ab-log .ab-row:not(.reply)')].find(r => r.querySelector('.ab-lbl') && r.querySelector('.ab-rep')); r.querySelector('.ab-lbl').click(); })()`);
    await app.until(`!!document.querySelector('.s10m .ab-insp.open .ab-meta .ab-chn')`, 10_000);
  },
  "inspect-shut": async (app) => {
    await app.run(escape);
    await app.run(`[...document.querySelectorAll('.s10m .ab-chips .ab-chip')].forEach(c => c.click())`);
    await app.until(pick("All channels"), 10_000);
    await toInspect(app);
    await app.until(`!document.querySelector('.s10m .ab-insp.open')`, 10_000);
  },
  "inspect-claimed": async (app) => {
    await toInspect(app);
    await app.run(`document.querySelector('.s10m .ab-bar .ab-ib[aria-controls=ab-insp]')?.click()`);
    await app.until(`document.querySelectorAll('.s10m .ab-insp.open .ab-tlink').length > 0`, 10_000);
  },
  // docked (960 and over), a task open: its Claimed block, labels, replies and their Details
  "inspect-docked": async (app) => {
    await app.run(escape);
    await app.run(`[...document.querySelectorAll('.s10m .ab-chips .ab-chip')].forEach(c => c.click())`);
    await toInspect(app);
    await app.until(pick("#hub"), 10_000);
    await app.until(`(() => { const r = [...document.querySelectorAll('.s10m .ab-log .ab-row')].find(r => r.textContent.includes(${J(TASK)})); if (!r) return false; r.click(); return true; })()`, 10_000);
    await app.until(`document.querySelector('.s10m .ab-insp.open .ab-th')?.textContent === ${J(TASK)} && !!document.querySelector('.s10m .ab-insp .ab-acts .ab-btn')`, 10_000);
  },
};

for (const [device, width, height, touch, shots] of [
  ["ipad", 1194, 834, true, ["stream-chips", "stream-thread", "inspect-shut", "inspect-claimed"]],
  ["ipad", 1366, 1024, true, ["inspect-docked"]],
  ["desktop", 1440, 900, false, ["stream-chips", "inspect-docked"]],
  ["phone", 390, 844, true, ["stream", "thread-sheet"]],
]) {
  if (only.length && !only.includes(`${device}-${width}`)) continue;
  const app = await openApp({ width, height, hover: !touch, scale: 1 });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const project = app.world.projects[0];
    for (const mode of (process.env.SHOT_MODES ?? "ink,paper").split(",")) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      await app.run(`localStorage.removeItem('pill.board.layout')`);
      await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "board" } })`);
      await app.until(`document.querySelectorAll('.s10m .ab-log .ab-row').length > 5`, 15_000);
      for (const shot of shots) {
        await STEPS[shot](app);
        await wait(600);
        const m = await app.run(measure);
        const name = `${device}-${width}x${height}${touch ? "-coarse" : "-mouse"}-${shot}-${mode}.webp`;
        const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 70, clip: { x: 0, y: 0, width: m.vw, height: m.vh, scale: 1 } });
        writeFileSync(join(out, name), Buffer.from(g.data, "base64"));
        notes.push(`${name}: board=${m.board} cols="${m.cols}" bar=${m.bar} stream=${m.stream} body=${m.body} rows=${J(m.rows)} inRow=${J(m.inRow)} insp=${J(m.insp)} min44=${J(m.min44)} min44x44=${J(m.min44x44)} overflowX=${m.overflowX} window=${m.vw}x${m.vh}`);
      }
      // Shut what is open; the next mode is back on Stream by its own navigate and removeItem.
      await app.run(escape);
    }
  } catch (e) {
    notes.push(`${device} ${width}x${height}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
