#!/usr/bin/env node
// The HEIC chip's contact sheet (UI Quality Gate, layer 3): a phone's photo opened from its chip in Chrome against a
// hub that made no JPEG preview of it, decoded in the page, at Desktop (1440x900, mouse), Tablet (834x1194, finger) and
// Phone (390x844, finger), in Dark (ink) and Light (paper): from the composer, from the sent message, and a damaged
// one in the Deliverable Surface beside its thread, named with Download.
//
//   CHROME=/path/to/chrome node test/heic-shots.mjs --out /tmp/heic-shots

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const argv = process.argv.slice(2);
const OUT = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : "/tmp/heic-shots";
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const DUSK = readFileSync(resolve(HERE, "fixtures/dusk-960x640.heic")).toString("base64");

const FRAMES = [
  { name: "desk", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = ["ink", "paper"];

const FIELD = `document.querySelector('#msg')`;
const msg = `${FIELD}.value`;
const setMsg = (v) => `(() => { const t = ${FIELD}; t.value = ${J(v)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;
const caretEnd = `(() => { const t = ${FIELD}; t.focus(); const r = document.createRange(); r.selectNodeContents(t); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; })()`;
// The hub's preview refused as a hub with no converter refuses it, whatever this machine has; files made in the page.
const SETUP = `(() => {
  const p = __pill.the();
  if (!p.__heicSpy) {
    p.__heicSpy = true;
    const read = p.read.bind(p);
    window.__reads = [];
    // Each read noted with how it ended, so a step that never opens says why.
    p.read = (n, a) => {
      const at = window.__reads.push(n + ' ' + (a?.attachment ?? '') + ' …') - 1;
      const r = n === 'attachment.picture' ? Promise.reject(new Error('no picture is kept under that id')) : read(n, a);
      r.then(() => (window.__reads[at] = window.__reads[at].replace('…', 'ok')), (e) => (window.__reads[at] = window.__reads[at].replace('…', 'failed: ' + (e?.message ?? e))));
      return r;
    };
  }
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
  const dusk = Uint8Array.from(atob(${J(DUSK)}), (c) => c.charCodeAt(0));
  window.__files = {
    'dusk.heic': () => new File([dusk], 'dusk.heic', { type: 'image/heic' }),
    'broken.heic': () => new File([dusk.slice(0, 600)], 'broken.heic', { type: 'image/heic' }),
    'dot.png': () => new File([png], 'dot.png', { type: 'image/png' }),
  };
  return true;
})()`;
const paste = (name) => `(() => { const t = ${FIELD}; t.focus(); const d = new DataTransfer(); d.items.add(window.__files[${J(name)}]()); t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true; })()`;
const REVIEW = `document.querySelector('.rvw .rvx')`;
const drawn = `(() => { const img = ${REVIEW}?.querySelector('img.rvi'); return !!img && img.complete && img.naturalWidth === 960; })()`;
// Anything Review does not show opens in the Deliverable Surface beside its thread, never a popup (2.5; 19, point 11).
const SURFACE = `document.querySelector('section.dlv:not([data-placement=inline])')`;
/**
 * A press on the element `find` (an expression) finds, as a person's: a finger's tap in a finger frame, the mouse's
 * click otherwise, at its middle once scrolled into view.
 */
async function press(find, finger, within = 30_000) {
  const at = await app.until(`(() => { const e = ${find}; if (!e) return false; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : false; })()`, within);
  if (finger) {
    await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at.x, y: at.y }] });
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 });
  }
}
const q = (sel) => `document.querySelector(${J(sel)})`;
const close = async (which) => {
  await app.run(`(${which}?.querySelector('.rvh button[aria-label=Close]')?.click(), true)`);
  await app.until(`!${which}`, 10_000);
};

const app = await openApp({ width: 1440, height: 900, hover: true });
await app.listen();
const base = `http://127.0.0.1:${app.port}/`;
// A thread of work of its own, made here: never a contact's conversation (the seed makes one as the app runs, where
// the hub rightly shows none of the owner's files), on the harness the seeded node runs.
execFileSync(HUB, ["cmd", "thread.create", J({ title: "HEIC photos", harness: "claude-code" }), "--data", app.hub]);
const thread = rows(app.hub, "thread").find((t) => t.title === "HEIC photos")?.id;
if (!thread) throw new Error("the seeded thread is not there");

let touched = false;
async function frame(f, mode) {
  if (!f.finger && touched) {
    await app.renew();
    touched = false;
  }
  await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.finger });
  if (f.finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    touched = true;
  }
  await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}#/t/${thread}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.th #msg') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await sleep(700);
  await app.run(SETUP);
}
/** Waits for `what`, saying what is on screen, what the page read and what it said if it never comes. */
const opened = (what) =>
  app.until(what, 30_000).catch(async (e) => {
    const open = await app.run(`((document.querySelector('.rvw') ?? ${SURFACE})?.outerHTML ?? 'nothing open').slice(0, 800)`);
    const reads = await app.run(`JSON.stringify(window.__reads ?? [])`).catch(() => "?");
    const said = app.said.filter((s) => s.level === "error" || s.level === "warning").slice(-8).map((s) => s.text.slice(0, 300));
    throw new Error(`${e.message}\n  open: ${open}\n  reads: ${reads}\n  said: ${JSON.stringify(said)}`);
  });
/** A step whose failure is told and stepped past, so one does not cost the shots after it. */
const failed = [];
async function attempt(label, step) {
  try {
    await step();
  } catch (e) {
    failed.push(label);
    console.log(`FAIL ${label}: ${e.message}`);
    await app.run(`(document.querySelectorAll('.rvh button[aria-label=Close]').forEach((b) => b.click()), true)`).catch(() => {});
    await sleep(500);
  }
}
let n = 0;
const shot = async (label) => {
  await sleep(400);
  const file = join(OUT, `${String(++n).padStart(3, "0")}-${label}.png`);
  await app.shot(file);
  console.log(`shot: ${file}`);
};

// Sent once, with words, beside a PNG: the HEIC's chip in the transcript opens from the hub's copy in every frame
// after, and the PNG's, pressed the same way, tells a HEIC fault from a press that opens nothing.
await frame(FRAMES[0], "ink");
await app.run(setMsg(""));
await app.run(caretEnd);
await app.run(paste("dusk.heic"));
await app.run(paste("dot.png"));
const tokenOf = (name) => `(new RegExp('\\\\[\\\\[pill:att:att_[0-9A-Z]{26}:' + ${J(name)}.replace('.', '\\\\.') + '\\\\]\\\\]').exec(${msg}) ?? [''])[0]`;
await app.until(`!!${tokenOf("dusk.heic")} && !!${tokenOf("dot.png")}`, 20_000);
await app.run(setMsg(`Sunset from the hill ${await app.run(tokenOf("dusk.heic"))} and a dot ${await app.run(tokenOf("dot.png"))}`));
await app.run(`document.querySelector('.th .comp .snd').click()`);
const sentChip = (name) => `[...document.querySelectorAll('.th .me[data-k] button.ech.file')].find((b) => b.textContent.includes(${J(name)}))`;
const SENT = sentChip("dusk.heic");
const SENT_PNG = sentChip("dot.png");
await app.until(`!!${SENT} && !!${SENT_PNG}`, 30_000);
const drawnAny = `(() => { const img = ${REVIEW}?.querySelector('img.rvi'); return !!img && img.complete && img.naturalWidth > 0; })()`;

for (const mode of MODES) {
  for (const f of FRAMES) {
    const L = (what) => `${mode}-${f.name}-${what}`;
    // The composer's chip, kept by the hub (which made no preview).
    await frame(f, mode);
    await attempt(L("composer"), async () => {
      await app.run(setMsg(""));
      await app.run(caretEnd);
      await app.run(paste("dusk.heic"));
      await app.until(`!document.querySelector('#msg .ich[data-pending]') && /dusk\\.heic/.test(${msg})`, 20_000);
      await shot(L("composer-chip"));
      await press(q("#msg .ich[data-token-type=att] .icht"), f.finger);
      await opened(drawn);
      await shot(L("composer-chip-review"));
      await close(REVIEW);
    });

    // The sent message's chip (the first message, with words): opens from the hub's copy, decoded in the page.
    await attempt(L("sent"), async () => {
      await press(SENT, f.finger);
      await opened(drawn);
      await shot(L("sent-chip-review"));
      await close(REVIEW);
    });

    // A damaged one: in the Deliverable Surface beside its thread, named, with Download.
    await attempt(L("damaged"), async () => {
      await app.run(setMsg(""));
      await app.run(caretEnd);
      await app.run(paste("broken.heic"));
      await app.until(`!document.querySelector('#msg .ich[data-pending]') && /broken\\.heic/.test(${msg})`, 20_000);
      await press(q(`#msg .ich[title^="broken.heic"] .icht`), f.finger);
      await opened(`${SURFACE}?.querySelector('.dlv-title')?.textContent === 'broken.heic' && !!${SURFACE}.querySelector('.dla-notice, .dlv-fallback')`);
      await shot(L("damaged-surface"));
      await app.run(`(${SURFACE}?.querySelector('.dlv-bar button[aria-label^="Close"], .dlv-bar .u-cr-it[data-parent]>.u-cr-a')?.click(), true)`);
      await app.until(`!${SURFACE}`, 10_000);
    });
    await app.run(setMsg(""));
  }
}
// Not a shot: the first message's chips pressed again, now, after every frame. Where the hub no longer shows them,
// what it holds for them is said, for the issue it is (a PNG's as much as a HEIC's).
await frame(FRAMES[0], "ink");
for (const [label, chip, ready] of [["reopen-first-heic", SENT, drawn]]) {
  await attempt(label, async () => {
    await press(chip, false);
    try {
      await opened(ready);
      console.log(`ok ${label}`);
      await close(REVIEW);
    } catch (e) {
      const ids = await app.run(`JSON.stringify((window.__reads ?? []).map((r) => r.split(' ')[1]).filter((id) => /^att_/.test(id ?? '')))`).catch(() => "[]");
      const index = join(app.hub, "uploads", ".index");
      let held = "";
      try {
        held = execFileSync("ls", ["-la", index]).toString().split("\n").filter((l) => JSON.parse(ids).some((id) => l.includes(id))).join("\n");
      } catch (err) {
        held = `index unreadable: ${err.message}`;
      }
      const threadRow = J(rows(app.hub, "thread").find((t) => t.id === thread) ?? null).slice(0, 600);
      throw new Error(`${e.message}\n  index for those ids:\n${held}\n  thread row: ${threadRow}`);
    }
  });
}
await app.close();
console.log(`heic-shots: ${n} shots in ${OUT}; ${failed.length ? `failed: ${failed.join(", ")}` : "every step passed"}`);
process.exit(failed.length ? 1 : 0);
