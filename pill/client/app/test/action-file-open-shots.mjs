#!/usr/bin/env node
// Direct file-open from a thread's action lines (Step 0 spec waves/active #36612; UI Quality Gate, layers 1 and 3): a
// turn as the owner's screenshot has it (demo/seed.mjs `fileOpenWork`: `Read contact-01.jpg`..`05.jpg`, `Read
// score-r2.mp3`, `Read master.mp3`, `Edited Thread.tsx`, each a line of its own; a run that reads, writes, runs tests
// and fails a lint; a sub-agent whose steps read a still and edit a file), its files real on the thread's machine.
//
// Checked in Chrome, by real presses (the mouse at Desktop, a finger at Tablet and Phone):
//   a. nothing reads a line's detail before its chip is pressed (0 eager `detail()` asks for the file lines);
//   b. contact-01.jpg's chip opens the Deliverable Overlay's picture;
//   c. score-r2.mp3's chip opens the Deliverable Overlay's player;
//   d. Edited Thread.tsx's chip opens Files on the file (or the file beside the thread);
//   e. the verb, or the line's blank end, opens the line's drawer; its file bar opens the file;
//   f. under a finger every chip takes a press 44px tall inside its own line, never reaching the next;
//   k. a drawer's file bar holds a one-line path in its middle (a finger's 44px), a wrapped one from its top;
//   l. a drawer is as wide as its line's card, never indented under it.
// Shot at Desktop (1440x900, mouse), Tablet (834x1194 and 1194x834, finger) and Phone (390x844, finger), in Dark (ink) and Light
// (paper): the stacked lines, the run opened, a drawer, the picture and the player over the thread, Files, and the
// sub-agent's run with its chip and drawer.
//
//   CHROME=/path/to/chrome node test/action-file-open-shots.mjs --out /tmp/afo-shots [--stamp "<branch> <sha>"]
//
// Exits 1 when a check fails (its shots are written first).

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/afo-shots");
const STAMP = arg("--stamp", "");
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  // A tablet held sideways: its wider column holds a file bar's path on one line under a finger (k).
  { name: "tablet-wide", width: 1194, height: 834, finger: true, oneLine: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];

const manifest = { stamp: STAMP, surfaces: [], shots: [], checks: [], notes: [] };
const check = (name, ok, detail = "") => {
  manifest.checks.push({ name, ok: !!ok, ...(detail ? { detail } : {}) });
  console.log(`${ok ? "CHECK ok" : "CHECK FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

/**
 * Where a drawer's file bar holds its path (k): one line in the bar's middle (a finger's 44px, a mouse's 36px), a
 * wrapped path from the bar's top, Open on its first line either way.
 */
const barFit = (row) => `(() => { const b = ${row}.querySelector('.ald-file'), r = b.getBoundingClientRect(), q = b.querySelector('.ald-fp').getBoundingClientRect(), o = b.querySelector('.ald-fo').getBoundingClientRect(); return { h: r.height, lines: Math.round(q.height / 20), top: q.top - r.top, bottom: r.bottom - q.bottom, open: o.top - r.top }; })()`;
const fits = (fit, f) => (f.oneLine ? fit.lines === 1 && fit.h >= 44 : true) && (fit.lines > 1 ? Math.abs(fit.top - 8) <= 1 : Math.abs(fit.top - fit.bottom) <= 1) && Math.abs(fit.open - fit.top) <= 1;

const app = await openApp({ width: 1440, height: 900, hover: true });
await app.listen();
const base = `http://127.0.0.1:${app.port}/`;
await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);

// The files, on the Studio machine where the thread runs (deliverables-seed.mjs keeps its Files there too): stills
// drawn in the page as JPEG, recordings as WAV (named as the screenshot names them: the player reads what they are).
const DIR = join(dirname(app.hub), "files", "Action-files");
mkdirSync(join(DIR, "src", "thread"), { recursive: true });
const stills = await app.run(`(() => {
  const out = [];
  const hues = ['#0f2a4a', '#3a6ea5', '#d9a441', '#7a3b2e', '#2e6b4f'];
  for (let i = 0; i < 5; i++) {
    const c = document.createElement('canvas'); c.width = 1200; c.height = 800;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 1200, 800);
    grad.addColorStop(0, hues[i]); grad.addColorStop(1, hues[(i + 2) % 5]);
    g.fillStyle = grad; g.fillRect(0, 0, 1200, 800);
    g.fillStyle = 'rgba(255,255,255,.9)'; g.font = '600 72px sans-serif'; g.fillText('Contact ' + String(i + 1).padStart(2, '0'), 80, 720);
    out.push(c.toDataURL('image/jpeg', 0.86).split(',')[1]);
  }
  return out;
})()`);
stills.forEach((b64, i) => writeFileSync(join(DIR, `contact-0${i + 1}.jpg`), Buffer.from(b64, "base64")));
/** A tone as 16-bit mono WAV bytes. */
const tone = (seconds, hz) => {
  const rate = 22050;
  const n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 9000 * Math.min(1, (n - i) / rate)), 44 + i * 2);
  return b;
};
writeFileSync(join(DIR, "score-r2.mp3"), tone(6, 220));
writeFileSync(join(DIR, "master.mp3"), tone(8, 330));
writeFileSync(join(DIR, "walkthrough.mp4"), Buffer.alloc(0));
writeFileSync(join(DIR, "src", "thread", "Thread.tsx"), 'export function WorkLine() {\n  return <div class="alh alh-file" />;\n}\n');
writeFileSync(join(DIR, "notes.md"), "# Release notes\n\n- Files open from their lines.\n");
writeFileSync(join(DIR, "spec.md"), "# Spec\n");
writeFileSync(join(DIR, "captions.md"), "Frame 3, harbour at dawn\n");

// The thread, at Home, on the harness the seeded node runs; its turn told by the demo (`fileOpenWork`).
const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "File actions", harness: "claude-code" }).answer`);
if (!made.ok) throw new Error(J(made));
const THREAD = made.output.row.id;
await app.until(`!!__pill.the().row('thread', ${J(THREAD)})`);
await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(THREAD)} } })`);
await app.until(`!!document.querySelector('#th-title')`, 15_000);
const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(THREAD)}, text: ${J(`Show me file actions in ${DIR}`)} }).answer`);
if (!sent.ok) throw new Error(J(sent));
await app.until(`(__pill.the().thread(${J(THREAD)})?.pieces ?? []).some((p) => p.entry?.text === 'All set.')`, 60_000);
await app.until(`!__pill.the().row('thread', ${J(THREAD)})?.turn && __pill.the().row('thread', ${J(THREAD)})?.state !== 'running'`, 60_000);
manifest.thread = THREAD;
manifest.node = rows(app.hub, "thread").find((t) => t.id === THREAD)?.node ?? null;

// Every detail the page asks the hub for, by seq, from the moment the thread is drawn.
const SPY = `(() => {
  const p = __pill.the();
  window.__details = [];
  if (!p.__afoSpy) {
    p.__afoSpy = true;
    const detail = p.detail.bind(p);
    p.detail = (t, seq) => { window.__details.push(seq); return detail(t, seq); };
  }
  return true;
})()`;
/** The seqs of the turn's file lines (Read, Edited, Wrote a file), as the copy holds them. */
const FILE_SEQS = `(__pill.the().thread(${J(THREAD)})?.pieces ?? []).filter((p) => p.entry?.kind === 'action' && /^(Read|Edited|Wrote) [^ ]+\\.[a-z0-9]+$/i.test(p.entry.label ?? '')).map((p) => p.seq)`;

let touched = false;
async function frame(f, mode, run = null) {
  if (!f.finger && touched) {
    await app.renew();
    touched = false;
  }
  await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.finger });
  if (f.finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    touched = true;
  }
  await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(SPY);
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(THREAD)}${run ? `, run: ${J(run)}` : ""} } })`);
  await app.until(run ? `!!document.querySelector('.th-run-flow')` : `!!document.querySelector('#th-title') && !![...document.querySelectorAll('.th .alf')].length`, 20_000);
  await sleep(900);
}

const settle = () => app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
const center = async (sel) => {
  await settle();
  const ok = await app.run(`(() => { const e = ${sel}; e?.scrollIntoView({ block: 'center' }); return !!e; })()`);
  await settle();
  await sleep(200);
  return ok;
};
/**
 * A press on what `find` (an expression) finds, as a person's: a finger's tap in a finger frame, else the mouse's
 * click, at `at` (an expression of its box `r`, default its middle) once scrolled into view.
 */
async function press(find, finger, at = "({ x: r.left + r.width / 2, y: r.top + r.height / 2 })") {
  await app.until(`(() => { const e = ${find}; if (!e) return false; e.scrollIntoView({ block: 'center' }); return e.getBoundingClientRect().width > 0; })()`, 15_000);
  // Pressed only once it holds still: a scroll still settling (an overlay closing gives the thread back its place, a
  // fold keeps its row in place) would carry the target out from under the press.
  let p = null;
  for (let i = 0; i < 25; i++) {
    await sleep(120);
    const q = await app.run(`(() => { const e = ${find}; if (!e) return null; const r = e.getBoundingClientRect(); return r.width ? ${at} : null; })()`);
    if (q && p && Math.abs(q.x - p.x) < 0.5 && Math.abs(q.y - p.y) < 0.5) break;
    p = q;
  }
  if (!p) throw new Error(`nothing to press: ${find.slice(0, 160)}`);
  if (finger) {
    await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: p.x, y: p.y }] });
    await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 });
  }
  await settle();
  return p;
}
const escape = async () => {
  await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
};
/** The overlay closed, by its Back (a finger's frame has no Escape key) or Escape. */
async function closeOverlay() {
  await escape();
  const gone = await app.until(`!document.querySelector('.dlo')`, 4_000).then(() => true, () => false);
  if (gone) {
    await sleep(500);
    return true;
  }
  await app.run(`(() => { const b = [...document.querySelectorAll('.dlo button')].find((x) => /^Back\\b/.test(x.getAttribute('aria-label') ?? x.textContent.trim())); b?.click(); return !!b; })()`);
  return app.until(`!document.querySelector('.dlo')`, 6_000).then(() => true, () => false);
}

const chip = (file, scope = "document") => `[...(${scope}?.querySelectorAll('${scope === "document" ? ".th .alf" : ".alf"}') ?? [])].find((b) => b.getAttribute('aria-label') === ${J(`Open ${file}`)})`;
const rowOf = (file, scope = "document") => `${chip(file, scope)}?.closest('li.al')`;

let n = 0;
async function shot(surface, f, theme, words = []) {
  await settle();
  await sleep(350);
  const file = `${String(++n).padStart(3, "0")}-${surface}-${f.name}-${theme}.png`;
  await app.shot(join(OUT, file));
  const facts = await app.run(`(() => ({ pointer: matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine', text: document.body.innerText }))()`);
  const said = words.filter((w) => facts.text.includes(w));
  manifest.shots.push({ file, surface, viewport: `${f.width}x${f.height}`, pointer: facts.pointer, theme, words: said, missing: words.filter((w) => !said.includes(w)) });
  if (!manifest.surfaces.includes(surface)) manifest.surfaces.push(surface);
  console.log(`shot: ${file}`);
}

/** Inside a check: a failure is told and stepped past, so one costs no shots after it. */
const DIAG = `(() => ({
  hash: location.hash,
  overlay: (document.querySelector('.dlo')?.outerHTML ?? '').slice(0, 500),
  toasts: [...document.querySelectorAll('.u-toast-card')].map((t) => t.textContent.trim()).slice(0, 3),
  folds: [...document.querySelectorAll('.th .btw:not(.btw-one) .wkh .fold')].map((b) => [b.textContent.trim(), b.getAttribute('aria-expanded')]),
  chips: [...document.querySelectorAll('.th .alf')].map((b) => b.getAttribute('aria-label')),
  active: document.activeElement?.className ?? '',
}))()`;
async function attempt(label, step) {
  try {
    await step();
  } catch (e) {
    const d = await app.run(DIAG).catch(() => ({}));
    check(label, false, `${String(e?.message ?? e).slice(0, 400)} | ${J(d).slice(0, 1500)}`);
  }
}

for (const [mode, theme] of MODES) {
  for (const f of FRAMES) {
    const tag = `${f.name}-${theme}`;

    // 1. The stacked lines, as the owner's screenshot: each file a chip beside its verb, nothing read yet (a).
    await frame(f, mode);
    await center(rowOf("contact-03.jpg"));
    await shot("lines", f, theme, ["contact-01.jpg", "score-r2.mp3", "Thread.tsx"]);
    await attempt(`${tag}: no detail is read before a chip is pressed (a)`, async () => {
      // Scrolled through the whole turn first, so every line has been drawn.
      await app.run(`(async () => { for (const e of document.querySelectorAll('.th .alf')) { e.scrollIntoView({ block: 'center' }); await new Promise((r) => requestAnimationFrame(r)); } return true; })()`);
      await sleep(400);
      const facts = await app.run(`(() => { const seqs = new Set(${FILE_SEQS}); return { files: seqs.size, asked: window.__details.filter((s) => seqs.has(s)), chips: document.querySelectorAll('.th .alf').length, nested: document.querySelectorAll('button button').length }; })()`);
      check(`${tag}: no detail is read before a chip is pressed (a)`, facts.files >= 8 && facts.asked.length === 0, J(facts));
      check(`${tag}: no button inside a button`, facts.nested === 0, J(facts));
    });
    await attempt(`${tag}: each line's mark and chip`, async () => {
      const marks = await app.run(`(() => Object.fromEntries(['contact-01.jpg', 'score-r2.mp3', 'master.mp3', 'Thread.tsx'].map((f) => { const l = ${rowOf("PLACEHOLDER")}; return [f, l?.querySelector('.alh-t .alc use')?.getAttribute('href') ?? null]; })))()`.replaceAll(J("Open PLACEHOLDER"), "'Open ' + f"));
      check(`${tag}: media-aware marks`, marks["contact-01.jpg"] === "#i-image" && marks["score-r2.mp3"] === "#i-speak" && marks["master.mp3"] === "#i-speak" && marks["Thread.tsx"] === "#i-edit", J(marks));
      const look = await app.run(`(() => { const c = ${chip("contact-01.jpg")}; const s = getComputedStyle(c); const l = c.closest('li.al'); return { bg: s.backgroundColor, ground: getComputedStyle(l.closest('.th')).backgroundColor, icon: getComputedStyle(c.querySelector('.alfi')).opacity, alt: l.querySelector('.alt').textContent.trim(), label: l.querySelector('.alh-t').getAttribute('aria-label'), row: Math.round(l.querySelector('.alh').getBoundingClientRect().height), chip: Math.round(c.getBoundingClientRect().height), middot: l.textContent.includes('·') }; })()`);
      check(`${tag}: the chip is its own surface, its open mark drawn, the line's words whole`, look.bg !== look.ground && Number(look.icon) > 0 && look.alt === "Read contact-01.jpg" && look.label === "Read contact-01.jpg" && !look.middot && look.row === (f.finger ? 44 : 32), J(look));
    });

    // f. Under a finger: 44px of the chip's press, up and down, inside its own line; the line's own press beside it.
    if (f.finger) {
      await attempt(`${tag}: chips take 44px presses inside their own line (f)`, async () => {
        const hits = await app.run(`(async () => {
          const out = [];
          for (const c of [...document.querySelectorAll('.th .alf')].slice(0, 9)) {
            c.scrollIntoView({ block: 'center' });
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            const r = c.getBoundingClientRect(), row = c.closest('.alh').getBoundingClientRect();
            const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
            const at = (x, y) => { const h = document.elementFromPoint(x, y); return !!h && (h === c || c.contains(h)); };
            const toggle = c.closest('.alh').querySelector('.alh-t');
            const hitT = (x, y) => { const h = document.elementFromPoint(x, y); return !!h && (h === toggle || toggle.contains(h)); };
            out.push({ file: c.getAttribute('aria-label'), up: at(cx, cy - 21), down: at(cx, cy + 21), inRow: cy - 22 >= row.top - 0.5 && cy + 22 <= row.bottom + 0.5, rowH: Math.round(row.height), verb: hitT(row.left + 4, cy), end: hitT(row.right - 6, cy) });
          }
          return out;
        })()`);
        const bad = hits.filter((h) => !h.up || !h.down || !h.inRow || h.rowH < 44 || !h.verb || !h.end);
        check(`${tag}: chips take 44px presses inside their own line (f)`, hits.length >= 8 && bad.length === 0, J(bad.length ? bad : hits.slice(0, 2)));
      });
    }

    // b. The still: its chip opens the picture over the thread; the line's detail read once, for that line alone.
    await attempt(`${tag}: contact-01.jpg's chip opens the overlay's picture (b)`, async () => {
      await app.run(SPY);
      await press(chip("contact-01.jpg"), f.finger);
      await app.until(`!!document.querySelector('.dlo') && !!document.querySelector('.dlo :is(.dla-img, .dla-img-wait)')`, 15_000);
      await app.until(`(() => { const i = document.querySelector('.dlo img.dla-img'); return !!i && i.complete && i.naturalWidth > 0; })()`, 8_000).catch(() => manifest.notes.push(`${tag}: the picture did not draw in time`));
      const facts = await app.run(`({ title: document.querySelector('.dlo .dlv-title')?.textContent ?? '', asked: window.__details.length, drawn: document.querySelector('.dlo img.dla-img')?.naturalWidth ?? 0 })`);
      check(`${tag}: contact-01.jpg's chip opens the overlay's picture (b)`, facts.title.includes("contact-01.jpg") && facts.asked === 1, J(facts));
      await shot("overlay-image", f, theme, ["contact-01.jpg"]);
      check(`${tag}: the overlay closes back to the thread`, await closeOverlay());
    });

    // c. The recording: its chip opens the overlay's player.
    await attempt(`${tag}: score-r2.mp3's chip opens the overlay's player (c)`, async () => {
      const at = await press(chip("score-r2.mp3"), f.finger);
      const under = await app.run(`(() => { const h = document.elementFromPoint(${at.x}, ${at.y}); return h ? (h.closest('button')?.getAttribute('aria-label') ?? h.className) : null; })()`).catch(() => null);
      await app.until(`!!document.querySelector('.dlo') && !!document.querySelector('.dlo :is(.dla-media-a, audio)')`, 20_000).catch((e) => {
        throw new Error(`${e.message} (pressed ${J(at)} on ${J(under)})`);
      });
      const title = await app.run(`document.querySelector('.dlo .dlv-title')?.textContent ?? ''`);
      check(`${tag}: score-r2.mp3's chip opens the overlay's player (c)`, title.includes("score-r2.mp3"), title);
      await sleep(600);
      await shot("overlay-audio", f, theme, ["score-r2.mp3"]);
      await closeOverlay();
    });

    // e. The verb opens the drawer, the line's blank end folds it again; the drawer's file bar opens the file.
    await attempt(`${tag}: the verb and the row's end open the drawer; its file bar opens the file (e)`, async () => {
      await app.run(SPY);
      const pressed = await app.run(`window.__details.length`);
      await press(`${rowOf("score-r2.mp3")}?.querySelector('.alh-t')`, f.finger);
      await app.until(`${rowOf("score-r2.mp3")}?.hasAttribute('data-open') && !!${rowOf("score-r2.mp3")}.querySelector('.ald-file')`, 10_000);
      const bar = await app.run(`(() => { const b = ${rowOf("score-r2.mp3")}.querySelector('.ald-file'); return { path: b.querySelector('.ald-fp').textContent, open: b.querySelector('.ald-fo').textContent.trim(), lead: !!${rowOf("score-r2.mp3")}.querySelector('.ald-lead'), h: Math.round(b.getBoundingClientRect().height), expanded: ${rowOf("score-r2.mp3")}.querySelector('.alh-t').getAttribute('aria-expanded') }; })()`);
      check(`${tag}: the drawer's file bar (e)`, bar.path.endsWith("/score-r2.mp3") && bar.open === "Open" && !bar.lead && bar.h >= (f.finger ? 44 : 36) && bar.expanded === "true", J(bar));
      await center(`${rowOf("score-r2.mp3")}`);
      const fit = await app.run(barFit(rowOf("score-r2.mp3")));
      check(`${tag}: the drawer's file bar holds its path in its middle, or from its top when it wraps (k)`, fits(fit, f), J(fit));
      // l. The drawer is as wide as its line's card: its edges on the card's, never indented under it.
      const edge = await app.run(`(() => { const li = ${rowOf("score-r2.mp3")}, a = li.querySelector('.alh').getBoundingClientRect(), d = li.querySelector('.ald').getBoundingClientRect(); return { left: Math.round(d.left - a.left), right: Math.round(a.right - d.right), card: Math.round(a.width), drawer: Math.round(d.width) }; })()`);
      check(`${tag}: the drawer is as wide as its line's card (l)`, Math.abs(edge.left) <= 1 && Math.abs(edge.right) <= 1, J(edge));
      // The mouse off the drawer (it stayed where it pressed the verb), so the shot shows the bar at rest, not hovered.
      if (!f.finger) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: f.width - 4, y: Math.round(f.height / 2) });
      await shot("drawer", f, theme, ["score-r2.mp3", "Open"]);
      await press(`${rowOf("score-r2.mp3")}?.querySelector('.ald-file')`, f.finger);
      await app.until(`!!document.querySelector('.dlo')`, 15_000);
      check(`${tag}: the file bar opens the file (e)`, true);
      await closeOverlay();
      // The line's blank end: a press there folds it (the stretched verb takes it), never the chip's.
      await press(`${rowOf("score-r2.mp3")}?.querySelector('.alh')`, f.finger, "({ x: r.right - 8, y: r.top + r.height / 2 })");
      const after = await app.run(`({ open: ${rowOf("score-r2.mp3")}?.hasAttribute('data-open'), overlay: !!document.querySelector('.dlo'), asked: window.__details.length })`);
      check(`${tag}: the row's blank end folds the line, opening nothing`, after.open === false && !after.overlay && after.asked - pressed <= 1, J(after));
    });

    // 2. The run opened: mixed lines, a failure, plumbing tucked away, and a drawer with its file bar.
    await attempt(`${tag}: the run opened`, async () => {
      // The run that holds notes.md: the fold whose run is not the sub-agent's, opened (a state to shoot, not a check).
      const fold = `[...document.querySelectorAll('.th .btw:not(.btw-one):not(.sab) .wkh .fold')].at(-1)`;
      await center(fold);
      if (await app.run(`${fold}?.getAttribute('aria-expanded') !== 'true'`)) await app.run(`(${fold}.click(), true)`);
      await app.until(`!!${rowOf("notes.md")}`, 10_000);
      await press(`${rowOf("notes.md")}?.querySelector('.alh-t')`, f.finger);
      await app.until(`!!${rowOf("notes.md")}?.querySelector('.ald-file')`, 10_000);
      await center(`${fold}?.closest('.btw')`);
      const facts = await app.run(`(() => { const w = ${fold}.closest('.btw'); return { chips: [...w.querySelectorAll('.alf')].map((c) => c.getAttribute('aria-label')), failedChip: !!w.querySelector('li.al[data-state=failed] .alf'), ran: [...w.querySelectorAll('li.al:not(.al-int) > button.alh .alt')].map((e) => e.textContent.trim()) }; })()`);
      check(`${tag}: the run's file lines have chips, the rest none`, facts.chips.includes("Open notes.md") && facts.chips.includes("Open spec.md") && facts.chips.includes("Open walkthrough.mp4") && !facts.failedChip && facts.ran.includes("Ran node tests"), J(facts));
      const fit = await app.run(barFit(rowOf("notes.md")));
      check(`${tag}: notes.md's file bar holds its path in its middle, or from its top when it wraps (k)`, fits(fit, f), J(fit));
      const edge = await app.run(`(() => { const li = ${rowOf("notes.md")}, a = li.querySelector('.alh').getBoundingClientRect(), d = li.querySelector('.ald').getBoundingClientRect(); return { left: Math.round(d.left - a.left), right: Math.round(a.right - d.right), card: Math.round(a.width), drawer: Math.round(d.width), inRun: !!li.closest('.wl:not(.wl-one)') }; })()`);
      check(`${tag}: in an opened run, notes.md's drawer is as wide as its line's card (l)`, edge.inRun && Math.abs(edge.left) <= 1 && Math.abs(edge.right) <= 1, J(edge));
      if (!f.finger) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: f.width - 4, y: Math.round(f.height / 2) });
      await shot("work-expanded", f, theme, ["notes.md", "spec.md", "Ran node tests", "internal steps"]);
    });

    // g. A line whose call names no file it can place: its chip says so, calmly, and opens nothing.
    await attempt(`${tag}: an unplaceable file says Couldn't open (g)`, async () => {
      await app.run(`document.querySelectorAll('.u-toast-card').forEach((t) => t.remove()), true`);
      await press(chip("ghost.md"), f.finger);
      await app.until(`[...document.querySelectorAll('.u-toast-card')].some((t) => t.textContent.includes("Couldn't open ghost.md"))`, 10_000);
      const after = await app.run(`({ overlay: !!document.querySelector('.dlo'), hash: location.hash, open: ${rowOf("ghost.md")}?.hasAttribute('data-open') })`);
      check(`${tag}: an unplaceable file says Couldn't open (g)`, !after.overlay && after.hash.startsWith("#/t/") && after.open === false, J(after));
    });

    // h. The keyboard (Desktop): Enter and Space on the verb open and fold the line; Enter on the chip opens the file
    // and leaves the line as it was.
    if (!f.finger) {
      await attempt(`${tag}: the keyboard toggles on the verb, opens on the chip (h)`, async () => {
        const key = async (k) => {
          const [key, code, vk, text] = k === "Enter" ? ["Enter", "Enter", 13, "\r"] : [" ", "Space", 32, " "];
          await app.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, text });
          await app.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk });
          await settle();
          await sleep(250);
        };
        const row = rowOf("contact-04.jpg");
        await center(row);
        await app.run(`(${row}.querySelector('.alh-t').focus(), true)`);
        await key("Enter");
        const opened = await app.run(`${row}.hasAttribute('data-open') && ${row}.querySelector('.alh-t').getAttribute('aria-expanded') === 'true'`);
        await key(" ");
        const folded = await app.run(`!${row}.hasAttribute('data-open')`);
        await app.run(`(${chip("contact-04.jpg")}.focus(), true)`);
        await key("Enter");
        await app.until(`!!document.querySelector('.dlo')`, 15_000);
        const title = await app.run(`document.querySelector('.dlo .dlv-title')?.textContent ?? ''`);
        await closeOverlay();
        const still = await app.run(`!${row}.hasAttribute('data-open')`);
        check(`${tag}: the keyboard toggles on the verb, opens on the chip (h)`, opened && folded && title.includes("contact-04.jpg") && still, J({ opened, folded, title, still }));
      });

      // i. Hover (Desktop): the row steps the chip up from rest, the chip's own hover a clear step more.
      await attempt(`${tag}: the chip steps on the row's hover and more on its own (i)`, async () => {
        const row = rowOf("contact-01.jpg");
        await center(row);
        const bg = `getComputedStyle(${chip("contact-01.jpg")}).backgroundColor`;
        const move = async (x, y) => app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await move(5, 5);
        await sleep(250);
        const rest = await app.run(bg);
        const r = await app.run(`(() => { const a = ${row}.querySelector('.alh').getBoundingClientRect(), c = ${chip("contact-01.jpg")}.getBoundingClientRect(); return { rx: a.right - 40, ry: a.top + a.height / 2, cx: c.left + c.width / 2, cy: c.top + c.height / 2 }; })()`);
        await move(r.rx, r.ry);
        await sleep(250);
        const rowHover = await app.run(bg);
        await move(r.cx, r.cy);
        await sleep(250);
        const chipHover = await app.run(bg);
        const lum = (c) => {
          const n = (String(c).match(/[\d.]+/g) ?? []).map(Number);
          const [a, b, d] = /^color\(/.test(c) ? n.slice(0, 3).map((v) => v * 255) : n.slice(0, 3);
          return 0.2126 * a + 0.7152 * b + 0.0722 * d;
        };
        const dark = theme === "dark";
        const steps = [lum(rest), lum(rowHover), lum(chipHover)];
        const ok = dark ? steps[1] > steps[0] + 3 && steps[2] > steps[1] + 6 : steps[1] < steps[0] - 3 && steps[2] < steps[1] - 6;
        await shot("chip-hover", f, theme, ["contact-01.jpg"]);
        check(`${tag}: the chip steps on the row's hover and more on its own (i)`, ok, J({ rest, rowHover, chipHover, steps: steps.map((v) => Math.round(v)) }));
        await move(5, 5);
      });
    }

    // j. A Pill read of a machine's file (Read master.mp3): its drawer's bar says the path once, no Path field again.
    await attempt(`${tag}: master.mp3's drawer says its path once (j)`, async () => {
      await press(`${rowOf("master.mp3")}?.querySelector('.alh-t')`, f.finger);
      await app.until(`!!${rowOf("master.mp3")}?.querySelector('.ald-file')`, 10_000);
      const facts = await app.run(`(() => { const l = ${rowOf("master.mp3")}; const path = l.querySelector('.ald-fp').textContent; return { path, fields: [...l.querySelectorAll('.ald-in dd')].map((d) => d.textContent.trim()), dup: [...l.querySelectorAll('.ald-in dd, .ald-lead')].some((d) => d.textContent.trim() === path) }; })()`);
      check(`${tag}: master.mp3's drawer says its path once (j)`, facts.path.endsWith("/master.mp3") && !facts.dup, J(facts));
      await press(`${rowOf("master.mp3")}?.querySelector('.alh-t')`, f.finger);
    });

    // d. The edit: its chip opens Files on the file (or the file beside the thread); Back returns.
    await attempt(`${tag}: Thread.tsx's chip opens Files (d)`, async () => {
      await press(chip("Thread.tsx"), f.finger);
      await app.until(`location.hash.startsWith('#/files/') || !!document.querySelector('section.dlv:not([data-placement=inline])')`, 15_000);
      await sleep(1200);
      const at = await app.run(`({ hash: decodeURIComponent(location.hash), beside: !!document.querySelector('section.dlv:not([data-placement=inline])') })`);
      check(`${tag}: Thread.tsx's chip opens Files (d)`, at.hash.includes("/src/thread/Thread.tsx") || at.beside, J(at));
      await shot("files", f, theme, ["Thread.tsx"]);
      await app.run(`history.back(), true`);
      await app.until(`!!document.querySelector('#th-title')`, 10_000).catch(() => manifest.notes.push(`${tag}: Back did not return to the thread`));
    });

    // 5. The sub-agent's run as a screen: its steps' chips, opened at once (what the call was given is here), and a
    // step's drawer with its file bar.
    await attempt(`${tag}: the sub-agent's run`, async () => {
      await frame(f, mode, "run_fo1");
      const fold = `document.querySelector('.th-run-flow .btw:not(.btw-one) .wkh .fold')`;
      if (await app.run(`!!${fold} && ${fold}.getAttribute('aria-expanded') !== 'true'`)) await press(fold, f.finger);
      await app.until(`!!${chip("contact-03.jpg", "document.querySelector('.th-run-flow')")}`, 10_000);
      await press(`${rowOf("captions.md", "document.querySelector('.th-run-flow')")}?.querySelector('.alh-t')`, f.finger);
      await app.until(`!!${rowOf("captions.md", "document.querySelector('.th-run-flow')")}?.querySelector('.ald-file')`, 10_000);
      const facts = await app.run(`(() => { const r = document.querySelector('.th-run-flow'); return { chips: [...r.querySelectorAll('.alf')].map((c) => c.getAttribute('aria-label')), search: [...r.querySelectorAll('li.al .alt')].some((e) => e.textContent.trim() === 'Searched for TODO') }; })()`);
      check(`${tag}: the run's steps have chips; a search none`, facts.chips.includes("Open contact-03.jpg") && facts.chips.includes("Open captions.md") && facts.search, J(facts));
      await center(`document.querySelector('.th-run-flow .btw')`);
      await shot("run-view", f, theme, ["contact-03.jpg", "captions.md"]);
      await press(chip("contact-03.jpg", "document.querySelector('.th-run-flow')"), f.finger);
      await app.until(`!!document.querySelector('.dlo')`, 15_000);
      const title = await app.run(`document.querySelector('.dlo .dlv-title')?.textContent ?? ''`);
      check(`${tag}: a step's chip opens its file at once`, title.includes("contact-03.jpg"), title);
      await closeOverlay();
    });
  }
}

writeFileSync(join(OUT, "manifest.json"), `${J(manifest, null, 1)}\n`);
if (STAMP) writeFileSync(join(OUT, "STAMP"), `${STAMP}\n`);
const failed = manifest.checks.filter((c) => !c.ok);
console.log(`shots: ${n} in ${OUT}; checks: ${manifest.checks.length - failed.length}/${manifest.checks.length} ok`);
rmSync(DIR, { recursive: true, force: true });
await app.close?.();
process.exit(failed.length ? 1 : 0);
