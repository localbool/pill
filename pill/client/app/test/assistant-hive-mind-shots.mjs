// Pictures of the Assistant Hive Mind in Access (AHM-S4) for the Layer 3 visual audit (board waves/active #45490):
// on a real hub, seeded as the realistic demo seeds it (`contactWikis`, `hiveMinds`): a Trusted contact's page (its
// Hive mind fact, the comparison's Hive mind and Contact wiki rows; the phone's facts), a Read-only one's, a contact
// Fine-tuned to share with you alone (Fine-tune's Hive mind), one Fine-tuned into the Trusted circle and kept private
// (the Private badge, Keep private and what they still see), Pre-approve's sheet (the comparison, then Fine-tune), and
// that private contact moved to Trusted (the toast that says so; its Undo must bring Private back); then Requests
// under Fine-tune on the stand-in (`__pill.assistant.fixture()`: the demo hub holds no requests). At a computer's
// 1440x900 with a mouse, an iPad's 834x1194 and a phone's 390x844 with a finger, in Ink (dark) and Paper (light).
// After each picture the Assistant's chrome is read for a mid-dot or an internal id, a Hive mind segment cut short and
// a page wider than its screen: anything found is noted in notes.json and the script exits 1. A step that fails is
// noted and its picture taken as the screen stands.
// CHROME=… node test/assistant-hive-mind-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { contactWikis, hiveMinds } from "../demo/seed.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const hubCmd = (hub) => (name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const hubRows = (hub) => (kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const out = resolve(process.argv[2] ?? "assistant-hive-mind-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const screens = [];

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];

const CHROME_WORDS = `(() => {
  const said = [];
  for (const root of document.querySelectorAll('.asx, .u-sheet, .u-menu, [role=dialog]')) {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) if (!t.parentElement?.closest('script, style')) said.push(t.textContent);
    for (const el of root.querySelectorAll('[aria-label], [title], [placeholder]')) for (const a of ['aria-label', 'title', 'placeholder']) if (el.hasAttribute(a)) said.push(el.getAttribute(a));
  }
  return said.join('\\n');
})()`;
const INTERNAL = /\b(?:ctc|prj|thr|wk|apv|arq)_[0-9A-HJKMNP-TV-Z]{6,}|·/;
/** A Hive mind segment whose words do not fit it, and the page wider than its screen. */
const LAYOUT = `(() => {
  const found = [];
  for (const b of document.querySelectorAll('.acapl [data-cap=hive_mind] [data-slot=segmented-control-item]')) if (b.getClientRects().length && b.scrollWidth > b.clientWidth + 1) found.push('Hive mind segment cut: ' + b.textContent.trim());
  if (document.documentElement.scrollWidth > innerWidth + 1) found.push('page wider than the screen: ' + document.documentElement.scrollWidth);
  return found;
})()`;

let failed = false;
for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  const cmd = hubCmd(app.hub);
  const rows = hubRows(app.hub);
  const wiki = contactWikis({ cmd: (n, a) => cmd(n, a), rows });
  const hive = hiveMinds({ cmd: (n, a) => cmd(n, a), rows });
  if (!wiki || !hive?.withOwner || !hive?.privateCircle) notes.push(`${d.name}: not seeded: ${J({ wiki, hive })}`);
  const tryStep = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      notes.push(`${d.name} ${what}: ${String(e?.message ?? e).slice(0, 240)}`);
    }
  };
  const shot = async (name, mode) => {
    await wait(500);
    const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${name}.png`;
    await app.shot(join(out, file));
    const words = String(await app.run(CHROME_WORDS));
    const found = [...(await app.run(LAYOUT))];
    if (INTERNAL.test(words)) found.push(`internal: ${words.match(INTERNAL)[0]}`);
    screens.push({ file, hash: await app.run("location.hash"), found });
    if (found.length) notes.push(`${file}: ${found.join("; ")}`);
  };
  const go = async (place, ready) => {
    await app.run(`__pill.go(${J(place)})`);
    await app.until(ready, 20_000);
    await wait(600);
  };
  const approved = (sel) => ({ project: null, screen: { kind: "assistant", tab: "approved", sel } });
  const into = (sel, block = "center") => app.run(`document.querySelector(${J(sel)})?.scrollIntoView({ block: ${J(block)} })`);
  const DETAIL = `!!document.querySelector('.asx .adh')`;
  const fineTune = (within) => app.run(`[...document.querySelectorAll(${J(within + " .aacs [data-slot=segmented-control-item]")})].find((b) => b.textContent.trim() === 'Fine-tune')?.click()`);
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      if (!wiki || !hive) break;

      // 1. A Trusted contact: Hive mind Trusted circle in the facts; the comparison (the phone's seven facts).
      await tryStep(`${mode} trusted`, async () => {
        await go(approved(wiki.trusted), `${DETAIL} && !!document.querySelector('[data-sec=access] .aacc')`);
        await into("[data-sec=facts]", "start");
        await shot("01-trusted-facts", mode);
        await into("[data-sec=access]", "start");
        await shot("01-trusted-access", mode);
      });
      // 2. A Read-only contact: Hive mind Off.
      await tryStep(`${mode} read only`, async () => {
        await go(approved(wiki.readOnly), `${DETAIL} && !!document.querySelector('[data-sec=access] .aacc')`);
        await into("[data-sec=access]", "start");
        await shot("02-readonly-access", mode);
      });
      // 3. Fine-tuned, With you: Fine-tune's Hive mind.
      await tryStep(`${mode} with you`, async () => {
        await go(approved(hive.withOwner), `${DETAIL} && !!document.querySelector('[data-sec=access] .acapl [data-cap=hive_mind]')`);
        await into("[data-sec=facts]", "start");
        await shot("03-withyou-facts", mode);
        await into("[data-sec=access] .acapl [data-cap=hive_mind]");
        await shot("03-withyou-finetune", mode);
      });
      // 4. Fine-tuned into the Trusted circle and kept private: the badge, Keep private and what they still see.
      await tryStep(`${mode} private`, async () => {
        await go(approved(hive.privateCircle), `${DETAIL} && !!document.querySelector('.asx .adh .atb.k-pv') && !!document.querySelector('[data-sec=access] .acapl [data-cap=private_from_contacts]')`);
        await into(".asx .adh", "start");
        await shot("04-private-head", mode);
        await into("[data-sec=access] .acapl [data-cap=private_from_contacts]");
        await shot("04-private-finetune", mode);
      });
      // 5. Pre-approve's sheet under Fine-tune: Hive mind and Keep private in the sheet.
      await tryStep(`${mode} pre-approve`, async () => {
        await go({ project: null, screen: { kind: "assistant", tab: "requests" } }, `!!document.querySelector('.asx .apreb')`);
        await app.run(`[...document.querySelectorAll('.asx .apreb')].find((b) => b.getClientRects().length)?.click()`);
        await app.until(`!!document.querySelector('.apd form.apf')`, 10_000);
        await wait(400);
        await app.run(`[...document.querySelectorAll('.apd .aacs [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'Trusted')?.click()`);
        await wait(200);
        await into(".apd [data-f=access]");
        await shot("05-preapprove-compare", mode);
        await fineTune(".apd");
        await app.until(`!!document.querySelector('.apd .acapl [data-cap=hive_mind]')`, 10_000);
        await app.run(`[...document.querySelectorAll('.apd .acapl [data-cap=hive_mind] [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'Trusted circle')?.click()`);
        await app.run(`document.querySelector('.apd .acapl [data-cap=private_from_contacts] [role=switch]')?.click()`);
        await into(".apd .acapl [data-cap=hive_mind]");
        await shot("05-preapprove-finetune", mode);
        await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await wait(300);
      });
      // 7. The private contact moved to Trusted: the toast says they are no longer private, and Undo puts it all back.
      await tryStep(`${mode} private to trusted`, async () => {
        await go(approved(hive.privateCircle), `${DETAIL} && !!document.querySelector('.asx .adh .atb.k-pv')`);
        await app.run(`[...document.querySelectorAll('.asx [data-sec=access] .aacs [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'Trusted')?.click()`);
        const toast = `document.querySelector('.u-toast-item[data-toast="assistant-status"]')`;
        await app.until(`!!${toast}?.textContent.includes('No longer private from other contacts') && !document.querySelector('.asx .adh .atb.k-pv')`, 10_000);
        await into("[data-sec=access]");
        await shot("07-private-to-trusted", mode);
        await app.run(`[...${toast}.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Undo'))?.click()`);
        await app.until(`!!document.querySelector('.asx .adh .atb.k-pv') && !!document.querySelector('[data-sec=access] .acapl [data-cap=private_from_contacts] [aria-checked=true]')`, 10_000);
      });
    }
    // 6. Requests under Fine-tune, on the stand-in (Ink and Paper).
    for (const mode of ["ink", "paper"]) {
      await tryStep(`${mode} requests`, async () => {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && !!__pill.assistant && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
        if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
        await app.run(`__pill.assistant.fixture({})`);
        await go({ project: null, screen: { kind: "assistant", tab: "requests", sel: "arq_01JDAS00000000000000000001" } }, `${DETAIL} && !!document.querySelector('.asx .adp [data-sec=access] .aacs')`);
        await app.run(`[...document.querySelectorAll('.asx .adp [data-sec=access] .aacs [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'Trusted')?.click()`);
        await wait(300);
        await into(".asx .adp [data-sec=access]", "start");
        await shot("06-requests-trusted", mode);
        await fineTune(".asx .adp [data-sec=access]");
        await app.until(`!!document.querySelector('.asx .adp .acapl [data-cap=hive_mind]')`, 10_000);
        await into(".asx .adp .acapl [data-cap=hive_mind]");
        await shot("06-requests-finetune", mode);
        await app.run(`__pill.assistant.clear()`);
      });
    }
  } catch (e) {
    notes.push(`${d.name}: ${String(e?.message ?? e).slice(0, 300)}`);
    failed = true;
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.json"), J({ screens, notes }, null, 2));
console.log(`${screens.length} pictures in ${out}; ${notes.length} notes`);
for (const n of notes) console.log(`note: ${n}`);
process.exit(failed || notes.length ? 1 : 0);
