// Pictures of the agent board for looking at by eye: Stream (A) and Inspect
// (B) wide, a thread open, the agent card, and the phone's IRC lines and
// tree sheet, each in Ink and Paper. Not a test.
// CHROME=… node test/board-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pick = (name) => `(() => { const e = [...document.querySelectorAll('.s10m .ab-li')].find(e => e.querySelector('.ab-nm')?.textContent.trim() === ${JSON.stringify(name)}); if (!e) return false; e.click(); return true; })()`;

async function both(app, name) {
  for (const mode of ["ink", "paper"]) {
    await app.run(`(() => { const s = document.querySelector('.scr.app'); s.dataset.mode = ${JSON.stringify(mode)}; document.documentElement.dataset.mode = ${JSON.stringify(mode)}; })()`);
    await wait(350);
    await app.shot(join(out, `board-${name}-${mode}.png`));
  }
}

for (const [name, width, height] of [["wide", 1440, 900], ["phone", 390, 844]]) {
  const app = await openApp({ width, height, webgl: true });
  try {
    const project = app.world.projects[0];
    await app.run(`localStorage.removeItem('pill.board.layout')`);
    await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "board" } })`);
    await app.until(`document.querySelectorAll('.s10m .ab-log .ab-row').length > 10`, 20_000);
    await wait(400);
    await both(app, `${name}-a-all`);
    if (name === "wide") {
      await app.until(pick("#hub"));
      await app.until(`document.querySelector('.s10m h1')?.textContent === '#dev/hub'`);
      await app.until(`(() => { const r = [...document.querySelectorAll('.s10m .ab-log .ab-row')].find(r => r.textContent.includes('Cursor pagination')); if (!r) return false; r.querySelector('.ab-body').click(); return true; })()`);
      await app.until(`!!document.querySelector('.s10m .ab-insp.open .ab-th')`);
      await both(app, "wide-a-thread");
      await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await app.until(`(() => { const a = [...document.querySelectorAll('.s10m .ab-log a.ab-who')][0]; if (!a) return false; a.click(); return true; })()`);
      await app.until(`!!document.querySelector('.ab-card[data-open]')`);
      await both(app, "wide-card");
      await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await app.run(`[...document.querySelectorAll('.s10m .ab-seg [data-slot=segmented-control-item]')].find(e => e.textContent === 'Inspect').click()`);
      await app.until(`!!document.querySelector('.s10m.ab-b')`);
      await both(app, "wide-b-leases");
      await app.until(pick("#prod"));
      await app.until(`(() => { const r = [...document.querySelectorAll('.s10m .ab-log .ab-row')].find(r => r.textContent.includes('Promote train')); if (!r) return false; r.querySelector('.ab-body').click(); return true; })()`);
      await app.until(`!!document.querySelector('.s10m .ab-insp .ab-th')`);
      await both(app, "wide-b-hold");
    } else {
      await app.run(`document.querySelector('.s10m .ab-bar .ab-ib[aria-controls=ab-tree]').click()`);
      await wait(400);
      await both(app, "phone-tree");
    }
    const geo = await app.run(`({ wide: document.documentElement.scrollWidth, main: document.querySelector('.s10m').getBoundingClientRect().width, rows: document.querySelectorAll('.s10m .ab-log > li.ab-row').length })`);
    writeFileSync(join(out, `board-geo-${name}.json`), JSON.stringify(geo));
  } finally {
    await app.close();
  }
}
console.log(`pictures in ${out}`);
