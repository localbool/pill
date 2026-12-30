#!/usr/bin/env node
// Native action drawers (thread/actionUi, architecture/native-action-ui) for the owner's visual sign-off: on the real app
// and a real hub (demo/run.mjs), one thread whose turn (demo/nativeActions.mjs) lists pull requests, finds, changes and
// tests code, searches the web, reads records from integrations nothing here knows, fails once, writes to people and posts.
// At Desktop (1440x900, mouse), Tablet (834x1194, finger) and Phone (390x844, finger), in Dark (ink) and Light (paper):
// every line folded; each line opened; Raw; and, as `before`, the same lines without the native drawers.
//
//   CHROME=/path/to/chrome node test/native-actions-shots.mjs --out /tmp/native [--stamp "<branch> <sha>"]
// On the phone in Dark, two of them right to left too (`-rtl`): the page's direction turned, its words as they are.
//
//   SHOTS_VIEWS=phone,desktop SHOTS_ONLY=stream,pr   (some of them)
//   PILL_DEMO_NATIVE_REPO=owner/name                 (the repository the list is of)

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NATIVE_ACTIONS_END } from "../demo/nativeActions.mjs";
import { openAppWithRoom as openApp, rows } from "./browser.mjs";

const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/native-actions");
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const some = (name) => (process.env[name] ? process.env[name].split(",") : null);
const views = some("SHOTS_VIEWS");
const only = some("SHOTS_ONLY");

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((f) => !views || views.includes(f.name));
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];
/** [shot, the line's words, Raw too] */
const LINES = [
  ["pr", "Checked pull requests", true],
  ["grep", "Searched for settle", false],
  ["diff", "Edited", true],
  ["run", "Ran the settlement", false],
  ["web", "Searched the web", false],
  ["dns", "Listed Cloudflare", true],
  ["aws", "Checked the AWS", false],
  ["failed", "Purged the Cloudflare", false],
  ["mail", "Sent an email", true],
  ["text", "Sent an iMessage", false],
  ["post", "Posted to", false],
  ["job", "Started the settlement", false],
].filter(([n]) => !only || only.includes(n));

const app = await openApp({ width: 1440, height: 900, listen: true });
const base = `http://127.0.0.1:${app.port}/`;
const manifest = { stamp: arg("--stamp", ""), shots: [], notes: [] };
const project = rows(app.hub, "project").find((r) => r.state !== "archived")?.id ?? null;

await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
const made = await app.run(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Settlement release", harness: "claude-code" }).answer`);
if (!made.ok) throw new Error(J(made));
const THREAD = made.output.row.id;
await app.until(`!!__pill.the().row('thread', ${J(THREAD)})`);
await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(THREAD)} } })`);
await app.until(`!!document.querySelector('#th-title')`, 15_000);
const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(THREAD)}, text: "Get trading-core ready for the settlement release: fix the rounding, check the records it touches, and tell Maya." }).answer`);
if (!sent.ok) throw new Error(J(sent));
await app.until(`(__pill.the().thread(${J(THREAD)})?.pieces ?? []).some((p) => p.entry?.text === ${J(NATIVE_ACTIONS_END)})`, 60_000);
await sleep(800);

const settle = () => app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
let script = null;
let touched = false;
async function frame(f, mode, on) {
  if (!f.finger && touched) {
    await app.renew();
    script = null;
    touched = false;
  }
  if (script) await app.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: script });
  script = (await app.send("Page.addScriptToEvaluateOnNewDocument", { source: `globalThis.__PILL_NATIVE_ACTIONS__ = ${on};` }))?.identifier ?? null;
  await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.finger });
  await app.send("Emulation.setEmulatedMedia", { features: f.finger ? [{ name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-hover", value: "none" }] : [] });
  if (f.finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    touched = true;
  }
  await app.send("Page.navigate", { url: "about:blank" });
  await sleep(150);
  await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(THREAD)} } })`);
  await app.until(`document.querySelectorAll('.th article.ag .btw .wkh .fold').length > 0`, 20_000);
  await sleep(500);
  // Every run of work opened, so each line is there to press.
  await app.run(`(() => { for (const b of document.querySelectorAll('.th article.ag .btw .wkh .fold[aria-expanded=false]')) b.click(); return true; })()`);
  await app.until(`document.querySelectorAll('.th .al').length >= 12`, 10_000).catch(() => manifest.notes.push(`${f.name}: not every line is drawn`));
  if (on) await app.until(`document.querySelectorAll('.th .al[data-na]').length >= 12`, 10_000).catch(() => manifest.notes.push(`${f.name}: not every line is native`));
  await sleep(500);
}

const LINE = (words) => `[...document.querySelectorAll('.th .al')].find((l) => l.querySelector('.alh')?.textContent.includes(${J(words)}))`;
const press = (words) => app.run(`(() => { const l = ${LINE(words)}; const b = l?.querySelector('.alh-t') ?? l?.querySelector('button.alh'); b?.click(); return !!b; })()`);
/** The line and what it opened in the middle of the pane, or its top near the pane's where it is taller. */
const show = async (words, block = "") => {
  await settle();
  await app.run(`(() => { const l = ${LINE(words)}; if (!l) return false; const tall = l.getBoundingClientRect().height > innerHeight * 0.62; l.style.scrollMarginTop = '84px'; l.scrollIntoView({ block: ${block ? J(block) : "tall ? 'start' : 'center'"} }); return true; })()`);
  await settle();
};
/** What no picture says: anything wider than the page, a control a finger would miss, words cut with no way to read them. */
const FACTS = `(() => {
  const coarse = matchMedia('(pointer: coarse)').matches;
  const wide = [...document.querySelectorAll('.th .na, .th .na *, .th .na-chip')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 0.5 || r.left < -0.5); }).map((e) => e.className || e.tagName);
  const small = !coarse ? [] : [...document.querySelectorAll('.th .na :is(a, button)')].flatMap((e) => { const r = e.getBoundingClientRect(); const a = getComputedStyle(e, '::after'); const more = a.content !== 'none' && a.position === 'absolute' ? -parseFloat(a.top) - parseFloat(a.bottom) : 0; return r.height && r.height + (more || 0) < 43.5 ? [(e.className || e.tagName) + ' ' + Math.round(r.height + (more || 0))] : []; });
  // A folded line's words or its chip cut short, by however little (an ellipsis needs no whole pixel). The first part of
  // a chip that gave way is not one: it is on the line above the one that shows, out whole.
  const wide1 = (e) => { const r = document.createRange(); r.selectNodeContents(e); const hidden = e.querySelector('.sr'); if (hidden) r.setEndBefore(hidden); return r.getBoundingClientRect().width; };
  const room = (e) => { const s = getComputedStyle(e); return e.getBoundingClientRect().width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight); };
  const out = (e) => e.matches('.na-chip > span') && e.getBoundingClientRect().bottom <= e.parentElement.getBoundingClientRect().top + 1;
  const cut = [...document.querySelectorAll('.th .al[data-na]:not([data-open]) :is(.alt, .na-chip > span)')].filter((e) => !out(e) && wide1(e) > room(e) + 0.02).map((e) => 'cut: ' + e.textContent.slice(0, 40));
  const thin = [...document.querySelectorAll('.th .na .pz-d')].filter((e) => e.getBoundingClientRect().width < 200).map(() => 'a change with no width');
  if (thin.length) cut.push(...thin);
  const most = coarse ? 45 : 33;
  for (const e of document.querySelectorAll('.th .al[data-na]:not([data-open])>.alh')) if (e.offsetHeight > most) cut.push('two lines: ' + e.textContent.slice(0, 30));
  return { cut: cut.slice(0, 6), pageWide: document.documentElement.scrollWidth > innerWidth, wide: [...new Set(wide)].slice(0, 6), small: [...new Set(small)].slice(0, 6), pw: document.querySelector('.th')?.dataset.pw ?? '' };
})()`;

let n = 0;
async function shot(surface, f, theme) {
  await settle();
  await sleep(350);
  const file = `${String(++n).padStart(3, "0")}-${surface}-${f.name}-${theme}.png`;
  await app.shot(join(OUT, file));
  const facts = await app.run(FACTS);
  manifest.shots.push({ file, surface, viewport: `${f.width}x${f.height}`, theme, ...facts });
  if (facts.cut.length || facts.pageWide || facts.wide.length || facts.small.length) manifest.notes.push(`${file}: ${J(facts)}`);
  console.log(`shot: ${file}`);
}

for (const [mode, theme] of MODES) {
  for (const f of FRAMES) {
    await frame(f, mode, true);
    if (!only || only.includes("stream")) {
      await show("Checked pull requests", "start");
      await shot("stream", f, theme);
    }
    for (const [name, words, raw] of LINES) {
      if (!(await press(words))) {
        manifest.notes.push(`${name}-${f.name}-${theme}: no line`);
        continue;
      }
      await app.until(`!!${LINE(words)}?.querySelector('.na')`, 5_000).catch(() => manifest.notes.push(`${name}-${f.name}-${theme}: no native drawer`));
      if (name === "diff") await app.until(`!!${LINE(words)}?.querySelector('.pz-d')?.shadowRoot || !!${LINE(words)}?.querySelector('.pz-d diffs-container')`, 8_000).catch(() => manifest.notes.push(`${name}-${f.name}-${theme}: the change is not highlighted`));
      await sleep(name === "diff" || name === "post" ? 700 : 100);
      await show(words);
      await shot(name, f, theme);
      if (raw) {
        await app.run(`${LINE(words)}.querySelector('.na-raw').click()`);
        await show(words);
        await shot(`${name}-raw`, f, theme);
      }
      await press(words);
      await settle();
    }
    if (theme === "dark" && f.name === "phone" && !only) {
      await app.run(`(document.documentElement.dir = 'rtl', true)`);
      await show("Checked pull requests", "start");
      await shot("stream-rtl", f, theme);
      await press("Checked pull requests");
      await app.until(`!!${LINE("Checked pull requests")}?.querySelector('.na')`, 5_000);
      await show("Checked pull requests");
      await shot("pr-rtl", f, theme);
      await press("Checked pull requests");
    }
    if (theme === "dark" && f.name !== "tablet" && !only) {
      await frame(f, mode, false);
      for (const [name, words] of [["pr", "Checked pull requests"], ["dns", "Listed Cloudflare"]]) {
        await press(words);
        await sleep(500);
        await show(words);
        await shot(`before-${name}`, f, theme);
        await press(words);
      }
    }
  }
}
writeFileSync(join(OUT, "manifest.json"), `${J(manifest, null, 1)}\n`);
console.log(`shots: ${n} in ${OUT}; notes: ${manifest.notes.length}`);
for (const note of manifest.notes) console.log(`note: ${note}`);
await app.close?.();
process.exit(0);
