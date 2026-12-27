#!/usr/bin/env node
// Code Mode's contact sheet (UI Quality Gate, layer 3; itm_01MAF2HH8FHSPW30ABPJ9WQ3HG), drawn by the real app against
// a real hub, at Desktop (1440x900, mouse), Tablet (834x1194, finger) and Phone (390x844, finger), in Dark (ink) and
// Light (paper): a script past the 32 steps its entry keeps ("+9 more steps"), live and settled; the picture a step
// returned and the ones a script showed itself; a script that only showed a picture; one whose picture is gone; its line
// opened; and a picture opened. Each frame is checked too (nothing wider than the screen, every picture decoded, no
// file's own name on screen, no outline); a check that fails is said and fails the run.
//
//   CHROME=/path/to/chrome node test/code-mode-shots.mjs --out /tmp/cm-shots [--stamp "<branch> <sha>"]

import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openApp } from "./browser.mjs";

const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/cm-shots");
const STAMP = arg("--stamp", "");
mkdirSync(OUT, { recursive: true });
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];

const app = await openApp({ width: 1440, height: 900, hover: true });
const base = `http://127.0.0.1:${app.port}/`;
const manifest = { stamp: STAMP, shots: [], failed: [] };
let n = 0;

const metrics = (f, scale = 2) => app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: scale, mobile: f.finger });

// What the scripts "captured": this app's own Home at each size, on the thread's machine, in a folder with a space.
const DIR = mkdtempSync(join(tmpdir(), "cm-shots-"));
const KEPT = join(DIR, "Application Support");
mkdirSync(KEPT);
for (const [i, f] of FRAMES.entries()) {
  await metrics(f, 1);
  await sleep(600);
  const file = join(OUT, `source-${f.name}.png`);
  await app.shot(file);
  copyFileSync(file, join(KEPT, `tool-${i + 1}-image.png`));
}
await metrics(FRAMES[0]);

async function threadWith(title, text, ended) {
  const made = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(title)}, harness: "claude-code" }).answer`);
  if (!made.ok) throw new Error(J(made));
  const id = made.output.row.id;
  await app.until(`!!__pill.the().row('thread', ${J(id)})`);
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
  await app.until(`!!document.querySelector('#th-title')`, 15_000);
  const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(id)}, text: ${J(text)} }).answer`);
  if (!sent.ok) throw new Error(J(sent));
  const pieces = `(__pill.the().thread(${J(id)})?.pieces ?? [])`;
  await app.until(ended ? `${pieces}.some((p) => p.entry?.text === 'All set.')` : `${pieces}.some((p) => p.entry?.inner_past === 9)`, 60_000);
  return id;
}

let touched = false;
async function frame(f, mode, thread) {
  if (!f.finger && touched) {
    await app.renew();
    touched = false;
  }
  await metrics(f);
  if (f.finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    touched = true;
  }
  await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!document.querySelector('#th-title') && !!document.querySelector('.th article.ag')`, 20_000);
  await sleep(900);
}

const settle = () => app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
const center = async (sel, block = "center") => {
  await settle();
  const ok = await app.run(`(() => { const e = ${sel}; e?.scrollIntoView({ block: ${J(block)} }); return !!e; })()`);
  await settle();
  return ok;
};
const click = async (sel) => {
  const ok = await app.run(`(() => { const e = ${sel}; if (!e) return false; e.click(); return true; })()`);
  await settle();
  return ok;
};
const check = (where, what, ok) => {
  if (ok) return;
  manifest.failed.push(`${where}: ${what}`);
  console.error(`FAILED ${where}: ${what}`);
};

async function shot(surface, f, theme) {
  await settle();
  await sleep(500);
  const file = `${String(++n).padStart(2, "0")}-${surface}-${f.name}-${theme}.png`;
  await app.shot(join(OUT, file));
  const where = `${surface} ${f.name} ${theme}`;
  const facts = await app.run(`(() => {
    const lines = document.querySelector('.th');
    return {
      over: document.documentElement.scrollWidth - innerWidth,
      wide: [...lines.querySelectorAll('.al-pics, .al-pics *, .al-more, .al-more *')].filter((e) => !e.closest('.limg-sr') && e.getBoundingClientRect().right > innerWidth + 1).length,
      broken: [...lines.querySelectorAll('.al-pics img')].filter((i) => i.complete && !i.naturalWidth).length,
      hash: /tool-\\d-image/.test([...lines.querySelectorAll('.al')].map((e) => e.innerText).join(' ')) || !![...document.querySelectorAll('.al-pics [aria-label], .al-pics img')].find((e) => /tool-\\d/.test((e.getAttribute('aria-label') ?? '') + (e.alt ?? ''))),
      // The strip draws nothing of its own, and each picture's button is no larger than the picture on its 4px mat (44px at least).
      boxed: [...lines.querySelectorAll('.al-pics')].filter((e) => { const st = getComputedStyle(e); return st.backgroundColor !== 'rgba(0, 0, 0, 0)' || st.paddingTop !== '0px' || st.overflowY === 'auto'; }).length,
      loose: [...lines.querySelectorAll('.al-pics .limg-b')].filter((b) => { const w = b.getBoundingClientRect().width; return w > Math.max(44, b.querySelector('img').getBoundingClientRect().width + 8) + 1; }).length,
      // Its edge is its line's words' edge, and its mat is told from the ground it stands on.
      off: [...lines.querySelectorAll('.al-pics')].filter((e) => { const li = e.closest('.al'); const w = li.querySelector('.alv') ?? li.querySelector('.ax'); return Math.abs(e.getBoundingClientRect().left - w.getBoundingClientRect().left) > 1.5; }).length,
      past: [...lines.querySelectorAll('.al-pics .limg-b, .al-pics .limg-err')].filter((e) => e.getBoundingClientRect().right > e.closest('.btw').getBoundingClientRect().right + 1).length,
      flat: [...lines.querySelectorAll('.al-pics .limg-b')].filter((b) => getComputedStyle(b).paddingTop !== '4px' || getComputedStyle(b).backgroundColor === getComputedStyle(document.querySelector('.pd') ?? document.body).backgroundColor).length,
      ringed: [...lines.querySelectorAll('.al-pics :is(.limg-b, .limg-w, .limg-err, .limg-err-b)')].filter((b) => getComputedStyle(b).borderTopWidth !== '0px').length,
      // A finger's targets are 44px, a picture's and Retry's alike.
      small: matchMedia('(pointer: coarse)').matches ? [...lines.querySelectorAll('.al-pics button')].filter((b) => { const r = b.getBoundingClientRect(); return r.width < 43.5 || r.height < 43.5; }).length : 0,
    };
  })()`);
  check(where, `the page is ${facts.over}px wider than the screen`, facts.over <= 0);
  check(where, `${facts.wide} parts of a line run off the screen`, facts.wide === 0);
  check(where, `${facts.broken} broken pictures`, facts.broken === 0);
  check(where, "a file's own name is shown", !facts.hash);
  check(where, `${facts.boxed} picture strips draw a panel of their own`, facts.boxed === 0);
  check(where, `${facts.loose} pictures stand in a frame wider than they are`, facts.loose === 0);
  check(where, `${facts.off} picture strips off their line's words' edge`, facts.off === 0);
  check(where, `${facts.past} pictures past the column's end`, facts.past === 0);
  check(where, `${facts.flat} pictures with no mat to tell them from the page`, facts.flat === 0);
  check(where, `${facts.ringed} pictures or tiles with an outline`, facts.ringed === 0);
  check(where, `${facts.small} targets under 44px`, facts.small === 0);
  manifest.shots.push({ file, surface, viewport: `${f.width}x${f.height}`, theme, ...facts });
  console.log(`shot: ${file}`);
}

const DONE = await threadWith("Check the preview", `Show me code mode in ${DIR}`, true);
const LIVE = await threadWith("Read the manual", "Show me a long script at work", false);

const work = (words) => `[...document.querySelectorAll('.th article.ag .btw')].find((b) => b.textContent.includes(${J(words)}))`;
const ready = (sel, count) => app.until(`(() => { const p = [...(${sel}?.querySelectorAll('.al-pics img') ?? [])]; return p.length === ${count} && p.every((i) => i.complete && i.naturalWidth > 0); })()`, 20_000);

for (const [mode, theme] of MODES) {
  for (const f of FRAMES) {
    const where = `${f.name} ${theme}`;
    await frame(f, mode, DONE);

    // 1. A long script, folded (its line counts the rest) and opened at its foot.
    const long = work("Read 32 files");
    await app.until(`!!${long}`, 15_000);
    check(where, "the folded line counts the rest", (await app.run(`${long}.querySelector('.wkt')?.textContent`)) === "Read 32 files, and 9 more");
    await click(`${long}.querySelector('.wkh .fold')`);
    await app.until(`!!${long}?.querySelector('.al-more')`, 10_000);
    check(where, "the counted line's words", (await app.run(`${long}.querySelector('.al-more').innerText.trim()`)) === "+9 more steps");
    check(where, "the counted line has nothing to press", await app.run(`!${long}.querySelector('.al-more button')`));
    check(where, "the counted line's words stand on its neighbours' edge", await app.run(`(() => { const x = (e) => e.getBoundingClientRect().left; const m = ${long}.querySelector('.al-more .ax'); const p = ${long}.querySelector('.al-more').previousElementSibling; const w = p.querySelector('.alv') ?? p.querySelector('.ax'); return Math.abs(x(m) - x(w)) < 1.5; })()`));
    await center(`${long}.querySelector('.al-more')`);
    await shot("long-script", f, theme);
    await click(`${long}.querySelector('.wkh .fold')`);

    // 2. A step's picture, and the script's own two.
    const pics = work("browser steps");
    await click(`${pics}?.querySelector('.wkh .fold')`);
    await center(`${pics}?.querySelector('.al-pics')`, "nearest");
    await ready(pics, 3).catch(() => check(where, "the script's three pictures are drawn", false));
    check(where, "the script's own pictures are called so", await app.run(`!!${pics}?.innerText.includes('Showed 2 pictures')`));
    const names = await app.run(`[...(${pics}?.querySelectorAll('.limg-b') ?? [])].map((b) => b.getAttribute('aria-label'))`);
    check(where, `each picture has a name of its own, not ${J(names)}`, J(names) === J(["Open Took a screenshot of Home", "Open Picture 1 of 2", "Open Picture 2 of 2"]));
    // Two wide pictures stand side by side however narrow the column (its own two are tall: a wide one in their place).
    check(where, "two wide pictures share a row", await app.run(`(async () => {
      const own = [...${pics}.querySelectorAll('.al-pics[data-many] img')], wide = ${pics}.querySelector('.al-pics:not([data-many]) img').src, was = own.map((i) => i.src);
      const all = (srcs) => Promise.all(own.map((i, n) => ((i.src = srcs[n]), i.decode())));
      await all(own.map(() => wide));
      const [a, b] = own.map((i) => i.getBoundingClientRect());
      await all(was);
      return a.top === b.top && b.left > a.right && a.width > a.height;
    })()`));
    await center(pics);
    await shot("script-pictures", f, theme);

    // 3. A script that only showed a picture (no fold), and one whose picture is gone.
    const one = work("Checked the finished page");
    await center(`${one}`, "nearest");
    await ready(one, 1).catch(() => check(where, "the lone picture is drawn", false));
    const gone = work("Checked the last build");
    await app.until(`!!${gone}?.querySelector('.limg-err')`, 20_000).catch(() => check(where, "a picture that is gone says so", false));
    check(where, "a tile under its own line never says that line again", await app.run(`(() => { const t = ${gone}?.querySelector('.limg-err'); return !!t && t.innerText.trim().split(/\\s*\\n\\s*/).join('|') === 'Preview unavailable|Retry' && t.getAttribute('aria-label') === 'Checked the last build, Preview unavailable'; })()`));
    if (!f.finger) {
      // Under the pointer the mat steps off both itself at rest and the page (Light's control step is the page itself).
      const mat = () => app.run(`getComputedStyle(${one}.querySelector('.limg-b')).backgroundColor`);
      const at = await app.run(`(() => { const e = ${one}.querySelector('.limg-b'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
      const rest = await mat();
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at[0], y: at[1] });
      await settle();
      const over = await mat();
      const page = await app.run(`getComputedStyle(document.querySelector('.pd') ?? document.body).backgroundColor`);
      check(where, `a picture's mat answers the pointer (${rest}, over it ${over}, the page ${page})`, over !== rest && over !== page);
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
      await settle();
    }
    await center(`${one}`);
    await shot("picture-alone-and-gone", f, theme);

    // 4. Its line opened: what it ran right under the line, then its picture.
    await click(`${one}.querySelector('.alh')`);
    await app.until(`!!${one}.querySelector('.ald .ald-src, .ald .ald-out')`, 15_000).catch(() => check(where, "an opened line says what it ran", false));
    check(where, "an opened line's detail stands right under it, before its picture", await app.run(`(() => { const [h, d, p] = ['.alh', '.ald', '.al-pics'].map((s) => ${one}.querySelector(s).getBoundingClientRect()); return d.top - h.bottom < 8 && p.top >= d.bottom; })()`));
    await center(`${one}`);
    await shot("picture-line-open", f, theme);
    await click(`${one}.querySelector('.alh')`);

    // 5. Pressed, it opens whole, called by its line's words.
    await click(`${one}.querySelector('.limg-b')`);
    await app.until(`[...document.querySelectorAll('img')].some((i) => !i.closest('.al-pics') && i.naturalWidth > 0 && i.getBoundingClientRect().height > 200)`, 15_000).catch(() => check(where, "a pressed picture opens", false));
    check(where, "the opened picture is called by its line", await app.run(`!/tool-\\d-image/.test(document.body.innerText)`));
    await shot("picture-open", f, theme);

    // 6. Still at work: the count is the live end, and the run's own line keeps up.
    await frame(f, mode, LIVE);
    await app.until(`[...document.querySelectorAll('.live .arun .one')].some((e) => e.textContent === '+9 more steps')`, 15_000).catch(() => check(where, "the live strip counts the newest steps", false));
    await center(`document.querySelector('.live')`);
    await shot("long-script-live", f, theme);
  }
}

writeFileSync(join(OUT, "manifest.json"), `${J(manifest, null, 1)}\n`);
console.log(`shots: ${n} in ${OUT}, ${manifest.failed.length} checks failed`);
await app.close?.();
process.exit(manifest.failed.length ? 1 : 0);
