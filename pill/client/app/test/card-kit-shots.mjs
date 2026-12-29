// Pictures of mini-apps made with Pill's card kit (`kit: 1`) in the running app, for the UI quality gate: a short one, one
// of a bubble's height, one longer (cut at 560px, and expanded), and one that reads right to left. A computer's 1440x900,
// an iPad's 834x1194 and a phone's 390x844, Dark and Light. Beside them `notes.json`: anything a page broke of its policy
// or threw, a page wider than its frame, a height that is not its own.
//   CHROME=... node test/card-kit-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { id } from "./cards-fixture.mjs";
import { V2 } from "./cards-v2-fixture.mjs";
import { kitCards } from "./card-kit-fixture.mjs";

const out = resolve(process.argv[2] ?? "card-kit-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = [];
// What a page finds wrong with itself, told a moment after it has drawn.
const EAR = `<script>(function(){var bad=[];document.addEventListener('securitypolicyviolation',function(e){bad.push('policy: '+e.effectiveDirective+' '+e.blockedURI)});window.addEventListener('error',function(e){bad.push('threw: '+e.message)});window.addEventListener('load',function(){setTimeout(function(){if(document.documentElement.scrollWidth>innerWidth)bad.push('wider than its frame: '+document.documentElement.scrollWidth+' of '+innerWidth);pillCard.action({bad:bad})},900)})})();</script>`;
const NAMES = { 71: "tip", 72: "savings", 73: "loan" };
for (const d of [{ name: "desktop", width: 1440, height: 900 }, { name: "tablet", width: 834, height: 1194, finger: true }, { name: "phone", width: 390, height: 844, finger: true }]) {
  const app = await openApp({ pages: true, width: d.width, height: d.height, hover: !d.finger, chrome: ["--font-render-hinting=none"] });
  const take = async (name) => {
    await wait(900);
    const g = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, `${name}.png`), Buffer.from(g.data, "base64"));
  };
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      const tag = `${d.name}-${mode === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: `http://localhost:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && !!__pill.inApp && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
      const cards = kitCards();
      const messages = cards.flatMap((c, i) => [
        { message_id: `q${i}`, side: "out", text: ["Split tonight's bill for us", "What if I save every month?", "And a loan for the flat"][i], at: Date.now() - (9 - i * 2) * 60_000 },
        { message_id: `c${i}`, side: "in", text: "", at: Date.now() - (8 - i * 2) * 60_000, card: { id: c.card.id, title: c.card.title, view: c.card } },
      ]);
      const draw = async (shown = cards) => {
        await app.run(`__pill.inApp.cards(${J({ cards: shown, features: V2 })})`);
        await app.run(`__pill.inApp.standIn(${J({ feed: { rev: 9, thread: "thr_stand_in", typing: false, messages, reactions: {} } })})`);
        await app.run(`__pill.go(${J({ project: null, screen: { kind: "in-app" } })})`);
        await app.until(`document.querySelectorAll('.iac .iac-frame iframe').length === 3`, 20_000);
      };
      const to = (n) => app.run(`(() => { const l = document.querySelector('.iac-log'), c = document.querySelector('.iac [data-card="${id(n)}"]'); l.scrollTop += c.getBoundingClientRect().top - l.getBoundingClientRect().top - 14; return true; })()`);
      await draw();
      for (const n of [71, 72, 73]) {
        for (let i = 0; i < 3; i++) (await to(n), await wait(600));
        await take(`${tag}-${NAMES[n]}`);
        const b = await app.run(`(() => { const f = document.querySelector('.iac [data-card="${id(n)}"] .iac-frame'); return { h: Math.round(f.getBoundingClientRect().height), more: !!f.querySelector('.iac-frame-more') }; })()`);
        console.log(`${tag}-${NAMES[n]}: ${b.h}px${b.more ? ", Expand" : ""}`);
        if ((b.h === 560) !== b.more || (n === 73) !== b.more) notes.push(`${tag}-${NAMES[n]}: ${J(b)}`);
      }
      await app.run(`(document.querySelector('.iac [data-card="${id(73)}"] .iac-frame-more').click(), true)`);
      await app.until(`!!document.querySelector('.iac-card-sheet .iac-frame iframe')`, 5_000);
      await wait(1500);
      await take(`${tag}-loan-expanded`);
      const off = await app.run(`(() => { const f = document.querySelector('.iac-card-sheet .iac-frame'), b = f.closest('.u-sheet-b'); return b.scrollWidth > b.clientWidth ? b.scrollWidth + ' of ' + b.clientWidth : ''; })()`);
      if (off) notes.push(`${tag}-loan-expanded: the sheet goes sideways, ${off}`);
      if (d.name !== "tablet" && mode === "ink") {
        await app.send("Page.navigate", { url: `http://localhost:${app.port}/?mode=${mode}&rtl` });
        await app.until(`typeof __pill !== 'undefined' && !!__pill.inApp && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
        await app.run(`(document.documentElement.dir = 'rtl', true)`);
        await draw();
        for (let i = 0; i < 3; i++) (await to(72), await wait(600));
        await take(`${tag}-savings-rtl`);
      }
      // The same pages once more, each with an ear of its own: what it says raises a toast, so it is in no picture.
      await app.send("Page.navigate", { url: `http://localhost:${app.port}/?mode=${mode}&heard` });
      await app.until(`typeof __pill !== 'undefined' && !!__pill.inApp && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      await draw(kitCards(EAR));
      for (const n of [71, 73]) (await to(n), await wait(1500));
      const said = await app.run(`__pill.inApp.cardActions()`);
      for (const n of [71, 73]) {
        const one = said.find((a) => a.card === id(n));
        if (!one) notes.push(`${tag}-${NAMES[n]}: its page said nothing`);
        else for (const bad of one.payload.bad) notes.push(`${tag}-${NAMES[n]}: ${bad}`);
      }
    }
  } catch (e) {
    notes.push(`${d.name}: ${String(e?.message ?? e).slice(0, 500)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.json"), J(notes, null, 1));
console.log(J({ notes }, null, 1));
process.exit(notes.length ? 1 : 0);
