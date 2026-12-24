#!/usr/bin/env node
// Pictures of a message sent while its files upload (thread/UploadSend.tsx), for the UI Quality Gate's look by eye:
// the bubble at the thread's end with its hairline and Uploading N files and a percent, its failed state with Retry,
// Edit and Cancel, and the strip over the composer (a queued message as Next turn, a new discussion's first), each on
// the desktop, an iPad and a phone. On the
// realistic seed (demo/realistic.mjs), a picture and a PDF pasted into the composer and sent as any upload is; nothing
// in the store is set by hand. Each state is a real one held still for its picture: a file sent whole waits on the
// hub's answer (a picture alone: Uploading, the sliding hairline), and a large PDF goes piece by piece over the line (as
// through a relay: no direct upload ticket), its first pieces kept by the hub and the next held, so the percent is the
// one the files' own progress makes (`progressOf`). Not a test: each shot's layout is read and written beside it
// (manifest.json), and what the spec forbids is said as FAIL lines.
//
//   CHROME=/path/to/chrome node test/composer-upload-send-shots.mjs --out /tmp/upload-send-shots [--only name,…]

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DSF, openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/upload-send-shots");
const ONLY = arg("--only", "").split(",").filter(Boolean);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const DESKTOP = { name: "desktop", width: 1440, height: 900, finger: false };
const PORTRAIT = { name: "ipad-portrait", width: 834, height: 1194, finger: true };
const LANDSCAPE = { name: "ipad-landscape", width: 1194, height: 834, finger: true };
const PHONE = { name: "phone", width: 390, height: 844, finger: true };

// In frame order: every mouse frame first, then the fingers (a page under touch emulation is not given its mouse back).
// `pdf`: the PDF's bytes; `pass`: how many of its pieces the hub keeps before the next is held (4 MiB each), so the
// two files' progress weighed by bytes reads about 42% (one of 9.8 MB) or 68% (two of 12.2 MB). No `pdf`: the picture
// alone. `failed`: a 2.4 MB PDF sent whole, refused.
const AT42 = { pdf: 9_800_000, pass: 1 };
const AT68 = { pdf: 12_200_000, pass: 2 };
const SHOTS = [
  { file: "desktop-dark-thread-uploading", frame: DESKTOP, mode: "ink", play: "uploading", ...AT42 },
  { file: "desktop-light-thread-uploading", frame: DESKTOP, mode: "paper", play: "uploading", ...AT42 },
  { file: "desktop-dark-single-image-uploading", frame: DESKTOP, mode: "ink", play: "uploading", pdf: 0 },
  { file: "desktop-dark-strip-queue", frame: DESKTOP, mode: "ink", play: "queue", ...AT68 },
  { file: "desktop-dark-failed-recovery", frame: DESKTOP, mode: "ink", play: "failed", pdf: 2_400_000 },
  { file: "desktop-light-failed-recovery", frame: DESKTOP, mode: "paper", play: "failed", pdf: 2_400_000 },
  { file: "desktop-light-strip-new", frame: DESKTOP, mode: "paper", play: "new", ...AT42 },
  { file: "ipad-portrait-dark-uploading", frame: PORTRAIT, mode: "ink", play: "uploading", ...AT68 },
  { file: "ipad-portrait-light-strip-new", frame: PORTRAIT, mode: "paper", play: "new", ...AT42 },
  { file: "ipad-landscape-light-strip", frame: LANDSCAPE, mode: "paper", play: "new", ...AT42 },
  { file: "phone-dark-uploading", frame: PHONE, mode: "ink", play: "uploading", ...AT42 },
  { file: "phone-light-failed", frame: PHONE, mode: "paper", play: "failed", pdf: 2_400_000 },
  // The strip on a phone (Review 2 N4): a new discussion's first, and a queued message as Next turn.
  { file: "phone-dark-strip-new", frame: PHONE, mode: "ink", play: "new", ...AT42 },
  { file: "phone-light-strip-queue", frame: PHONE, mode: "paper", play: "queue", ...AT68 },
].filter((s) => !ONLY.length || ONLY.includes(s.file));

const WORDS = "Here's the reworked invoice header and the PDF the job printed last night. Can you check the totals block lines up with the new grid?";
const QUEUED = "Once this run ends, compare tonight's PDF against this one";
const NEW = "Start a review of the March invoice batch from these two files";
const REFUSED = "Connection lost";

const app = await openApp({ width: 1440, height: 900, hover: true, realistic: true, scale: DSF });
const base = `http://127.0.0.1:${app.port}/`;
const manifest = { shots: [], fails: [] };
const T = app.world.realistic?.threads ?? {};
// The realistic seed's threads play their turns as the hub starts: which are at rest and which run is read as each
// shot is taken. At rest (turns of its own above, none running, nothing drawn live): the bubble is the last thing in
// it. Running (its composer shows Queue): the strip's queued message waits for the next turn.
const hubRows = (kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", app.hub]).toString()).result.map((r) => r.row);
// Threads the seed leaves at rest first (a thread whose turn the seed plays later would start running under the shot).
const PREFER = ["Dunning emails", "Pricing page sync", "Billing roadmap", "Invoice PDF layout", "Pagination style"];
const CANDIDATES = [...new Set([...PREFER.map((t) => T[t]), ...Object.values(T)].filter(Boolean))];
if (!CANDIDATES.length) throw new Error(`no realistic thread: ${J(Object.keys(T))}`);
const rowOf = (id) => hubRows("thread").find((t) => t.id === id) ?? null;
const atRest = (r) => !!r && !!r.last_turn && !r.turn && !["running", "queued"].includes(r.state);
const runs = (r) => !!r && r.state === "running" && !!r.turn;
const pick = (want) => CANDIDATES.find((id) => want(rowOf(id))) ?? null;
const project = rowOf(CANDIDATES[0])?.project ?? null;

/** A thread of its own whose turn streams for minutes (demo/seed.mjs `longStream`): the composer shows Queue. */
async function runningThread() {
  const made = await app.run(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Invoice batch dry run" }).answer`);
  if (!made.ok) throw new Error(J(made));
  const id = made.output.row.id;
  // Read at the hub: the page holds a project's threads only once the project is open, and this one may not be yet.
  if (!rowOf(id)) throw new Error(`thread ${id} not at the hub`);
  await app.run(`__pill.the().send("thread.send", { thread: ${J(id)}, text: "show me a long stream 900" }).answer`);
  return id;
}

let touched = false;
async function open(f, mode, screen) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.finger });
  await app.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
  if (f.finger && !touched) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: "coarse" }, { name: "hover", value: "none" }, { name: "any-pointer", value: "coarse" }, { name: "any-hover", value: "none" }] });
    touched = true;
  }
  await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.run(`__pill.go(${J(screen)})`);
  await app.until(`!!document.querySelector('#msg')`, 20_000);
  await sleep(600);
}

/**
 * The line as the shot needs it: no direct upload ticket (each file over the line, a large one piece by piece, as
 * through a relay); a file sent whole is held at the hub's door (`answer(name, ok)` lets it in, or refuses it), and of a
 * file in pieces the first `pass` go to the hub as they are and the rest are held, in order.
 */
const GATE = (pass) => `(() => { const p = __pill.the(); if (p.__gated) return true; p.__gated = p.send; p.__read = p.read; const o = p.send.bind(p); const r = p.read.bind(p); window.__held = []; window.__passed = {};
  p.read = (n, a) => (n === 'files.upload_ticket' ? Promise.reject(new Error('no ticket')) : r(n, a));
  p.send = (n, a, x) => {
    if (n !== 'attachment.upload') return o(n, a, x);
    if (a.upload_id) { const k = a.upload_id; window.__passed[k] = (window.__passed[k] ?? 0); if (window.__passed[k] < ${pass}) { window.__passed[k]++; return o(n, a, x); } }
    let res; const answer = new Promise((r2) => (res = r2));
    window.__held.push({ name: a.name ?? null, piece: !!a.upload_id, go: (ok) => (ok ? o(n, a, x).answer.then(res) : res({ ok: false, reason: ${J(REFUSED)} })) });
    return { id: 'held', answer };
  };
  return true; })()`;
const answer = (name, ok) => `(() => { const i = window.__held.findIndex((h) => h.name === ${J(name)}); if (i < 0) return false; const [h] = window.__held.splice(i, 1); h.go(${ok}); return true; })()`;

/**
 * A picture of an invoice header (drawn here, in the page's own canvas) and, given its bytes, a PDF, pasted into the
 * words after `words`. Each a real file of a real size.
 */
const PASTE = (words, pdfBytes) => `(async () => {
  const c = document.createElement('canvas'); c.width = 640; c.height = 400; const g = c.getContext('2d');
  g.fillStyle = '#f4f1ea'; g.fillRect(0, 0, 640, 400); g.fillStyle = '#1d1b18'; g.fillRect(0, 0, 640, 96); g.fillStyle = '#f4f1ea'; g.font = '600 34px sans-serif'; g.fillText('INVOICE', 40, 62);
  g.font = '16px sans-serif'; g.fillStyle = '#5c574f'; ['Bill to  Northwind Ltd', 'Invoice  INV-2026-0312', 'Due  April 14, 2026'].forEach((t, i) => g.fillText(t, 40, 120 + i * 26));
  g.fillStyle = '#d9d3c7'; for (let i = 0; i < 5; i++) g.fillRect(40, 220 + i * 30, 560, 1);
  g.fillStyle = '#1d1b18'; g.font = '600 22px sans-serif'; g.fillText('Total  $12,480.00', 380, 372);
  const png = await new Promise((r) => c.toBlob(r, 'image/png'));
  const pdf = ${pdfBytes} ? new Uint8Array(${pdfBytes}) : null; if (pdf) pdf.set([37, 80, 68, 70, 45, 49, 46, 52]);
  const t = document.querySelector('#msg'); t.focus(); t.value = ${J(words)}; t.dispatchEvent(new InputEvent('input', { bubbles: true }));
  const r = document.createRange(); r.selectNodeContents(t); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  const d = new DataTransfer(); d.items.add(new File([png], 'invoice-header.png', { type: 'image/png' })); if (pdf) d.items.add(new File([pdf], 'march-invoices.pdf', { type: 'application/pdf' }));
  t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
  return true;
})()`;

const toEnd = () => app.run(`new Promise((r) => { const m = document.querySelector('.th .msgs'); if (m) m.scrollTop = m.scrollHeight; requestAnimationFrame(() => requestAnimationFrame(() => r(true))); })`);

const PROBE = `(() => {
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { left: Math.round(b.left), right: Math.round(b.right), top: Math.round(b.top), bottom: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height) }; };
  const host = document.querySelector('.th .msgs .me-up') ?? document.querySelector('.cmp-up');
  const acts = host ? [...host.querySelectorAll('.me-up-act button')].map((b) => ({ label: b.textContent.trim() || b.getAttribute('aria-label'), ...r(b) })) : [];
  const strip = document.querySelector('.cmp > .cmp-up');
  const comp = strip ? strip.parentElement.querySelector(':scope > form.comp') : null;
  return {
    host: host?.className ?? null,
    box: r(host),
    strip: strip && comp ? { strip: r(strip), comp: r(comp), radius: [getComputedStyle(strip).borderTopLeftRadius, getComputedStyle(strip).borderBottomLeftRadius, getComputedStyle(comp).borderTopLeftRadius] } : null,
    retryPill: r(host?.querySelector('.me-up-retry-in')),
    thumbs: host ? [...host.querySelectorAll('.up-ch')].map((c) => [c.querySelector('.echt')?.textContent, !!c.querySelector('img.icth')]) : [],
    status: host?.querySelector('.me-up-st')?.textContent.trim() ?? null,
    bar: host ? { fill: host.querySelector('.me-up-fill')?.style.width ?? '', cls: host.querySelector('.me-up-bar')?.className ?? '' } : null,
    acts,
    overflowX: document.documentElement.scrollWidth > innerWidth,
    live: document.querySelectorAll(':is(#msg, .th-foot) :is([aria-live]:not([aria-live=off]), [role=status], [role=alert], [role=log], output)').length,
    composer: document.querySelector('#msg')?.value ?? null,
    width: innerWidth,
  };
})()`;

let running = null;
let calm = null;
for (const s of SHOTS) {
  const f = s.frame;
  let thread = null;
  if (s.play === "queue") {
    thread = pick(runs);
    if (!thread) thread = running ??= await runningThread();
  } else if (s.play !== "new") {
    // At rest, and with nothing open after its last message (an ask's card, a live tail): the bubble is the last thing in
    // it, as a send in such a thread draws it. The one found is kept for the next shots while it stays so.
    const order = [...(calm ? [calm] : []), ...CANDIDATES.filter((id) => id !== calm)];
    for (const id of order) {
      if (!atRest(rowOf(id))) continue;
      await open(f, s.mode, { project: rowOf(id)?.project ?? project, screen: { kind: "thread", id } });
      const calmNow = `!document.querySelector('.th .msgs article.ask:not(.ans), .th .msgs .live') && !${J(["running", "queued"])}.includes(__pill.the().row('thread', ${J(id)})?.state)`;
      if ((await app.run(calmNow)) && (await sleep(3000), await app.run(calmNow))) {
        thread = calm = id;
        break;
      }
    }
    thread ??= CANDIDATES[0];
  }
  const tRow = thread ? rowOf(thread) : null;
  console.log(`thread ${s.file} ${thread} ${tRow?.title ?? ""} ${tRow?.state ?? ""}`);
  let screen = { project: tRow?.project ?? project, screen: { kind: "thread", id: thread } };
  if (s.play === "new") screen = { project, screen: { kind: "new" } };
  await open(f, s.mode, screen);
  // Nothing drawn live at the thread's end (a turn's tail settling) for a picture of the bubble as the last thing in it.
  if (s.play === "uploading" || s.play === "failed") await app.until(`!document.querySelector('.th .msgs .live')`, 30_000).catch(() => {});
  if (s.play === "queue") await app.until(`[...document.querySelectorAll('.comp .sendc > button.btn')].some((b) => b.textContent.trim() === 'Queue')`, 90_000);
  await app.run(GATE(s.pass ?? 0));
  await app.run(PASTE(s.play === "queue" ? QUEUED : s.play === "new" ? NEW : WORDS, s.pdf));
  // The picture (and a PDF sent whole) held at the hub's door; a PDF in pieces with its first `pass` kept and one held.
  const files = s.pdf ? 2 : 1;
  await app.until(`window.__held.filter((h) => !h.piece).length === ${s.pass ? 1 : files} && ${s.pass ? `window.__held.some((h) => h.piece)` : "true"}`, 30_000);
  if (s.play === "queue") await app.until(`(() => { const b = [...document.querySelectorAll('.comp .sendc > button.btn')].find((x) => x.textContent.trim() === 'Queue'); if (!b) return false; b.click(); return true; })()`, 90_000);
  else await app.run(`(document.querySelector('form.comp').requestSubmit(), true)`);
  await app.until(`!!document.querySelector('.th .msgs .me-up, .cmp-up .cmp-up-i')`, 10_000);
  if (s.play === "failed") {
    await app.run(answer("invoice-header.png", true));
    await app.run(answer("march-invoices.pdf", false));
    await app.until(`document.querySelector('[data-up]')?.dataset.phase === 'error'`, 15_000);
  } else if (s.pass) {
    // The pieces the hub kept are answered: the percent their bytes make shows.
    await app.until(`/\\d+%/.test(document.querySelector('[data-up] .me-up-st')?.textContent ?? '')`, 30_000);
  }
  // The field blurred, so no caret blinks in the picture; the thread at its end.
  await app.run(`(document.activeElement?.blur?.(), true)`);
  await toEnd();
  await sleep(400);
  const probe = await app.run(PROBE);
  const g = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, `${s.file}.png`), Buffer.from(g.data, "base64"));
  const fails = [];
  if (probe.overflowX) fails.push("sideways scroll");
  if (probe.live) fails.push(`${probe.live} live regions in the words or the foot`);
  if (probe.composer) fails.push("the composer did not empty");
  if (f.finger) for (const a of probe.acts) if (a.w < 44 || a.h < 44) fails.push(`${a.label} is ${a.w}x${a.h} under a finger`);
  if (!f.finger) for (const a of probe.acts) if (a.h < 28 || a.h > 32) fails.push(`${a.label} is ${a.h}px tall with a mouse`);
  if (f.finger && probe.retryPill && (probe.retryPill.h < 30 || probe.retryPill.h > 32)) fails.push(`the Retry pill is ${probe.retryPill.h}px tall under a finger`);
  if (probe.strip) {
    const { strip: a, comp: c } = probe.strip;
    if (Math.abs(a.left - c.left) > 1 || Math.abs(a.right - c.right) > 1) fails.push(`the strip is not as wide as the composer: ${J([a.left, a.right])} vs ${J([c.left, c.right])}`);
    if (Math.abs(c.top - a.bottom - 8) > 1) fails.push(`the strip is ${c.top - a.bottom}px above the composer, not 8`);
  }
  for (const [name, pic] of probe.thumbs) if (/\.png$/.test(name ?? "") && !pic) fails.push(`${name} drawn without its picture`);
  if (s.pass && !/\d+%/.test(probe.status ?? "")) fails.push(`no percent: ${probe.status}`);
  if (s.play === "uploading" && !s.pdf && (probe.status !== "Uploading" || !/indet/.test(probe.bar?.cls ?? ""))) fails.push(`a picture alone is not Uploading with the sliding hairline: ${probe.status} ${probe.bar?.cls}`);
  for (const x of fails) manifest.fails.push(`FAIL ${s.file}: ${x}`), console.log(`FAIL ${s.file}: ${x}`);
  manifest.shots.push({ file: `${s.file}.png`, frame: f.name, mode: s.mode, play: s.play, probe });
  console.log(`shot ${s.file} ${J(probe)}`);
  // Clean for the next: what waits is cancelled, what is held let go.
  await app.run(`(() => { for (const b of document.querySelectorAll('.me-up-x')) b.click(); const p = __pill.the(); if (p.__gated) (p.send = p.__gated, delete p.__gated); if (p.__read) (p.read = p.__read, delete p.__read); for (const h of window.__held ?? []) h.go(true); window.__held = []; return true; })()`);
  await sleep(300);
}
if (running) await app.run(`__pill.the().send("thread.interrupt", { thread: ${J(running)} }).answer`).catch(() => {});
writeFileSync(join(OUT, "manifest.json"), J(manifest, null, 2));
await app.close();
console.log(`${manifest.shots.length} shots, ${manifest.fails.length} fails, in ${OUT}`);
process.exit(manifest.fails.length ? 1 : 0);
