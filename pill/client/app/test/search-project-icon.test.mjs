// A project's capsule leads its rows in Search as a picture, a glyph or a letter does. A capsule is an empty span drawn by
// its background (ui.tsx, `ProjectIcon`), and a rule left from when an empty mark meant "no icon" hid it and moved the
// row's name into its column; the boards' captions, `.cap` too, then widened, lifted and dimmed it. In the real app (the
// demo hub with capsules on, the built app, a headless Chrome), on a desktop (1440 by 900, a mouse), a tablet (834 by
// 1194, a finger) and a phone (390 by 844, a finger), Dark and Light:
//
//   recent    the empty open: screens of capsule projects, one line each
//   results   "launch" typed: threads and outcomes, one line and two
//   projects  the project pick's list
//   move      "Move thread to…": every project, the thread's own ("Here now") included
//
// In each, every project's mark (a capsule, a picture, a glyph, a letter) shows at 16 by 16 in full ink, level with its
// row's name, a capsule's art loaded for the mode shown, and every row's name (and second line) starts on one edge, 8px
// after the mark's column.
//
//   CHROME=… node --test test/search-project-icon.test.mjs
//   CHROME=… SEARCH_ICON_SHOTS=<folder> node --test test/search-project-icon.test.mjs   (and the pictures)

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PHONE_MAX, openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: "capsules" });
const SHOTS = process.env.SEARCH_ICON_SHOTS ? resolve(process.env.SEARCH_ICON_SHOTS) : null;
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];
const FIELD = `document.querySelector('.srw .pcm input')`;

/** Every row on show: its mark, and where its name and second line start. */
const READ = `(async () => {
  const at = (e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const out = [];
  for (const row of document.querySelectorAll('.srw .spj-l .spj-o').length ? document.querySelectorAll('.srw .spj-l .spj-o') : document.querySelectorAll('.srw .res .rr')) {
    const name = row.querySelector(':scope>.rn, :scope>.one');
    const mark = row.querySelector(':scope>.pi, :scope>.pai');
    if (!name || !mark) continue;
    const second = row.querySelector(':scope>.rw');
    const cap = mark.matches('.pic.cap');
    // A project's own mark, of any kind. Not a row's (a house, an action's), nor the blank before All and Home in the pick.
    const kind = cap ? 'capsule' : mark.matches('img') ? 'picture' : mark.matches('.ltr') ? 'letter' : mark.matches('svg.pi:not(.rc-out)') ? 'glyph' : null;
    const art = cap ? (/url\\("([^"]+)"\\)/.exec(getComputedStyle(mark).backgroundImage) ?? [])[1] ?? '' : '';
    let drawn = false;
    if (art) { const i = new Image(); i.src = art; drawn = await i.decode().then(() => i.naturalWidth > 0, () => false); }
    let ink = 1;
    for (let e = mark; e && e !== row.parentElement; e = e.parentElement) ink *= Number(getComputedStyle(e).opacity);
    // The name as it is seen: less the words for a reader alone (", in Harbor launch").
    const seen = name.cloneNode(true);
    for (const e of seen.querySelectorAll('.sr')) e.remove();
    out.push({ name: seen.textContent.trim(), ink, kind, nameMid: (at(name).t + at(name).b) / 2, cap, art, drawn, row: at(row), mark: at(mark), nameLeft: at(name).l, secondLeft: second ? at(second).l : null, picked: row.getAttribute('aria-selected') === 'true' });
  }
  return { mode: document.documentElement.dataset.mode, rows: out };
})()`;

async function key(app, k, code, keyCode, modifiers = 0) {
  for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: keyCode, modifiers });
}
async function openSearch(app, words = "") {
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
async function closeSearch(app) {
  for (let i = 0; i < 4 && (await app.run(`!!${FIELD}`)); i++) {
    await key(app, "Escape", "Escape", 27);
    await wait(300);
  }
}

test("a capsule project's icon leads its rows in Search, every name on one edge", { timeout: 600_000 }, async (t) => {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const missed = [];
  const notes = [];
  const check = (ok, what) => void (ok || missed.push(what));

  for (const [view, width, height, finger] of VIEWS) {
    const app = await openApp({ width, height, hover: !finger, signal: t.signal });
    try {
      if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const media = finger ? ["none", "coarse"] : ["hover", "fine"];
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: media[0] }, { name: "pointer", value: media[1] }, { name: "any-hover", value: media[0] }, { name: "any-pointer", value: media[1] }] });
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width <= PHONE_MAX });
      // Two capsules beside a picture (Cobalt's), a glyph (Security report's) and a letter (Platform backlog's).
      const named = (name) => rows(app.hub, "project").find((p) => p.name === name).id;
      const [cobalt, harbor, report, notesProject] = ["Cobalt", "Harbor launch", "Security report", "Field notes"].map(named);
      cmd(app.hub, "project.set_icon", { project: harbor, icon: { kind: "glyph", glyph: "capsule_butter" } });
      cmd(app.hub, "project.set_icon", { project: notesProject, icon: { kind: "glyph", glyph: "capsule_cobalt" } });
      const here = rows(app.hub, "thread").find((t) => t.project === harbor && t.title === "Launch checklist").id;

      for (const mode of ["ink", "paper"]) {
        const dark = mode === "ink" ? "dark" : "light";
        const look = async (scene, want) => {
          const shot = `search-icon-${scene}-${view}-${width}x${height}${finger ? "-coarse" : ""}-${dark}`;
          if (SHOTS) await app.shot(join(SHOTS, `${shot}.png`));
          const m = await app.run(READ);
          notes.push({ shot, ...m });
          check(m.mode === mode, `${shot}: drawn in ${m.mode}`);
          const caps = m.rows.filter((r) => r.cap);
          for (const name of want.names) check(caps.some((r) => r.name === name), `${shot}: no capsule on "${name}" (${J(caps.map((r) => r.name))})`);
          for (const kind of want.kinds ?? []) check(m.rows.some((r) => r.kind === kind), `${shot}: no project's ${kind} to measure`);
          if (want.two) check(caps.some((r) => r.secondLeft !== null), `${shot}: no capsule on a row of two lines`);
          check(m.rows.some((r) => !r.cap), `${shot}: no other mark to line up with`);
          const edge = m.rows.find((r) => !r.cap)?.nameLeft;
          for (const r of m.rows) {
            const says = `${shot}: "${r.name}"`;
            check(Math.abs(r.nameLeft - edge) <= 0.5, `${says} starts at ${r.nameLeft}, not ${edge}`);
            if (r.secondLeft !== null) check(Math.abs(r.secondLeft - edge) <= 0.5, `${says}: its second line starts at ${r.secondLeft}, not ${edge}`);
            if (!r.kind) continue;
            check(Math.abs(r.mark.w - 16) <= 0.5 && Math.abs(r.mark.h - 16) <= 0.5, `${says}: its icon is ${r.mark.w} by ${r.mark.h}, not 16 by 16`);
            check(Math.abs(r.nameLeft - r.mark.r - 8) <= 0.5, `${says}: its icon ends ${r.nameLeft - r.mark.r}px before the name, not 8`);
            check(Math.abs((r.mark.t + r.mark.b) / 2 - r.nameMid) <= 1, `${says}: its icon sits ${(r.mark.t + r.mark.b) / 2 - r.nameMid}px off the name's middle`);
            check(r.ink === 1, `${says}: its icon is drawn at ${r.ink}, not in full`);
            if (r.cap) check(r.drawn && r.art.includes(`-${dark}`), `${says}: its art is not the ${dark} one, loaded (${r.art})`);
          }
        };
        try {
          await app.run(`(localStorage.setItem('pill.theme', ${J(dark)}), Object.keys(localStorage).filter((k) => k.startsWith('pill.search.frecency.')).forEach((k) => localStorage.removeItem(k)), true)`);
          await app.send("Page.navigate", { url: "about:blank" });
          await wait(150);
          await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/` });
          await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && document.documentElement.hasAttribute('data-capsule') && !!document.querySelector('.scr')`, 45_000);
          await app.run(`document.fonts.ready.then(() => true)`);
          await wait(600);

          for (const [project, screen] of [[notesProject, "wiki"], [report, "needs"], [harbor, "wiki"], [null, "needs"], [cobalt, "needs"]]) {
            await app.run(`(__pill.go(${J({ project, screen: { kind: screen } })}), true)`);
            await wait(500);
          }
          await app.run(`(location.hash = '#/', true)`);
          await wait(500);
          await openSearch(app);
          await look("recent", { names: ["Field notes Wiki", "Harbor launch Wiki"], kinds: ["capsule", "picture", "glyph"] });
          await closeSearch(app);

          await app.run(`(location.hash = ${J(`#/p/${harbor}/t/${here}`)}, true)`);
          await wait(600);
          await openSearch(app, "launch");
          await look("results", { names: ["Launch checklist", "Launch page live", "Message Hive in Harbor launch"], two: true });
          await app.run(`(document.querySelector('.srw .spj-b').click(), true)`);
          await app.until(`!!document.querySelector('.srw .spj-l .spj-o')`, 5_000);
          await wait(300);
          await look("projects", { names: ["Field notes", "Harbor launch"], kinds: ["capsule", "picture", "glyph", "letter"] });
          await closeSearch(app);

          await openSearch(app, "move");
          const row = `[...document.querySelectorAll('.srw .res .rr')].find((r) => r.querySelector('.rn')?.childNodes[0]?.textContent.trim() === 'Move thread to…')`;
          await app.until(`!!${row}`, 10_000);
          await app.run(`(${row}.click(), true)`);
          await app.until(`!!document.querySelector('.srw .psub')`, 5_000);
          await wait(300);
          await look("move", { names: ["Field notes", "Harbor launch"], kinds: ["capsule", "picture", "glyph", "letter"] });
          await closeSearch(app);
        } catch (e) {
          missed.push(`${view} ${dark}: ${String(e.stack ?? e).slice(0, 400)}`);
          await closeSearch(app).catch(() => {});
        }
      }
    } catch (e) {
      missed.push(`${view}: ${String(e.stack ?? e).slice(0, 400)}`);
    } finally {
      await app.close();
    }
  }

  if (SHOTS) writeFileSync(join(SHOTS, "notes.json"), J({ missed, notes }, null, 2));
  assert.deepEqual(missed, [], `missed:\n${missed.join("\n")}`);
});
