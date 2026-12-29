#!/usr/bin/env node
// Pictures of a project made with nothing connected (UI Quality Gate, layer 2), on the real app over a real hub: New
// project with no model to choose; its Project setup discussion waiting, with what to connect over its composer; the same
// once Send was pressed; and the setup running, once connected. Each still one is taken with the project's capsule landed.
// Desktop 1440x900 (mouse), Tablet 834x1194 and Phone 390x844 (finger), in Dark (ink) and Light (paper).
//
//   CHROME=/path/to/chrome node test/project-setup-no-model-shots.mjs --out /tmp/setup-no-model
//
// A failed check exits 1. Not a test (npm test runs test/*.test.mjs only).

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { HOVER_FLAGS, openApp } from "./browser.mjs";
import { J, rows, sleep, waitFor } from "./asks-interactive-world.mjs";
import { HEAD, OVER, SAID, STRIP, WAITING, connectAgain, createProject, disconnectAll, openPastGuide, pressSend } from "./no-model-world.mjs";

const at = process.argv.indexOf("--out");
const OUT = at > 0 ? process.argv[at + 1] : "/tmp/setup-no-model";
mkdirSync(OUT, { recursive: true });
const FINGER = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"];
// The setup's turn is held open once its words are all in, so its picture is of a run and not of words half drawn.
process.env.PILL_DEMO_SETUP_HOLD_MS = "12000";
let failed = 0;
const check = (what, ok, got) => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${what}${ok ? "" : ` ${J(got)?.slice(0, 600)}`}`);
};
/** What is wrong with the row over the composer: off screen, no pill, under 44px for a finger, or the page scrolls sideways. */
const FAULTS = (finger) => `(() => {
  const r = ${STRIP}, out = []; if (!r) return ['no row'];
  const b = r.getBoundingClientRect();
  if (b.left < 8 || b.right > innerWidth - 8 || b.bottom > innerHeight) out.push('off its place: ' + [b.left, b.right, b.bottom]);
  for (const c of r.querySelectorAll('button')) { const q = c.getBoundingClientRect();
    if (parseFloat(getComputedStyle(c).borderRadius) < q.height / 2 - 1) out.push('not a pill');
    if (${finger} && q.height < 43.5) out.push('under 44px: ' + q.height); }
  if (document.documentElement.scrollWidth > innerWidth) out.push('scrolls sideways');
  return out; })()`;

/** The capsule of a project just made has landed (as capsules-live.test.mjs has it). */
const AT_REST = `!document.querySelector(".cft-flight") && !document.querySelector("[data-away]")`;
/** The page as it is once two pictures of it, half a second apart, are the same: nothing on it still draws or moves. */
async function still(app, name) {
  const look = async () => (await app.send("Page.captureScreenshot", { format: "png" })).data;
  let was = await look();
  for (const end = Date.now() + 15_000; ; ) {
    await sleep(500);
    const is = await look();
    if (is === was) break;
    if (Date.now() > end) return void check(`${name}: comes to rest`, false, "two pictures half a second apart still differ");
    was = is;
  }
  await app.shot(join(OUT, `${name}.png`));
}
/** How far the strip's words and its button stand from the composer's words and its Send, as they are seen (a finger's
 *  larger button has a clear border): none at all but on a phone, where they take a line each. */
const LINES_UP = `(() => {
  const s = ${STRIP}, w = s.querySelector('.cmp-model-w'), b = [...s.querySelectorAll('button')].pop(), t = document.querySelector('.comp [contenteditable]'), g = document.querySelector('.comp .snd');
  const seen = (e) => e.getBoundingClientRect().right - (/, 0\\)$|transparent/.test(getComputedStyle(e).borderRightColor) ? parseFloat(getComputedStyle(e).borderRightWidth) : 0);
  const words = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getClientRects()[0].left; };
  return { words: Math.round((words(w) - words(t)) * 10) / 10, end: Math.round((seen(b) - seen(g)) * 10) / 10 }; })()`;

for (const f of [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
]) {
  const app = await openApp({ bare: true, width: f.width, height: f.height, webgl: true, chrome: f.finger ? FINGER : HOVER_FLAGS });
  try {
    disconnectAll(app.hub);
    for (const [mode, theme] of [["ink", "dark"], ["paper", "light"]]) {
      const name = `${f.name}-${theme}`;
      await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.width <= 600 });
      if (f.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await openPastGuide(app, `?mode=${mode}`);
      await app.until(`document.documentElement.dataset.mode === ${J(mode)}`, 10_000);
      const setup = await createProject(app, theme === "dark" ? "Harbor guides" : "Spring launch", async () => {
        await sleep(2_500);
        await app.shot(join(OUT, `${name}-1-new-project.png`));
      });
      await app.until(`!!${STRIP}?.querySelector('button')`, 20_000).catch(() => null);
      const landed = await app.until(AT_REST, 20_000).then(() => true, () => false);
      check(`${name}: its capsule lands within 20 s`, landed);
      const thread = () => rows(app.hub, "thread").find((t) => t.id === setup);
      if (f.name !== "phone") check(`${name}: and is on the rail`, await app.until(`(() => { const p = document.querySelector('.rail button[data-project=${J(thread().project)}] .pic.cap'); return !!p && getComputedStyle(p.parentElement).opacity === "1"; })()`, 5_000).catch(() => false));
      const faults = await app.run(FAULTS(f.finger));
      check(`${name}: what to connect stands over the composer`, faults.length === 0, faults);
      const over = await app.run(OVER);
      check(`${name}: in words`, over.says === "Hive has no model" && J(over.buttons) === J(["Connect a harness"]) && !over.banner, over);
      const said = await app.run(SAID);
      check(`${name}: its row and its head say it waits, with nothing to take it off by`, J(said) === J(WAITING), said);
      check(`${name}: nothing failed`, !thread().last_turn && !(await app.run(`/Failed|could not start/.test(document.body.textContent)`)), thread().last_turn);
      await still(app, `${name}-2-setup-waiting`);

      await pressSend(app, "It is a client's website", f.finger);
      await sleep(700);
      const sent = await app.run(OVER);
      check(`${name}: after Send the strip stands and the words stay`, J(sent) === J({ ...over, typed: "It is a client's website" }) && thread().queued.length === 1, sent);
      const off = await app.run(LINES_UP);
      check(`${name}: the strip lines up with the composer ${J(off)}`, f.name === "phone" || (Math.abs(off.words) <= 1 && Math.abs(off.end) <= 1), off);
      // No caret, which blinks.
      await app.run(`(document.activeElement?.blur(), true)`);
      await still(app, `${name}-3-after-send`);

      await app.run(`(document.querySelector('.comp [contenteditable]').focus(), document.execCommand('selectAll'), document.execCommand('delete'), document.activeElement?.blur(), true)`);
      connectAgain(app.hub);
      const runs = await app.until(`${HEAD} === 'Running' && !${STRIP} && /before I begin\\?/.test(document.querySelector('.th').textContent)`, 60_000).then(() => true, () => false);
      await sleep(1_500);
      await app.shot(join(OUT, `${name}-4-setup-running.png`));
      const now = await app.run(`({ said: ${SAID}, over: ${OVER} })`);
      check(`${name}: and still runs in its picture`, now.said.head === "Running", now.said);
      check(`${name}: connected, it runs, and nothing says a model is missing`, runs && now.said.row === "Project setup started" && now.over.says === null && !now.over.banner, now);
      await waitFor("the setup's turn, over", () => (thread().last_turn && thread().state !== "running" ? true : null), 60_000);
      disconnectAll(app.hub);
    }
  } catch (e) {
    check(`${f.name}: drawn`, false, String(e?.message ?? e));
    await app.shot(join(OUT, `${f.name}-failed.png`)).catch(() => null);
  } finally {
    await app.close();
  }
}
process.exit(failed ? 1 : 0);
