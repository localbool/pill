// ⌘K Search names a project's screens by the project ("pill Inbox") and Home's bare ("Inbox"), pressed for real in
// Chrome and pictured for the UI gate's visual pass (itm_01MAGW6SQFPFTK58T8QP0K4P76): the built app against the demo
// hub, Desktop (1440x900, a mouse), Tablet (834x1194, a finger) and Phone (390x844, a finger), Dark and Light, each with
//   recent        the empty open on Home: Recent with Home's Inbox, pill's Inbox and Routines, and the Inbox and Wiki
//                 of a project whose name is too long for the row
//   goto-inside   "inbox" typed inside pill: pill Inbox, then Inbox
//   goto-home     "pill inbox" typed on Home: pill's alone, and Enter opens it
// The demo's first project is renamed "pill" first, its picture taken off. Each view checks the names, that a screen's
// row is one line, that nothing runs over sideways, that a long project's name ends in an ellipsis with the screen's
// whole after it, that a letter's tile shows, and that the line under the field stays put as words are typed; the
// desktop also renames the project with
// Search open and reads the new name in Recent. Not a unit test:
//
//   CHROME=… node test/search-project-screens-shots.mjs <folder>
//
// Writes <folder>/png/*.png and <folder>/notes.json (what each shot measured, and anything missed); exits 1 on a miss.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PHONE_MAX, openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

// Inbox history is on by name, at whatever stage it is.
process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: "inbox_history" });
const root = resolve(process.argv[2] ?? "shots/search-project-screens");
const out = join(root, "png");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const LONG = "Northern Harbour Logistics and Customer Onboarding Programme for the Spring and Summer Seasons";
const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];

const FIELD = `document.querySelector('.srw .pcm input')`;
const READ = `(() => {
  const box = document.querySelector('.srw .pal, .srw .srp');
  const res = box.querySelector('.res');
  const b = box.getBoundingClientRect();
  return {
    pointer: ['(any-hover: hover)', '(any-hover: none)', '(pointer: fine)', '(pointer: coarse)'].filter((q) => matchMedia(q).matches).join(' '),
    mode: document.documentElement.dataset.mode,
    box: [b.left, b.top, b.width, b.height].map(Math.round),
    over: [document.documentElement.scrollWidth - innerWidth, res.scrollWidth - res.clientWidth],
    line: box.querySelector('.sfr') ? box.querySelector('.sfr').getBoundingClientRect().bottom - b.top : 0,
    dot: /\\u00b7/.test(box.innerText),
    groups: [...box.querySelectorAll('.res .rg')].map((g) => ({
      name: (g.querySelector('.rgl .scg-n') ?? g.querySelector('.rgl'))?.textContent.trim() ?? '',
      rows: [...g.querySelectorAll('.rr')].map((row) => {
        const n = row.querySelector('.rn');
        const lead = n?.querySelector('.rnp>.one') ?? n;
        const tail = n?.querySelector('.rnp-t');
        const t = tail?.getBoundingClientRect();
        const tile = row.querySelector('.pic.ltr');
        const end = row.querySelector('.ra')?.getBoundingClientRect().left ?? b.right;
        const r = row.getBoundingClientRect();
        return { name: n?.textContent.trim() ?? '', second: row.querySelector('.rw')?.textContent.trim() ?? '', h: Math.round(r.height), inside: r.left >= b.left - 1 && r.right <= b.right + 1, cut: !!lead && lead.scrollWidth > lead.clientWidth, ellipsis: !!lead && getComputedStyle(lead).textOverflow === 'ellipsis', tail: t ? { text: tail.textContent, whole: t.width > 0 && t.left >= r.left && t.right <= end + 0.5 && tail.scrollWidth <= Math.ceil(t.width) } : null, icon: row.querySelector('svg use')?.getAttribute('href') ?? '', tile: tile ? getComputedStyle(tile).backgroundColor : '' };
      }),
    })),
  };
})()`;

async function key(app, k, code, keyCode, modifiers = 0) {
  for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
}
async function openPalette(app, words = "") {
  await key(app, "k", "KeyK", 75, 2);
  await app.until(`!!${FIELD}`, 10_000);
  await wait(250);
  await app.run(`(${FIELD}.focus(), true)`);
  if (words) {
    await app.send("Input.insertText", { text: words });
    await app.until(`${FIELD}?.value === ${J(words)}`, 5_000);
  }
  await wait(600);
}
async function closePalette(app) {
  for (let i = 0; i < 3 && (await app.run(`!!${FIELD}`)); i++) {
    await key(app, "Escape", "Escape", 27);
    await wait(300);
  }
}
const rowsOf = (m, name) => m.groups.find((g) => g.name === name)?.rows ?? [];
const names = (rows) => rows.map((r) => r.name);

const taken = [];
const missed = [];
const notes = [];
const check = (ok, what) => void (ok || missed.push(what));

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger });
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const media = finger ? ["none", "coarse"] : ["hover", "fine"];
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: media[0] }, { name: "pointer", value: media[1] }, { name: "any-hover", value: media[0] }, { name: "any-pointer", value: media[1] }] });
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= PHONE_MAX });
    const pill = app.world.projects[0];
    cmd(app.hub, "project.rename", { project: pill, name: "pill" });
    cmd(app.hub, "project.set_icon", { project: pill });
    cmd(app.hub, "project.create", { name: LONG });
    const long = rows(app.hub, "project").find((p) => p.name === LONG).id;
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.scr')`, 45_000);

    for (const mode of ["ink", "paper"]) {
      const dark = mode === "ink" ? "dark" : "light";
      const where = `${view} ${dark}`;
      // The theme chosen in the app's own store, and no places opened before.
      await app.run(`(localStorage.setItem('pill.theme', ${J(dark)}), Object.keys(localStorage).filter((k) => k.startsWith('pill.search.frecency.')).forEach((k) => localStorage.removeItem(k)), true)`);
      await app.send("Page.navigate", { url: "about:blank" });
      await wait(150);
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.scr')`, 45_000);
      await app.run(`document.fonts.ready.then(() => true)`);
      await wait(600);
      const go = async (project, screen) => {
        await app.run(`(__pill.go(${J({ project, screen })}), true)`);
        await wait(500);
      };
      const home = async () => {
        await app.run(`(location.hash = '#/', true)`);
        await wait(500);
      };
      const shoot = async (scene) => {
        const name = `search-${scene}-${view}-${width}x${height}${finger ? "-coarse" : ""}-${dark}`;
        const file = join(out, `${name}.png`);
        await app.shot(file);
        taken.push(file);
        const m = await app.run(READ);
        notes.push({ shot: name, ...m });
        check(m.over.every((n) => n <= 0), `${name}: runs over sideways ${J(m.over)}`);
        check(!m.dot, `${name}: a mid-dot`);
        for (const g of ["Recent", "Go to"]) {
          for (const r of rowsOf(m, g)) {
            check(!r.second, `${name}: "${r.name}" has a second line (${r.second})`);
            check(r.inside, `${name}: "${r.name}" outside the palette`);
            check(!r.tail || r.tail.whole, `${name}: "${r.name}" does not show its screen's name whole ${J(r.tail)}`);
            check(r.name.startsWith("pill ") || r.name.startsWith(LONG) ? !!r.tail && !!r.tile : r.icon === "#i-home", `${name}: "${r.name}" leads with ${r.tile || r.icon}`);
            check(!r.cut || r.ellipsis, `${name}: "${r.name}" cut with no ellipsis`);
            if (finger) check(r.h >= 44, `${name}: "${r.name}" ${r.h}px to a finger`);
          }
        }
        return m;
      };
      try {
        for (const [project, screen] of [[pill, { kind: "runs" }], [long, { kind: "wiki" }], [long, { kind: "needs" }], [null, { kind: "needs" }], [pill, { kind: "needs" }]]) await go(project, screen);
        await home();
        await openPalette(app);
        const empty = await shoot("recent");
        const recent = rowsOf(empty, "Recent");
        check(J(names(recent)) === J(["pill Inbox", "Inbox", `${LONG} Inbox`, `${LONG} Wiki`, "pill Routines"]), `${where}: Recent (${J(names(recent))})`);
        check(recent.filter((r) => r.name.startsWith(LONG)).every((r) => r.cut), `${where}: the long name is not cut, so its ellipsis is not shown`);
        if (view === "desktop") {
          cmd(app.hub, "project.rename", { project: pill, name: "Harbor" });
          await app.until(`[...document.querySelectorAll('.srw .rn')].some((n) => n.textContent.trim() === 'Harbor Inbox')`, 10_000).catch(() => missed.push(`${where}: a rename does not reach Recent`));
          cmd(app.hub, "project.rename", { project: pill, name: "pill" });
          await app.until(`[...document.querySelectorAll('.srw .rn')].some((n) => n.textContent.trim() === 'pill Inbox')`, 10_000);
        }
        await closePalette(app);

        await go(pill, { kind: "overview" });
        await openPalette(app, "inbox");
        const typed = await shoot("goto-inside");
        // The phone adds its own row ("Search thread text") under the kinds once words are typed; its kinds stay put too.
        check(Math.abs(typed.line - empty.line) < 0.1, `${where}: the line under the field moves ${typed.line - empty.line}px as words are typed`);
        const inside = names(rowsOf(typed, "Go to"));
        check(J(inside) === J(["pill Inbox", "Inbox", "pill Inbox history", "Inbox history"]), `${where}: "inbox" inside pill (${J(inside)})`);
        await closePalette(app);

        await home();
        await openPalette(app, "pill inbox");
        const cross = names(rowsOf(await shoot("goto-home"), "Go to"));
        check(J(cross) === J(["pill Inbox", "pill Inbox history"]), `${where}: "pill inbox" on Home (${J(cross)})`);
        await key(app, "Enter", "Enter", 13);
        await app.until(`!${FIELD} && location.hash === ${J(`#/p/${pill}/inbox`)}`, 5_000).catch(async () => missed.push(`${where}: Enter opened ${await app.run("location.hash")}`));
        await home();
        await openPalette(app, "pill");
        const alone = names(rowsOf(await app.run(READ), "Go to"));
        check(!alone.length, `${where}: "pill" alone lists screens (${J(alone)})`);
        await closePalette(app);
      } catch (e) {
        missed.push(`${where}: ${String(e.stack ?? e).slice(0, 400)}`);
        await closePalette(app).catch(() => {});
      }
    }
  } catch (e) {
    missed.push(`${view}: ${String(e.stack ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(root, "notes.json"), J({ taken: taken.length, missed, notes }, null, 2));
console.log(`shots: ${taken.length} taken, ${missed.length} missed`);
for (const m of missed) console.log(`missed: ${m}`);
process.exit(taken.length === 18 && !missed.length ? 0 : 1);
