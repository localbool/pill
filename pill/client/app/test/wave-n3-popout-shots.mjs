// Pop-out windows (Wave N3) for the UI gate's visual pass (Spec §4): every state in Ink (Dark) and Paper (Light).
//
//   1-3. A popped-out Deliverable (1040x780), Inbox Ask (760x820) and Thread (880x800): `?popout=1`, one surface under
//        its bar, no sidebar, rail, column, foot or dock.
//   4-6. The main window's triggers at 1440x900 with a mouse: a Deliverable card's Open in new window and its More menu
//        Expanded, an Inbox row's on hover and an open ask's More menu, a thread's More menu.
//   7.   The same at 834x1194 (Tablet, a finger: every target at least 44px, none overlapping) and 390x844 (Phone, a
//        finger: no Open in new window anywhere, nothing running off the screen).
//
// Not a test: every state is shot, and each one's measures and anything wrong are written beside it. The browser runs
// the web app, so the trigger is the browser's (`window.open`); the desktop app's own windows are pill-desktop's tests.
//
//   CHROME=… node test/wave-n3-popout-shots.mjs <folder> [--dist <built app>]
//
// Writes <folder>/png/*.png and <folder>/notes.json; exits 1 when an assertion failed or a state was not reached.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { seedDeliverables } from "./deliverables-seed.mjs";

const args = process.argv.slice(2);
const distAt = args.indexOf("--dist");
const dist = distAt >= 0 ? resolve(args[distAt + 1]) : "";
const root = resolve(args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--dist") ?? "wave-n3-popout-shots");
const out = join(root, "png");
mkdirSync(out, { recursive: true });

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];
const MAIN = [
  { view: "desktop", width: 1440, height: 900, finger: false },
  { view: "tablet", width: 834, height: 1194, finger: true },
  { view: "phone", width: 390, height: 844, finger: true },
];

const taken = [];
const missed = [];
const notes = [];

const app = await openApp({ width: 1440, height: 900, hover: true, dist });
await app.listen();

/** Sizes the page and says which pointer it is under, as a device would. */
async function device(width, height, finger) {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
  await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  const media = finger ? ["none", "coarse"] : ["hover", "fine"];
  await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: media[0] }, { name: "pointer", value: media[1] }, { name: "any-hover", value: media[0] }, { name: "any-pointer", value: media[1] }] });
}

/** Opens the app at `hash`, a pop-out when `pop`, in `mode`, and waits for it to be drawn. */
async function open(hash, mode, pop = false) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?${pop ? "popout=1&" : ""}mode=${mode}${hash}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.app')`, 30_000);
  await app.run(`document.fonts.ready.then(() => true)`);
}
const wait = (expr, ms = 20_000) => app.until(expr, ms).then(() => true, () => false);
const has = (sel) => `!!document.querySelector(${J(sel)})`;

/** The pointer pressed and let go at the middle of `sel` (ui-sdk's menus open on the press). */
async function press(sel) {
  const at = await app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  if (!at) return false;
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  await app.send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", clickCount: 1 });
  await app.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button: "left", clickCount: 1 });
  return true;
}
async function hover(sel) {
  const at = await app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return null; e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return { x: r.left + r.width * 0.4, y: r.top + r.height / 2 }; })()`);
  if (!at) return false;
  await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
  return true;
}
async function escape() {
  for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(250);
}
const MENU_HAS_POPOUT = `[...document.querySelectorAll('[role=menu] [role=menuitem]')].some((m) => /Open in new window/.test(m.textContent))`;

/** What every shot measures: the frame's chrome, overflow, and the pop-out triggers' boxes and what they overlap. */
const MEASURE = `(() => {
  const box = (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
  const cross = (a, b) => { const p = a.getBoundingClientRect(), q = b.getBoundingClientRect(); return p.width > 0 && q.width > 0 && !(p.right <= q.left + 0.5 || q.right <= p.left + 0.5 || p.bottom <= q.top + 0.5 || q.bottom <= p.top + 0.5); };
  const shown = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const app = document.querySelector('.app');
  const triggers = [...document.querySelectorAll('.dlc-pop, .akr-pop, .akv-pop')].filter(shown).map((t) => {
    const near = [...(t.parentElement?.parentElement ?? t.parentElement ?? document.body).querySelectorAll('button, [role=button]')].filter((o) => o !== t && !o.contains(t) && !t.contains(o) && shown(o));
    return { cls: t.className, box: box(t), overlaps: near.filter((o) => cross(t, o)).map((o) => o.getAttribute('aria-label') || o.className) };
  });
  const bar = document.querySelector('.pob');
  return {
    pointer: ['(any-hover: hover)', '(any-hover: none)', '(pointer: fine)', '(pointer: coarse)'].filter((q) => matchMedia(q).matches).join(' '),
    viewport: [innerWidth, innerHeight],
    popout: !!app?.classList.contains('popout'),
    chrome: { rail: !!document.querySelector('.app > .rail'), col: !!document.querySelector('.app > .col'), foot: !!document.querySelector('.app > .sft'), dock: !!document.querySelector('.u-dock') },
    bar: bar ? { box: box(bar), tokens: [...bar.querySelectorAll('.pob-tok')].map((t) => t.textContent.trim()), main: box(bar.querySelector('.pob-main')) } : null,
    overflowX: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth,
    triggers,
    menuPopout: ${MENU_HAS_POPOUT},
    words: (document.body.innerText.match(/Open in new window/g) ?? []).length,
  };
})()`;

async function shoot(tag, check) {
  await sleep(450);
  const file = join(out, `${tag}.png`);
  await app.shot(file);
  taken.push(file);
  const m = await app.run(MEASURE);
  const said = app.said.splice(0).filter((x) => x.level === "error").slice(-5).map((x) => String(x.text).slice(0, 200));
  notes.push({ shot: tag, file: `png/${tag}.png`, ...m, said });
  if (m.overflowX > 1) missed.push(`${tag}: the page runs ${m.overflowX}px past the window's width`);
  for (const p of check(m) ?? []) missed.push(`${tag}: ${p}`);
}

try {
  const w = seedDeliverables(app.hub);
  console.log(`seeded ${J(w)}`);
  const project = w.project;
  const within = project ? `p/${encodeURIComponent(project)}/` : "";
  const routes = {
    deliverable: `#/${within}deliverable/${encodeURIComponent(w.deliverable)}`,
    ask: `#/${within}inbox/${encodeURIComponent(w.ask)}`,
    thread: `#/${within}t/${encodeURIComponent(w.thread)}`,
    inbox: `#/${within}inbox`,
  };
  await sleep(500);

  // 1-3: the pop-out windows, at the size each opens at.
  const POPOUTS = [
    ["deliverable", 1040, 780, "Deliverable", "section.dlv:not([data-placement=inline])"],
    ["ask", 760, 820, "Inbox Ask", `.main.akv`],
    ["thread", 880, 800, "Thread", "section.th.pane .thh"],
  ];
  for (const [kind, width, height, word, ready] of POPOUTS) {
    await device(width, height, false);
    for (const [mode, name] of MODES) {
      const tag = `popout-${kind}-${width}x${height}-${name}`;
      try {
        await open(routes[kind], mode, true);
        if (!(await wait(has(ready)))) missed.push(`${tag}: the ${kind} was not drawn`);
        await wait(has(".pob"));
        await shoot(tag, (m) => [
          ...(m.popout ? [] : ["the frame is not a pop-out's"]),
          ...Object.entries(m.chrome).filter(([, on]) => on).map(([part]) => `the main window's ${part} is drawn`),
          ...(m.bar ? [] : ["no bar"]),
          ...(m.bar && m.bar.box[3] !== 36 ? [`the bar is ${m.bar.box[3]}px tall, not 36`] : []),
          ...(m.bar && m.bar.tokens[0] !== word ? [`the bar says ${J(m.bar.tokens)}, not ${word} first`] : []),
          ...(m.bar && (m.bar.main[0] + m.bar.main[2] > m.viewport[0] || m.bar.main[2] === 0) ? ["Open in main is off the bar"] : []),
        ]);
        // Its own target is never offered again in its own window.
        if (kind === "thread" && (await press("section.th.pane .thh [aria-label='More']")) && (await wait("!!document.querySelector('[role=menu]')", 5_000))) {
          if (await app.run(MENU_HAS_POPOUT)) missed.push(`${tag}: the thread's own pop-out offers Open in new window for itself`);
          await escape();
        }
      } catch (e) {
        missed.push(`${tag}: ${String(e?.message ?? e).slice(0, 300)}`);
      }
    }
  }

  // 4-7: the main window's triggers, on each device.
  for (const { view, width, height, finger } of MAIN) {
    await device(width, height, finger);
    const phone = view === "phone";
    const size = `${view}-${width}x${height}${finger ? "-coarse" : ""}`;
    const targets = (m) =>
      phone
        ? [...(m.triggers.length ? [`${m.triggers.length} pop-out trigger(s) on a phone`] : []), ...(m.words ? ["Open in new window is said on a phone"] : [])]
        : m.triggers.flatMap((t) => [...(finger && (t.box[2] < 44 || t.box[3] < 44) ? [`${t.cls} is ${t.box[2]}x${t.box[3]}, under a finger's 44`] : []), ...(t.overlaps.length ? [`${t.cls} overlaps ${J(t.overlaps)}`] : [])]);
    for (const [mode, name] of MODES) {
      // 4: a Deliverable card in its thread, and the Deliverable's More menu Expanded.
      let tag = `main-deliverable-card-${size}-${name}`;
      try {
        await open(routes.thread, mode);
        const card = `.dlc[data-deliverable="${w.deliverable}"]`;
        if (!(await wait(has(card)))) missed.push(`${tag}: no card`);
        // The card's head (its name, Open in new window, its button) in view: on a phone, where it has no such icon, too.
        await app.run(`(document.querySelector(${J(`${card} .dlc-head`)}) ?? document.querySelector(${J(card)}))?.scrollIntoView({ block: "center" })`);
        await shoot(tag, (m) => [...targets(m), ...(!phone && !m.triggers.some((t) => /dlc-pop/.test(t.cls)) ? ["the card has no Open in new window"] : [])]);
      } catch (e) {
        missed.push(`${tag}: ${String(e?.message ?? e).slice(0, 300)}`);
      }
      tag = `main-deliverable-menu-${size}-${name}`;
      try {
        await open(routes.deliverable, mode);
        await wait(has("section.dlv:not([data-placement=inline])"));
        await sleep(600);
        const opened = (await press("section.dlv:not([data-placement=inline]) .dlv-icon-btn[aria-label='More']")) && (await wait("!!document.querySelector('[role=menu]')", 5_000));
        await shoot(tag, (m) => [...(opened ? [] : ["its More menu did not open"]), ...(phone ? (m.menuPopout ? ["the phone's menu offers Open in new window"] : []) : m.menuPopout ? [] : ["its More menu has no Open in new window"])]);
        await escape();
      } catch (e) {
        missed.push(`${tag}: ${String(e?.message ?? e).slice(0, 300)}`);
      }
      // 5: an Inbox row (hovered with a mouse), and an open ask's More menu.
      tag = `main-inbox-row-${size}-${name}`;
      try {
        await open(routes.inbox, mode);
        // The seeded ask's row, else the first ask row the Inbox draws (a group may hold it folded).
        const seeded = `.akrl > li[data-ask-id="${w.ask}"]`;
        await wait(`${has(seeded)} || ${has(".akrl > li[data-ask-id]")}`);
        const found = await app.run(`({ seeded: ${has(seeded)}, rows: document.querySelectorAll('.akrl > li[data-ask-id]').length, main: document.querySelector('.app > .main')?.className ?? null, said: (document.querySelector('.app > .main')?.innerText ?? '').slice(0, 300) })`);
        notes.push({ shot: `${tag} (rows)`, ...found });
        const row = found.seeded ? seeded : ".akrl > li[data-ask-id]";
        // A phone draws its own Inbox (MobileInbox, `.mbi`): no desktop rows, and nothing to open in a new window there.
        if (!found.rows && !(phone && /\bmbi\b/.test(found.main ?? ""))) missed.push(`${tag}: no ask row in the Inbox ${JSON.stringify(found)}`);
        if (!finger) await hover(`${row} > button.ar`);
        await shoot(tag, (m) => [...targets(m), ...(!phone && !m.triggers.some((t) => /akr-pop/.test(t.cls)) ? ["the row has no Open in new window"] : [])]);
      } catch (e) {
        missed.push(`${tag}: ${String(e?.message ?? e).slice(0, 300)}`);
      }
      tag = `main-ask-menu-${size}-${name}`;
      try {
        await open(routes.ask, mode);
        await wait(has(".main.akv"));
        const opened = (await press(".akv-acts .akd-more")) && (await wait("!!document.querySelector('[role=menu]')", 5_000));
        await shoot(tag, (m) => [...(opened ? [] : ["its More menu did not open"]), ...(phone ? (m.menuPopout ? ["the phone's menu offers Open in new window"] : []) : m.menuPopout ? [] : ["its More menu has no Open in new window"])]);
        await escape();
      } catch (e) {
        missed.push(`${tag}: ${String(e?.message ?? e).slice(0, 300)}`);
      }
      // 6: a thread's More menu.
      tag = `main-thread-menu-${size}-${name}`;
      try {
        await open(routes.thread, mode);
        await wait(has("section.th.pane .thh"));
        const opened = (await press("section.th.pane .thh [aria-label='More']")) && (await wait("!!document.querySelector('[role=menu]')", 5_000));
        await shoot(tag, (m) => [...(opened ? [] : ["its More menu did not open"]), ...(phone ? (m.menuPopout ? ["the phone's menu offers Open in new window"] : []) : m.menuPopout ? [] : ["its More menu has no Open in new window"])]);
        await escape();
      } catch (e) {
        missed.push(`${tag}: ${String(e?.message ?? e).slice(0, 300)}`);
      }
    }
  }
} catch (e) {
  missed.push(`run: ${String(e?.stack ?? e).slice(0, 600)}`);
} finally {
  writeFileSync(join(root, "notes.json"), J({ taken: taken.length, missed, notes }, null, 2));
  await app.close();
}
console.log(`shots: ${taken.length} taken, ${missed.length} missed`);
for (const m of missed) console.log(`missed: ${m}`);
process.exit(taken.length && !missed.length ? 0 : 1);
