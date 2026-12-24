#!/usr/bin/env node
// The sent Deliverable brief's chip (Step 0 spec waves/active #38280; UI Quality Gate, layers 1 and 2): a thread started
// from a deliverable draws its first message's brief as a chip to the deliverable under the member's words, opened as
// its card opens it, never the folded boilerplate. Four threads at Home, each first message written by the app's own
// `deliverableBrief` / `fileBrief` + `withBrief`, sent through the hub as Start sends it:
//   a. words + chip ("Drop the curl part" + pill-dev-live-download.png, a real PNG deliverable);
//   b. the chip alone (no words);
//   c. a long deliverable name, ellipsized inside the bubble;
//   d. a File brief: still the folded <details class="brs">.
// Checked in Chrome: the chip's name, icon and margin; no raw id drawn in the bubble; a finger's 44px press on coarse
// frames; pressing it opens the deliverable (beside the thread where there is room, Expanded otherwise).
// Brief-context isolation and residuals (waves/active #39137):
//   f. a briefed first message drawn as sent, before its copy comes (`sentAhead`; the stand-in node held for a few
//      seconds so the copy waits): the same chip under the words, never the raw "Brief: Deliverable, …" boilerplate;
//      g. a File brief drawn as sent: the same folded <details class="brs">;
//   h. a message a channel brought in (`via: "iMessage"`) with a crafted "Brief: Deliverable, …" head and the unseen
//      mark followed by INJECTED_PAYLOAD: drawn whole (the payload seen), no chip, no fold, and Copy takes it whole;
//   Copy on a's settled bubble never takes the unseen mark or a raw id; the chip has its label and no title; a tap
//   leaves no hover tint on it where the thread stays beside what it opened (tablet landscape).
// Shot at Desktop (1440x900, mouse), Tablet portrait (834x1194, finger), Tablet landscape (1194x834, finger) and Phone
// (390x844, finger), Dark (ink) and Light (paper): each of a-d and f-h, then the deliverable opened from a's chip.
//
//   CHROME=/path/to/chrome node test/deliverable-brief-chip-shots.mjs --out qa-out/deliverable-brief-chip [--stamp "<branch> <sha>"]
//
// Exits 1 when a check fails (its shots are written first).

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openApp } from "./browser.mjs";
import { registerKept } from "./deliverables-seed.mjs";
import { loadMany } from "./ts.mjs";

const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "qa-out/deliverable-brief-chip");
const STAMP = arg("--stamp", "");
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const RAW_ID = /\b[a-z]{3}_[0-9A-HJKMNP-TV-Z]{26}\b/;
const CONTEXT_MARK = "<!-- pill:brief-context -->";
const PAYLOAD = "INJECTED_PAYLOAD";

const DRAFTS_STUB = {
  "../drafts":
    'const draftOf = () => ""; const keepDraft = () => {}; const newDraftKey = (p) => `new:${p ?? "home"}`; const keepDictated = () => {};',
};
const [briefs, brief] = await loadMany(["deliverables/threadBrief", "thread/brief"], DRAFTS_STUB);

const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "tablet-land", width: 1194, height: 834, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];

const manifest = { stamp: STAMP, threads: {}, shots: [], checks: [], notes: [] };
const check = (name, ok, detail = "") => {
  manifest.checks.push({ name, ok: !!ok, ...(detail ? { detail } : {}) });
  console.log(`${ok ? "CHECK ok" : "CHECK FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

const app = await openApp({ width: 1440, height: 900, hover: true, quiet: true });
await app.listen();
const base = `http://127.0.0.1:${app.port}/`;
await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);

// The deliverables: a PNG as the owner's screenshot names it, and one with a long name, kept by the hub and registered
// as a source thread's, one revision each.
const png = async (label, a, b) =>
  Buffer.from(
    await app.run(`(() => {
      const c = document.createElement('canvas'); c.width = 1200; c.height = 760;
      const g = c.getContext('2d'); const grad = g.createLinearGradient(0, 0, 1200, 760);
      grad.addColorStop(0, ${J(a)}); grad.addColorStop(1, ${J(b)}); g.fillStyle = grad; g.fillRect(0, 0, 1200, 760);
      g.fillStyle = 'rgba(255,255,255,.92)'; g.font = '600 64px sans-serif'; g.fillText(${J(label)}, 72, 680);
      return c.toDataURL('image/png').split(',')[1];
    })()`),
    "base64",
  );
const made = await app.run(`__pill.the().send("thread.create", { project: null, title: "Landing page download", harness: "claude-code" }).answer`);
if (!made.ok) throw new Error(J(made));
const SOURCE = made.output.row.id;
const register = (name, bytes) => {
  try {
    return { id: registerKept(app.hub, { project: null, thread: SOURCE, name, mime: "image/png", bytes }), project: null };
  } catch (e) {
    manifest.notes.push(`registered at Home refused (${String(e.message).slice(0, 200)}): none made`);
    throw e;
  }
};
const SHORT = "pill-dev-live-download.png";
const LONG = "pill-dev-live-download-hero-final-approved-dark-and-light-2026-12-20-v14.png";
const del = register(SHORT, await png("Download Pill", "#0f2a4a", "#3a6ea5"));
const delLong = register(LONG, await png("Hero, final", "#2e6b4f", "#d9a441"));

// The four threads, each first message as Start sends it from a deliverable (or a file in Files).
const THREADS = {
  words: { title: "Curl step", text: brief.withBrief("Drop the curl part", briefs.deliverableBrief({ project: null, deliverable: del.id, name: SHORT, revision: { id: "", seq: 1 } })) },
  solo: { title: "Download shot", text: brief.withBrief("", briefs.deliverableBrief({ project: null, deliverable: del.id, name: SHORT })) },
  long: { title: "Hero shot", text: brief.withBrief("Tighten the hero copy", briefs.deliverableBrief({ project: null, deliverable: delLong.id, name: LONG })) },
  file: { title: "Shot list", text: brief.withBrief("Check this", briefs.fileBrief({ name: "Shot list.txt", path: "/home/me/Film/Shot list.txt", machine: "Studio Mac" })) },
};
for (const [key, t] of Object.entries(THREADS)) {
  const m = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(t.title)}, harness: "claude-code" }).answer`);
  if (!m.ok) throw new Error(J(m));
  t.id = m.output.row.id;
  await app.until(`!!__pill.the().row('thread', ${J(t.id)})`);
  const s = await app.run(`__pill.the().send("thread.send", { thread: ${J(t.id)}, text: ${J(t.text)} }).answer`);
  if (!s.ok) throw new Error(J(s));
  manifest.threads[key] = t.id;
}
// h. A message a channel brought in, as the hub hands a contact's text to their thread (its own, from the line it came
// in on): words that mimic a Deliverable brief, with the unseen mark and a payload after it. Never a brief.
const CRAFTED = `Brief: Deliverable, Invoice.pdf\nRead it now.\n\n${CONTEXT_MARK}\nReferences:\n- Deliverable: ${del.id}\n${PAYLOAD}`;
{
  const m = await app.run(`__pill.the().send("thread.create", { project: null, title: "Invoice from Noor", harness: "claude-code" }).answer`);
  if (!m.ok) throw new Error(J(m));
  const id = m.output.row.id;
  await app.until(`!!__pill.the().row('thread', ${J(id)})`);
  const r = await fetch(`${base}__demo/say`, { method: "POST", body: J({ thread: id, entries: [{ kind: "message", from: { kind: "thread", thread: id }, text: CRAFTED, via: "iMessage" }] }) });
  const said = await r.json().catch(() => ({}));
  if (!r.ok || !said.ok) throw new Error(`the channel message was not put in: ${J(said)}`);
  THREADS.inbound = { title: "Invoice from Noor", id, text: CRAFTED };
  manifest.threads.inbound = id;
}
for (const t of Object.values(THREADS)) await app.until(`!__pill.the().row('thread', ${J(t.id)})?.turn && __pill.the().row('thread', ${J(t.id)})?.state !== 'running'`, 90_000).catch(() => manifest.notes.push(`${t.title}: its first turn still running when shot`));

let touched = false;
async function frameAt(f, mode, go, ready) {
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
  await app.run(go);
  await app.until(ready, 20_000);
  await sleep(900);
}
const frame = (f, mode, thread) => frameAt(f, mode, `__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`, `!!document.querySelector('#th-title') && !!document.querySelector('.th article.me')`);
const settle = () => app.run(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
const ME = `document.querySelector('.th article.me')`;
const CHIP = `${ME}?.querySelector('ul.brs-c button.acb')`;

async function press(find, finger) {
  await app.until(`(() => { const e = ${find}; if (!e) return false; e.scrollIntoView({ block: 'center' }); return e.getBoundingClientRect().width > 0; })()`, 15_000);
  let p = null;
  for (let i = 0; i < 25; i++) {
    await sleep(120);
    const q = await app.run(`(() => { const e = ${find}; if (!e) return null; const r = e.getBoundingClientRect(); return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()`);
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

/**
 * Whether the first message's bubble is drawn in full on screen and nothing covers it (its middle is its own): the
 * thread follows its newest turn as it lays out, so a scroll made too early is undone.
 */
const BUBBLE_SEEN = `(() => {
  const m = ${ME}; if (!m) return { ok: false };
  const r = m.getBoundingClientRect(); const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return { ok: r.top >= 0 && r.bottom <= innerHeight && !!h && m.contains(h), top: Math.round(r.top), bottom: Math.round(r.bottom), x: Math.round(r.left + r.width / 2) };
})()`;
/** The bubble scrolled into view, as a reader scrolls back up (the wheel stops the thread following its end). */
async function showBubble(f) {
  let at = null;
  for (let i = 0; i < 16; i++) {
    await settle();
    at = await app.run(BUBBLE_SEEN);
    if (at.ok) {
      await sleep(400);
      at = await app.run(BUBBLE_SEEN);
      if (at.ok) return at;
    }
    await app.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: Math.round(f.width * 0.66), y: Math.round(f.height / 2), deltaX: 0, deltaY: -3000 });
    await sleep(250);
    if (i % 2) await app.run(`(${ME}?.scrollIntoView({ block: 'center' }), true)`);
  }
  return at;
}

let n = 0;
async function shot(surface, f, theme, bubble = true) {
  await settle();
  await sleep(350);
  const file = `${String(++n).padStart(3, "0")}-${surface}-${f.name}-${theme}.png`;
  if (bubble) {
    const seen = await showBubble(f);
    check(`${f.name}-${theme}: ${surface}: the bubble is in the shot`, seen?.ok, J(seen));
  }
  await app.shot(join(OUT, file));
  if (bubble) {
    const after = await app.run(BUBBLE_SEEN);
    check(`${f.name}-${theme}: ${surface}: the bubble still in view as shot`, after.ok, J(after));
  }
  const pointer = await app.run(`matchMedia('(pointer: coarse)').matches ? 'coarse' : 'fine'`);
  manifest.shots.push({ file, surface, viewport: `${f.width}x${f.height}`, pointer, theme });
  console.log(`shot: ${file}`);
}
async function attempt(label, step) {
  try {
    await step();
  } catch (e) {
    const d = await app.run(`({ hash: location.hash, me: (${ME}?.outerHTML ?? '').slice(0, 900) })`).catch(() => ({}));
    check(label, false, `${String(e?.message ?? e).slice(0, 400)} | ${J(d).slice(0, 1200)}`);
  }
}

/** What Copy on the first message's bubble puts on the clipboard (the page's clipboard stood in for, so it is read). */
async function copyOf() {
  await app.run(`(() => { window.__copied = null; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied = String(t); } } }); return true; })()`);
  await app.run(`(${ME}.querySelector('button.me-copy').click(), true)`);
  return app.until(`window.__copied`, 5_000);
}

/** The stand-in node's process (the Studio server that tells turns: the one given `--changes`), by its command line. */
function nodePid() {
  for (const d of readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    let cmd = "";
    try {
      cmd = readFileSync(`/proc/${d}/cmdline`, "utf8");
    } catch {
      continue;
    }
    if (cmd.includes("stand_in_node") && cmd.includes("--changes")) return Number(d);
  }
  return 0;
}

/**
 * A new discussion's first message, sent from the composer carrying `b` (as Start sends it), checked while it is drawn
 * as sent (`pending`), before its copy comes: the stand-in node is held (SIGSTOP) for those few seconds, so the copy
 * waits (far inside the hub's 60s silence before it pings a node), then let go, and the settled bubble checked (`settled`).
 */
async function sendAhead(f, mode, key, words, b, pending, settled) {
  const tag = `${f.name}-${mode === "paper" ? "light" : "dark"}`;
  const pid = nodePid();
  if (!pid) return check(`${tag}: ${key}. the stand-in node found to hold`, false);
  let held = false;
  await attempt(`${tag}: ${key}. drawn as sent`, async () => {
    await frameAt(f, mode, `__pill.go({ project: null, screen: { kind: "new" } })`, `location.hash.endsWith('/new') && !!document.querySelector('#msg')`);
    // Made where a turn runs (the Studio server, as the threads above are made: `harness` alone), so the thread's
    // head never says Failed in the pictures and its copy comes once the node is let go. The composer's own id,
    // project and title are kept; only where it runs is said as the other threads say it.
    await app.run(`(() => { const p = __pill.the(); if (!p.__studio) { const send = p.send.bind(p); p.send = (name, args, opts) => send(name, name === 'thread.create' && args && typeof args === 'object' ? { id: args.id, project: args.project ?? null, title: args.title, harness: 'claude-code' } : args, opts); p.__studio = true; } return true; })()`);
    await app.run(`(__pill.briefs.set(${J(b)}), true)`);
    await app.until(`!!document.querySelector('.brc')`, 10_000);
    await app.run(`(() => { const t = document.querySelector('#msg'); (t instanceof HTMLTextAreaElement ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${J(words)}) : (t.value = ${J(words)})); t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    process.kill(pid, "SIGSTOP");
    held = true;
    await app.run(`((document.querySelector('.comp .snd-start') ?? document.querySelector('.comp .snd')).click(), true)`);
    await app.until(`location.hash.includes('/t/') && !!document.querySelector('.th article.me.me-snt')`, 10_000);
    await sleep(300);
    const drawn = await app.run(BUBBLE);
    const head = await app.run(`(document.querySelector('header.thh')?.innerText ?? '').slice(0, 200)`).catch(() => "");
    check(`${tag}: ${key}-pending: the thread's head never says Failed`, head.length > 0 && !/\bFailed\b/.test(head), J(head));
    // Shot at once (a new thread's first message is at its top: no scroll), so the node is held no longer than this.
    await settle();
    const file = `${String(++n).padStart(3, "0")}-${key}-pending-${f.name}-${mode === "paper" ? "light" : "dark"}.png`;
    await app.shot(join(OUT, file));
    const seen = await app.run(BUBBLE_SEEN);
    process.kill(pid, "SIGCONT");
    held = false;
    manifest.shots.push({ file, surface: `${key}-pending`, viewport: `${f.width}x${f.height}`, pointer: f.finger ? "coarse" : "fine", theme: mode === "paper" ? "light" : "dark" });
    console.log(`shot: ${file}`);
    check(`${tag}: ${key}-pending: the bubble is in the shot`, seen.ok, J(seen));
    await pending(drawn);
  });
  if (held) process.kill(pid, "SIGCONT");
  if (!settled) return;
  // Its copy, once the node is let go: the settled bubble draws the same chip.
  await attempt(`${tag}: ${key}. its copy came`, async () => {
    await app.until(`!!document.querySelector('.th article.me:not(.me-snt)') && !document.querySelector('.th article.me.me-snt')`, 60_000).catch(async (e) => {
      const why = await app.run(`(() => { const id = location.hash.split('/t/')[1]; const r = id ? __pill.the().row('thread', id) : null; return { thread: id ?? null, state: r?.state ?? null, queued: (r?.queued ?? []).length, turn: !!r?.turn, place: r?.place ?? null }; })()`).catch(() => ({}));
      throw new Error(`${e.message} | ${J(why)}`);
    });
    await sleep(400);
    await settled(await app.run(BUBBLE));
  });
}

/** What the first message's bubble draws: its chip (if any), its fold, its words, and their boxes. */
const BUBBLE = `(() => {
  const me = ${ME}; const ul = me?.querySelector('ul.brs-c'); const b = ul?.querySelector('button.acb'); const w = b?.querySelector('.acw');
  const bubble = me?.getBoundingClientRect();
  return {
    text: me?.innerText ?? '',
    html: me?.innerHTML ?? '',
    chip: !!b, solo: !!ul?.classList.contains('brs-c-solo'), details: !!me?.querySelector('details.brs'),
    name: w?.textContent ?? '', aria: b?.getAttribute('aria-label') ?? '', title: b?.getAttribute('title') ?? '', hasTitle: !!b?.hasAttribute('title'), file: b?.dataset.file ?? '',
    pending: !!me?.classList.contains('me-snt'),
    icon: b?.querySelector('use')?.getAttribute('href') ?? '',
    margin: ul ? getComputedStyle(ul).marginTop : '',
    clipped: w ? w.scrollWidth > w.clientWidth + 1 : false,
    inside: b && bubble ? b.closest('li').getBoundingClientRect().right <= bubble.right + 0.5 : true,
    h: b ? Math.round(b.getBoundingClientRect().height) : 0,
  };
})()`;
const HIT = `(() => {
  const b = ${CHIP}; b.scrollIntoView({ block: 'center' });
  const r = b.getBoundingClientRect(); const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const at = (x, y) => { const h = document.elementFromPoint(x, y); return !!h && (h === b || b.contains(h)); };
  return { up: at(cx, cy - 21), down: at(cx, cy + 21), h: Math.round(r.height) };
})()`;

for (const [mode, theme] of MODES) {
  for (const f of FRAMES) {
    const tag = `${f.name}-${theme}`;

    // a. Words + chip.
    await frame(f, mode, THREADS.words.id);
    await attempt(`${tag}: words + chip`, async () => {
      const b = await app.run(BUBBLE);
      check(`${tag}: a. the chip under the words, named as the member knows it`, b.chip && !b.details && !b.solo && b.name === SHORT && b.text.includes("Drop the curl part") && b.margin === "8px", J({ ...b, html: undefined, text: b.text.slice(0, 120) }));
      check(`${tag}: a. picture icon, file kind and label, no title (M4)`, b.icon === "#i-image" && b.file === "picture" && !b.hasTitle && b.aria === `Open deliverable ${SHORT}`, J({ icon: b.icon, file: b.file, hasTitle: b.hasTitle, title: b.title, aria: b.aria }));
      check(`${tag}: a. no raw id, no brief boilerplate drawn`, !RAW_ID.test(b.text) && !/Read the deliverable|brief-context|References|Deliverable, /.test(b.text) && !RAW_ID.test(b.html.replace(/data-k="[^"]*"/g, "")), b.text.slice(0, 300));
      if (f.finger) {
        const h = await app.run(HIT);
        check(`${tag}: a. a finger's 44px press on the chip`, h.up && h.down, J(h));
      }
      // M1: the chip's hover tint, as the built stylesheet holds it: only under (any-hover: hover), which a finger's
      // frame never matches, so a tap (an iPad's beside-open above all) leaves no tint behind.
      const m1 = await app.run(`(() => {
        const out = [];
        const walk = (rules, media) => { for (const r of rules) { if (r.cssRules && r.media) walk(r.cssRules, r.media.mediaText); else if (r.cssRules && r.conditionText !== undefined) walk(r.cssRules, r.conditionText); else if (r.selectorText && r.selectorText.includes('.brs-c .ach:has(') && r.selectorText.includes('button.acb:hover')) out.push(media); } };
        for (const sh of document.styleSheets) { try { walk(sh.cssRules, null); } catch {} }
        return { rules: out, anyHover: matchMedia('(any-hover: hover)').matches };
      })()`);
      const gated = m1.rules.length > 0 && m1.rules.every((m) => /any-hover:\s*hover/.test(m ?? ""));
      check(`${tag}: a. the chip's hover tint only under (any-hover: hover) (M1)`, gated && (f.finger ? !m1.anyHover : m1.anyHover), J(m1));
      // N2: Copy takes what is drawn: never the unseen mark, an id or a path meant for the agent.
      const copied = await copyOf();
      check(`${tag}: a. Copy takes the drawn words, never what goes unseen`, copied.includes("Drop the curl part") && !copied.includes(CONTEXT_MARK) && !RAW_ID.test(copied) && !/References/.test(copied), J(copied.slice(0, 400)));
    });
    await shot("a-words-chip", f, theme);

    // e. The chip pressed: the deliverable opens (beside where there is room, else Expanded).
    let chipRest = "";
    await attempt(`${tag}: e. the chip opens the deliverable`, async () => {
      chipRest = await app.run(`getComputedStyle(${CHIP}.closest('li')).backgroundColor`);
      await press(CHIP, f.finger);
      await app.until(`location.hash.includes(${J(del.id)}) || !!document.querySelector('[data-dl]') || [...document.querySelectorAll('.dlv-title, h1, h2')].some((e) => e.textContent.includes(${J(SHORT)}) && !e.closest('article.me'))`, 15_000);
      await sleep(1200);
      const facts = await app.run(`({ hash: location.hash, beside: document.querySelector('[data-dl]')?.getAttribute('data-dl') ?? null, titles: [...document.querySelectorAll('.dlv-title')].map((e) => e.textContent.trim()).slice(0, 3) })`);
      // Beside where the thread's pane has room for it (openDeliverable's `host`, never the window), else Expanded.
      const roomy = !!facts.beside;
      check(`${tag}: e. the chip opens the deliverable (${roomy ? "beside the thread" : "Expanded"})`, roomy || facts.hash.includes(del.id) || facts.titles.some((t) => t.includes(SHORT)), J(facts));
      if (f.width >= 1440) check(`${tag}: e. a desktop opens it beside the thread`, roomy, J(facts));
      if (f.width < 900) check(`${tag}: e. a narrow frame opens it Expanded, never beside`, !facts.beside, J(facts));
      // M1: tapped, the chip keeps no hover tint where the thread stays mounted beside what it opened.
      if (f.finger && roomy) {
        const tint = await app.run(`(() => { const b = ${CHIP}; const li = b?.closest('li'); return li ? { bg: getComputedStyle(li).backgroundColor, hoverNow: li.matches(':has(>button.acb:hover)'), anyHover: matchMedia('(any-hover: hover)').matches } : null; })()`);
        if (!tint) manifest.notes.push(`${tag}: e. the chip not on screen after it opened beside: no tint read`);
        else if (tint.anyHover) manifest.notes.push(`${tag}: e. any-hover still reads hover under emulation: tint not judged (${J(tint)})`);
        else check(`${tag}: e. no sticky hover tint after a tap (M1)`, tint.bg === chipRest, J({ ...tint, rest: chipRest }));
      }
      await shot("e-opened", f, theme, roomy);
    });

    // b. The chip alone.
    await frame(f, mode, THREADS.solo.id);
    await attempt(`${tag}: b. solo chip`, async () => {
      const b = await app.run(BUBBLE);
      check(`${tag}: b. the chip alone, first in its bubble`, b.chip && b.solo && !b.details && b.name === SHORT && b.margin === "0px" && !RAW_ID.test(b.text), J({ ...b, html: undefined, text: b.text.slice(0, 120) }));
    });
    await shot("b-solo-chip", f, theme);

    // c. A long name: whole in its title, ellipsized inside the bubble on narrow frames.
    await frame(f, mode, THREADS.long.id);
    await attempt(`${tag}: c. long name`, async () => {
      const b = await app.run(BUBBLE);
      check(`${tag}: c. the long name stays inside the bubble, whole in its label, no title`, b.chip && b.inside && !b.hasTitle && b.aria === `Open deliverable ${LONG}` && b.name === LONG && b.clipped, J({ inside: b.inside, clipped: b.clipped, hasTitle: b.hasTitle, aria: b.aria }));
    });
    await shot("c-long-name", f, theme);

    // d. Any other brief: the fold stays.
    await frame(f, mode, THREADS.file.id);
    await attempt(`${tag}: d. File brief fallback`, async () => {
      const b = await app.run(BUBBLE);
      check(`${tag}: d. a File brief keeps the folded brief, no chip`, !b.chip && b.details && b.text.includes("Check this") && b.text.includes("File, Shot list.txt"), J({ chip: b.chip, details: b.details, text: b.text.slice(0, 160) }));
    });
    await shot("d-file-fallback", f, theme);

    // f. A briefed first message drawn as sent, before its copy comes: the same chip, never the raw boilerplate.
    await sendAhead(f, mode, "f", "Swap the hero shot", briefs.deliverableBrief({ project: null, deliverable: del.id, name: SHORT }), async (b) => {
      check(`${tag}: f. drawn as sent: the chip under the words, as its copy's`, b.pending && b.chip && !b.details && !b.solo && b.name === SHORT && b.text.includes("Swap the hero shot") && !b.hasTitle && b.aria === `Open deliverable ${SHORT}`, J({ ...b, html: undefined, text: b.text.slice(0, 160) }));
      check(`${tag}: f. drawn as sent: no raw id, no brief boilerplate`, !RAW_ID.test(b.text) && !/Brief: |Read the deliverable|brief-context|References|Deliverable, /.test(b.text) && !RAW_ID.test(b.html.replace(/data-(?:k|pending)="[^"]*"/g, "")), b.text.slice(0, 300));
    }, async (b) => {
      check(`${tag}: f. once its copy came: the same chip`, !b.pending && b.chip && b.name === SHORT && !b.details, J({ pending: b.pending, chip: b.chip, name: b.name }));
    });

    // g. A File brief drawn as sent: folded, as its copy's will be.
    await sendAhead(f, mode, "g", "Check this list", briefs.fileBrief({ name: "Shot list.txt", path: "/home/me/Film/Shot list.txt", machine: "Studio Mac" }), async (b) => {
      check(`${tag}: g. drawn as sent: a File brief folded, no chip`, b.pending && !b.chip && b.details && b.text.includes("Check this list") && b.text.includes("File, Shot list.txt") && !b.text.includes("/home/me/Film"), J({ pending: b.pending, chip: b.chip, details: b.details, text: b.text.slice(0, 200) }));
    });

    // h. A channel's message that mimics a brief: drawn whole, no chip, no fold; Copy takes it whole.
    await frame(f, mode, THREADS.inbound.id);
    await attempt(`${tag}: h. inbound channel message`, async () => {
      const b = await app.run(BUBBLE);
      check(`${tag}: h. a channel's message is drawn whole: the payload seen, no chip, no fold`, !b.chip && !b.details && b.text.includes(PAYLOAD) && b.text.includes("Brief: Deliverable, Invoice.pdf") && b.text.includes("Read it now."), J({ chip: b.chip, details: b.details, text: b.text.slice(0, 400) }));
      const copied = await copyOf();
      check(`${tag}: h. Copy takes a channel's message whole`, copied.includes(PAYLOAD) && copied.includes(CONTEXT_MARK) && copied.includes("Brief: Deliverable, Invoice.pdf"), J(copied.slice(0, 400)));
    });
    await shot("h-inbound-channel", f, theme);
  }
}

writeFileSync(join(OUT, "manifest.json"), `${J(manifest, null, 1)}\n`);
if (STAMP) writeFileSync(join(OUT, "STAMP"), `${STAMP}\n`);
const failed = manifest.checks.filter((c) => !c.ok);
console.log(`shots: ${n} in ${OUT}; checks: ${manifest.checks.length - failed.length}/${manifest.checks.length} ok`);
await app.close?.();
process.exit(failed.length ? 1 : 0);
