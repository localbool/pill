// Pictures of the channel conversation and its settings, for looking at by
// eye against board 10k: wide and phone, Ink and Paper. Not a test.
// CHROME=… node test/shots.mjs <folder>

import { mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });

for (const [name, width, height] of [["wide", 1440, 900], ["phone", 390, 844]]) {
  const app = await openApp({ width, height });
  try {
    const noor = rows(app.hub, "contact").find((c) => c.name === "Noor");
    for (const mode of ["ink", "paper"]) {
      await app.run(`(() => { const s = document.querySelector('.scr.app'); s.dataset.mode = ${JSON.stringify(mode)}; document.documentElement.dataset.mode = ${JSON.stringify(mode)}; })()`);
      await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: ${JSON.stringify(noor.id)} } })`);
      await app.until(`(document.querySelectorAll('.s10k .rn.out .bu').length >= 1)`, 30_000);
      await app.run(`document.querySelector('.s10k button.cag.out[aria-expanded=false]')?.click()`);
      await new Promise((r) => setTimeout(r, 400));
      await app.shot(join(out, `chat-${name}-${mode}.png`));
      const geo = await app.run(`[".scr.app", ".main.s10k", ".s10k .sht", ".s10k .trx", ".s10k .trx > :first-child"].map((q) => { const e = document.querySelector(q); if (!e) return [q, null]; const r = e.getBoundingClientRect(), c = getComputedStyle(e); return [q, { top: r.top, h: r.height, display: c.display, rows: c.gridTemplateRows, mt: c.marginTop, flex: c.flex, ac: c.alignContent, as: c.alignSelf }]; })`);
      (await import("node:fs")).writeFileSync(join(out, `geo-${name}-${mode}.json`), JSON.stringify(geo, null, 1));
      if (name === "wide") {
        await app.run(`document.querySelector('.sft .wsb').click()`);
        await app.until(`(() => { const b = [...document.querySelectorAll('.dn .mi')].find(b => b.textContent.trim() === 'Channels'); b?.click(); return !!b; })()`);
        await app.until(`!!document.querySelector('.dp .s10g :is(.tr .an, .nvr)')`);
        await app.run(`document.querySelectorAll('.dp .s10g :is(.tr .an, .nvr)').forEach(b => b.click())`);
        await new Promise((r) => setTimeout(r, 300));
        await app.shot(join(out, `channels-${mode}.png`));
        await app.run(`document.querySelector('.dp .styc')?.click()`);
        await new Promise((r) => setTimeout(r, 300));
        await app.shot(join(out, `style-picker-${mode}.png`));
        await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await new Promise((r) => setTimeout(r, 300));
        await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
        await new Promise((r) => setTimeout(r, 300));
        await app.run(`document.querySelector('.sft .wsb').click()`);
        await app.until(`(() => { const b = [...document.querySelectorAll('.dn .mi')].find(b => b.textContent.trim() === 'Memory'); b?.click(); return !!b; })()`);
        await new Promise((r) => setTimeout(r, 300));
        await app.run(`[...document.querySelectorAll('.dp .srcadd .btn')].forEach(b => b.click())`);
        await new Promise((r) => setTimeout(r, 300));
        await app.shot(join(out, `past-sessions-${mode}.png`));
        await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    console.log(`shots: ${name} done`);
  } finally {
    await app.close();
  }
}
