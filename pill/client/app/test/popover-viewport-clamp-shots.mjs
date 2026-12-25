// Pictures of the model picker and a thread's More held to the room their placement leaves (itm_01MACY25MTCMYVT7V1BBN0TGTP;
// UI Quality Gate L2/L3): Settings → Voice → Cleanup → Model on an iPad Pro 13" on its side (1376×1032 by touch, the
// report) with a real catalogue (an Antigravity sign-in serving fourteen Gemini models), from the middle of the screen and searched "heliu"; a desktop 1440×900 and 1280×720 (mouse); a tablet 834×1194 and a phone 390×844 (touch). Ink (dark) and Paper (light). The screen's scale is
// the launch's (`openApp`, PILL_DSF_STRICT): a CDP override names 0. Not a test: what each picture measured is in notes.txt.
// The follow-up (itm_01MAEDDTTVR1FPAGQ76T2D3HWK): the picker in a room too short for its list (a laptop's 1280×380, an
// iPad on its side with the keys up, 1376×460 by touch) as it opens and scrolled to its dock; Health, the @ list and a
// phone's menu and its model sheet on its side (844×390 by touch), each now held to the same room.
// CHROME=… node test/popover-viewport-clamp-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/popover-viewport-clamp");
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));

const PICKER = `[...document.querySelectorAll('.u-mp')].find((e) => e.getClientRects().length)`;
const CHIP = `document.querySelector('[data-mp-probe]')`;
const MORE = `document.querySelector('.app.r27>.th>.thh [aria-label=More]')`;
const MENU = `document.querySelector('[data-slot=menu-content]:popover-open')`;
const HEALTH = `document.querySelector('.hp.upop:not([hidden])')`;
const MENTIONS = `document.querySelector('[data-slot=trigger-menu-content][data-open]')`;
const LONG = `.u-mp:not(.u-mp-sheet){--u-mp-rows:20 !important}`;

const box = (sel) => `(() => { const e = ${sel}; if (!e) return null; const r = e.getBoundingClientRect(); return { side: e.getAttribute('data-side'), top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), vw: innerWidth, vh: innerHeight, inside: r.top >= 7 && r.left >= 7 && r.right <= innerWidth - 7 && r.bottom <= innerHeight - 7, max: getComputedStyle(e).maxHeight, room: getComputedStyle(e).getPropertyValue('--u-pop-room').trim(), dock: (() => { const d = e.querySelector?.('.u-mp-dock'); if (!d || d.hidden) return null; const b = d.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom) }; })(), list: (() => { const l = e.querySelector?.('.u-mp-list'); return l ? l.clientHeight : null; })(), panel: (() => { const p = e.querySelector?.('.u-mp-in'); return p ? { sh: p.scrollHeight, ch: p.clientHeight, top: p.scrollTop } : null; })() }; })()`;

const escape = `(() => { const t = document.activeElement ?? document.body; t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); return true; })()`;
const typeInto = (sel, value) => `(() => { const el = ${sel}; el.focus(); const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set; set.call(el, ${J(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;

/**
 * Voice's page, Cleanup's model chip marked, once every row over it is drawn ("Skip short dictations" and "Short under"
 * come only with the hub's dictation status), as popover-viewport-clamp.test.mjs waits: a chip placed before them moves.
 */
async function cleanupChip(app) {
  await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "voice" } })`);
  const cleanup = `[...document.querySelectorAll('.us-page .u-set-voice section')].find((s) => s.querySelector('h2')?.textContent === 'Cleanup')`;
  await app.until(`(() => { const s = ${cleanup}; return !!s?.querySelector('.u-mp-chip') && !!s.querySelector('[role=switch][aria-label="Skip short dictations"]') && !!s.querySelector('.u-set-short-ctrl input'); })()`, 20_000);
  await app.run(`(() => { document.querySelectorAll('[data-mp-probe]').forEach((e) => e.removeAttribute('data-mp-probe')); const c = (${cleanup}).querySelector('.u-mp-chip'); c.setAttribute('data-mp-probe', ''); return true; })()`);
}

/**
 * The chip brought where the picture wants it by scrolling the page, as a member would (nothing moved out of its row):
 * `middle` scrolls it to the screen's middle, `low` to 40px above the foot, null leaves the page where it opened.
 */
async function chipAt(app, where) {
  await app.run(`(() => { const c = ${CHIP}; c.style.scrollMarginBottom = '40px'; if (${J(where)} === 'middle') c.scrollIntoView({ block: 'center' }); else if (${J(where)} === 'low') c.scrollIntoView({ block: 'end' }); return true; })()`);
  await wait(400);
}

/** The member's workspace with a real catalogue: an Antigravity sign-in serving fourteen Gemini models (two Helium). */
const GEMINI = ["Gemini 3.8 Pro", "Gemini 3.8 Helium", "Gemini 3.8 Helium Lite", "Gemini 3.5 Pro", "Gemini 3.5 Flash", "Gemini 3.5 Flash Lite", "Gemini 3 Pro Preview", "Gemini 3 Flash", "Gemini 3 Flash Lite", "Gemini 2.5 Pro", "Gemini 2.5 Flash", "Gemini 2.5 Flash Lite", "Gemini 2.5 Flash Image", "Gemini Neon 4"];
async function seedCatalogue(app) {
  // The demo's Antigravity sign-in (demo/seed.mjs, `Antigravity Ultra`) serves them, each added as Settings → Models adds
  // one (`account.set_model`, settings/Auth.tsx): a harness has one account per provider.
  return app.run(`(async () => {
    const p = __pill.the();
    const out = { ok: 0, refused: [] };
    for (const model of ${J(GEMINI)}) {
      // Each a model of its own first, with its efforts (as demo/seed.mjs adds a harness's models), so the picker's dock
      // (effort and harness) shows once one is chosen; then served by the sign-in.
      try { const m = p.send('model.add', { name: model, names: { harnesses: [{ harness: 'antigravity', name: model.toLowerCase().replaceAll(' ', '-') }] }, efforts: ['Low', 'Medium', 'High'] }); await (m.answer ?? m); } catch {}
      try {
        const s = p.send('account.set_model', { account: 'Antigravity Ultra', model, id: model.toLowerCase().replaceAll(' ', '-'), enabled: true });
        const a = await (s.answer ?? s);
        if (a && a.ok === false) out.refused.push(model + ': ' + String(a.reason ?? '').slice(0, 80)); else out.ok++;
      } catch (e) { out.refused.push(model + ': ' + String(e?.message ?? e).slice(0, 80)); }
    }
    return out;
  })()`);
}

/**
 * A model with efforts chosen for Cleanup, so the picker opens with its dock (effort and harness): the part the report
 * saw cut off. Tries Gemini 3.8 Pro (seeded with its efforts) first, then each row in turn, until the dock shows; the
 * choice is the hub's, so every later opening shows the dock too. Says which model brought it.
 */
async function chooseDocked(app) {
  await cleanupChip(app);
  const docked = `(() => { const d = (${PICKER})?.querySelector('.u-mp-dock'); return !!d && !d.hidden && d.getBoundingClientRect().height > 0; })()`;
  const open = async () => { if (!(await app.run(`!!(${PICKER})`))) { await app.run(`${CHIP}.click()`); await app.until(`!!(${PICKER})`, 10_000); await wait(600); } };
  await open();
  if (await app.run(docked)) {
    await app.run(escape);
    await wait(500);
    return "already";
  }
  const names = await app.run(`[...(${PICKER}).querySelectorAll('.u-mp-row')].map((r) => r.querySelector('.u-mp-n')?.textContent.trim() ?? r.textContent.trim())`);
  const order = [...names.filter((n) => n.startsWith("Gemini 3.8 Pro")), ...names.filter((n) => !n.startsWith("Gemini 3.8 Pro"))].slice(0, 8);
  for (const name of order) {
    await open();
    await app.run(`(() => { const r = [...(${PICKER}).querySelectorAll('.u-mp-row')].find((x) => (x.querySelector('.u-mp-n')?.textContent.trim() ?? x.textContent.trim()) === ${J(name)}); (r?.querySelector('.u-mp-pick') ?? r)?.click(); return true; })()`);
    await wait(800);
    await open();
    if (await app.run(docked)) {
      await app.run(escape);
      await wait(500);
      return name;
    }
  }
  await app.run(escape);
  await wait(500);
  return null;
}

async function shoot(app, name, sel) {
  const m = await app.run(box(sel));
  await app.shot(join(out, `${name}.png`));
  notes.push(`${name}: ${J(m)}`);
}

async function picker(app, name, { at = null, search = "" } = {}) {
  await cleanupChip(app);
  await chipAt(app, at);
  await app.run(`${CHIP}.click()`);
  await app.until(`!!(${PICKER})`, 10_000);
  await wait(700);
  if (search) {
    await app.run(typeInto(`(${PICKER}).querySelector('.u-mp-q')`, search));
    await wait(500);
  }
  await shoot(app, name, PICKER);
  notes.push(`  rows ${await app.run(`(${PICKER})?.querySelectorAll('.u-mp-row').length ?? 0`)}, chip ${J(await app.run(`(() => { const r = ${CHIP}.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; })()`))}`);
  await app.run(escape);
  await wait(500);
}

/** The picker in a room too short for its list: a long list from the middle, as it opens, then scrolled to its dock. */
async function shortPicker(app, name) {
  await app.run(`(() => { const s = document.createElement('style'); s.id = 'mp-long'; s.textContent = ${J(LONG)}; document.head.append(s); return true; })()`);
  try {
    await cleanupChip(app);
    await app.run(`(() => { const c = ${CHIP}; c.style.position = 'relative'; c.style.top = '0px'; const r = c.getBoundingClientRect(); c.style.top = (innerHeight / 2 - (r.top + r.height / 2)) + 'px'; return true; })()`);
    await app.run(`${CHIP}.click()`);
    await app.until(`!!(${PICKER})`, 10_000);
    await wait(700);
    await shoot(app, `${name}-open`, PICKER);
    await app.run(`(() => { const p = (${PICKER}).querySelector('.u-mp-in'); p.scrollTop = p.scrollHeight; return true; })()`);
    await wait(300);
    await shoot(app, `${name}-dock`, PICKER);
    await app.run(escape);
    await wait(500);
  } finally {
    await app.run(`(() => { document.getElementById('mp-long')?.remove(); const c = ${CHIP}; if (c) c.style.top = '0px'; return true; })()`);
  }
}

/** Health from the sidebar's foot (a floating panel; the phone's is a sheet, not shot here). */
async function health(app, name) {
  await app.run(`__pill.go({ project: null, screen: { kind: "new" } })`);
  await app.until(`!!document.querySelector('.sft .hm')`, 20_000);
  await app.run(`document.querySelector('.sft .hm').click()`);
  await app.until(`!!${HEALTH}?.querySelector('.hs')`, 20_000);
  await wait(700);
  await shoot(app, name, HEALTH);
  await app.run(escape);
  await wait(500);
}

/** The @ list over a new thread's composer. */
async function mentions(app, name) {
  await app.run(`__pill.go({ project: null, screen: { kind: "new" } })`);
  await app.until(`!!document.querySelector('.comp #msg')`, 20_000);
  await app.run(`(() => { const t = document.querySelector('#msg'); t.focus(); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), 'value')?.set?.call(t, '') ?? (t.textContent = ''); t.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' })); return true; })()`);
  await app.send("Input.insertText", { text: "@" });
  await app.until(`!!${MENTIONS} && !document.querySelector('[data-slot=trigger-menu-content][data-starting-style]')`, 10_000);
  await wait(400);
  await shoot(app, name, MENTIONS);
  await app.run(escape);
  await app.run(`(() => { const t = document.querySelector('#msg'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), 'value')?.set?.call(t, '') ?? (t.textContent = ''); t.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' })); t.blur(); return true; })()`);
  await wait(400);
}

async function more(app, name, { y = null } = {}) {
  const id = app.world.threads[0];
  await app.run(`(__pill.go({ project: __pill.the().row('thread', ${J(id)})?.project ?? null, screen: { kind: "thread", id: ${J(id)} } }), true)`);
  await app.until(`!!document.querySelector('#th-title') && !!${MORE}`, 15_000);
  await wait(400);
  if (y !== null) await app.run(`(() => { const b = ${MORE}; b.style.position = 'relative'; b.style.top = '0px'; const r = b.getBoundingClientRect(); b.style.top = (${y} - (r.top + r.height / 2)) + 'px'; return true; })()`);
  await app.run(`${MORE}.click()`);
  await app.until(`(${MENU})?.querySelectorAll('.mi').length >= 9`, 10_000);
  await wait(600);
  await shoot(app, name, MENU);
  await app.run(escape);
  await wait(400);
  await app.run(`(() => { const b = ${MORE}; if (b) b.style.top = '0px'; return true; })()`);
}

const DEVICES = [
  { device: "ipad-pro-13-landscape", width: 1376, height: 1032, touch: true, mobile: false },
  { device: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { device: "desktop-compact", width: 1280, height: 720, touch: false, mobile: false },
  { device: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { device: "phone", width: 390, height: 844, touch: true, mobile: true },
  { device: "desktop-short", width: 1280, height: 380, touch: false, mobile: false },
  // The keys up: a 460px window on the iPad's own 1376×1032 screen (the desk's frame stays: route.ts reads the screen).
  { device: "ipad-pro-13-landscape-keys", width: 1376, height: 460, touch: true, mobile: false, screen: [1376, 1032] },
  { device: "phone-landscape", width: 844, height: 390, touch: true, mobile: true },
];
/** Only these devices (`SHOTS_ONLY=desktop-short,phone-landscape`), when said. */
const only = (process.env.SHOTS_ONLY ?? "").split(",").filter(Boolean);

for (const { device, width, height, touch, mobile, screen } of DEVICES) {
  if (only.length && !only.includes(device)) continue;
  const app = await openApp({ width, height, hover: !touch });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile, ...(screen ? { screenWidth: screen[0], screenHeight: screen[1] } : {}) });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
      if (mode === "ink") notes.push(`${device} seeded: ${J(await seedCatalogue(app))}`);
      if (mode === "ink") notes.push(`${device} docked model: ${J(await chooseDocked(app))}`);
      const tag = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode}`;
      // Each picture on its own: one that fails is noted, and the rest are still taken.
      const step = async (fn) => {
        try {
          await fn();
        } catch (e) {
          notes.push(`${tag}: ${String(e.message ?? e).slice(0, 300)}`);
          await app.run(escape).catch(() => null);
          await wait(400);
        }
      };
      if (device === "phone") {
        await step(() => picker(app, `${tag}-model-sheet`));
        await step(() => picker(app, `${tag}-model-sheet-heliu`, { search: "heliu" }));
        await step(() => more(app, `${tag}-thread-more`));
        await step(() => mentions(app, `${tag}-mentions`));
      } else if (device === "ipad-pro-13-landscape") {
        await step(() => picker(app, `${tag}-model-middle`, { at: "middle" }));
        await step(() => picker(app, `${tag}-model-heliu`, { at: "middle", search: "heliu" }));
        await step(() => more(app, `${tag}-thread-more`));
        await step(() => health(app, `${tag}-health`));
        await step(() => mentions(app, `${tag}-mentions`));
      } else if (device === "tablet") {
        await step(() => picker(app, `${tag}-model-middle`, { at: "middle" }));
        await step(() => more(app, `${tag}-thread-more`));
        await step(() => health(app, `${tag}-health`));
      } else if (device === "desktop-short" || device === "ipad-pro-13-landscape-keys") {
        await step(() => shortPicker(app, `${tag}-model-short`));
      } else if (device === "phone-landscape") {
        await step(() => picker(app, `${tag}-model-sheet`));
        await step(() => more(app, `${tag}-thread-more`));
      } else {
        await step(() => picker(app, `${tag}-model-middle`, { at: "middle" }));
        await step(() => more(app, `${tag}-thread-more`));
        await step(() => health(app, `${tag}-health`));
        await step(() => mentions(app, `${tag}-mentions`));
      }
    }
  } catch (e) {
    notes.push(`${device}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
