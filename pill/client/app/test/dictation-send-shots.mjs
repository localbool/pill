#!/usr/bin/env node
// Pictures of Send while transcribing and the hold-tick swipe-up (waves/active #50045), for the UI Quality Gate's look
// by eye, drawn in the real app on the realistic seed (demo/realistic.mjs): the Send pill risen over a recording's tick
// and armed, the bar while the words are written down with its Send, the "Transcribing…" bubble at the thread's end,
// the same failed (Nothing heard: Edit and Cancel), a new discussion's strip, the In-app chat's bar armed and its
// "Transcribing…" bubble, and a split pane's secondary composer with the pill armed. At the desktop (1440x900, a mouse),
// an iPad (834x1194, a finger) and a phone (390x844, a finger), each in Dark (ink) and Light (paper). The recording is
// staged (`__pill.dictation.stage`, a stand-in voice) and its handle held unanswered (or answered by hand), so each state
// is a real one held still. Not a test: each shot's layout is read and written beside it (manifest.json), and what the
// spec forbids (the pill clipped, sideways scroll, a box ring on the pill, a square pill) is said as FAIL lines (exit 1);
// so is what the polish round fixed: a pill whose tone is the ground's, one over the composer's edge, an arrow off the
// tick's axis, a line round the chat's field, and a field that changes height as a recording starts.
// `--extra` takes the states the 50 leave out instead: a message all spoken (thread and In-app), the refusal that can
// be tried again, the In-app failure, the chat's pill at rest, and the pill in a right-to-left page.
//
//   CHROME=/path/to/chrome node test/dictation-send-shots.mjs --out /tmp/dictation-send-shots [--extra] [--only scene,…] [--frames desktop,…]

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DSF, openApp } from "./browser.mjs";

const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/dictation-send-shots");
const ONLY = arg("--only", "").split(",").filter(Boolean);
const FRAMES_ONLY = arg("--frames", "").split(",").filter(Boolean);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((f) => !FRAMES_ONLY.length || FRAMES_ONLY.includes(f.name));
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];
const EXTRA = ["bubble-spoken", "bubble-spoken-error", "bubble-retry", "strip-error", "inapp-revealed", "inapp-spoken", "inapp-retry", "swipe-rtl"];
const SCENES = (argv.includes("--extra") ? EXTRA : ["swipe-revealed", "swipe-armed", "working-send", "bubble-transcribing", "bubble-error", "strip-new", "inapp-armed", "inapp-transcribing", "split-armed"]).filter((s) => !ONLY.length || ONLY.includes(s));

const TYPED = "Can you check why the invoice job retries so fast";
const SPOKEN_LATER = "and make it back off after the second failure";

const app = await openApp({ width: 1440, height: 900, hover: true, realistic: true, scale: DSF });
const base = `http://127.0.0.1:${app.port}/`;
const manifest = { shots: [], fails: [], notes: [] };

/** A thread of the shots' own, with a first exchange in it, so the bubble lands under real words. */
async function makeThread(title, first) {
  const made = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(title)}, harness: "claude-code" }).answer`);
  if (!made.ok) throw new Error(J(made));
  const id = made.output.row.id;
  await app.run(`__pill.the().send("thread.send", { thread: ${J(id)}, text: ${J(first)} }).answer`);
  return id;
}
const T = await makeThread("Invoice job retries", "The invoice job failed three times in a minute last night. What happened?");
const SPLIT_B = await makeThread("Release notes draft", "Draft the release notes for the dictation changes");
// Let the stand-in node answer both before any shot.
await sleep(6_000);

let touched = false;
async function open(f, mode, screen) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.finger });
  if (f.finger && !touched) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-pointer", value: "coarse" }, { name: "any-hover", value: "none" }] });
    touched = true;
  }
  await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .app.r27') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(`__pill.dictation.levels("demo")`);
  await app.run(`__pill.go(${J(screen)})`);
  await sleep(700);
}
/** The field emptied first (a thread's draft outlives a reload), then the words typed as the keyboard types them. */
const typeIn = async (sel, words) => {
  await app.run(`(() => { const e = document.querySelector(${J(sel)}); if (!e) return false; e.focus(); if ('select' in e) e.select(); else getSelection().selectAllChildren(e); return true; })()`);
  for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await sleep(100);
  if (words) await app.send("Input.insertText", { text: words });
  await sleep(200);
};
const toEnd = () => app.run(`new Promise((r) => { const m = document.querySelector('.th .msgs'); if (m) m.scrollTop = m.scrollHeight; requestAnimationFrame(() => requestAnimationFrame(() => r(true))); })`);

/** The pill and what may clip it: every ancestor that clips (overflow not visible) holds it whole. */
const PROBE = `(() => {
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), w: Math.round(b.width), h: Math.round(b.height) }; };
  const up = [...document.querySelectorAll('.vcb-up')].find((e) => e.getClientRects().length) ?? null;
  const clips = [];
  if (up) {
    const u = up.getBoundingClientRect();
    for (let a = up.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible' && cs.contain.indexOf('paint') < 0) continue;
      const b = a.getBoundingClientRect();
      if (u.top < b.top - 0.5 || u.bottom > b.bottom + 0.5 || u.left < b.left - 0.5 || u.right > b.right + 0.5) clips.push((a.className || a.tagName).toString().slice(0, 60));
    }
  }
  const cs = up ? getComputedStyle(up) : null;
  // A colour as drawn (whatever its syntax), and how far two are apart (WCAG's contrast).
  const g = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const lum = (c) => { g.clearRect(0, 0, 1, 1); g.fillStyle = c; g.fillRect(0, 0, 1, 1); const [R, G, B] = [...g.getImageData(0, 0, 1, 1).data].map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * R + 0.7152 * G + 0.0722 * B; };
  const apart = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100; };
  const token = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const mid = (e) => { const b = e?.getBoundingClientRect(); return b ? b.left + b.width / 2 : null; };
  // The box the bar stands in: the thread's composer, the chat's field.
  const box = up?.closest('form.comp, .iac-field') ?? null;
  const field = [...document.querySelectorAll('.iac-field')].find((e) => e.getClientRects().length) ?? null;
  const done = [...document.querySelectorAll('.vcb .vcb-done')].find((e) => e.getClientRects().length) ?? null;
  const bubble = document.querySelector('.th .msgs article.me-up');
  const strip = document.querySelector('.cmp-up');
  const iac = document.querySelector('.iac-b.pend, .iac-b.bad');
  return {
    vw: innerWidth, vh: innerHeight, coarse: matchMedia('(pointer: coarse)').matches,
    up: r(up), upInView: up ? (() => { const b = up.getBoundingClientRect(); return b.top >= 0 && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight; })() : null,
    upRadius: cs?.borderRadius ?? null, upBorder: cs ? cs.borderTopWidth : null, upShadow: cs?.boxShadow ?? null, upBg: cs?.backgroundColor ?? null, upArmed: up?.hasAttribute('data-armed') ?? null, upText: up?.textContent ?? null,
    upOnGround: up ? apart(cs.backgroundColor, token('--u-ground')) : null, upOnPanel: up ? apart(cs.backgroundColor, token('--u-panel')) : null, upInk: up ? apart(cs.color, cs.backgroundColor) : null,
    upClear: up && box ? Math.round((box.getBoundingClientRect().top - up.getBoundingClientRect().bottom) * 10) / 10 : null,
    upAxis: up && [...document.querySelectorAll('.vcb .vcb-done')].some((e) => e.getClientRects().length) ? Math.round((mid(up.querySelector('.ic')) - mid([...document.querySelectorAll('.vcb .vcb-done')].find((e) => e.getClientRects().length))) * 10) / 10 : null,
    field: r(field), fieldBorder: field ? getComputedStyle(field).borderTopWidth : null,
    clips, done: r(done), doneLabel: done?.getAttribute('aria-label') ?? null, doneDisabled: done?.disabled ?? null,
    bubble: r(bubble), bubbleText: bubble?.innerText?.slice(0, 200) ?? null, strip: r(strip), stripText: strip?.innerText?.slice(0, 200) ?? null,
    iac: r(iac), iacText: iac?.innerText?.slice(0, 200) ?? null,
    pills: [...document.querySelectorAll('.iac-lk')].map((e) => ({ text: e.textContent, ...r(e), ink: apart(getComputedStyle(e).color, token('--u-text')), cut: e.scrollWidth > e.clientWidth })),
    sideways: document.documentElement.scrollWidth - innerWidth,
  };
})()`;

async function shot(file, scene, f) {
  await sleep(450);
  await app.shot(join(OUT, `${file}.png`));
  const p = await app.run(PROBE);
  const fail = (why) => manifest.fails.push(`${file}: ${why}`);
  if (p.sideways > 0) fail(`sideways scroll ${p.sideways}px`);
  if (/swipe|armed|revealed/.test(scene)) {
    if (!p.up) fail("the Send pill is not drawn");
    else {
      if (p.clips.length) fail(`the pill is clipped by ${p.clips.join(", ")}`);
      if (!p.upInView) fail(`the pill leaves the screen ${J(p.up)}`);
      if (parseFloat(p.upBorder) > 0) fail(`the pill has a ${p.upBorder} border`);
      if (p.upShadow && p.upShadow !== "none") fail(`the pill has a shadow ${p.upShadow}`);
      if (parseFloat(p.upRadius) < p.up.h / 2 - 0.5) fail(`the pill is not a capsule (${p.upRadius})`);
      if (f.finger && p.up.h < 44) fail(`the pill is ${p.up.h}px under a finger`);
      if (p.done && p.up.bottom > p.done.top) fail("the pill overlaps the tick");
      if (p.upOnGround < 1.4 || p.upOnPanel < 1.3) fail(`the pill is lost on what it stands on (${p.upOnGround}:1 on the ground, ${p.upOnPanel}:1 on the panel)`);
      if (p.upInk < 4.5) fail(`the pill's words are ${p.upInk}:1`);
      if (p.upClear !== null && p.upClear < 3) fail(`the pill is ${p.upClear}px off its composer's edge`);
      if (p.upAxis !== null && Math.abs(p.upAxis) > 1) fail(`the pill's arrow is ${p.upAxis}px off the tick's axis`);
    }
  }
  for (const k of p.pills) {
    if (k.ink > 1.05) fail(`${k.text} is not in the text's own ink`);
    if (k.cut) fail(`${k.text} is wider than its pill`);
    if (f.finger && (k.w < 44 || k.h < 44)) fail(`${k.text} is ${k.w}x${k.h} under a finger`);
  }
  if (p.field) {
    if (parseFloat(p.fieldBorder) > 0) fail(`the chat's field has a ${p.fieldBorder} border`);
    if (p.field.h !== 44) fail(`the chat's field is ${p.field.h}px tall, not 44`);
  }
  if (f.finger && p.done && (p.done.w < 44 || p.done.h < 44)) fail(`the tick is ${p.done.w}x${p.done.h} under a finger`);
  manifest.shots.push({ file: `${file}.png`, scene, frame: f.name, ...p });
  console.log(`shot ${file} ${p.clips.length ? "CLIPPED" : "ok"}`);
}

/** The thread with typed words, then its mic staged recording (and, given, the pill staged). */
async function threadRecording(f, mode, swipe, typed = TYPED) {
  await open(f, mode, { project: null, screen: { kind: "thread", id: T } });
  await app.until(`!!document.querySelector('form.comp [data-mic]')`, 20_000);
  await typeIn("form.comp .rte", typed);
  await app.run(`__pill.dictation.stage("recording", { since: Date.now() - 7_000 })`);
  await app.until(`!!document.querySelector('form.comp.comp-rec .vcb')`);
  if (swipe) await app.run(`__pill.dictation.swipe(${J(swipe)})`);
  await sleep(500);
  await toEnd();
}

for (const f of FRAMES) {
  for (const [mode, look] of MODES) {
    const name = (scene) => `${f.name}-${look}-${scene}`;
    for (const scene of SCENES) {
      try {
        if (scene === "swipe-revealed" || scene === "swipe-armed") {
          await threadRecording(f, mode, scene === "swipe-armed" ? "armed" : "revealed");
          await shot(name(scene), scene, f);
          await app.run(`(__pill.dictation.swipe(null), __pill.dictation.stage(null), true)`);
        } else if (scene === "working-send") {
          await threadRecording(f, mode, null);
          await app.run(`__pill.dictation.stage("working")`);
          await app.until(`!!document.querySelector('.vcb .vcb-send')`);
          await shot(name(scene), scene, f);
          await app.run(`__pill.dictation.stage(null)`);
        } else if (scene === "swipe-rtl") {
          await threadRecording(f, mode, "armed");
          await app.run(`(document.documentElement.dir = "rtl", true)`);
          await shot(name(scene), scene, f);
          await app.run(`(document.documentElement.removeAttribute("dir"), __pill.dictation.swipe(null), __pill.dictation.stage(null), true)`);
        } else if (scene === "bubble-spoken" || scene === "bubble-spoken-error") {
          await threadRecording(f, mode, null, "");
          await app.run(`__pill.dictation.stage("working")`);
          await app.until(`!!document.querySelector('.vcb .vcb-send')`);
          await app.run(`(document.querySelector('.vcb .vcb-send').click(), true)`);
          await app.until(`!!document.querySelector('.th .msgs article.me-up.me-up-only')`);
          if (scene === "bubble-spoken-error") {
            await app.run(`__pill.dictation.settle({ ok: false, error: "the provider answered 429" })`);
            await app.until(`!!document.querySelector('.th .msgs article.me-up .me-up-retry')`);
          }
          await toEnd();
          await shot(name(scene), scene, f);
        } else if (scene === "bubble-transcribing" || scene === "bubble-error" || scene === "bubble-retry") {
          await threadRecording(f, mode, null);
          await app.run(`__pill.dictation.stage("working")`);
          await app.until(`!!document.querySelector('.vcb .vcb-send')`);
          await app.run(`(document.querySelector('.vcb .vcb-send').click(), true)`);
          await app.until(`!!document.querySelector('.th .msgs article.me-up.me-up-dic')`);
          if (scene === "bubble-error") {
            await app.run(`__pill.dictation.settle({ ok: true, text: "" })`);
            await app.until(`document.querySelector('.th .msgs article.me-up')?.dataset.phase === 'error'`);
          } else if (scene === "bubble-retry") {
            await app.run(`__pill.dictation.settle({ ok: false, error: "the provider answered 429" })`);
            await app.until(`!!document.querySelector('.th .msgs article.me-up .me-up-retry')`);
          }
          await toEnd();
          await shot(name(scene), scene, f);
        } else if (scene === "strip-new" || scene === "strip-error") {
          await open(f, mode, { project: null, screen: { kind: "new" } });
          await app.until(`!!document.querySelector('form.comp [data-mic]')`, 20_000);
          await app.run(`__pill.dictation.stage("recording", { since: Date.now() - 4_000 })`);
          await app.until(`!!document.querySelector('form.comp.comp-rec .vcb')`);
          await app.run(`__pill.dictation.stage("working")`);
          await app.until(`!!document.querySelector('.vcb .vcb-send')`);
          await app.run(`(document.querySelector('.vcb .vcb-send').click(), true)`);
          await app.until(`!!document.querySelector('.cmp-up .cmp-up-dic')`);
          if (scene === "strip-error") {
            await app.run(`__pill.dictation.settle({ ok: false, error: "the provider answered 429" })`);
            await app.until(`!!document.querySelector('.cmp-up .me-up-retry')`);
          }
          await shot(name(scene), scene, f);
        } else if (scene.startsWith("inapp-")) {
          const now = Date.now();
          await open(f, mode, { project: null, screen: { kind: "none" } });
          await app.run(`__pill.inApp.standIn(${J({ feed: { rev: 3, thread: "thr_stand_in", typing: false, messages: [{ message_id: "a1", side: "out", text: "Can you book dinner for Thursday?", at: now - 9 * 60_000, read_at: now - 8 * 60_000 }, { message_id: "a2", side: "in", text: "Sure. Where, and for how many?", at: now - 8 * 60_000 }], reactions: {} } })})`);
          await app.run(`__pill.go({ project: null, screen: { kind: "in-app" } })`);
          await app.until(`!!document.querySelector('.iac-field [data-mic]')`, 20_000);
          await typeIn("#iac-msg", scene === "inapp-spoken" ? "" : "Somewhere near Alserkal");
          const who = `document.querySelector('.iac-field [data-mic]').dataset.mic`;
          await app.run(`__pill.dictation.stage("recording", { who: ${who}, since: Date.now() - 5_000 })`);
          await app.until(`!!document.querySelector('.iac-field.vcb-rec .vcb')`);
          if (scene === "inapp-armed" || scene === "inapp-revealed") {
            await app.run(`__pill.dictation.swipe(${J(scene === "inapp-armed" ? "armed" : "revealed")})`);
            await shot(name(scene), scene, f);
            await app.run(`(__pill.dictation.swipe(null), __pill.dictation.stage(null), true)`);
          } else {
            await app.run(`__pill.dictation.stage("working", { who: ${who} })`);
            await app.until(`!!document.querySelector('.iac-field .vcb .vcb-send')`);
            await app.run(`(document.querySelector('.iac-field .vcb .vcb-send').click(), true)`);
            await app.until(`!!document.querySelector('.iac-b.pend .iac-tx')`);
            if (scene === "inapp-retry") {
              await app.run(`__pill.dictation.settle({ ok: false, error: "the provider answered 429" })`);
              await app.until(`document.querySelectorAll('.iac-b.bad .iac-lk').length === 2`);
            }
            await shot(name(scene), scene, f);
          }
          await app.run(`__pill.inApp.standIn(null)`);
        } else if (scene === "split-armed") {
          // A split pane is the desktop's (and an iPad's held sideways): its secondary composer's pill never clipped.
          if (f.name !== "desktop") continue;
          await open(f, mode, { project: null, screen: { kind: "thread", id: T } });
          await app.until(`!!globalThis.__pill?.split`, 10_000);
          await app.run(`__pill.split.open(${J(SPLIT_B)}, null)`);
          await app.until(`!!document.querySelector('.app.r27>.th.pane[data-split-role=secondary] form.comp [data-mic]')`, 20_000);
          const who = `document.querySelector('.app.r27>.th.pane[data-split-role=secondary] form.comp [data-mic]').dataset.mic`;
          await app.run(`__pill.dictation.stage("recording", { who: ${who}, since: Date.now() - 3_000 })`);
          await app.until(`!!document.querySelector('.th.pane[data-split-role=secondary] form.comp.comp-rec .vcb')`);
          await app.run(`__pill.dictation.swipe("armed")`);
          await shot(name(scene), scene, f);
          await app.run(`(__pill.dictation.swipe(null), __pill.dictation.stage(null), __pill.split.close?.(), true)`);
        }
      } catch (e) {
        manifest.fails.push(`${name(scene)}: ${e?.message ?? e}`);
        console.log(`FAIL ${name(scene)}: ${e?.message ?? e}`);
      }
    }
  }
}

writeFileSync(join(OUT, "manifest.json"), J(manifest, null, 2));
for (const x of manifest.fails) console.log(`FAIL ${x}`);
console.log(`${manifest.shots.length} shots, ${manifest.fails.length} fails -> ${OUT}`);
await app.close();
process.exit(manifest.fails.length ? 1 : 0);
