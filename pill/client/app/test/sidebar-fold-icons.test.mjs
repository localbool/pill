// Each fold's head in the sidebar carries its own mark (Working a ring, Waiting a pause, Snoozed a clock, Settled a
// check, under Discussions and under Outcomes alike) in every language the app speaks, on a desktop, a tablet and a phone.
// The mark was once looked up by the English name, so in Chinese each head drew a second chevron beside its own.
//
// Read in the running app on a real hub. SHOTS=<folder> takes pictures too, dark and light, and writes what was read
// (fold-icons.json); DIST=<build> serves another build; BEFORE=1 reads without holding it to anything.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { cmd as hubCmd, openAppWithRoom, rows } from "./browser.mjs";
/** Its last ask is played as a turn held at work for an hour: Working stays filled through every scene. */
import { TOUR } from "../demo/discussionTour.mjs";

const J = JSON.stringify;
const SHOTS = process.env.SHOTS ? resolve(process.env.SHOTS) : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const BEFORE = !!process.env.BEFORE;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VIEWS = [
  { view: "desktop", width: 1440, height: 900 },
  { view: "tablet", width: 834, height: 1194, finger: true },
  { view: "phone", width: 390, height: 844, finger: true, phone: true },
];
const LANGS = {
  en: { html: "en", names: ["Settled", "Working", "Waiting", "Snoozed", "Settled"] },
  "zh-CN": { html: "zh-Hans" },
  "zh-TW": { html: "zh-Hant" },
};
/** The column's folds from the top: Outcomes' one, then the list's four. */
const FOLDS = ["outcomes", "working", "waiting", "snoozed", "settled"];
const MARKS = ["#i-check", "#i-ring", "#i-pause", "#i-clock", "#i-check"];
const COL = ".app.r27 > .col";

async function seed(app) {
  const cmd = (name, args) => {
    const r = hubCmd(app.hub, name, args);
    assert.notEqual(r.ok, false, `${name}: ${J(r).slice(0, 300)}`);
    return r?.result?.output?.row?.id ?? r?.output?.row?.id ?? null;
  };
  const later = Date.now() + 3 * 86_400_000;
  const project = cmd("project.create", { name: "Meridian" });
  const setup = rows(app.hub, "project").find((p) => p.id === project)?.setup_thread;
  if (setup) cmd("thread.archive", { thread: setup });
  cmd("outcome.create", { project, title: "Search answers in under a second" });
  cmd("outcome.close", { outcome: cmd("outcome.create", { project, title: "Invite mail says who asked" }) });
  const talk = (title) => cmd("thread.create", { project, title, harness: "claude-code" });
  const ready = talk("Search ranking notes");
  cmd("wake.set", { target: { kind: "thread", thread: talk("Nightly import check") }, due_at: later });
  cmd("thread.snooze", { thread: talk("Plan the winter docs sweep"), until: later });
  cmd("thread.archive", { thread: talk("Rename the billing page") });
  cmd("thread.send", { thread: talk("Replay the March batches"), text: TOUR.at(-1) });
  cmd("member.set_ui_prefs", { show_waiting_section: true });
  return { project, ready };
}

let loads = 0;
/** The project's column, its folds closed (a phone: the column alone). */
async function open(app, v, s, mode, lang) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 2, mobile: !!v.phone });
  await app.send("Emulation.setTouchEmulationEnabled", v.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  const [hover, pointer] = v.finger ? ["none", "coarse"] : ["hover", "fine"];
  await app.send("Emulation.setEmulatedMedia", { features: [["hover", hover], ["any-hover", hover], ["pointer", pointer], ["any-pointer", pointer]].map(([name, value]) => ({ name, value })) });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}&load=${++loads}#/` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && __pill.the().status.caughtUp && document.documentElement.lang === ${J(LANGS[lang].html)}`, 30_000);
  await app.run(`(__pill.go({ project: ${J(s.project)}, screen: { kind: "thread", id: ${J(s.ready)} } }), true)`);
  await app.until(`!!document.querySelector('.th .thh')`, 30_000);
  await sleep(600);
  if (v.phone) {
    await app.run(`(document.querySelector('.th .thh .u-cr-it[data-parent]>.u-cr-a')?.click(), true)`);
    await app.until(`!!document.querySelector('.app.r27.side > .col li.trw')`, 20_000);
  }
  await app.until(`document.querySelectorAll('${COL} .tfl > .cl > .fh').length === ${FOLDS.length}`, 30_000);
  if (!v.finger) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: v.width - 200, y: 60, button: "none" });
  await app.run(`(document.activeElement?.blur?.(), document.querySelector('${COL} .tfl[data-fold=settled]').scrollIntoView({ block: 'nearest' }), document.fonts.ready.then(() => true))`);
  await sleep(400);
}

/** Each fold's head from the top: which fold, its name, its marks in order, and whether its first is drawn (its sprite there, its box not empty). */
const READ = `[...document.querySelectorAll('${COL} .tfl > .cl > .fh')].map((h) => {
  const uses = [...h.querySelectorAll('svg > use')].map((u) => u.getAttribute('href')), ic = h.querySelector('.fh-ic').getBoundingClientRect();
  return { fold: h.closest('.tfl').dataset.fold ?? 'outcomes', name: h.querySelector('.fh-lbl').textContent, marks: uses, drawn: !!document.querySelector(uses[0]) && ic.width > 8 && ic.height > 8 };
})`;

test("each fold's head carries its own mark, never a second chevron, in every language and at every size", { timeout: 600_000 }, async (t) => {
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "i18n_chinese" });
  const app = await openAppWithRoom({ quiet: true, dist: process.env.DIST ?? "", signal: t.signal }).finally(() => {
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  });
  const shoot = async (name, clip) => {
    if (!SHOTS) return;
    const { data } = await app.send("Page.captureScreenshot", { format: "png", ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
    writeFileSync(join(SHOTS, `folds-${name}.png`), Buffer.from(data, "base64"));
  };
  const read = {};
  try {
    const s = await seed(app);
    await app.until("localStorage.getItem('pill.locale.enabled') === '1'", 30_000);
    for (const [lang, { html, names }] of Object.entries(LANGS)) {
      hubCmd(app.hub, "member.set_ui_prefs", { locale: lang });
      await app.until(`document.documentElement.lang === ${J(html)}`, 20_000);
      for (const v of VIEWS) {
        for (const mode of SHOTS && lang !== "zh-TW" ? ["ink", "paper"] : ["ink"]) {
          await open(app, v, s, mode, lang);
          const got = await app.run(READ);
          const tag = `${v.view}-${lang}-${mode === "ink" ? "dark" : "light"}`;
          read[tag] = got;
          await shoot(tag);
          await shoot(`${tag}-close`, await app.run(`(() => { const c = document.querySelector('${COL}').getBoundingClientRect(), b = [...document.querySelectorAll('${COL} .tfl[data-fold]')].map((e) => e.getBoundingClientRect()); const y = Math.min(...b.map((r) => r.top)) - 8; return { x: c.left, y, width: c.width, height: Math.max(...b.map((r) => r.bottom)) + 8 - y }; })()`));
          if (BEFORE) continue;
          assert.deepEqual(got.map((h) => h.fold), FOLDS, tag);
          if (names) assert.deepEqual(got.map((h) => h.name), names, tag);
          else assert.ok(got.every((h) => /^\p{Script=Han}+$/u.test(h.name)), `${tag}: named in Chinese: ${J(got)}`);
          assert.deepEqual(got.map((h) => h.marks), MARKS.map((m) => [m, "#i-chev"]), `${tag}: its own mark, then its one chevron`);
          assert.ok(got.every((h) => h.drawn), `${tag}: each mark is drawn: ${J(got)}`);
        }
      }
    }
  } catch (e) {
    await shoot("failed").catch(() => {});
    throw e;
  } finally {
    if (SHOTS) writeFileSync(join(SHOTS, "fold-icons.json"), J(read, null, 1));
    await app.close();
  }
});
