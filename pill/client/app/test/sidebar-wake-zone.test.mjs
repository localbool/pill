// A snoozed row's wake time and what stands before it on its line: the thread's title, however long, and its Draft end
// clear of the day and hour it wakes (`Wed 20:30`, `周三 09:00`, `28 Sept`), in every language the app speaks, whatever
// the day and the hour, at the usual text size, the smallest and the largest, on a desktop, a tablet and a phone, left to
// right and right to left; and by no more than that needs, so the title keeps its room. Under a mouse the row's
// actions take the wake time's place.
//
// Measured in the running app on a real hub. SHOTS=<folder> takes pictures too, dark and light, and writes what was
// measured (wake-measures.json); DIST=<build> serves another build; BEFORE=1 measures without holding it to anything.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { cmd as hubCmd, openAppWithRoom, rows } from "./browser.mjs";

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
const LANGS = { en: "en", "zh-CN": "zh-Hans", "zh-TW": "zh-Hant" };
/** Every wake time there is, by how wakeLabel (shell/settle.tsx) says one: 24 hours, a weekday this week, a date after. */
const DAYS = { en: "Sun Mon Tue Wed Thu Fri Sat", "zh-CN": "周日 周一 周二 周三 周四 周五 周六", "zh-TW": "週日 週一 週二 週三 週四 週五 週六" };
const DATES = {
  en: Array.from({ length: 12 }, (_, m) => new Date(2027, m, 28).toLocaleDateString("en-GB", { day: "numeric", month: "short" })),
  "zh-CN": ["12月28日"],
  "zh-TW": ["12月28日"],
};
const labels = (lang) => [...DAYS[lang].split(" ").flatMap((d) => HOURS.map((h) => `${d} ${h}`)), ...DATES[lang], "20:30"];
/** Its figures are not all as wide: a nought is the widest, so midnight is the widest hour there is. */
const HOURS = ["00:00", "09:00", "20:30"];
/** Clear of the wake time by at least this, and the widest of them by no more than that: a time's own room in its row. */
const CLEAR = 8;
const MOST = 14;
/** The other text sizes, each with its least gap: the zone and the words in it grow and shrink together, and so does that. */
const SIZES = [{ size: 125, clear: CLEAR }, { size: 85, clear: 5 }];

const LONG = "Compare every onboarding draft with the support team's notes, then fold the answers back into the guide before the next review";
const DRAFTED = "Rewrite the invite mail so that it says who asked, and what happens after you accept it";
const SHORT = "Voice notes";
const LATER = "Plan the winter docs sweep";
const COL = ".app.r27 > .col";

async function seed(app) {
  const cmd = (name, args) => {
    const r = hubCmd(app.hub, name, args);
    assert.notEqual(r.ok, false, `${name}: ${J(r).slice(0, 300)}`);
    return r?.result?.output?.row?.id ?? r?.output?.row?.id ?? r?.result?.row?.id ?? r?.row?.id ?? null;
  };
  const project = cmd("project.create", { name: "Meridian" });
  const place = rows(app.hub, "place").find((p) => p.name === "This Mac")?.id;
  const ids = {};
  for (const title of ["Search ranking notes", LATER, SHORT, DRAFTED, LONG]) {
    ids[title] = cmd("thread.create", { project, title, harness: "claude-code", ...(place ? { place } : {}) });
    cmd("thread.send", { thread: ids[title], text: "Look into it." });
  }
  const end = Date.now() + 120_000;
  for (;;) {
    const now = rows(app.hub, "thread").filter((t) => Object.values(ids).includes(t.id));
    if (now.every((t) => !t.turn && t.last_turn && !["running", "queued"].includes(t.state))) break;
    assert.ok(Date.now() < end, `the seeded turns ended: ${J(now.map((t) => [t.title, t.state]))}`);
    await sleep(500);
  }
  const at = (days, h, m) => new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + days, h, m).getTime();
  for (const [title, until] of [[LONG, at(1, 20, 30)], [DRAFTED, at(2, 9, 0)], [SHORT, at(3, 20, 30)], [LATER, at(30, 9, 0)]]) cmd("thread.snooze", { thread: ids[title], until });
  return { project, ids };
}

let loads = 0;
/** The project's list with Snoozed open (a phone: the list alone). */
async function open(app, v, s, { mode, dir, lang }) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: 2, mobile: !!v.phone });
  await app.send("Emulation.setTouchEmulationEnabled", v.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  const [hover, pointer] = v.finger ? ["none", "coarse"] : ["hover", "fine"];
  await app.send("Emulation.setEmulatedMedia", { features: [["hover", hover], ["any-hover", hover], ["pointer", pointer], ["any-pointer", pointer]].map(([name, value]) => ({ name, value })) });
  await app.run(`(localStorage.setItem('pill:draft:${s.ids[DRAFTED]}', 'and one more thing'), true)`);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}&load=${++loads}#/` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && __pill.the().status.caughtUp && document.documentElement.lang === ${J(LANGS[lang])}`, 30_000);
  await app.run(`(document.documentElement.dir = ${J(dir)}, true)`);
  const other = s.ids["Search ranking notes"];
  await app.run(`(__pill.go({ project: ${J(s.project)}, screen: { kind: "thread", id: ${J(other)} } }), true)`);
  await app.until(`!!document.querySelector('.th .thh')`, 30_000);
  await sleep(600);
  if (v.phone) {
    await app.run(`(document.querySelector('.th .thh .u-cr-it[data-parent]>.u-cr-a')?.click(), true)`);
    await app.until(`!!document.querySelector('.app.r27.side > .col li.trw')`, 20_000);
  }
  await app.until(`(() => { const f = document.querySelector('${COL} .tfl[data-fold=snoozed] > .cl > .fh'); if (f?.getAttribute('aria-expanded') === 'false') f.click(); return document.querySelectorAll('${COL} li.trw > .wk').length === 4; })()`, 20_000);
  if (!v.finger) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: dir === "rtl" ? 200 : v.width - 200, y: 60, button: "none" });
  await app.run(`(document.activeElement?.blur?.(), document.querySelector('${COL} .tfl[data-fold=snoozed]').scrollIntoView({ block: 'center' }), document.fonts.ready.then(() => true))`);
  await sleep(400);
}

/**
 * Each snoozed row as the app drew it, then with every wake time there is put in its place: how wide that is, the room
 * between it and where the title may end, and between it and the title's own words and Draft. `full`: a Chinese character
 * is drawn as wide as it is tall. A machine with no Chinese font draws a narrower stand-in, and its room says nothing.
 */
const MEASURE = (all) => `(() => {
  const r1 = (n) => Math.round(n * 10) / 10;
  const text = (e) => { const g = document.createRange(); g.selectNodeContents(e); return [...g.getClientRects()].filter((b) => b.width > 0); };
  const rtl = getComputedStyle(document.querySelector('${COL}')).direction === 'rtl';
  const gap = (b, t) => r1(rtl ? b.left - t.right : t.left - b.right);
  return [...document.querySelectorAll('${COL} li.trw:has(> .wk)')].map((li) => {
    const wk = li.querySelector(':scope > .wk'), one = li.querySelector(':scope > .row > .one'), dft = li.querySelector(':scope > .row > .dft');
    const before = dft ?? one, was = wk.textContent;
    const look = (words) => {
      wk.firstChild.data = words;
      const t = text(wk)[0], o = one.getBoundingClientRect(), ws = text(one).map((b) => (rtl ? { left: Math.max(b.left, o.left) } : { right: Math.min(b.right, o.right) }));
      return { words, wide: r1(t.width), room: gap(before.getBoundingClientRect(), t), clear: Math.min(...ws.map((b) => gap(b, t))), draft: dft ? gap(dft.getBoundingClientRect(), t) : null };
    };
    const drawn = look(was), every = ${J(all)}.map(look);
    const full = look('周').wide > 0.95 * parseFloat(getComputedStyle(wk).fontSize);
    wk.firstChild.data = was;
    return { full, title: one.textContent.trim().slice(0, 24), titleWide: r1(one.getBoundingClientRect().width), drawn, widest: every.reduce((a, b) => (b.wide > a.wide ? b : a)), least: every.reduce((a, b) => (b.room < a.room ? b : a)) };
  });
})()`;

const LI = (title) => `[...document.querySelectorAll('${COL} li.trw')].find((l) => l.querySelector(':scope > .row > .one')?.textContent.trim() === ${J(title)})`;

const measures = {};
for (const v of VIEWS) {
  test(`${v.view} ${v.width}x${v.height}: a snoozed row's title and Draft end clear of the time it wakes, in every language`, { timeout: 600_000 }, async (t) => {
    const had = process.env.PILL_DEMO_HUB_ENV;
    process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "i18n_chinese,appearance_customization" });
    const app = await openAppWithRoom({ width: v.width, height: v.height, hover: !v.finger, quiet: true, dist: process.env.DIST ?? "", signal: t.signal }).finally(() => {
      if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
      else process.env.PILL_DEMO_HUB_ENV = had;
    });
    const shoot = async (name, clip) => {
      if (!SHOTS) return;
      const { data } = await app.send("Page.captureScreenshot", { format: "png", ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
      writeFileSync(join(SHOTS, `wake-${v.view}-${name}.png`), Buffer.from(data, "base64"));
    };
    /** The open fold, up close. */
    const fold = () => app.run(`(() => { const c = document.querySelector('${COL}').getBoundingClientRect(), b = document.querySelector('${COL} .tfl[data-fold=snoozed]').getBoundingClientRect(); return { x: c.left, y: b.top - 8, width: c.width, height: b.height + 16 }; })()`);
    try {
      const s = await seed(app);
      await app.until("localStorage.getItem('pill.locale.enabled') === '1'", 30_000);
      for (const lang of Object.keys(LANGS)) {
        hubCmd(app.hub, "member.set_ui_prefs", { locale: lang });
        await app.until(`document.documentElement.lang === ${J(LANGS[lang])}`, 20_000);
        for (const mode of SHOTS && lang !== "zh-TW" ? ["ink", "paper"] : ["ink"]) {
          for (const dir of lang === "en" ? ["ltr", "rtl"] : ["ltr"]) {
            const tag = `${v.view} ${lang} ${dir}`;
            await open(app, v, s, { mode, dir, lang });
            const got = await app.run(MEASURE(labels(lang)));
            measures[tag] = got;
            const name = `${lang}-${mode === "ink" ? "dark" : "light"}${dir === "rtl" ? "-rtl" : ""}`;
            await shoot(name);
            await shoot(`${name}-close`, await fold());
            if (!BEFORE) {
              assert.equal(got.length, 4, tag);
              assert.ok(got.some((r) => r.least.draft !== null), `${tag}: a row with a Draft was measured`);
              for (const r of got) {
                assert.ok(r.least.room >= CLEAR && r.least.clear >= CLEAR && (r.least.draft ?? CLEAR) >= CLEAR, `${tag}: clear of every wake time: ${J(r)}`);
                if (lang === "en" || r.full) assert.ok(r.widest.room <= MOST, `${tag}: and the title keeps its room: ${J(r)}`);
              }
            }
            if (!v.finger && dir === "ltr") {
              const { x, y } = await app.run(`(() => { const b = (${LI(LONG)}).getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + 16 }; })()`);
              await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
              await sleep(300);
              const over = await app.run(`(() => { const li = ${LI(LONG)}, seen = (e) => !!e && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && e.getBoundingClientRect().width > 2; return { tray: seen(li.querySelector(':scope > .ra')), wake: seen(li.querySelector(':scope > .wk')) }; })()`);
              assert.deepEqual(over, { tray: true, wake: false }, `${tag}: hovered, its actions in the wake time's place`);
              await shoot(`${name}-hover-close`, await fold());
            }
            if (mode === "ink" && dir === "ltr") {
              for (const { size, clear } of SIZES) {
                await app.run(`(__pillAppearance.changeDevice({ fontScale: ${size} }), new Promise((r) => setTimeout(() => r(true), 400)))`);
                const at = `${tag}, text at ${size}%`, sized = (measures[at] = await app.run(MEASURE(labels(lang))));
                if (!BEFORE) {
                  assert.equal(sized.length, 4, at);
                  for (const [i, r] of sized.entries()) {
                    assert.ok(Math.abs(r.widest.wide / got[i].widest.wide - size / 100) < 0.08, `${at}: its words are that size: ${J(r)}`);
                    assert.ok(r.least.room >= clear && r.least.clear >= clear && (r.least.draft ?? clear) >= clear, `${at}: clear of every wake time: ${J(r)}`);
                  }
                }
                await shoot(`${name}-${size}-close`, await fold());
              }
              await app.run(`(__pillAppearance.changeDevice({ fontScale: 100 }), new Promise((r) => setTimeout(() => r(true), 400)))`);
            }
          }
        }
      }
    } catch (e) {
      await shoot("failed").catch(() => {});
      throw e;
    } finally {
      if (SHOTS) writeFileSync(join(SHOTS, "wake-measures.json"), J(measures, null, 1));
      await app.close();
    }
  });
}
