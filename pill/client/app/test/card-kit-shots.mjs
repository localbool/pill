// Pictures of mini-apps made with Pill's card kit (`kit: 1`) in the running app, for the UI quality gate: a short one, one
// of a bubble's height, one longer (cut at 560px, and expanded), and one that reads right to left. A computer's 1440x900,
// an iPad's 834x1194 and a phone's 390x844, Dark and Light; and on each a hand on a chart, and two figures side by side.
// Beside them `notes.json`: anything a page broke of its policy or threw, a page wider than its frame, a height that is
// not its own, a finger's frame drawn at a mouse's sizes.
//   CHROME=... node test/card-kit-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { id } from "./cards-fixture.mjs";
import { V2 } from "./cards-v2-fixture.mjs";
import { kitCards, pairCard } from "./card-kit-fixture.mjs";

const out = resolve(process.argv[2] ?? "card-kit-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = [];
// What a page finds wrong with itself, told a moment after it has drawn.
const EAR = `<script>(function(){var bad=[];document.addEventListener('securitypolicyviolation',function(e){bad.push('policy: '+e.effectiveDirective+' '+e.blockedURI)});window.addEventListener('error',function(e){bad.push('threw: '+e.message)});window.addEventListener('load',function(){setTimeout(function(){if(document.documentElement.scrollWidth>innerWidth)bad.push('wider than its frame: '+document.documentElement.scrollWidth+' of '+innerWidth);var s=document.querySelector('select');pillCard.action({bad:bad,select:s?s.offsetHeight:0})},900)})})();</script>`;
// Its own finger is Blink's, said at launch: touch set over CDP on the app's page does not reach a sandboxed frame, a
// process of its own, which then draws a mouse's sizes.
const FINGER = "--blink-settings=primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1";
const NAMES = { 71: "tip", 72: "savings", 73: "loan", 74: "two-figures" };
for (const d of [{ name: "desktop", width: 1440, height: 900 }, { name: "tablet", width: 834, height: 1194, finger: true }, { name: "phone", width: 390, height: 844, finger: true }]) {
  const app = await openApp({ pages: true, width: d.width, height: d.height, hover: !d.finger, chrome: ["--font-render-hinting=none", ...(d.finger ? [FINGER] : [])] });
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
      const cards = [...kitCards(), pairCard()];
      const messages = cards.flatMap((c, i) => [
        { message_id: `q${i}`, side: "out", text: ["Split tonight's bill for us", "What if I save every month?", "And a loan for the flat", "Or pay it at once?"][i], at: Date.now() - (9 - i * 2) * 60_000 },
        { message_id: `c${i}`, side: "in", text: "", at: Date.now() - (8 - i * 2) * 60_000, card: { id: c.card.id, title: c.card.title, view: c.card } },
      ]);
      const draw = async (shown = cards) => {
        await app.run(`__pill.inApp.cards(${J({ cards: shown, features: V2 })})`);
        await app.run(`__pill.inApp.standIn(${J({ feed: { rev: 9, thread: "thr_stand_in", typing: false, messages, reactions: {} } })})`);
        await app.run(`__pill.go(${J({ project: null, screen: { kind: "in-app" } })})`);
        await app.until(`document.querySelectorAll('.iac .iac-frame iframe').length === ${shown.length}`, 20_000);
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
      for (let i = 0; i < 3; i++) (await to(74), await wait(600));
      await take(`${tag}-two-figures`);
      for (let i = 0; i < 3; i++) (await to(72), await wait(600));
      const r = await app.run(`(() => { const b = document.querySelector('.iac [data-card="${id(72)}"] .iac-frame iframe').getBoundingClientRect(); return { x: b.x + b.width * 0.55, y: b.y + 190 }; })()`);
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...r });
      await take(`${tag}-savings-hand`);
      await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
      for (let i = 0; i < 3; i++) (await to(73), await wait(600));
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
      await draw([...kitCards(EAR), pairCard(EAR)]);
      // Each until it has said so: the list moves as its frames find their heights, and one far off it is not loaded yet.
      let said = [];
      for (const n of [71, 73, 74])
        for (let i = 0; i < 20 && !said.some((a) => a.card === id(n)); i++) (await to(n), await wait(500), (said = await app.run(`__pill.inApp.cardActions()`)));
      for (const n of [71, 73, 74]) {
        const one = said.find((a) => a.card === id(n));
        if (!one) notes.push(`${tag}-${NAMES[n]}: its page said nothing`);
        else {
          for (const bad of one.payload.bad) notes.push(`${tag}-${NAMES[n]}: ${bad}`);
          if (n === 73) console.log(`${tag}: a select ${one.payload.select}px tall`);
          if (n === 73 && (d.finger ? one.payload.select < 44 : one.payload.select !== 36)) notes.push(`${tag}: a ${d.finger ? "finger" : "mouse"}'s select is ${one.payload.select}px tall`);
        }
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
