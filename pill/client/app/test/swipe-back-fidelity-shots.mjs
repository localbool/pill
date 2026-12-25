// Pictures for the visual audit of board waves/active #55421, on the running app over the demo's stand-in hub, each in
// Ink (dark) and Paper (light):
// - phone 390x844 (a finger): the project's list scrolled; a swipe back from a thread a quarter in, halfway, then all but
//   off the edge; the list landed on; a swipe back from an outcome, whose dock is up already; right to left, halfway and
//   landed; the Inbox scrolled, and come back to;
// - tablet 834x1194 (a finger) and desktop 1440x900 (a mouse): the Inbox scrolled, and come back to.
// What each measured is said beside it. A row, the head or the dock standing elsewhere mid-swipe than landed, or a list
// come back to another place, is a fault: said at the end, and the script exits 1. Beside the pictures, `sheet.html` has
// them side by side, on its own (nothing it needs is beside it).
//
//   CHROME=… node test/swipe-back-fidelity-shots.mjs <folder>

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fidelityApp, fillLists, openList, scrolledList, sleep } from "./swipe-fidelity.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/swipe-back-fidelity");
mkdirSync(out, { recursive: true });
const faults = [];
const taken = [];

for (const size of (process.env.DEVICES ?? "phone,tablet,desktop").split(",")) {
  const { app, load, touch, drag, press } = await fidelityApp(size, { threads: size === "phone" ? 40 : 0 });
  const shot = async (name, what) => {
    await app.shot(join(out, `${name}.png`));
    taken.push(name);
    console.log(`SHOT ${name} ${J(what)}`);
  };
  try {
    const { project, lists } = fillLists(app);
    for (const mode of ["ink", "paper"]) {
      const at = `${size}-${mode}`;
      await load(`?mode=${mode}&at=${at}`);
      if (size === "phone") {
        const was = await scrolledList(app, project, 0.45);
        await shot(`${at}-1-list`, was);
        // One in the middle of the view: its row is lit while it is left, and seen whole.
        const middle = (rows) => { const ids = Object.keys(rows).filter((k) => k.startsWith("thr_")); return ids[Math.floor(ids.length / 2)]; };
        const id = middle(was.rows);
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(id)} } })`);
        await app.until(`!!document.querySelector('.app.r27.phn:not(.side) > .th')`, 15_000);
        await sleep(900);
        await drag(104);
        const quarter = await app.run(`__f.list()`);
        await shot(`${at}-2-swipe-quarter`, quarter);
        await drag(201, { from: 104, begin: false });
        const half = await app.run(`__f.list()`);
        await shot(`${at}-2-swipe-half`, half);
        await drag(388, { from: 201, begin: false });
        await sleep(1300);
        const held = await app.run(`__f.list()`);
        await shot(`${at}-3-swipe-full`, held);
        await touch("touchEnd");
        await app.until(`!__f.app().dataset.swbActive && __f.app().classList.contains('side')`, 4000);
        const landed = await app.run(`__f.list()`);
        await sleep(400);
        await shot(`${at}-4-landed`, landed);
        for (const [n, l] of [["a quarter in", quarter], ["halfway", half], ["held at the edge", held]]) if (J(l) !== J(landed)) faults.push(`${at}: ${n} is not as landed: ${J(l)} / ${J(landed)}`);
        // From an outcome, whose dock is up already: it stays where it is, undimmed.
        await app.run(`__pill.go(${J(lists[1].place)})`);
        await app.until(`!!document.querySelector('.main.s10e')`, 15_000);
        await sleep(900);
        await drag(195);
        await shot(`${at}-5-swipe-from-outcome`, await app.run(`__f.list().dock`));
        await touch("touchEnd");
        await app.until(`!__f.app().dataset.swbActive`, 4000);
        // Right to left: the swipe comes in from the right.
        await app.run(`(document.documentElement.dir = "rtl", true)`);
        const rtl = await scrolledList(app, project, 0.45);
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(middle(rtl.rows))} } })`);
        await app.until(`!!document.querySelector('.app.r27.phn:not(.side) > .th')`, 15_000);
        await sleep(900);
        await drag(189, { from: 384 });
        const over = await app.run(`__f.list()`);
        await shot(`${at}-8-rtl-swipe-half`, over);
        await touch("touchEnd");
        await app.until(`!__f.app().dataset.swbActive && __f.app().classList.contains('side')`, 4000);
        const home = await app.run(`__f.list()`);
        await sleep(400);
        await shot(`${at}-9-rtl-landed`, home);
        if (J(over) !== J(home)) faults.push(`${at}, right to left: halfway is not as landed: ${J(over)} / ${J(home)}`);
        await app.run(`(document.documentElement.dir = "ltr", true)`);
      }
      const { READ, ROWS, S, at: left } = await openList(app, lists[0], 0.6);
      await shot(`${at}-6-inbox-left`, left);
      const hash = await app.run(`location.hash`);
      await press(`(() => { const s = ${S}.getBoundingClientRect(); return (${ROWS}).filter((e) => { const r = e.getBoundingClientRect(); return r.top > s.top + 150 && r.bottom < Math.min(s.bottom, innerHeight) - 150; })[1]; })()`);
      await app.until(`location.hash !== ${J(hash)}`, 10_000);
      await sleep(900);
      await app.run(`(history.back(), true)`);
      await app.until(`location.hash === ${J(hash)} && (${ROWS}).length > 0`, 10_000);
      await sleep(2000);
      const back = await app.run(READ);
      await shot(`${at}-7-inbox-back`, back);
      if (Math.abs(back.top - left.top) > 1 || back.row !== left.row) faults.push(`${at}: the Inbox came back at ${J(back)}, left at ${J(left)}`);
    }
  } catch (e) {
    faults.push(`${size}: ${String(e.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}
// One page of them all: each size's pictures in a row, Ink over Paper.
const WORDS = { "1-list": "The list, scrolled", "2-swipe-quarter": "Swipe, a quarter in", "2-swipe-half": "Swipe, halfway", "3-swipe-full": "Swipe, at the edge", "4-landed": "Landed", "5-swipe-from-outcome": "Swipe from an outcome", "6-inbox-left": "Inbox, left", "7-inbox-back": "Inbox, after Back", "8-rtl-swipe-half": "Right to left, halfway", "9-rtl-landed": "Right to left, landed" };
const row = (at) => taken.filter((n) => n.startsWith(`${at}-`)).map((n) => `<figure><img src="data:image/png;base64,${readFileSync(join(out, `${n}.png`)).toString("base64")}" alt=""><figcaption>${WORDS[n.slice(at.length + 1)] ?? n}</figcaption></figure>`).join("");
const width = { phone: 260, tablet: 480, desktop: 760 };
writeFileSync(
  join(out, "sheet.html"),
  `<!doctype html><meta charset="utf-8"><title>Swipe back and list places</title><style>body{margin:32px;background:#e9e9e4;color:#121311;font:500 14px/20px system-ui,sans-serif}h2{margin:40px 0 12px;font-size:18px}section{display:flex;gap:20px;overflow-x:auto;padding-bottom:12px}figure{flex:none;margin:0}img{display:block;width:var(--w);border-radius:16px}figcaption{margin-top:8px}</style>${["phone", "tablet", "desktop"]
    .flatMap((size) => ["ink", "paper"].map((mode) => [size, mode, row(`${size}-${mode}`)]))
    .filter(([, , html]) => html)
    .map(([size, mode, html]) => `<h2>${size[0].toUpperCase()}${size.slice(1)}, ${mode === "ink" ? "Dark" : "Light"}</h2><section style="--w:${width[size]}px">${html}</section>`)
    .join("")}`,
);
console.log(`${taken.length} pictures, ${faults.length ? `FAULTS:\n${faults.join("\n")}` : "no faults"}`);
process.exitCode = faults.length ? 1 : 0;
