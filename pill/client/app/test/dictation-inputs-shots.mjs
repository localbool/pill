#!/usr/bin/env node
// Pictures of every voice input besides the composer while its member speaks (waves/active #32206), for the UI Quality
// Gate's look by eye (layer 3): an ask's comment on its card, a card's answer in words,
// an Inbox ask's comment and answer in words, a note on a page an ask brings, the cite box on a selection and a
// notice's comment in the Inbox's sheet, each recording (a stand-in voice, the same every run) and being written down.
// At the desktop (1440x900, a mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger), each in Dark (ink)
// and Light (paper). Not a test: each shot's layout is read and written beside it (manifest.json), and what the spec
// forbids is said as FAIL lines (exit 1 if any): a sideways scroll, a bar's button under 44px under a finger, anything
// of the field showing through the bar, "Transcribing…" past the bar's middle, a mid-dot, an outline on the focus, a
// row that changes height as the recording starts (a one-line field) or falls below its field's own height (a field
// of more lines, whose row of buttons folds away), a notice's bar with no field ground under it, and (under a mouse) a
// Cancel with no hover ground.
//
//   CHROME=/path/to/chrome node test/dictation-inputs-shots.mjs --out /tmp/dict-inputs [--only desktop,phone] [--q 70]
//
// Each shot is a WebP of the window (`<frame>-<look>-<field>-<phase>.webp`) and one cropped round the field
// (`….crop.webp`).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openApp } from "./browser.mjs";
import * as L from "./dictation-inputs-lib.mjs";

const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/dict-inputs");
const ONLY = arg("--only", "").split(",").filter(Boolean);
const Q = Number(arg("--q", "70"));
mkdirSync(OUT, { recursive: true });
const { J, sleep } = L;

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((f) => !ONLY.length || ONLY.includes(f.name));
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];
const manifest = { shots: [], fails: [], notes: [] };
const fail = (what) => (manifest.fails.push(what), console.log(`FAIL ${what}`));

/**
 * The fields of one line: the row keeps its height (within 2px) as the bar takes it, but for two things the bar must:
 * under a finger it is never under 44 (a field drawn smaller grows to it), and words typed past one line fold to the
 * bar's one row, as the composer's do (never under the row's own one-line height). The others (more lines) keep at
 * least their field's own height; only their row of buttons folds.
 */
const ONE_LINE = new Set(["ask-comment", "card-words", "inbox-comment", "inbox-words", "cite"]);
/** Held to the pixel whatever the field holds: a notice's comment (its bar lies in the field's own ground, its height
 *  kept). */
const STILL = new Set(["notice-comment"]);
const keepsHeight = (name, finger, h) => {
  if (STILL.has(name)) return Math.abs(h.delta) <= 2;
  if (!ONE_LINE.has(name)) return h.rec >= h.field - 2;
  if (Math.abs(h.delta) <= 2) return true;
  if (finger && h.rec === 44 && h.idle < 44) return true;
  return h.idle > 48 && h.rec >= (finger ? 44 : 40);
};
/** The fields, each opened as a member opens it; `close` puts it back as it was (nothing answered, nothing sent). */
const FIELDS = [
  { name: "ask-comment", open: (app, s) => L.openNote(app, s), draft: "Hold it under the launch name" },
  { name: "card-words", open: (app, s) => L.openWords(app, s), draft: "Courtesy waiver" },
  { name: "inbox-comment", open: (app, s) => L.openInboxField(app, s, false), draft: "After lunch" },
  { name: "inbox-words", open: (app, s) => L.openInboxField(app, s, true), draft: "Release 7" },
  { name: "page-note", open: (app) => L.openPageNote(app), draft: "Which 11 runs", close: (app) => L.escape(app) },
  { name: "cite", open: (app) => L.openCite(app), draft: "why this", close: (app) => L.escape(app) },
  { name: "notice-comment", open: (app, s) => L.openNotice(app, s), draft: "Split by region", close: (app) => L.escape(app) },
];

for (const f of FRAMES) {
  const app = await openApp({ width: f.width, height: f.height, hover: !f.finger, threads: 1 });
  try {
    if (f.finger) await L.finger(app);
    const s = L.seedAsks(app, f.name);
    for (const [mode, look] of MODES) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .main') && (document.documentElement.dataset.mode ?? 'ink') === ${J(mode)}`, 30_000);
      await L.settle(app, `__pill.dictation.levels("demo")`);
      for (const field of FIELDS) {
        const tag = `${f.name}-${look}-${field.name}`;
        try {
          const at = await field.open(app, s);
          await app.run(`${at.field}.focus()`);
          await app.run(L.typeInto(at.field, field.draft));
          await app.run(L.intoView(at.host));
          await sleep(300);
          // Its height before the bar: the row's, and the field's own.
          const idle = await app.run(`(() => { const h = ${at.host}.getBoundingClientRect().height; const f = ${at.field}.getBoundingClientRect().height; return { host: Math.round(h * 10) / 10, field: Math.round(f * 10) / 10 }; })()`);
          for (const phase of ["recording", "working"]) {
            if (phase === "recording") await L.stage(app, at.mic ?? at.host, "recording");
            else await app.run(`${at.host}.querySelector('.vcb .vcb-done').click()`);
            await app.until(`${at.host}?.querySelector('.vcb')?.dataset.voicePhase === ${J(phase)}`, 8_000);
            // In view again before it is taken: a thread that follows its newest row may have scrolled the field away.
            await app.run(L.intoView(at.host));
            await sleep(phase === "recording" ? 900 : 400);
            const p = await app.run(L.probe(at.host, at.field));
            const vh = await app.run(`innerHeight`);
            const name = `${tag}-${phase}`;
            const hRec = await app.run(`Math.round(${at.host}.getBoundingClientRect().height * 10) / 10`);
            p.height = { idle: idle.host, field: idle.field, rec: hRec, delta: Math.round((hRec - idle.host) * 10) / 10 };
            // A notice's bar in the field's own well: its ground and its corners.
            if (field.name === "notice-comment") p.well = await app.run(`(() => { const c = getComputedStyle(${at.host}); return { bg: c.backgroundColor, radius: c.borderTopLeftRadius, border: c.borderTopWidth + ' ' + c.borderTopStyle }; })()`);
            // Under a mouse, Cancel's hover ground (the pointer put back after).
            if (!f.finger && phase === "recording") {
              const cancel = `${at.host}.querySelector('.vcb .vcb-cancel')`;
              await L.hover(app, cancel);
              await sleep(200);
              p.cancelHover = await app.run(`getComputedStyle(${cancel}).backgroundColor`);
              await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
              await sleep(150);
            }
            // Nothing of the page over the bar or, for the cite box, over its quote: what a press there would reach.
            p.occluded = await app.run(`(() => {
              const h = ${at.host};
              const own = ${field.name === "cite" ? `document.querySelector('.slm')` : "h"};
              const pts = [];
              const at = (e, name) => { if (!e) return; const r = e.getBoundingClientRect(); if (r.width && r.height) pts.push([name, r.left + r.width / 2, r.top + r.height / 2]); };
              at(h?.querySelector('.vcb .vcb-cancel'), 'cancel');
              at(h?.querySelector('.vcb .vcb-mid'), 'middle');
              at(h?.querySelector('.vcb .vcb-done'), 'done');
              ${field.name === "cite" ? `at(document.querySelector('.slm .ctq'), 'quote');` : ""}
              return pts.filter(([, x, y]) => { const t = document.elementFromPoint(x, y); return !t || !own || !own.contains(t); }).map(([n, x, y]) => { const t = document.elementFromPoint(x, y); return n + ':' + (t ? (t.className || t.tagName) : 'none'); });
            })()`);
            const clear = (c) => !c || c === "transparent" || /rgba\([^)]*,\s*0\)$/.test(c);
            const checks = [
              [p.rec, "the field's row is taken over"],
              [p.field && p.fieldHidden && p.value === field.draft, "the field kept, hidden, with its words"],
              [p.docHScroll <= 0, `no sideways scroll (${p.docHScroll})`],
              [p.overlap.length === 0, `nothing shows through the bar (${J(p.overlap)})`],
              [!p.midDot, "no mid-dot"],
              [!p.outline, "no outline on the focus"],
              [p.bar && p.bar.w >= (f.name === "phone" ? 150 : 200), `the bar has room (${p.bar?.w})`],
              [p.bar && p.host && p.bar.x >= p.host.x - 1 && p.bar.r <= p.host.r + 1, "the bar inside its field"],
              [p.bar && p.bar.y >= 0 && p.bar.b <= vh, `the bar in the window's view (${p.bar?.y}..${p.bar?.b} of ${vh})`],
              [p.midOverflow === "hidden", "the middle keeps its word"],
              [!f.finger || (p.cancel?.w >= 44 && p.cancel?.h >= 44 && p.done?.w >= 44 && p.done?.h >= 44), `44px Cancel and Done under a finger (${J([p.cancel, p.done])})`],
              [phase !== "recording" || p.inked > 50, `the wave is drawn (${p.inked})`],
              [phase !== "recording" || /^0:0\d$/.test(p.time ?? ""), `the time runs (${p.time})`],
              [phase !== "working" || (p.status === "Transcribing…" && p.statusInside), `Transcribing… inside the middle (${p.status}, ${p.statusInside})`],
              [keepsHeight(field.name, f.finger, p.height), `the row keeps its height (${J(p.height)})`],
              [p.occluded.length === 0, `nothing of the page over the bar${field.name === "cite" ? " or the quote" : ""} (${J(p.occluded)})`],
              [field.name !== "notice-comment" || (!clear(p.well?.bg) && parseFloat(p.well?.radius) > 0), `the notice's bar sits in the field's well (${J(p.well)})`],
              [f.finger || phase !== "recording" || !clear(p.cancelHover), `Cancel has a hover ground (${p.cancelHover})`],
            ];
            for (const [ok, what] of checks) if (!ok) fail(`${name}: ${what}`);
            // The window, and the field cropped with room round it.
            const g = await app.send("Page.captureScreenshot", { format: "webp", quality: Q });
            writeFileSync(join(OUT, `${name}.webp`), Buffer.from(g.data, "base64"));
            const r = await app.run(`(() => { const b = ${at.host}.getBoundingClientRect(); const x = Math.max(0, b.left - 48), y = Math.max(0, b.top - 96); return { x: x + scrollX, y: y + scrollY, width: Math.min(innerWidth, b.right + 48) - x, height: Math.min(innerHeight, b.bottom + 72) - y, scale: 1 }; })()`);
            if (r.width > 0 && r.height > 0) {
              const c = await app.send("Page.captureScreenshot", { format: "webp", quality: Q, clip: r });
              writeFileSync(join(OUT, `${name}.crop.webp`), Buffer.from(c.data, "base64"));
            }
            manifest.shots.push({ name, frame: f.name, look, field: field.name, phase, probe: p });
            console.log(`shot ${name} bar=${p.bar?.w}x${p.bar?.h} cancel=${p.cancel?.w}x${p.cancel?.h} done=${p.done?.w}x${p.done?.h} doneBg=${p.doneBg} hscroll=${p.docHScroll} h=${p.height.idle}->${p.height.rec} (field ${p.height.field})${p.well ? ` well=${p.well.bg}/${p.well.radius}` : ""}${p.cancelHover ? ` cancelHover=${p.cancelHover}` : ""} status=${p.status ?? ""}`);
          }
          // Put back: the recording dropped, the field as it was.
          await L.settle(app, `__pill.dictation.stage(null)`);
          await app.until(`!document.querySelector('.vcb')`, 5_000);
          await app.run(L.typeInto(at.field, ""));
          if (field.close) await field.close(app);
          await sleep(200);
        } catch (e) {
          fail(`${tag}: ${String(e?.message ?? e).slice(0, 400)}`);
          await L.settle(app, `__pill.dictation.stage(null)`).catch(() => {});
          await L.escape(app).catch(() => {});
        }
      }
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(OUT, "manifest.json"), J(manifest, null, 2));
// A page to look at them all by eye, with what was measured under each: open index.html from the folder.
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const cell = (sh) => {
  const p = sh.probe;
  const facts = [
    ["height", `${p.height?.idle} → ${p.height?.rec} (field ${p.height?.field})`],
    ["bar", `${p.bar?.w}×${p.bar?.h}`],
    ["Cancel / Done", `${p.cancel?.w}×${p.cancel?.h} / ${p.done?.w}×${p.done?.h}`],
    ["sideways", p.docHScroll],
    ...(p.well ? [["well", `${p.well.bg}, ${p.well.radius}`]] : []),
    ...(p.cancelHover ? [["Cancel hover", p.cancelHover]] : []),
  ];
  const bad = manifest.fails.filter((x) => x.startsWith(`${sh.name}:`));
  return `<figure${bad.length ? ' class="bad"' : ""}><a href="${esc(sh.name)}.webp"><img loading="lazy" src="${esc(sh.name)}.crop.webp" alt="${esc(sh.name)}"></a><figcaption><b>${esc(sh.field)}</b> ${esc(sh.phase)}<dl>${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>${bad.map((x) => `<p>${esc(x)}</p>`).join("")}</figcaption></figure>`;
};
const groups = [...new Set(manifest.shots.map((x) => `${x.frame} ${x.look}`))];
writeFileSync(
  join(OUT, "index.html"),
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Dictation inputs: ${manifest.shots.length} shots, ${manifest.fails.length} fails</title>
<style>body{margin:24px;background:#1b1a18;color:#e9e6e1;font:14px/1.45 system-ui,sans-serif}h1{font-size:18px;font-weight:600}h2{margin:32px 0 12px;font-size:15px;font-weight:600}section{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:16px}figure{margin:0;padding:12px;border-radius:12px;background:#262421}figure.bad{box-shadow:inset 0 0 0 2px #e9e6e1}img{display:block;width:100%;border-radius:8px;background:#000}figcaption{margin-top:8px}dl{display:grid;grid-template-columns:auto 1fr;gap:2px 12px;margin:6px 0 0;color:#b8b3ab;font-variant-numeric:tabular-nums}dt{color:#8f8a82}dd{margin:0}p{margin:6px 0 0}</style>
<h1>Dictation inputs: ${manifest.shots.length} shots, ${manifest.fails.length} fails</h1>${groups
    .map((g) => `<h2>${esc(g)}</h2><section>${manifest.shots.filter((x) => `${x.frame} ${x.look}` === g).map(cell).join("")}</section>`)
    .join("")}`,
);
console.log(`${manifest.shots.length} shots, ${manifest.fails.length} fails -> ${OUT}`);
process.exit(manifest.fails.length ? 1 : 0);
