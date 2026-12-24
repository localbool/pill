// Pictures and measures for UI/UX Audit Wave F2a, Ink (dark) and Paper (light). Not a test: what each window measured
// is written to notes.json beside the pictures, and any fault found to faults[] (the run exits 1 when there are any).
//   844×390 finger (a phone on its side): the phone's frame (`data-u-at="phone"`, `.phn` the window's width), Home (the
//     root list and the dock), a thread at rest and with a long draft; the composer's buttons at 44×44, none on
//     another, nothing wider than the window.
//   844×390 finger with an iPhone's insets (59px each side): Home's drawer, the dock and a thread keep every control
//     between them; a 1280×420 finger window on a 1280×800 screen (an Android tablet, keyboard up) keeps the desk.
//   844×390 mouse (a Stage Manager tile): the desk's frame, Home and a thread.
//   390×844 finger (a phone upright): the phone's frame, Home and a thread.
//   834×1194 finger (an iPad upright): an inline toast's action and Close 12px apart, their 44px presses apart.
//   1440×900 mouse: a running command in a thread with a composer, one Stop (the composer's); in a helper (no
//     composer), the live strip's Stop.
// CHROME=… node test/ux-audit-wave-f2a-shots.mjs <folder>

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WAKE_ROOM, openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/ux-audit-wave-f2a");
mkdirSync(out, { recursive: true });
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const faults = [];
const step = (what) => console.log(`step: ${what}`);
const frames = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`;
const still = `!document.getAnimations().some((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming?.().endTime ?? Infinity))`;

/** The frame, the shell's width against the window's, and what spills sideways. */
const FRAME = `(() => {
  const app = document.querySelector('.app.r27');
  const r = app?.getBoundingClientRect();
  const se = document.scrollingElement;
  return {
    at: document.documentElement.dataset.uAt ?? null,
    phn: !!app?.classList.contains('phn'),
    dock: !!app?.classList.contains('dock'),
    side: !!app?.classList.contains('side'),
    app: r ? [Math.round(r.left), Math.round(r.width)] : null,
    vw: innerWidth, vh: innerHeight,
    overflowX: Math.max(se.scrollWidth - se.clientWidth, app ? app.scrollWidth - app.clientWidth : 0),
    coarse: matchMedia('(pointer: coarse)').matches,
  };
})()`;

/** The sidebar's rows on screen (the phone's root list): any cut by the shell's edges, or under the dock. */
const LIST = `(() => {
  const app = document.querySelector('.app.r27');
  const col = app?.querySelector(':scope>.col');
  if (!col) return { rows: 0 };
  const a = col.getBoundingClientRect();
  const dock = document.querySelector('nav.u-dock')?.getBoundingClientRect();
  const rows = [...col.querySelectorAll('li')].filter((e) => e.getClientRects().length > 0 && e.getBoundingClientRect().height > 0);
  const cutX = rows.filter((e) => { const r = e.getBoundingClientRect(); return r.right > innerWidth + 0.5 || r.left < -0.5; }).length;
  return { rows: rows.length, cutX, colW: Math.round(a.width), scrollX: col.scrollWidth - col.clientWidth, dock: dock ? [Math.round(dock.left), Math.round(dock.top), Math.round(dock.right), Math.round(dock.bottom)] : null };
})()`;

/** The composer's buttons on screen: their boxes, any under 44 either way, any two that meet. */
const TARGETS = `(() => {
  const form = document.querySelector('.app.r27>.th form.comp');
  if (!form) return { missing: true };
  const bs = [...form.querySelectorAll('button, [role=button]')].filter((b) => b.getClientRects().length > 0 && getComputedStyle(b).visibility !== 'hidden');
  const box = (b) => { const r = b.getBoundingClientRect(); return { n: (b.getAttribute('aria-label') || b.textContent || b.className).trim().slice(0, 24), x: r.left, y: r.top, w: r.width, h: r.height }; };
  const all = bs.map(box);
  const small = all.filter((b) => b.w < 43.5 || b.h < 43.5).map((b) => b.n + ' ' + Math.round(b.w) + 'x' + Math.round(b.h));
  const meet = [];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i], b = all[j];
    if (a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5) meet.push(a.n + ' / ' + b.n);
  }
  const f = form.getBoundingClientRect();
  return { buttons: all.map((b) => b.n + ' ' + Math.round(b.w) + 'x' + Math.round(b.h)), small, meet, form: [Math.round(f.top), Math.round(f.bottom)], scrollX: form.scrollWidth - form.clientWidth };
})()`;

/** The turns' room in a thread. */
const MSGS = `(() => { const m = document.querySelector('.app.r27>.th>.msgs'); return m ? m.clientHeight : null; })()`;

const LINES = Array.from({ length: 16 }, (_, i) => `Line ${i + 1} of a long draft`).join("\n");
const RTE = `document.querySelector('.app.r27>.th form.comp .rte')`;

async function shot(app, name) {
  await app.until(frames, 5_000);
  await app.until(still, 3_000).catch(() => {});
  await app.until(frames, 5_000);
  // A JPEG at 1x: small enough to hand on (and to print whole where a pull back fails).
  const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 70, clip: { x: 0, y: 0, width: await app.run("innerWidth"), height: await app.run("innerHeight"), scale: 0.5 } });
  writeFileSync(join(out, `${name}.jpg`), Buffer.from(g.data, "base64"));
}

async function size(app, { width, height, finger, mobile }) {
  await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  // The screen is the device's own: a finger's window is a phone by its screen's short side (route.ts).
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile, screenWidth: width, screenHeight: height });
  await app.until(`matchMedia('(pointer: coarse)').matches === ${finger}`, 5_000);
}

const expectFrame = (where, f, phone) => {
  if (f.at !== (phone ? "phone" : "desk") || f.phn !== phone) faults.push(`${where}: frame ${f.at} phn=${f.phn}, wanted ${phone ? "phone" : "desk"}`);
  if (f.overflowX > 0) faults.push(`${where}: ${f.overflowX}px sideways`);
  if (phone && f.app && f.app[1] < f.vw - 1) faults.push(`${where}: the shell ${f.app[1]}px of a ${f.vw}px window`);
};

// 1. The shell's frame on a phone on its side, a mouse's short window and a phone upright.
{
  const app = await openApp({ width: 1440, height: 900, long: 1, entries: 40 });
  try {
    const long = app.world.long[0];
    for (let i = 0; ; i++) {
      const t = rows(app.hub, "thread").find((x) => x.id === long);
      if (t && Number(t.last_seq ?? 0) > 150 && !t.turn && t.state !== "running") break;
      if (i > 400) throw new Error("the long history was not told in time");
      await sleep(500);
    }
    const home = `__pill.go({ project: null, screen: { kind: "none" } })`;
    const thread = `__pill.go({ project: __pill.the().row('thread', ${J(long)})?.project ?? null, screen: { kind: "thread", id: ${J(long)} } })`;
    const threadReady = `!!document.querySelector('#th-title') && !!document.querySelector('.app.r27>.th>.msgs [data-k]') && !!document.querySelector('.app.r27>.th .comp-r')`;
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.querySelector('.scr')?.dataset.mode === ${J(mode)}`, 30_000);
      for (const s of [
        { tag: "844x390-finger", width: 844, height: 390, finger: true, mobile: true, phone: true },
        { tag: "844x390-mouse", width: 844, height: 390, finger: false, mobile: false, phone: false },
        { tag: "390x844-finger", width: 390, height: 844, finger: true, mobile: true, phone: true },
      ]) {
        const label = `${mode}-${s.tag}`;
        await size(app, s);
        step(`${label}: Home`);
        await app.run(`(${home}, true)`);
        await app.until(`document.documentElement.dataset.uAt === ${J(s.phone ? "phone" : "desk")}`, 5_000);
        await app.until(s.phone ? `!!document.querySelector('.app.r27.side>.col')` : `!!document.querySelector('.app.r27>.th.home-th .comp-r')`, 15_000);
        await shot(app, `${label}-home`);
        const hf = await app.run(FRAME);
        const hl = await app.run(LIST);
        expectFrame(`${label} Home`, hf, s.phone);
        if (s.phone && (hl.cutX > 0 || hl.scrollX > 0)) faults.push(`${label} Home: ${hl.cutX} rows cut sideways, list scrolls ${hl.scrollX}px`);
        if (s.phone && (!hl.dock || hl.dock[3] > s.height + 0.5 || hl.dock[2] > s.width + 0.5)) faults.push(`${label} Home: the dock ${J(hl.dock)} not inside the window`);
        notes.push({ shot: `${label}-home`, frame: hf, list: hl });

        step(`${label}: a thread`);
        await app.run(`(${thread}, true)`);
        await app.until(threadReady, 15_000);
        await shot(app, `${label}-thread`);
        const tf = await app.run(FRAME);
        const tt = await app.run(TARGETS);
        const tm = await app.run(MSGS);
        expectFrame(`${label} thread`, tf, s.phone);
        if (s.phone && s.finger) {
          if (tt.missing) faults.push(`${label} thread: no composer`);
          else {
            for (const b of tt.small) faults.push(`${label} thread: composer button under 44: ${b}`);
            for (const m of tt.meet) faults.push(`${label} thread: composer buttons meet: ${m}`);
            if (tt.scrollX > 0) faults.push(`${label} thread: composer ${tt.scrollX}px sideways`);
          }
        }
        if (tm !== null && tm < 80) faults.push(`${label} thread: the turns keep ${tm}px`);
        notes.push({ shot: `${label}-thread`, frame: tf, composer: tt, msgs: tm });

        if (s.tag === "844x390-finger") {
          step(`${label}: a long draft`);
          await app.run(`(() => { const t = ${RTE}; t.focus(); t.value = ${J(LINES)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
          await app.until(`String(${RTE}?.value ?? '').includes('Line 16 of a long draft')`, 5_000);
          await shot(app, `${label}-thread-draft`);
          const df = await app.run(FRAME);
          const dt = await app.run(TARGETS);
          const dm = await app.run(MSGS);
          const form = dt.form ?? [0, 0];
          if (form[1] > s.height + 0.5) faults.push(`${label} draft: the composer ends at ${form[1]}, past ${s.height}`);
          if (dm !== null && dm < 80) faults.push(`${label} draft: the turns keep ${dm}px`);
          notes.push({ shot: `${label}-thread-draft`, frame: df, composer: dt, msgs: dm });
          await app.run(`(() => { const t = ${RTE}; t.value = ''; t.dispatchEvent(new InputEvent('input', { bubbles: true })); document.activeElement?.blur?.(); return true; })()`);
        }
      }
    }
  } catch (e) {
    faults.push(`frames: ${String(e?.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}

// 1b. A phone on its side with an iPhone's insets (the Dynamic Island's 59px each side, the home indicator's 21px):
// Home's drawer, its dock and a thread keep every control between the insets; an Android tablet on its side with its
// keyboard up (a 1280×420 window on a 1280×800 screen) stays on the desk's frame.
{
  const app = await openApp({ width: 1440, height: 900, long: 1, entries: 40 });
  const SAFE = { top: 0, right: 59, bottom: 21, left: 59 };
  const setInsets = (t) => app.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: t.top, topMax: t.top, left: t.left, leftMax: t.left, right: t.right, rightMax: t.right, bottom: t.bottom, bottomMax: t.bottom } });
  const SPREAD = `(() => {
    const shown = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const app = document.querySelector('.app.r27');
    const hits = [...document.querySelectorAll('.app.r27 :is(button, a[href], input, textarea, [role=button]), nav.u-dock :is(button, a[href])')].filter(shown).filter((e) => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; if (x < 0 || x > innerWidth || y < 0 || y > innerHeight) return false; const at = document.elementFromPoint(x, y); return !!at && (at === e || e.contains(at)); }).map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; });
    const d = document.querySelector('nav.u-dock')?.getBoundingClientRect();
    const cs = getComputedStyle(app);
    return { at: document.documentElement.dataset.uAt, pad: [parseFloat(cs.paddingLeft), parseFloat(cs.paddingRight)], minL: Math.min(...hits.map((h) => h[0])), maxR: Math.max(...hits.map((h) => h[1])), n: hits.length, dock: d ? [Math.round(d.left), Math.round(d.right)] : null, vw: innerWidth, sw: document.documentElement.scrollWidth, screen: [screen.width, screen.height] };
  })()`;
  try {
    const long = app.world.long[0];
    for (let i = 0; ; i++) {
      const t = rows(app.hub, "thread").find((x) => x.id === long);
      if (t && Number(t.last_seq ?? 0) > 150 && !t.turn && t.state !== "running") break;
      if (i > 400) throw new Error("the long history was not told in time");
      await sleep(500);
    }
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.querySelector('.scr')?.dataset.mode === ${J(mode)}`, 30_000);
      await size(app, { width: 844, height: 390, finger: true, mobile: true });
      await setInsets(SAFE);
      for (const [name, go, ready] of [
        ["home", `__pill.go({ project: null, screen: { kind: "none" } })`, `!!document.querySelector('.app.r27.phn.side>.col') && !!document.querySelector('nav.u-dock')`],
        ["thread", `__pill.go({ project: __pill.the().row('thread', ${J(long)})?.project ?? null, screen: { kind: "thread", id: ${J(long)} } })`, `!!document.querySelector('.app.r27.phn>.th .comp-r')`],
      ]) {
        const label = `${mode}-844x390-finger-safe-${name}`;
        step(label);
        await app.run(`(${go}, true)`);
        await app.until(ready, 15_000);
        await sleep(400);
        await shot(app, label);
        const m = await app.run(SPREAD);
        if (m.at !== "phone") faults.push(`${label}: frame ${m.at}`);
        if (m.minL < SAFE.left - 0.5 || m.maxR > m.vw - SAFE.right + 0.5) faults.push(`${label}: controls ${m.minL}..${m.maxR} reach the insets (${SAFE.left}, ${m.vw - SAFE.right})`);
        if (m.sw > m.vw) faults.push(`${label}: ${m.sw - m.vw}px sideways`);
        if (name === "home" && (!m.dock || m.dock[0] < SAFE.left - 0.5 || m.dock[1] > m.vw - SAFE.right + 0.5)) faults.push(`${label}: the dock ${J(m.dock)} reaches the insets`);
        notes.push({ shot: label, safe: m });
      }
      await setInsets({ top: 0, right: 0, bottom: 0, left: 0 });
    }
    // An Android tablet on its side, its keyboard up: the window 420px tall, the screen 800. Never the phone's frame.
    step("1280x420 finger on a 1280x800 screen");
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 420, deviceScaleFactor: 2, mobile: true, screenWidth: 1280, screenHeight: 800 });
    await sleep(500);
    const tab = await app.run(`({ at: document.documentElement.dataset.uAt, screen: [screen.width, screen.height], coarse: matchMedia('(pointer: coarse)').matches })`);
    if (tab.at !== "desk" || !tab.coarse) faults.push(`1280x420 finger on a 1280x800 screen: ${J(tab)}, wanted the desk's frame`);
    notes.push({ shot: null, where: "1280x420 finger, 1280x800 screen", tab });
  } catch (e) {
    faults.push(`safe area: ${String(e?.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}

// 2. An inline toast on an iPad upright under a finger: action and Close 12px apart, their 44px presses apart.
{
  const app = await openApp({ width: 834, height: 1194 });
  try {
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.querySelector('.scr')?.dataset.mode === ${J(mode)}`, 30_000);
      await size(app, { width: 834, height: 1194, finger: true, mobile: true });
      for (const hover of ["coarse", "no-hover-fine"]) {
        const label = `${mode}-834x1194-${hover}`;
        if (hover === "no-hover-fine") await app.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "fine" }, { name: "any-hover", value: "none" }, { name: "hover", value: "none" }] });
        else await app.send("Emulation.setEmulatedMedia", { features: [] });
        step(`${label}: an inline toast`);
        await app.run(`(__pill.toast({ id: 'f2a', text: 'Moved to Archive', duration: 0, action: { label: 'Undo', run: () => {}, keepOpen: true } }), true)`);
        await app.until(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-right .u-toast-a') && !!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-right .u-toast-x')`, 5_000);
        await shot(app, `${label}-toast`);
        const m = await app.run(`(() => {
          const right = document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-right');
          const a = right.querySelector('.u-toast-a').getBoundingClientRect(), x = right.querySelector('.u-toast-x').getBoundingClientRect();
          const grow = (r) => { const w = Math.max(44, r.width), h = Math.max(44, r.height); return { l: r.left + r.width / 2 - w / 2, r: r.left + r.width / 2 + w / 2 }; };
          const ga = grow(a), gx = grow(x);
          return { gap: getComputedStyle(right).columnGap, a: [Math.round(a.width), Math.round(a.height)], x: [Math.round(x.width), Math.round(x.height)],
            pressClear: Math.round((gx.l - ga.r) * 10) / 10, at: document.documentElement.dataset.uAt };
        })()`);
        if (m.gap !== "12px") faults.push(`${label}: the toast's right group gap ${m.gap}, not 12px`);
        if (m.pressClear < 0) faults.push(`${label}: Undo's and Close's 44px presses overlap by ${-m.pressClear}px`);
        notes.push({ shot: `${label}-toast`, toast: m });
        await app.run(`(document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-x')?.click(), true)`);
        await app.until(`!document.querySelector('.u-toast-item:not([data-leaving])')`, 5_000).catch(() => {});
      }
    }
  } catch (e) {
    faults.push(`toast: ${String(e?.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}

// 2b. A mouse on the desk (a Chrome that hovers with a fine pointer, as a desktop's does; headless hovers with nothing
// unless told): the toast's right group keeps unified.css's 6px.
{
  const app = await openApp({ width: 1440, height: 900, hover: true });
  try {
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.querySelector('.scr')?.dataset.mode === ${J(mode)}`, 30_000);
      const media = await app.run(`({ anyHoverNone: matchMedia('(any-hover: none)').matches, coarse: matchMedia('(pointer: coarse)').matches })`);
      await app.run(`(__pill.toast({ id: 'f2a', text: 'Moved to Archive', duration: 0, action: { label: 'Undo', run: () => {}, keepOpen: true } }), true)`);
      await app.until(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-right .u-toast-a')`, 5_000);
      await shot(app, `${mode}-1440x900-mouse-toast`);
      const gap = await app.run(`getComputedStyle(document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-right')).columnGap`);
      if (media.anyHoverNone || media.coarse) faults.push(`${mode} 1440x900 mouse: the browser said no hover or a coarse pointer (${J(media)})`);
      else if (gap !== "6px") faults.push(`${mode} 1440x900 mouse: the toast's right group gap ${gap}, not 6px`);
      notes.push({ shot: `${mode}-1440x900-mouse-toast`, media, gap });
      await app.run(`(document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-x')?.click(), true)`);
    }
  } catch (e) {
    faults.push(`desk toast: ${String(e?.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}

// 3. One Stop beside a running command: the composer's in a thread with one, the strip's in a helper.
{
  const STOPS = `[...document.querySelectorAll('.app.r27>.th button')].filter((b) => b.getClientRects().length > 0 && /^Stop(ping)?( |$)/.test((b.getAttribute('aria-label') || b.textContent).trim())).map((b) => b.closest('form.comp') ? 'composer' : b.closest('.live .arun') ? 'arun' : b.closest('.live .tk') ? 'tk' : b.className)`;
  for (const mode of ["ink", "paper"]) {
    const app = await openApp({ width: 1440, height: 900, room: WAKE_ROOM });
    try {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.querySelector('.scr')?.dataset.mode === ${J(mode)}`, 30_000);
      const open = async (id) => {
        await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(id)} } })`);
        await app.until(`!!document.querySelector('#th-title')`, 15_000);
      };
      step(`${mode}: a running command in a thread with a composer`);
      const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Plumbing at work", harness: "claude-code" }).answer`);
      const thread = made.output.row.id;
      await app.until(`!!__pill.the().row('thread', ${J(thread)})`);
      await open(thread);
      await app.run(`__pill.the().send("thread.send", { thread: ${J(thread)}, text: "Show me plumbing at work" }).answer`);
      await app.until(`[...document.querySelectorAll('.live .arun .one')].some((e) => e.textContent === 'Running Rust tests')`, 30_000);
      await app.until(`!!document.querySelector('.app.r27>.th form.comp button[aria-label="Stop"]')`, 10_000);
      await shot(app, `${mode}-1440x900-running-composer`);
      const one = await app.run(STOPS);
      if (J(one) !== J(["composer"])) faults.push(`${mode} running thread: Stops ${J(one)}, wanted the composer's alone`);
      notes.push({ shot: `${mode}-1440x900-running-composer`, stops: one });
      await app.until(`(() => { const r = __pill.the().row('thread', ${J(thread)}); return !!r && !r.turn && r.state !== 'running'; })()`, 60_000);

      step(`${mode}: a running command in a helper`);
      const helperOut = JSON.parse(execFileSync(HUB, ["cmd", "thread.create", J({ project: null, title: "Plumbing in a helper", harness: "claude-code", parent: { thread, as: "helper" } }), "--data", app.hub]).toString());
      const helper = helperOut?.result?.output?.row?.id ?? helperOut?.output?.row?.id;
      await app.until(`!!__pill.the().row('thread', ${J(helper)})`);
      await open(helper);
      execFileSync(HUB, ["cmd", "thread.send", J({ thread: helper, text: "Show me plumbing at work" }), "--data", app.hub, "--as-thread-id", thread], { stdio: ["ignore", "pipe", "pipe"] });
      await app.until(`[...document.querySelectorAll('.live .arun .one')].some((e) => e.textContent === 'Running Rust tests')`, 30_000);
      await shot(app, `${mode}-1440x900-running-helper`);
      const strip = await app.run(STOPS);
      const composer = await app.run(`!!document.querySelector('.app.r27>.th form.comp')`);
      if (J(strip) !== J(["arun"]) || composer) faults.push(`${mode} helper: Stops ${J(strip)}, composer ${composer}; wanted the strip's alone`);
      notes.push({ shot: `${mode}-1440x900-running-helper`, stops: strip, composer });
    } catch (e) {
      faults.push(`${mode} stop: ${String(e?.message ?? e).slice(0, 400)}`);
    } finally {
      await app.close();
    }
  }
}

writeFileSync(join(out, "notes.json"), J({ notes, faults }, null, 2) + "\n");
console.log(J(notes));
console.log(`faults (${faults.length}):\n${faults.join("\n")}`);
process.exit(faults.length ? 1 : 0);
