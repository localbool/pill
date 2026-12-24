// Pictures for the Layer 3 visual audit and the owner's visual sign-off of the assistant's picture (Wave 2, board
// waves/active #45157): the real app against a real hub (demo/run.mjs), at a computer's 1440x900 with a mouse, an
// iPad's 834x1194 and a phone's 390x844 with a finger, in Ink (dark) and Paper (light).
//
//   settings-unset        Settings > General: "Assistant picture" under "Assistant name", none set: a quiet circle, Upload.
//   assistant-unset       The Assistant's first visit with none set: its pal, as before.
//   settings-set          The same row once a picture is chosen (through the row's own chooser): the picture, Change, Remove.
//   home-inapp-set        Home's In-app card: the picture where the bubble's well stood. Read too, not pictured: with 2 unread,
//                         right to left, in Capsule, and (beside the chat, so not on a phone) open.
//   onboarding-set        The setup guide's assistant step: the picture above the name, Change and Remove; the preview's desk.
//   assistant-set         The Assistant's first visit: the picture where the pal stood.
//   assistant-contact-set A contact's transcript: the picture before the assistant's name on its runs.
//   assistant-empty-set   An empty detail pane, where a tab has nothing (side by side only).
//   thread-new-set        A new Home thread of the assistant: the picture beside its name, in the pal's place.
//   thread-turn-set       Its first turn: the picture in the turn's header, where the harness's mark stood (framed with
//                         headroom under the bar; checked uncovered).
//   inapp-hello-set       The In-app chat, empty: the picture in the header's frame and on the hello, no ring.
//   inapp-set             The In-app chat with a conversation: the picture in the header.
//   chat-contact-set      A contact's channel chat (Noor, the seed's): the assistant's run, the picture beside its time.
//   chat-owner-set        The owner's own channel chat, where the seed has an assistant send there.
//
// Each picture's page is read for what must hold (nothing sideways; with a finger, every control at least 44px; every
// control a pill): anything found is noted in notes.json and the script exits 1. Beside each PNG, a WebP of the same
// frame (`webp/`). SHOTS_DEVICES=desktop,phone and SHOTS_MODES=ink take only those.
// CHROME=… node test/assistant-picture-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { IN_APP_CARD, J, SIDEWAYS, choose, controlsUnder, hubRows, pictureFiles, wait, workspaceOf } from "./assistant-picture-lab.mjs";

const out = resolve(process.argv[2] ?? "assistant-picture-shots");
mkdirSync(join(out, "webp"), { recursive: true });
const notes = [];
const screens = [];
const files = pictureFiles();
/** The Assistant stand-in's trusted contact, Sam (`assistant/fixture.ts`). */
const SAM = `ctc_01JDAS${"2".padStart(20, "0")}`;

const ONLY = (process.env.SHOTS_DEVICES ?? "").split(",").filter(Boolean);
const MODES = (process.env.SHOTS_MODES ?? "ink,paper").split(",").filter(Boolean);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false, scale: 0.75 },
  { name: "tablet", width: 834, height: 1194, finger: true, scale: 0.75 },
  { name: "phone", width: 390, height: 844, finger: true, scale: 1 },
].filter((d) => !ONLY.length || ONLY.includes(d.name));

async function setup(app, d) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
  if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
}
async function load(app, d, mode) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!__pill.assistant && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
  await wait(800);
}
async function send(app, name, args) {
  return app.run(`__pill.the().send(${J(name)}, ${J(args)}).answer.then((a) => ({ ok: a.ok, reason: a.reason ?? '', output: a.output ?? null }))`);
}
/** The controls under `within`, each a pill, and with a finger at least 44px tall. */
const pills = (app, d, within) => async (found) => {
  const cs = await app.run(controlsUnder(within));
  for (const c of cs) {
    if (d.finger && c.h < 44) found.push(`${within} "${c.t}" ${c.h}px tall under a finger`);
    // The radius across its drawn height: a finger's 44px control may draw a 36px pill inside a clear border (`14px/22px`).
    if (!(parseFloat(c.radius) >= 999 || parseFloat(c.radius) * 2 >= c.seen - 1)) found.push(`${within} "${c.t}" not a pill (${c.radius} on ${c.seen}px)`);
    if (c.outline) found.push(`${within} "${c.t}" has an outline`);
  }
  return { controls: cs };
};
async function shot(app, d, mode, scene, check) {
  const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${scene}.png`;
  await wait(700);
  await app.shot(join(out, file));
  const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 72, clip: { x: 0, y: 0, width: d.width, height: d.height, scale: Number(process.env.SHOTS_SCALE ?? d.scale) } });
  writeFileSync(join(out, "webp", file.replace(/\.png$/, ".webp")), Buffer.from(g.data, "base64"));
  const found = (await app.run(SIDEWAYS)).map((x) => `sideways: ${x}`);
  const seen = check ? await check(found) : {};
  screens.push({ file, ...seen, found });
  if (found.length) notes.push(`${file}: ${found.join("; ")}`);
}
async function settings(app) {
  await app.run(`(location.hash = '#/settings/general', true)`);
  await app.until(`!!document.querySelector('.us-rows>li.aavr')`, 15_000);
  await app.run(`document.querySelector('.us-rows>li.aavr').scrollIntoView({ block: 'center' })`);
}
/** The In-app chat's stand-in conversation: the member and the assistant, both sides, a few runs. */
function inAppFeed() {
  const now = Date.now();
  const at = (min) => now - min * 60_000;
  return {
    rev: 3,
    thread: "thr_stand_in",
    messages: [
      { message_id: "m1", side: "out", text: "Can you move my 2pm with Tariq to Thursday afternoon?", at: at(9), read_at: at(8.5) },
      { message_id: "m2", side: "in", text: "Done. Moved to Thursday 15:00, and Tariq confirmed.", at: at(8) },
      { message_id: "m3", side: "out", text: "Thanks. Remind me the night before?", at: at(4), read_at: at(3.5) },
      { message_id: "m4", side: "in", text: "Set for Wednesday at 20:00.", at: at(3) },
    ],
  };
}
/** No ring and no shadow around a picture: flat tone steps only. */
const noRing = (app, sel) => async (found) => {
  const shadows = await app.run(`[...document.querySelectorAll(${J(sel)})].map((e) => getComputedStyle(e).boxShadow)`);
  if (shadows.some((x) => x !== "none")) found.push(`a ring around the picture: ${J(shadows)}`);
  return { shadows };
};
/** Home's In-app card with a picture: the well's size on this frame, whole in its circle, no ring, on the card's middle. */
function inAppCard(d, c, found, when, { unread = null, current = null, rtl = false } = {}) {
  const side = d.finger ? 28 : 24;
  const want = { state: "shown", size: [side, side], img: [side, side], fit: "cover", radius: "50%", ring: "none 0px none", mark: null, inside: true, edge: "none", unread, current };
  for (const [k, v] of Object.entries(want)) if (J(c?.[k]) !== J(v)) found.push(`In-app card ${when}: ${k} ${J(c?.[k])}, wanted ${J(v)}`);
  if (!c) return;
  if (c.off > 0.5) found.push(`In-app card ${when}: the picture ${c.off}px off its middle`);
  const tall = d.name === "phone" ? 48 : d.finger ? 44 : 36;
  if (Math.abs(c.height - tall) > 0.5) found.push(`In-app card ${when}: ${c.height}px tall, wanted ${tall}`);
  if (!c.order.every((x, i, a) => !i || (rtl ? a[i - 1] > x : a[i - 1] < x))) found.push(`In-app card ${when}: order ${J(c.order)}`);
}
async function cleared(app) {
  const r = await send(app, "workspace.set_assistant_picture", {});
  if (!r.ok) throw new Error(`clear: ${r.reason}`);
  for (let i = 0; i < 50 && workspaceOf(app.hub).assistant_picture !== undefined; i++) await wait(100);
}

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  try {
    await setup(app, d);
    for (const mode of MODES) {
      const step = async (what, run) => {
        try {
          await run();
        } catch (e) {
          notes.push(`${d.name} ${mode} ${what}: ${String(e?.message ?? e).slice(0, 300)}`);
          await app.shot(join(out, `${d.name}-${mode}-${what}-error.png`)).catch(() => {});
        }
      };
      await load(app, d, mode);
      await cleared(app);

      await step("settings-unset", async () => {
        await settings(app);
        await app.until(`!!document.querySelector('.us-rows>li.aavr .aav-none')`, 10_000);
        await shot(app, d, mode, "settings-unset", pills(app, d, ".aavr .aavr-acts"));
      });
      await step("assistant-unset", async () => {
        await app.run(`__pill.assistant.fixture({ firstTime: true })`);
        await app.run(`__pill.go({ project: null, screen: { kind: "assistant" } })`);
        await app.until(`!!document.querySelector('.awel .awel-pal')`, 15_000);
        await shot(app, d, mode, "assistant-unset", async (found) => {
          if (await app.run(`!!document.querySelector('.awel-pal .aav')`)) found.push("a picture with none set");
          return {};
        });
        await app.run(`__pill.assistant.clear()`);
      });
      await step("settings-set", async () => {
        await settings(app);
        await choose(app, ".aavr", files.photo);
        await app.until(`!!document.querySelector('.us-rows>li.aavr .aav>img')`, 20_000);
        await app.run(`document.querySelector('.us-rows>li.aavr').scrollIntoView({ block: 'center' })`);
        await shot(app, d, mode, "settings-set", pills(app, d, ".aavr .aavr-acts"));
      });
      await step("home-inapp-set", async () => {
        const feed = inAppFeed();
        const home = async (unread) => {
          const read = Date.now() + (unread ? -20 : 1) * 60_000;
          await app.run(`__pill.inApp.standIn(${J({ feed: { ...feed, in_app_read_at: read } })})`);
          await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
          await app.until(`!!document.querySelector('.col .ia-card[data-in-app]>.aav[data-aav="shown"]>img') && !!document.querySelector('.col .ia-card .np') === ${unread}`, 15_000);
        };
        await home(false);
        await shot(app, d, mode, "home-inapp-set", async (found) => {
          const rest = await app.run(IN_APP_CARD);
          inAppCard(d, rest, found, "at rest");
          const html = "document.documentElement";
          await app.run(`${html}.setAttribute('dir', 'rtl'); true`);
          inAppCard(d, await app.run(IN_APP_CARD), found, "right to left", { rtl: true });
          await app.run(`${html}.removeAttribute('dir'); true`);
          const capsule = await app.run(`${html}.hasAttribute('data-capsule')`);
          await app.run(`${html}.toggleAttribute('data-capsule', ${!capsule}); true`);
          inAppCard(d, await app.run(IN_APP_CARD), found, capsule ? "without Capsule" : "in Capsule");
          await app.run(`${html}.toggleAttribute('data-capsule', ${capsule}); true`);
          await home(true);
          inAppCard(d, await app.run(IN_APP_CARD), found, "unread", { unread: "2" });
          if (d.name !== "phone") {
            await app.run(`__pill.go({ project: null, screen: { kind: "in-app" } })`);
            await app.until(`document.querySelector('.col .ia-card[data-in-app]')?.getAttribute('aria-current') === 'true'`, 15_000);
            const open = await app.run(IN_APP_CARD);
            inAppCard(d, open, found, "open", { unread: open.unread, current: "true" });
          }
          return { card: rest };
        });
        await app.run(`__pill.inApp.standIn(null)`);
      });
      await step("onboarding-set", async () => {
        await app.run(`__pill.onboarding.open("assistant")`);
        await app.until(`!!document.querySelector('.onb .onb-pic .aav>img')`, 15_000);
        await shot(app, d, mode, "onboarding-set", async (found) => {
          const outside = await app.run(`document.querySelectorAll('.onb .onb-desk .aav').length`);
          if (outside) found.push("a picture perched outside the preview window");
          return pills(app, d, ".onb .onb-pic-a")(found);
        });
        await app.run(`__pill.onboarding.close()`);
        await wait(500);
      });
      await step("assistant-set", async () => {
        await app.run(`__pill.assistant.fixture({ firstTime: true })`);
        await app.run(`__pill.go({ project: null, screen: { kind: "assistant" } })`);
        await app.until(`!!document.querySelector('.awel-pal>.aav>img')`, 15_000);
        await shot(app, d, mode, "assistant-set");
        await app.run(`__pill.assistant.clear()`);
      });
      await step("assistant-contact-set", async () => {
        await app.run(`__pill.assistant.fixture({})`);
        // Sam's conversation (the stand-in's trusted contact), its Chat: the assistant's runs under its picture and name.
        await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "approved", sel: ${J(SAM)} } })`);
        await app.until(`!!document.querySelector('.asx .adp .aviewh [data-slot=segmented-control-item]')`, 15_000);
        await app.run(`[...document.querySelectorAll('.asx .adp .aviewh [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'Chat').click()`);
        await app.until(`!!document.querySelector('.athr .atmh>.aav>img')`, 15_000);
        await app.run(`document.querySelector('.athr .atmh>.aav').scrollIntoView({ block: 'center' })`);
        await shot(app, d, mode, "assistant-contact-set");
        let empty = false;
        // An empty pane is a tab with nothing in it, side by side: the real hub's (its Requests are none), then the stand-in's.
        await app.run(`__pill.assistant.clear()`);
        for (const tab of ["requests", "lines", "approved", "requests"]) {
          await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: ${J(tab)} } })`);
          await wait(600);
          if (await app.run(`!!document.querySelector('.as-welcome>.aav>img')`)) {
            await shot(app, d, mode, "assistant-empty-set");
            empty = true;
            break;
          }
        }
        if (!empty) screens.push({ file: `${d.name}-${mode === "ink" ? "dark" : "light"}-assistant-empty-set (none: ${d.name === "phone" ? "a phone shows one screen at a time, never an empty pane" : "every tab has a row open"})`, found: [] });
        await app.run(`__pill.assistant.clear()`);
      });
      let home = null;
      await step("thread-new-set", async () => {
        const made = await send(app, "thread.create", { project: null, title: "Weekend plans", harness: "claude-code" });
        if (!made.ok) throw new Error(`thread.create: ${made.reason}`);
        home = made.output.row.id;
        await app.until(`!!__pill.the().row('thread', ${J(home)})`);
        await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(home)} } })`);
        await app.until(`!!document.querySelector('.desk[data-desk=new] .desk-intro>.aav>img')`, 20_000);
        await shot(app, d, mode, "thread-new-set");
      });
      await step("thread-turn-set", async () => {
        if (!home) throw new Error("no thread");
        const sent = await send(app, "thread.send", { thread: home, text: "What's on for the weekend?" });
        if (!sent.ok) throw new Error(`thread.send: ${sent.reason}`);
        await app.until(`!!document.querySelector('article.ag>.hd>.aav>img')`, 60_000);
        await app.until(`(() => { const r = __pill.the().row('thread', ${J(home)}); return !!r && !r.turn && r.state !== 'running'; })()`, 60_000).catch(() => {});
        // Framed with the member's message above it: the turn's top 180px under the scroller's top, never under its bar.
        await app.run(`(() => { const a = document.querySelector('article.ag'); let s = a.parentElement; while (s && !/(auto|scroll)/.test(getComputedStyle(s).overflowY)) s = s.parentElement; if (s) s.scrollTop += a.getBoundingClientRect().top - s.getBoundingClientRect().top - 180; return true; })()`);
        await shot(app, d, mode, "thread-turn-set", async (found) => {
          const seen = await app.run(`(() => { const e = document.querySelector('article.ag>.hd>.aav'); const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + 2); return !!top && e.contains(top); })()`);
          if (!seen) found.push("the turn's picture is covered at its top");
          return { headerSeen: seen };
        });
      });
      await step("inapp-hello-set", async () => {
        await app.run(`__pill.inApp.standIn({ feed: { messages: [] } })`);
        await app.run(`__pill.go({ project: null, screen: { kind: "in-app" } })`);
        await app.until(`!!document.querySelector('.iac-h .aav.iac-aav>img') && !!document.querySelector('.iac-hello>.aav.iac-aav>img')`, 15_000);
        await shot(app, d, mode, "inapp-hello-set", noRing(app, ".iac-h .aav, .iac-hello>.aav"));
      });
      await step("inapp-set", async () => {
        await app.run(`__pill.inApp.standIn(${J({ feed: inAppFeed() })})`);
        await app.run(`__pill.go({ project: null, screen: { kind: "in-app" } })`);
        await app.until(`!!document.querySelector('.iac-h .aav.iac-aav>img') && !document.querySelector('.iac-hello')`, 15_000);
        await shot(app, d, mode, "inapp-set", noRing(app, ".iac-h .aav"));
        await app.run(`__pill.inApp.standIn(null)`);
      });
      // A channel chat: a contact's (the assistant's runs on the end side) and the owner's own (on the start side).
      await step("chat-contact-set", async () => {
        const noor = hubRows(app.hub, "contact").find((c) => c.name === "Noor");
        if (!noor) throw new Error("the seed has no Noor");
        await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: ${J(noor.id)} } })`);
        await app.until(`!!document.querySelector('.s10k .rn[data-from=assistant]:not([aria-label*=writing]) .rn-aav>.aav>img')`, 90_000);
        await app.run(`document.querySelector('.s10k .rn[data-from=assistant] .rn-aav').scrollIntoView({ block: 'center' })`);
        await shot(app, d, mode, "chat-contact-set", async (found) => {
          const side = await app.run(`document.querySelector('.s10k .rn[data-from=assistant] .rn-aav')?.closest('.rn')?.dataset.side`);
          const box = await app.run(`(() => { const a = document.querySelector('.s10k .rn[data-from=assistant] .rn-aav>.aav').getBoundingClientRect(); const b = [...document.querySelectorAll('.s10k .rn[data-from=assistant] .bu')].at(-1).getBoundingClientRect(); return { gap: Math.round(a.top - b.bottom), endGap: Math.round(b.right - a.right) }; })()`);
          if (box.gap < 0) found.push(`the picture overlaps the last bubble (${J(box)})`);
          return { side, box };
        });
      });
      await step("chat-owner-set", async () => {
        const owner = hubRows(app.hub, "contact").find((c) => c.access?.tier === "owner");
        if (!owner) throw new Error("the seed has no owner contact");
        await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: ${J(owner.id)} } })`);
        await app.until(`!!document.querySelector('.s10k .trx, .s10k .ccnone')`, 20_000);
        await wait(1500);
        const runs = await app.run(`document.querySelectorAll('.s10k .rn[data-from=assistant] .rn-aav').length`);
        if (!runs) {
          screens.push({ file: `${d.name}-${mode === "ink" ? "dark" : "light"}-chat-owner-set (none: the seed's owner chat holds no assistant send)`, found: [] });
          return;
        }
        await shot(app, d, mode, "chat-owner-set");
      });
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.json"), J({ notes, screens }, null, 2));
console.log(J({ notes, screens: screens.map((s) => ({ file: s.file, found: s.found })) }, null, 2));
process.exit(notes.length ? 1 : 0);
