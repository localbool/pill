// Pictures of a group's messages for the UI Quality Gate (P4b follow-up): the channel chat of a group (names 18px under
// the cluster over them to a mouse, 14px to a finger; on the desktop also with a real mouse on a bubble, its time clear
// of the next name) and Assistant, Approved, Chat (both sides' bubbles, Open thread), and a request's held messages and
// picture, opened (with a stand-in photo) on the phone. Desktop
// 1440x900 with a mouse, Tablet 834x1194 and Phone 390x844 with a finger, Ink (dark) and Paper (light). The desktop's
// hover is measured a second time with the old 0px put back (`-hover-before`), for what it looked like.
// Not a test: what was measured is printed and kept in notes.json; anything wrong is under `found` and exits 1.
// CHROME=… node test/group-chat-visuals-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { CLUSTERS, hoverOverName, openGroupChat, openHeldPhoto, seedGroupChat } from "./group-chat-seed.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/group-chat-visuals");
mkdirSync(out, { recursive: true });
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const asId = (prefix, n) => `${prefix}_01JDAS${String(n).padStart(20, "0")}`;
const found = [];
const measured = {};
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];

const app = await openApp({ hover: true });
const shot = async (name) => {
  await wait(500);
  if (await app.run(`document.documentElement.scrollWidth > innerWidth + 1`)) found.push(`${name}: the page scrolls sideways`);
  await app.shot(join(out, `${name}.png`));
};
try {
  const group = await seedGroupChat(app);
  for (const d of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 0, mobile: d.width <= 600 });
    await app.send("Emulation.setTouchEmulationEnabled", d.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of ["ink", "paper"]) {
      const at = `${d.name}-${mode === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
      await app.until(`typeof __pill !== 'undefined' && !!__pill.assistant && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);

      await openGroupChat(app, group);
      if (!d.finger) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
      await shot(`${at}-channel-chat`);
      measured[`${at}-clusters`] = await app.run(CLUSTERS);
      for (const c of measured[`${at}-clusters`]) if (c.gap !== (c.cont ? 2 : d.finger ? 14 : 18)) found.push(`${at}: ${c.gap}px over ${c.name ?? "a run"}`);
      if (!d.finger) {
        const h = (measured[`${at}-hover`] = await hoverOverName(app, 0));
        if (!h || h.clear < 4) found.push(`${at}: the time on hover under 4px from the next name: ${J(h)}`);
        await shot(`${at}-channel-chat-hover`);
        await app.run(`(() => { const s = document.createElement('style'); s.id = 'before'; s.textContent = '.s10k .cccol>.rn+.rn:not([data-cont]):not(#x){margin-top:0}'; document.head.append(s); })()`);
        measured[`${at}-hover-before`] = await hoverOverName(app, 0);
        await shot(`${at}-channel-chat-hover-before`);
        await app.run(`document.getElementById('before').remove()`);
      }

      await app.run(`__pill.assistant.fixture({})`);
      const go = (tab, sel) => app.run(`__pill.go({ project: null, screen: ${J({ kind: "assistant", tab, sel })} })`);
      await go("approved", asId("ctc", 2));
      await app.until(`!!document.querySelector('.asx .adp .aviewh [data-slot=segmented-control-item]')`, 15_000);
      await app.run(`[...document.querySelectorAll('.asx .adp .aviewh [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'Chat').click()`);
      await app.until(`!!document.querySelector('.asx .athc>.btn') && document.querySelectorAll('.asx .athr .abub').length > 0`, 15_000);
      if (!d.finger) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
      await app.run(`document.querySelector('.asx [data-sec=threads]').scrollIntoView({ block: 'start' })`);
      await shot(`${at}-approved-chat`);
      measured[`${at}-fills`] = await app.run(`(() => { const f = (s) => { const e = document.querySelector(s); return e && getComputedStyle(e).backgroundColor; }; return { incoming: f('.asx .athr .atm:not(.ame) .abub'), mine: f('.asx .athr .atm.ame .abub'), page: f('.asx .adp'), body: f('body'), card: f('.asx .athc'), openThread: f('.asx .athc>.btn') }; })()`);
      if (d.name === "phone") {
        await app.run(`document.querySelector('.asx .athr').scrollIntoView({ block: 'start' })`);
        await shot(`${at}-approved-chat-messages`);
      }
      await go("requests", asId("arq", 1));
      await app.until(`!!document.querySelector('.asx .abub.aatt .btn')`, 15_000);
      await app.run(`document.querySelector('.asx .abub.aatt').scrollIntoView({ block: 'center' })`);
      await shot(`${at}-requests`);
      measured[`${at}-request-fills`] = await app.run(`(() => { const f = (s) => { const e = document.querySelector(s); return e && getComputedStyle(e).backgroundColor; }; return { bubble: f('.asx .amsgs .abub:not(.aatt)'), held: f('.asx .amsgs .abub.aatt'), showPhoto: f('.asx .abub.aatt .btn'), page: f('.asx .adp'), body: f('body') }; })()`);
      if (d.name === "phone") {
        const photo = (measured[`${at}-held-photo`] = await openHeldPhoto(app));
        if (!photo.clear) found.push(`${at}: the opened picture's name is covered or cut: ${J(photo)}`);
        await shot(`${at}-held-photo-open`);
      }
    }
  }
} catch (e) {
  found.push(`stopped: ${String(e?.stack ?? e).slice(0, 1500)}`);
  await app.shot(join(out, "stopped.png")).catch(() => {});
} finally {
  await app.close();
}
writeFileSync(join(out, "notes.json"), J({ found, measured }, null, 2));
for (const f of found) console.log(`FOUND ${f}`);
for (const [k, v] of Object.entries(measured)) console.log(`MEASURED ${k} ${J(v)}`);
console.log(`group-chat-visuals-shots: ${found.length} found`);
process.exit(found.length ? 1 : 0);
