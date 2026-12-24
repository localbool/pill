// Pictures for the Step 3 visual audit of IM-2 (In-App Assistant Messaging Mode, wiki architecture/in-app-messaging-mode
// §3): at a computer's 1440x900 with a mouse, an iPad's 834x1194 and a phone's 390x844 with a finger, in Ink (dark)
// and Paper (light). The assistant's chat runs on a stand-in conversation (`__pill.inApp.standIn`) read up to ten
// minutes ago (two of its messages since are unread); the member's notification choices are the demo hub's own, set
// here as a member sets them (`member.set_notification_prefs`).
//
//   home             Home's column: the assistant's row with its count of 2 (the phone: the list, the dock's Home 2).
//   rail             In a project: the rail's Home carries the count (desktop, tablet); the phone: the dock's Home.
//   notifications    Settings, Notifications: the assistant (by its own name) with its sound, Badge count, Lock-screen previews.
//   notifications-quiet  The same page further down: Quiet hours letting assistant messages through.
//   device           Settings, Notifications, a device: Messaging mode pressed, its badge, lock screen and sounds.
//   device-custom    The same device with one choice of its own: no preset pressed, Custom.
//
// Each picture's page is read for what it must show; anything found is noted in notes.json and the script exits 1.
// SHOTS_DEVICES=desktop,phone and SHOTS_MODES=ink take only those.
// CHROME=… node test/im2-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? "im2-shots");
mkdirSync(join(out, "webp"), { recursive: true });
const J = JSON.stringify;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const screens = [];

const ONLY = (process.env.SHOTS_DEVICES ?? "").split(",").filter(Boolean);
const MODES = (process.env.SHOTS_MODES ?? "ink,paper").split(",").filter(Boolean);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((d) => !ONLY.length || ONLY.includes(d.name));

const SIDEWAYS = `(() => { const d = document.documentElement; return d.scrollWidth > innerWidth + 1 ? ['page ' + d.scrollWidth + '>' + innerWidth] : []; })()`;
/** Anything orange on screen outside the lockup (the logo capsule): the house rule. */
const ORANGE = `(() => {
  const hot = (c) => { const m = /rgba?\\((\\d+), (\\d+), (\\d+)(?:, ([\\d.]+))?/.exec(c); if (!m || (m[4] !== undefined && Number(m[4]) < 0.2)) return false; const [r, g, b] = [+m[1], +m[2], +m[3]]; return r > 200 && g > 80 && g < 180 && b < 90; };
  return [...document.querySelectorAll('.rail-n, .u-dock-n, .np, .nt-chip, .nt-custom, .us-row-v')].filter((el) => !el.closest('.wmk') && (hot(getComputedStyle(el).backgroundColor) || hot(getComputedStyle(el).color))).map((el) => el.className);
})()`;

/** The stand-in conversation, its times from now: read up to ten minutes ago, the assistant's two since unread. */
function feed() {
  const now = Date.now();
  const at = (min) => now - min * 60_000;
  return {
    rev: 7,
    thread: "thr_stand_in",
    in_app_read_at: at(10),
    messages: [
      { message_id: "m1", side: "out", text: "Morning! Can you move my 2pm with Tariq to Thursday afternoon?", at: at(30), read_at: at(29) },
      { message_id: "m2", side: "in", text: "Done. Moved to Thursday 15:00.", at: at(28) },
      { message_id: "m3", side: "out", text: "Thanks. And book the usual table for Friday?", at: at(12), read_at: at(11) },
      { message_id: "m4", side: "in", text: "Booked for Friday 20:00, table for two.", at: at(8) },
      { message_id: "m5", side: "in", text: "Want me to text Sam the details?", at: at(5) },
    ],
    reactions: {},
  };
}

async function setup(app, d) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
  if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
}
async function load(app, d, mode, hash = "#/") {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}${hash}` });
  await app.until(`typeof __pill !== 'undefined' && !!__pill.inApp && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
  await app.run(`__pill.inApp.standIn(${J({ feed: feed() })})`);
  await wait(300);
}
async function shot(app, d, mode, scene, check) {
  const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${scene}.png`;
  await wait(500);
  await app.shot(join(out, file));
  const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 70, clip: { x: 0, y: 0, width: d.width, height: d.height, scale: Number(process.env.SHOTS_SCALE ?? (d.name === "phone" ? 1 : 0.6)) } });
  writeFileSync(join(out, "webp", file.replace(/\.png$/, ".webp")), Buffer.from(g.data, "base64"));
  const found = [...(await app.run(SIDEWAYS)).map((x) => `sideways: ${x}`), ...(await app.run(ORANGE)).map((x) => `orange: ${x}`)];
  const seen = check ? await check(found) : {};
  screens.push({ file, ...seen, found });
  if (found.length) notes.push(`${file}: ${found.join("; ")}`);
}
const go = (app, place) => app.run(`__pill.go(${J(place)})`);
/** A command as the member sends it, its answer awaited. */
const send = (app, name, args) => app.run(`__pill.the().send(${J(name)}, ${J(args)}).answer.then((a) => a.ok)`);
/** The dock's Home: its count and its name. */
const DOCK_HOME = `(() => { const b = document.querySelector('.u-dock [data-tab="home"]'); return b ? { label: b.getAttribute('aria-label'), n: b.querySelector('.u-dock-n')?.textContent ?? null } : null; })()`;

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  try {
    await setup(app, d);
    // The member's choices for the settings pictures: the assistant's own sound, the badge and lock screen, quiet hours
    // letting assistant messages through; set once (the hub keeps them across both modes).
    await load(app, d, MODES[0]);
    const ok = await send(app, "member.set_notification_prefs", {
      category_sounds: { in_app_assistant: "subtle" },
      badge_source: "inbox_and_assistant",
      preview_privacy: "private",
      quiet_hours: { enabled: true, start_minute: 22 * 60, end_minute: 7 * 60, timezone: "Asia/Dubai", allow_blocking_asks: true, allow_in_app_assistant: true },
    });
    if (!ok) notes.push(`${d.name}: the member's choices were refused`);

    for (const mode of MODES) {
      try {
        await load(app, d, mode);

        // Home: the row (the phone's list) and, on the phone, the dock's Home.
        await go(app, { project: null, screen: { kind: "none" } });
        await app.until(`!!document.querySelector('.col [data-in-app]')`, 15_000);
        // The assistant's own name, as Home's In-app card says it: every IM-2 label is read by it.
        const assistantName = await app.run(`document.querySelector('.col [data-in-app] .ia-name')?.textContent?.trim() || 'Pill-E'`);
        await shot(app, d, mode, "home", async (found) => {
          const row = await app.run(`(() => { const r = document.querySelector('.col [data-in-app]'); return { count: r.querySelector('.np')?.firstChild?.textContent ?? null, name: r.querySelector('.np .sr')?.textContent ?? null }; })()`);
          if (row.count !== "2") found.push(`row count ${J(row.count)}`);
          const dock = await app.run(DOCK_HOME);
          if (d.name === "phone" && (dock?.n !== "2" || dock?.label !== "Home, 2 unread messages")) found.push(`dock ${J(dock)}`);
          const rail = await app.run(`document.querySelector('.rail .hmi .rail-n') ? getComputedStyle(document.querySelector('.rail .hmi .rail-n')).display : 'none'`);
          if (rail !== "none") found.push("the rail's Home counts while Home is shown");
          return { row, dock };
        });

        // In a project: the rail's Home (desktop, tablet) or the dock's (phone) carries the count.
        await app.until(`!!document.querySelector('.rail button[data-project]')`, 15_000);
        const project = await app.run(`document.querySelector('.rail button[data-project]').dataset.project`);
        await go(app, { project, screen: { kind: "none" } });
        await wait(400);
        await shot(app, d, mode, "rail", async (found) => {
          const s = await app.run(`(() => { const h = document.querySelector('.rail .hmi'); const n = h?.querySelector('.rail-n'); const box = n && n.getBoundingClientRect(); const rail = document.querySelector('.rail').getBoundingClientRect(); return { label: h?.getAttribute('aria-label'), n: n && getComputedStyle(n).display !== 'none' ? n.textContent : null, inside: !box || (box.left >= rail.left && box.right <= rail.right && box.top >= rail.top - 1) }; })()`);
          if (d.name === "phone") {
            if (s.n !== null) found.push("the phone's rail draws a count");
            const dock = await app.run(DOCK_HOME);
            if (dock?.n !== "2") found.push(`dock ${J(dock)}`);
          } else {
            if (s.n !== "2" || s.label !== "Home, 2 unread messages") found.push(`rail ${J(s)}`);
            if (!s.inside) found.push("the rail's count is clipped by the rail");
          }
          return s;
        });

        // Settings, Notifications.
        await go(app, { project: null, screen: { kind: "settings-page", area: "notifications" } });
        // The assistant by its own name (the owner's note), as Home's In-app card says it.
        const assistant = assistantName;
        await app.until(`[...document.querySelectorAll('.us-row-n')].some((n) => n.textContent === ${J(`${assistant} sound`)})`, 15_000);
        await shot(app, d, mode, "notifications", async (found) => {
          const s = await app.run(`(() => { const rows = [...document.querySelectorAll('.us-row')]; const v = (name) => { const r = rows.find((x) => x.querySelector('.us-row-n')?.textContent === name); return r ? (r.querySelector('.us-pick-v')?.textContent ?? (r.querySelector('[role=switch]')?.getAttribute('aria-checked'))) : null; }; return { assistant: v(${J(assistant)}), sound: v(${J(`${assistant} sound`)}), badge: v('Badge count'), preview: v('Lock-screen previews') }; })()`);
          if (s.assistant !== "true") found.push(`${assistant} ${J(s.assistant)}`);
          if (s.sound !== "Subtle") found.push(`sound ${J(s.sound)}`);
          if (s.badge !== `Inbox + ${assistant}`) found.push(`badge ${J(s.badge)}`);
          if (s.preview !== "Private") found.push(`preview ${J(s.preview)}`);
          return s;
        });
        await app.run(`(() => { const h = [...document.querySelectorAll('.us-sec h2')].find((x) => x.textContent === 'Badge and previews'); h?.scrollIntoView({ block: 'start' }); return true; })()`);
        await shot(app, d, mode, "notifications-quiet", async (found) => {
          const through = await app.run(`(() => { const r = [...document.querySelectorAll('.us-row')].find((x) => x.querySelector('.us-row-n')?.textContent === ${J(`Let ${assistant} messages through`)}); return r?.querySelector('[role=switch]')?.getAttribute('aria-checked') ?? null; })()`);
          if (through !== "true") found.push(`assistant through quiet hours ${J(through)}`);
          return { through };
        });

        // A device (the first the page lists): Messaging mode, then one choice of its own (Custom).
        const device = await app.run(`document.querySelector('[data-detail-key^="notify-device:"]')?.dataset.detailKey.slice('notify-device:'.length) ?? null`);
        if (!device) notes.push(`${d.name} ${mode}: no device to open`);
        if (device) {
          await send(app, "member.set_notification_prefs", { device_overrides: { [device]: { enabled: true, categories: Object.fromEntries(["inbox_notices", "inbox_asks_blocking", "inbox_asks_nonblocking", "thread_done", "discussion_done", "agent_activity", "task_done", "agent_pings", "in_app_assistant"].map((k) => [k, k === "in_app_assistant"])), badge_source: "assistant_only" } } });
          await go(app, { project: null, screen: { kind: "settings-page", area: "notifications", path: ["devices", device] } });
          await app.until(`!!document.querySelector('.nt-pre')`, 15_000);
          const chips = `[...document.querySelectorAll('.nt-pre .nt-chip')].map((b) => [b.textContent, b.getAttribute('aria-pressed')])`;
          await shot(app, d, mode, "device", async (found) => {
            const s = await app.run(`({ chips: ${chips}, custom: !!document.querySelector('.nt-custom') })`);
            if (J(s.chips) !== J([["Standard", "false"], ["Messaging mode", "true"], ["Quiet", "false"]])) found.push(`chips ${J(s.chips)}`);
            if (s.custom) found.push("Custom shown on a preset");
            return s;
          });
          await send(app, "member.set_notification_prefs", { device_overrides: { [device]: { categories: { thread_done: false }, preview_privacy: "full", sound: "subtle" } } });
          await wait(400);
          await shot(app, d, mode, "device-custom", async (found) => {
            const s = await app.run(`({ chips: ${chips}, custom: !!document.querySelector('.nt-custom') })`);
            if (s.chips.some(([, p]) => p === "true")) found.push(`a chip pressed: ${J(s.chips)}`);
            if (!s.custom) found.push("no Custom");
            return s;
          });
          await send(app, "member.set_notification_prefs", { device_overrides: { [device]: null } });
        }
      } catch (e) {
        notes.push(`${d.name} ${mode}: ${String(e?.message ?? e).slice(0, 400)}`);
        await app.shot(join(out, `${d.name}-${mode}-error.png`)).catch(() => {});
      }
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.json"), J({ screens, notes }, null, 2));
console.log(J({ screens: screens.length, notes }, null, 2));
process.exit(notes.length ? 1 : 0);
