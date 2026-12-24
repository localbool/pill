// Pictures of the screens the polish fixes touch, on the rich demo seed, for looking at by eye: Settings > Places
// (the Linux build box online) and Harnesses, the code review ask, the restart approval, and an outcome's "Part of"
// line with a task open. Wide and phone, Ink and Paper. Not a test.
// CHROME=… node test/polish-shots.mjs <folder>

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const notes = [];
const settle = (ms = 600) => new Promise((r) => setTimeout(r, ms));
/**
 * Opens the ask `title` from the Inbox's list, and waits until its own screen (`.main.akv`) shows it with `ready` (an
 * expression over that screen, `v`). Its row is found by `.pal-t`: `.l1` also holds ", new" and what waits ("3 behind").
 * Every fold is opened and every group shown whole until the row is there; on a phone only Snoozed and Settled fold.
 */
const openAsk = async (app, title, ready) => {
  const row = `[...document.querySelectorAll('.main .ar')].find((r) => r.querySelector('.l1 .pal-t')?.textContent === ${JSON.stringify(title)})`;
  await app.until(`(document.querySelectorAll('.main .gp h2 .fw[aria-expanded=false], .main .gp .sa').forEach((b) => b.click()), !!${row})`);
  await app.run(`${row}.click()`);
  await app.until(`(() => { const v = document.querySelector('.main.akv'); return !!v && [...v.querySelectorAll('.akv-t')].some((h) => h.textContent === ${JSON.stringify(title)}) && ${ready}; })()`);
};
/** Opens a part of Settings; on a phone, Settings opens on its menu, so its row is tapped too. */
const openPart = (part) => `(__pill.openSystem(${JSON.stringify(part)}), [...document.querySelectorAll('button, a')].find((b) => b.textContent.trim() === ${JSON.stringify(part)} && !b.closest('.sec'))?.click())`;

for (const [width, height] of [[1440, 900], [390, 844]]) {
  const app = await openApp({ width, height, rich: true });
  try {
    // Every rich thread told (rich.json complete) before any picture.
    const progress = join(dirname(app.hub), "rich.json");
    const told = () => existsSync(progress) && JSON.parse(readFileSync(progress, "utf8")).complete;
    for (let i = 0; i < 600 && !told(); i++) await settle(250);
    if (!told()) throw new Error(`the rich threads were not all told in time (${progress}): no pictures taken`);
    const cobalt = app.world.projects[0];
    const backoffice = app.world.rich.projects["Backoffice & Payments"];
    const fresh = async (mode) => {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main')`, 30_000);
      await settle(400);
    };
    const shot = async (name, mode) => {
      await settle();
      const file = join(out, `${name}-${mode}-${width}.png`);
      await app.shot(file);
      return file;
    };
    for (const mode of ["ink", "paper"]) {
      // Settings > Places, its Nodes group: Linux build box and Studio server online, Home server offline. Opened
      // again while waiting: one asked for while the page is still starting is lost.
      await fresh(mode);
      // The Nodes table: one row a machine, its name in `.pnm .one`.
      const nodeRows = `document.querySelector('ul.nds')`;
      await app.until(`(${openPart("Places")}, [...(${nodeRows})?.querySelectorAll('li.ndr .pnm .one') ?? []].some((e) => e.textContent === 'Linux build box'))`, 20_000);
      const lines = await app.run(`[...(${nodeRows}).querySelectorAll('li.ndr')].filter((tr) => /^(Studio server|Linux build box|Home server)$/.test(tr.querySelector('.pnm .one')?.textContent ?? '')).map((tr) => tr.textContent.replace(/\\s+/g, ' ').trim())`);
      notes.push(`${mode} ${width} Places > Nodes: ${JSON.stringify(lines)}`);
      // Each node the pictures show working is online: a Studio server gone offline tells no turns.
      for (const name of ["Linux build box", "Studio server"]) {
        if (!lines.some((l) => l.startsWith(name)) || lines.some((l) => l.startsWith(name) && /Offline/.test(l))) throw new Error(`the ${name} is missing or offline: ${JSON.stringify(lines)}`);
      }
      if (width < 600) await app.run(`[...(${nodeRows}).querySelectorAll('.one')].find((e) => e.textContent === 'Linux build box').scrollIntoView({ block: 'center' })`);
      await shot("settings-places", mode);
      // Settings > Harnesses: each harness with how it gets in, and the API providers under them.
      await fresh(mode);
      await app.until(`(${openPart("Harnesses")}, document.body.textContent.includes('Anthropic team key'))`, 20_000);
      await shot("settings-harnesses", mode);
      // The code review ask (a sign-off with a diff page and the PR), opened from the Inbox in Backoffice & Payments.
      await fresh(mode);
      await app.run(`__pill.go({ project: ${JSON.stringify(backoffice)}, screen: { kind: "needs" } })`);
      await openAsk(app, "Review: truncate merchant names in bank files", `v.textContent.includes('Merge PR #1187')`);
      await shot("ask-code-review", mode);
      // The restart approval in Cobalt: Does / Where / Undo in their column.
      await fresh(mode);
      await app.run(`__pill.go({ project: ${JSON.stringify(cobalt)}, screen: { kind: "needs" } })`);
      await openAsk(app, "Restart the dashboard proxy on dev", `v.querySelectorAll('.kv > div > dd').length >= 3`);
      await shot("ask-restart", mode);
      // "Part of" on a part of Companion app v1, with one of its tasks open (wide), or the outcome alone (phone).
      await fresh(mode);
      const part = rows(app.hub, "outcome").find((o) => o.title === "Dashboard ingress and client IP");
      const task = rows(app.hub, "item").find((i) => i.title === "Confirm the office address ranges");
      await app.run(`__pill.go({ project: ${JSON.stringify(cobalt)}, screen: { kind: "outcome", id: ${JSON.stringify(part.id)}${width > 600 ? `, item: ${JSON.stringify(task.id)}` : ""} } })`);
      await app.until(width > 600 ? `!!document.querySelector('.main .mh.lh .pto .ln') && !!document.querySelector('.main .itm')` : `!!document.querySelector('.pto .ln')`);
      await shot(width > 600 ? "outcome-partof-task" : "outcome-partof", mode);
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
console.log(`shots in ${out}`);
