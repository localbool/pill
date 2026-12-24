// Pictures for Wave 4C (itm_01MACF5FHAGMHZMXFQ89ATHBZS), the UI quality gate's Layer 2 (engineering/ui-quality-gate):
// the real app on the demo's hub, told to offer `macos_native_permissions`, at desktop (1440x900, a mouse), tablet
// (834x1194, a finger) and phone (390x844, a finger), in Dark (Ink) and Light (Paper):
//
//   p1-calendar-not-asked   Apple Calendar on a Mac macOS has not asked yet: "Allow access"
//   p2-calendar-denied      Apple Calendar, turned down: one row that needs access, "Open Privacy & Security"
//   p3-imessage-denied      iMessage with Full Disk Access refused, Automation beside it not looked at
//   p4-notes-denied         Apple Notes with Automation refused
//   p5-older-mac            the button pressed for a Mac whose Pill is from before: why, where it is, Check again first
//   p6-feature-off          the same refusal on a hub that does not offer it: no such button (desktop alone)
//   p7-reminders-denied     Apple Reminders refused: its own pane, on its row and its button
//   p8-waiting-for-answer   "Allow access" pressed: macOS's question waits on that Mac's screen
//
// Each is walked as it is taken: what the button sends, that a return to the app checks at once and asks nothing of
// macOS, that the sheet's own looks never move it, and that nothing overflows. The Mac's own answers are the page's stand-in's (integrations-stand-in.mjs), in the
// node's own words. Exits 1 where any of that does not hold.
//
// Every picture is read too: its sheet is drawn in it, in the sheet's own tone, or the run fails and says how the
// sheet's way in stood (the page's structure alone passed a picture with no sheet).
//
//   CHROME=… node test/integrations-macos-permissions-shots.mjs <folder>   (SHOTS_MODES=ink|paper, SHOTS_VIEWS=desktop,…)
//   SHOTS_ONLY=p3-imessage-denied SHOTS_REPEAT=5: that state alone, so many times. SHOTS_RAW=1: never waits for the
//   sheet's way in to end first, to tell a picture taken too soon from a sheet that is not drawn.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { apart, pngPixels } from "./docs-paper-selection-probe.mjs";
import { OS_AS, STUB } from "./integrations-stand-in.mjs";
import { rows, sleep } from "./integrations-live-node.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "integrations-macos-permissions-shots");
mkdirSync(out, { recursive: true });
const taken = [];
const missed = [];
const notes = [];
const MODES = (process.env.SHOTS_MODES ?? "ink,paper").split(",");
const ONLY = process.env.SHOTS_ONLY?.split(",");
const REPEAT = Number(process.env.SHOTS_REPEAT ?? 1);
const RAW = process.env.SHOTS_RAW === "1";
const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));

const OPEN = "Open Privacy & Security";
const at = (pane) => `System Settings › Privacy & Security › ${pane}`;
const NOT_ASKED = "Pill Node has not asked for access to your calendars yet: check again from its setup, then choose Allow on this Mac's screen";
const CALENDARS = `Pill Node needs full access to your calendars: open ${at("Calendars")}, set Pill Node to Full Access (not Add Events Only), then check again`;
const MESSAGES = `Pill Node needs Full Disk Access to read your messages: open ${at("Full Disk Access")}, turn on Pill Node, then check again`;
const NOTES = `Pill Node needs permission to control Notes: open ${at("Automation")}, turn on Notes under Pill Node, then check again`;
const REMINDERS = `Pill Node needs access to your reminders: open ${at("Reminders")}, turn on Pill Node (Full Access), then check again`;
/** The state, its integration, what its Mac says, the first button, the pane it opens, and its rows. */
const CASES = [
  ["p1-calendar-not-asked", "apple-calendar", NOT_ASKED, "Allow access", null, ["Calendars Not asked yet"]],
  ["p2-calendar-denied", "apple-calendar", CALENDARS, OPEN, "calendars", ["Calendars Set Pill Node to Full Access Needs access"]],
  ["p3-imessage-denied", "imessage", MESSAGES, OPEN, "full_disk_access", ["Full Disk Access Turn on Pill Node to read your messages Needs access", "Automation Unchecked"]],
  ["p4-notes-denied", "apple-notes", NOTES, OPEN, "automation", ["Automation Turn on Notes under Pill Node Needs access"]],
  ["p7-reminders-denied", "apple-reminders", REMINDERS, OPEN, "reminders", ["Reminders Turn on Pill Node (Full Access) Needs access"]],
];

const until = async (ok, ms = 15_000) => {
  for (let i = 0; i < ms / 100; i++) {
    const v = await ok();
    if (v) return v;
    await sleep(100);
  }
  return ok();
};
const text = (app, sel) => app.run(`(document.querySelector(${J(sel)})?.innerText ?? '').replace(/\\s+/g, ' ')`);
const foot = (app) => app.run(`[...document.querySelectorAll('.u-sheet-f button')].filter((b) => b.getClientRects().length).map((b) => b.textContent.trim())`);
const press = (app, label) => app.run(`(() => { const b = [...document.querySelectorAll('.u-sheet-f button')].find((b) => b.textContent.trim() === ${J(label)} && !b.disabled); b?.click(); return !!b; })()`);
const permRows = (app) => app.run(`[...document.querySelectorAll('.u-sheet .us-rows .us-row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`);
const faults = (app) => app.run(`[...document.querySelectorAll('.u-sheet .u-note.fault')].map((n) => n.innerText.replace(/\\s+/g, ' ').trim())`);
const sent = (app, name) => app.run(`globalThis.__wbSent.filter((s) => s.name === ${J(name)}).map((s) => s.args)`);
const fail = (app, what) => app.run(`(Object.assign(globalThis.__wbFail, ${J(what)}), true)`);
const looks = (app) =>
  app.run(`(() => {
    const sheet = document.querySelector('.u-sheet');
    const coarse = matchMedia('(pointer: coarse)').matches;
    const inside = sheet.getBoundingClientRect();
    const btns = [...sheet.querySelectorAll('.u-sheet-f .u-btn')].filter((b) => b.getClientRects().length);
    return {
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth || sheet.scrollWidth > sheet.clientWidth + 1,
      small: coarse ? btns.filter((b) => b.getBoundingClientRect().height < 44).map((b) => b.textContent.trim()) : [],
      cut: btns.filter((b) => b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().right > inside.right + 1 || b.getBoundingClientRect().left < inside.left - 1).map((b) => b.textContent.trim()),
      square: btns.filter((b) => parseFloat(getComputedStyle(b).borderTopLeftRadius.split(" ").at(-1)) < b.getBoundingClientRect().height / 2 - 1).map((b) => b.textContent.trim()),
    };
  })()`);
const check = (tag, ok, what) => void (ok || missed.push(`${tag}: ${what}`));

/** The sheet as the page lays it out: where it is, its tone, and how far its way in has come. */
const laid = (app) =>
  app.run(`(() => {
    const el = document.querySelector('.u-sheet-in');
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    const c = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
    c.fillStyle = s.backgroundColor;
    c.fillRect(0, 0, 1, 1);
    return { x: r.x, y: r.y, w: r.width, h: r.height, wide: innerWidth, tone: [...c.getImageData(0, 0, 1, 1).data].slice(0, 3), opacity: s.opacity, transform: s.transform, scale: s.scale, translate: s.translate, visibility: s.visibility, marks: [...el.attributes].map((a) => a.name).filter((a) => /^data-/.test(a)), ways: el.getAnimations().map((a) => [a.animationName ?? a.transitionProperty ?? a.id, a.playState, a.currentTime]) };
  })()`);
/** The sheet's way in ended, and drawn since. */
const still = (app) =>
  app.run(`(async () => { const d = document.querySelector('.u-sheet-in'); await Promise.all((d?.getAnimations({ subtree: true }) ?? []).filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))); await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))); return true; })()`);
/** How much of the sheet's place in a picture is the sheet's own tone: most of it, words and controls aside. */
function drawn(png, at) {
  const px = pngPixels(png);
  const by = px.w / at.wide;
  let own = 0;
  for (let i = 1; i <= 11; i++)
    for (let k = 1; k <= 11; k++) {
      const [x, y] = [Math.round((at.x + (at.w * i) / 12) * by), Math.round((at.y + (at.h * k) / 12) * by)];
      if (x >= 0 && y >= 0 && x < px.w && y < px.h && apart(px.rgb(x, y), at.tone) <= 4) own++;
    }
  return own / 121;
}

async function shot(app, name) {
  await sleep(500);
  if (!RAW) await still(app);
  const take = async () => Buffer.from((await app.send("Page.captureScreenshot", { format: "png" })).data, "base64");
  const png = await take();
  const at = await laid(app);
  const share = drawn(png, at);
  const file = join(out, `${name}.png`);
  writeFileSync(file, png);
  taken.push(file);
  if (share >= 0.4) return;
  // Not drawn: kept as it is, how it stood, and whether it is a second later. The run fails either way.
  await sleep(1_000);
  const later = await take();
  writeFileSync(join(out, `${name}-later.png`), later);
  missed.push(`${name}: no sheet in the picture (${Math.round(share * 100)}% its tone; ${Math.round(drawn(later, await laid(app)) * 100)}% a second later): ${J(at)}`);
}

async function fresh(app, mode) {
  await app.send("Page.navigate", { url: "about:blank" });
  await sleep(200);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)} && __pill.the().status.caughtUp === true`, 30_000);
  await sleep(300);
}

/** The integration's page, and its setup sheet over it, on the Mac. */
async function sheet(app, id, node) {
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path: [id] })} }), true)`);
  await app.until("!!document.querySelector('.us-page')?.textContent", 20_000);
  await app.run(`(__pill.integrations.openSetup(${J({ integration: id, node })}), true)`);
  await app.until("!!document.querySelector('.u-sheet')", 10_000);
}

/** The app on a demo hub told to offer the part, or not to. */
async function appOn(on, opts) {
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: on ? "macos_native_permissions" : "-macos_native_permissions" });
  try {
    return await openApp({ plugins: true, ...opts });
  } finally {
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  }
}

/** The demo's nodes run on Linux: its machines say macOS here, before the page reads any of them. */
const AS_MAC = `try { localStorage.setItem("stand-in-os", "macOS"); } catch {}\n${OS_AS}`;
const standIn = async (app, o) => {
  await app.send("Page.addScriptToEvaluateOnNewDocument", { source: STUB(o) });
  await app.send("Page.addScriptToEvaluateOnNewDocument", { source: AS_MAC });
};

const macOf = (app) => {
  const own = rows(app.hub, "node").filter((n) => !n.revoked && !n.sandbox);
  return own.find((n) => /studio/i.test(String(n.name))) ?? own[0];
};

async function walk(view, width, height, finger) {
  const app = await appOn(true, { width, height });
  try {
    const mac = macOf(app);
    notes.push(`${view}: ${mac?.name}`);
    // At the Mac itself on the desktop; from another screen on the tablet and the phone.
    await standIn(app, finger ? {} : { here: mac?.id });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of MODES) {
      const runs = Array.from({ length: REPEAT }, (_, n) => CASES.filter(([name]) => !ONLY || ONLY.includes(name)).map((c) => [n + 1, c])).flat();
      for (const [n, [name, id, reason, primary, pane, says]] of runs) {
        const cell = `${view}-${mode === "ink" ? "dark" : "light"}${REPEAT > 1 ? `-r${n}` : ""}`;
        const tag = `${name}-${cell}`;
        try {
          await fresh(app, mode);
          await fail(app, { "integration.owner_step": reason });
          await sheet(app, id, mac?.id);
          await until(async () => (await foot(app)).includes(primary));
          const foots = pane ? (view === "phone" ? ["Check again", OPEN] : ["Cancel", "Check again", OPEN]) : ["Cancel", primary];
          check(tag, J(await foot(app)) === J(foots), `the foot says ${J(await foot(app))}, not ${J(foots)}: ${(await text(app, ".u-sheet")).slice(0, 400)}`);
          const shown = await permRows(app);
          check(tag, says.every((row) => shown.includes(row)), `its rows say ${J(shown)}, not ${J(says)}`);
          check(tag, !(await faults(app)).length, `in red: ${J(await faults(app))}`);
          const on = pane ? `Opens System Settings on ${mac?.name}.` : `macOS will ask on ${mac?.name}.`;
          check(tag, (await text(app, ".u-sheet")).includes(on) === finger, `${finger ? "never says" : "says"} ${J(on)}`);
          await sleep(500); // the sheet at rest: it slides in scaled
          const l = await looks(app);
          check(tag, !l.overflow && !l.small.length && !l.cut.length && !l.square.length, `laid out wrong: ${J(l)}`);
          await shot(app, tag);
          notes.push(`${tag}: ${(await text(app, ".u-sheet")).slice(0, 420)}`);
          check(tag, (await sent(app, "integration.owner_step")).every((a) => a.ask_permission === false), "a check of the sheet's own had macOS ask");
          if (pane) {
            // The sheet's own looks, slow ones, never move it: a line for each would shift the buttons under a press.
            if (name === "p2-calendar-denied") {
              const looked = (await sent(app, "integration.owner_step")).length;
              await app.run(`(globalThis.__wbHold = { "integration.owner_step": 700 }, globalThis.__tops = new Set(), globalThis.__every = setInterval(() => globalThis.__tops.add(Math.round(document.querySelector('.u-sheet').getBoundingClientRect().height)), 50), true)`);
              await sleep(6_500);
              const tops = await app.run("(clearInterval(globalThis.__every), globalThis.__wbHold = {}, [...globalThis.__tops])");
              check(tag, (await sent(app, "integration.owner_step")).length > looked, "no look of the sheet's own in 6.5s");
              check(tag, tops.length === 1, `its own looks changed the sheet's height: ${J(tops)}`);
              await sleep(800);
              // Check again asks macOS nothing once it has refused: it checks, and never waits for an answer.
              await app.run('(globalThis.__wbHold = { "integration.owner_step": 1500 }, true)');
              await press(app, "Check again");
              await sleep(300);
              const again = await text(app, ".u-sheet");
              check(tag, again.includes(`Checking ${mac?.name}.`) && !again.includes("Waiting for your answer"), `Check again says ${again.slice(0, 400)}`);
              await app.run("(globalThis.__wbHold = {}, true)");
              await sleep(1_500);
            }
            // Back from System Settings: checked at once, asking nothing.
            await sleep(600);
            const n = (await sent(app, "integration.owner_step")).length;
            await app.run("(window.dispatchEvent(new Event('focus')), document.dispatchEvent(new Event('visibilitychange')), true)");
            await sleep(250);
            const more = (await sent(app, "integration.owner_step")).slice(n);
            check(tag, more.length >= 1 && more.length <= 2 && more.every((a) => a.ask_permission === false), `a return sent ${J(more)}`);
            await until(async () => (await foot(app)).includes(OPEN));
            await press(app, OPEN);
            await until(async () => (await sent(app, "integration.open_privacy_pane")).length > 0, 3_000);
            check(tag, J(await sent(app, "integration.open_privacy_pane")) === J([{ integration_id: id, node_id: mac?.id, pane }]), `the button sent ${J(await sent(app, "integration.open_privacy_pane"))}`);
          } else {
            const waiting = `p8-waiting-for-answer-${cell}`;
            await app.run('(globalThis.__wbHold = { "integration.owner_step": 4000 }, true)');
            await press(app, primary);
            await sleep(300);
            check(tag, (await sent(app, "integration.owner_step")).some((a) => a.ask_permission === true), "Allow access did not have macOS ask");
            const held = await text(app, ".u-sheet");
            check(waiting, held.includes(`Waiting for your answer on ${mac?.name}.`) && !held.includes("macOS will ask"), `it says ${held.slice(0, 400)}`);
            check(waiting, !(await faults(app)).length, `in red: ${J(await faults(app))}`);
            await shot(app, waiting);
            const w = await looks(app);
            check(waiting, !w.overflow && !w.small.length && !w.cut.length && !w.square.length, `laid out wrong: ${J(w)}`);
            await app.run("(globalThis.__wbHold = {}, true)");
            await sleep(3_800);
          }
          if (name === "p2-calendar-denied") {
            const why = `Update Pill on ${mac?.name} to open its settings from here`;
            await fresh(app, mode);
            await fail(app, { "integration.owner_step": reason, "integration.open_privacy_pane": why });
            await sheet(app, id, mac?.id);
            await until(async () => press(app, OPEN));
            await until(async () => (await text(app, ".u-sheet")).includes(why), 5_000);
            const p5 = `p5-older-mac-${cell}`;
            check(p5, J(await faults(app)) === J([why]), `in red: ${J(await faults(app))}`);
            check(p5, (await text(app, ".u-sheet")).includes(`On ${mac?.name}: ${at("Calendars")}`), `where it is, not said: ${(await text(app, ".u-sheet")).slice(0, 400)}`);
            check(p5, J((await foot(app)).slice(-2)) === J([OPEN, "Check again"]), `the foot says ${J(await foot(app))}`);
            // How often the machines' health rebuilds an idle foot: said, not held. LocalKind's own part never does
            // (integrations-wave-b-setup.test.mjs); the sheet's frame does until it reads one memoized word.
            await app.run("(globalThis.__foot = 0, new MutationObserver((m) => (globalThis.__foot += m.length)).observe(document.querySelector('.u-sheet-f'), { childList: true }), true)");
            await sleep(6_000);
            notes.push(`p5-older-mac-${cell}: the idle foot was rebuilt ${await app.run("globalThis.__foot")} times in 6s`);
            await app.run("(document.querySelector('.u-sheet .u-note.fault')?.scrollIntoView({ block: 'center' }), true)");
            await shot(app, `p5-older-mac-${cell}`);
          }
          // All allowed: Connect, and nothing left to open.
          await app.run("(globalThis.__wbFail = {}, window.dispatchEvent(new Event('focus')), true)");
          await until(async () => (await foot(app)).at(-1) === "Connect", 8_000);
          check(tag, J((await foot(app)).slice(-1)) === J(["Connect"]) && !(await foot(app)).includes(OPEN), `allowed, the foot says ${J(await foot(app))}`);
        } catch (e) {
          missed.push(`${tag}: ${String(e.message ?? e).slice(0, 400)}`);
        }
      }
    }
  } finally {
    await app.close();
  }
}

/** The same refusal on a hub that does not say the part. */
async function off() {
  const app = await appOn(false, { width: 1440, height: 900 });
  try {
    const mac = macOf(app);
    await standIn(app, { here: mac?.id });
    await fresh(app, "ink");
    await fail(app, { "integration.owner_step": CALENDARS });
    await sheet(app, "apple-calendar", mac?.id);
    // Before the first answer the foot is Check again beside a Connect held off.
    await until(async () => J(await foot(app)) === J(["Cancel", "Check again"]));
    check("p6-feature-off", J(await foot(app)) === J(["Cancel", "Check again"]), `the foot says ${J(await foot(app))}`);
    check("p6-feature-off", (await sent(app, "integration.owner_step")).every((a) => a.ask_permission === false), "a look of the sheet's own had macOS ask");
    await shot(app, "p6-feature-off-desktop-dark");
  } catch (e) {
    missed.push(`p6-feature-off: ${String(e.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}

for (const v of VIEWS) await walk(...v);
if (!ONLY) await off();
writeFileSync(join(out, "manifest.json"), J({ taken: taken.map((f) => f.slice(out.length + 1)), missed, notes }, null, 1));
console.log(`shots: ${taken.length} taken in ${out}`);
for (const n of notes) console.log(`note: ${n}`);
if (missed.length) {
  console.log(`shots: wrong:\n  ${missed.join("\n  ")}`);
  process.exitCode = 1;
}
