#!/usr/bin/env node
// Pictures of dictation in the composer and on what was sent (waves/active #19297), for the UI Quality Gate's look by
// eye (layer 3): a thread with a dictated message sent (its bubble's Dictated mark, at rest and with its word open),
// the composer taken over by a recording (a stand-in voice, the same every run: `__pill.dictation.stage`), the same
// recording being written down, the words landed with the draft's Dictated pill, and a dictated message queued behind
// a running turn. At the desktop (1440x900, a mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger),
// each in Dark (ink) and Light (paper). Not a test: each shot's layout is read and written beside it (manifest.json),
// and what the spec forbids is said as FAIL lines (exit 1 if any).
//
//   CHROME=/path/to/chrome node test/dictation-wave-shots.mjs --out /tmp/dict-shots [--only desktop-dark,…] [--dpr N]
//     [--webp Q]: WebP at quality Q, cropped to the thread's pane (a phone's and a tablet's from the first thing shown
//     down), for a sandbox whose shots come back as text; [--print]: each shot also printed as `IMG <name> <base64>`.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DSF, openAppWithRoom as openApp, synced } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";
import { SIG } from "./dictation-inputs-lib.mjs";

const argv = process.argv.slice(2);
const arg = (flag, fallback) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback);
const OUT = arg("--out", "/tmp/dict-shots");
const ONLY = arg("--only", "").split(",").filter(Boolean);
const DPR = Number(arg("--dpr", "0"));
const WEBP = Number(arg("--webp", "0"));
const PRINT = argv.includes("--print");
// `--dpr N`: the pixel ratio the browser launches at, for every frame (else browser.mjs DSF, 2). `--scale S`: a finger's
// frames are captured at S of that, so both looks of one frame fit one job's output.
const SCALE = Number(arg("--scale", "1"));
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const signed = (w) => `${w}\n\n${SIG}`;
const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = [
  ["ink", "dark"],
  ["paper", "light"],
];
const SENT = "Can you look at why the release notes job keeps timing out on the hub, and fix the retry so it backs off";
const TYPED = "Typed before speaking";
const LANDED = "and then post the summary in waves active once the build is green";
const QUEUED = "Also bump the cache key after that lands";
const ANSWER = "Lead with the cache fix, then the retry change, and keep it to five bullets";
const LIVE_ASK = "show me live work";

const app = await openApp({ width: 1440, height: 900, hover: true, scale: DPR || DSF });
const project = app.world.projects?.[0] ?? null;
const base = `http://127.0.0.1:${app.port}/`;
const manifest = { shots: [], fails: [], notes: [] };

async function newThread(title) {
  const made = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(title)}, harness: "claude-code" }).answer`);
  if (!made.ok) throw new Error(J(made));
  const id = made.output.row.id;
  // Watched for the wait, wherever the page is: a Home thread is not in the page's copy once a frame's ask (7) has
  // taken it into the project, so `row()` alone would never see it.
  await synced(app, id);
  return id;
}

let touched = false;
async function open(f, mode, thread) {
  if (!f.finger && touched) {
    await app.renew();
    touched = false;
  }
  await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 0, mobile: f.finger });
  if (f.finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    touched = true;
  }
  // A draft typed before the mic, kept before the page loads (the page reads its drafts once): it must come back whole
  // after the recording.
  await app.run(`(localStorage.setItem('pill:draft:' + ${J(thread)}, ${J(TYPED)}), true)`).catch(() => {});
  await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  // The stand-in voice is the page's: set again after every load.
  await app.run(`__pill.dictation.levels("demo")`);
  await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`!!document.querySelector('#th-title') && !!document.querySelector('form.comp [data-mic]')`, 20_000);
  await sleep(600);
}

const toEnd = () => app.run(`new Promise((r) => { const m = document.querySelector('.th .msgs'); if (m) m.scrollTop = m.scrollHeight; requestAnimationFrame(() => requestAnimationFrame(() => r(true))); })`);

/** What a shot shows, as laid out. */
const PROBE = `(() => {
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), w: Math.round(b.width), h: Math.round(b.height) }; };
  const form = document.querySelector('form.comp');
  const vcb = form?.querySelector('.vcb');
  const rte = form?.querySelector('.rte-w');
  const me = [...document.querySelectorAll('.th .msgs article.me')].find((e) => e.querySelector('.me-dict')) ?? null;
  const dict = me?.querySelector('.me-dict') ?? null;
  const tl = me?.querySelector('.me-tl') ?? null;
  const pop = document.querySelector('.dict-pop');
  const pill = form?.querySelector('.vcd-pill');
  const q = document.querySelector('.qs .qdict');
  const cs = (e) => (e ? getComputedStyle(e) : null);
  const tap = (e, before) => { if (!e) return null; const b = e.getBoundingClientRect(); const p = before ? getComputedStyle(e, '::before') : null; const ext = p && p.content !== 'none' ? { t: -parseFloat(p.top) || 0, b: -parseFloat(p.bottom) || 0, l: -parseFloat(p.left) || 0, r: -parseFloat(p.right) || 0 } : { t: 0, b: 0, l: 0, r: 0 }; return { w: Math.round(b.width + ext.l + ext.r), h: Math.round(b.height + ext.t + ext.b) }; };
  const overlap = (a, b) => a && b && !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
  const text = document.querySelector('.th')?.innerText ?? '';
  return {
    vw: innerWidth, vh: innerHeight, coarse: matchMedia('(pointer: coarse)').matches, mode: document.documentElement.dataset.mode,
    comp: r(form), compRec: !!form?.classList.contains('comp-rec'), phase: form?.dataset.voicePhase ?? null,
    vcb: r(vcb), wave: r(vcb?.querySelector('.vcb-wave')), waveBuf: vcb ? [vcb.querySelector('.vcb-wave').width, vcb.querySelector('.vcb-wave').height] : null,
    time: vcb?.querySelector('.vcb-time')?.textContent ?? null, status: vcb?.querySelector('.vcb-st')?.textContent ?? null,
    cancel: r(vcb?.querySelector('.vcb-cancel')), done: r(vcb?.querySelector('.vcb-done')), doneBg: cs(vcb?.querySelector('.vcb-done'))?.backgroundColor ?? null,
    rteMounted: !!rte, rteHidden: rte ? cs(rte).display === 'none' : null, rteText: rte?.textContent?.trim().slice(0, 120) ?? null,
    compWords: form?.querySelector('.rte')?.textContent?.trim().slice(0, 160) ?? null,
    me: r(me), meB: r(me?.querySelector(':scope > .me-b')), foot: r(me?.querySelector('.me-foot')), dict: r(dict), dictTap: tap(dict, true), tl: r(tl), dictOverTl: !!overlap(r(dict), r(tl)), meText: me?.innerText?.slice(0, 200) ?? null,
    // The mark's own box in the bubble (.me-b-dict), its tap's foot (its ::before reaching past it on a finger's screen),
    // the top of the row's boxes under the bubble, and where its waveform's first bar and the words start.
    dictInB: !!dict?.closest('.me-b > .me-b-dict'), tlOut: !!me?.querySelector(':scope > .me-tl'),
    dictTapB: dict ? (() => { const b = dict.getBoundingClientRect(); const p = getComputedStyle(dict, '::before'); return Math.round(b.bottom + (p.content !== 'none' && p.position === 'absolute' ? -parseFloat(p.bottom) || 0 : 0)); })() : null,
    tlBoxTop: tl ? Math.round(Math.min(...[...tl.querySelectorAll(':scope > .ib')].map((b) => b.getBoundingClientRect().top))) : null,
    barLeft: dict ? Math.round((dict.querySelector('.wvm')?.getBoundingClientRect().left ?? 0) + (2.5 / 14) * (dict.querySelector('.wvm')?.getBoundingClientRect().width ?? 0)) : null,
    wordsLeft: (() => { const b = me?.querySelector(':scope > .me-b'); if (!b) return null; const w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT); let l = Infinity; for (let t; (t = w.nextNode()); ) { if (!t.textContent.trim() || t.parentElement.closest('.me-b-dict')) continue; const g = document.createRange(); g.selectNodeContents(t); for (const x of g.getClientRects()) if (x.width > 0) l = Math.min(l, x.left); } return Number.isFinite(l) ? Math.round(l) : null; })(),
    pop: r(pop), popText: pop?.innerText ?? null,
    pill: r(pill), pillX: tap(pill?.querySelector('.vcd-x'), true), compR: r(form?.querySelector('.comp-r')),
    queuedMark: r(q), queuedText: document.querySelector('.qs .qt')?.textContent ?? null,
    sigShown: text.includes('Sent with dictation —') || text.includes('speech-to-text typos or homophones'),
    midDot: (form?.innerText ?? '').includes('·') || (me?.innerText ?? '').includes('·'),
    docHScroll: document.documentElement.scrollWidth - innerWidth,
    pkFit: Number(form?.querySelector('[data-pk-fit]')?.dataset.pkFit ?? 0),
    hdrBottom: Math.round(document.querySelector('#th-title')?.closest('header, .th-h, .hd')?.getBoundingClientRect().bottom ?? document.querySelector('#th-title')?.getBoundingClientRect().bottom ?? 0),
    answered: (() => { const d = document.querySelector('.dec-d .me-dict'); const box = d?.closest('article, .akq, .main') ?? null; return { mark: r(d), text: box?.innerText?.slice(0, 300) ?? null }; })(),
  };
})()`;

/**
 * The dictated bubble brought to the middle of the thread's scroller (a long answer under it pushes it up), again until
 * it stays there: its mark wholly on the screen, under the thread's header. False if it never settles.
 */
const REVEAL = `new Promise((r) => { [...document.querySelectorAll('.th .msgs article.me')].find((e) => e.querySelector('.me-dict'))?.scrollIntoView({ block: 'center', behavior: 'instant' }); requestAnimationFrame(() => requestAnimationFrame(() => r(true))); })`;
const SETTLED = `(() => { const d = document.querySelector('.th .msgs article.me .me-dict')?.getBoundingClientRect(); const h = document.querySelector('#th-title')?.closest('header, .th-h, .hd')?.getBoundingClientRect().bottom ?? document.querySelector('#th-title')?.getBoundingClientRect().bottom ?? 0; return !!d && d.top >= h && d.bottom <= innerHeight - 8; })()`;
async function reveal() {
  for (let i = 0; i < 8; i++) {
    await app.run(REVEAL);
    await sleep(350);
    if (await app.run(SETTLED)) return true;
  }
  return false;
}

async function shoot(name, check, { end = true } = {}) {
  if (end) await toEnd();
  await sleep(450);
  const said = await app.run(PROBE);
  const file = `${name}.${WEBP ? "webp" : "png"}`;
  let shot = { format: "png", captureBeyondViewport: false };
  if (WEBP) {
    // The thread's pane (no sidebar), from the first of the bubble, its word, the queue and the composer down.
    const clip = await app.run(`(() => {
      const th = document.querySelector('.th')?.getBoundingClientRect();
      const tops = ['.th .msgs article.me .me-dict', '.dict-pop', '.qs', 'form.comp'].map((q) => document.querySelector(q)?.getBoundingClientRect().top).filter((t) => typeof t === 'number');
      const x = Math.max(0, Math.floor(th?.left ?? 0)), w = Math.min(innerWidth, Math.ceil(th?.right ?? innerWidth)) - x;
      const y = innerWidth <= 900 ? Math.max(0, Math.floor(Math.min(...tops) - 160)) : 0;
      return { x, y, width: w, height: innerHeight - y, scale: innerWidth <= 900 ? ${SCALE} : 1 };
    })()`);
    shot = { format: "webp", quality: WEBP, clip, captureBeyondViewport: false };
  }
  const { data } = await app.send("Page.captureScreenshot", shot);
  writeFileSync(join(OUT, file), Buffer.from(data, "base64"));
  if (PRINT) console.log(`IMG ${file} ${data}`);
  manifest.shots.push({ name: file, ...said });
  console.log(`shot ${file} ${J({ phase: said.phase, vcb: said.vcb, time: said.time, status: said.status, dict: said.dict, tl: said.tl, pop: said.pop, pill: said.pill, q: said.queuedMark })}`);
  const fails = [...common(said), ...check(said)];
  for (const f of fails) {
    manifest.fails.push(`${name}: ${f}`);
    console.log(`FAIL ${name}: ${f}`);
  }
}

const inView = (s, b) => b && b.left >= 0 && b.right <= s.vw && b.top >= 0 && b.bottom <= s.vh;
const common = (s) => {
  const out = [];
  if (s.sigShown) out.push("the raw signature is shown");
  if (s.midDot) out.push("a mid-dot");
  if (s.docHScroll > 0) out.push(`horizontal overflow ${s.docHScroll}`);
  return out;
};

/** The takeover, as #19297 3.2 asks. */
const takeover = (phase, f) => (s) => {
  const out = [];
  if (!s.compRec) out.push("no .comp-rec");
  if (s.phase !== phase) out.push(`data-voice-phase ${s.phase}, not ${phase}`);
  if (!s.vcb) return [...out, "no .vcb"];
  if (!s.rteMounted) out.push("the field was unmounted");
  if (!s.rteHidden) out.push("the field is still shown");
  if (!(s.rteText ?? "").includes(TYPED)) out.push(`the typed words are gone: ${s.rteText}`);
  if (s.vcb.left < s.comp.left || s.vcb.right > s.comp.right) out.push(`the bar spills out of the composer ${J(s.vcb)} ${J(s.comp)}`);
  if (!inView(s, s.vcb)) out.push("the bar is off the screen");
  if (!s.wave || s.wave.w < 120) out.push(`the wave is ${s.wave?.w}px wide`);
  const need = f.finger || f.name === "phone" ? 44 : 32;
  for (const [k, b] of [["cancel", s.cancel], ["done", s.done]]) if (!b || b.h < need || b.w < need) out.push(`${k} is ${b?.w}x${b?.h}, needs ${need}`);
  if (s.waveBuf && s.wave && s.waveBuf[0] < Math.round(s.wave.w)) out.push(`the canvas is not scaled to the pixel ratio (${s.waveBuf[0]} < ${s.wave.w})`);
  if (phase === "recording" && !/^\d+:\d\d$/.test(s.time ?? "")) out.push(`timer ${s.time}`);
  if (phase === "working" && s.status !== "Transcribing…") out.push(`status ${s.status}`);
  return out;
};
const bubble = (open, f) => (s) => {
  const out = [];
  if (!open) fitBefore = s.pkFit;
  if (!s.dict) return ["no Dictated mark on the sent message"];
  if (!inView(s, s.dict) || s.dict.top < s.hdrBottom) out.push(`the mark is not in view under the header ${J(s.dict)} (header ends ${s.hdrBottom})`);
  if (s.dictOverTl) out.push(`the mark overlaps the time row ${J(s.dict)} ${J(s.tl)}`);
  // The mark in the bubble (.me-b > .me-b-dict), under the spoken words, its waveform's first bar on their start edge;
  // the row (.me-tl) under the bubble, a typed message's, and no foot of the mark's own.
  if (!s.meB) out.push("no .me-b bubble on the sent message");
  if (s.foot) out.push(`a .me-foot outside the bubble ${J(s.foot)}`);
  if (!s.dictInB) out.push("the mark is not in its bubble's .me-b-dict");
  if (!s.tlOut) out.push("the row is not the message's own, under its bubble");
  if (s.meB && (s.dict.top < s.meB.top || s.dict.bottom > s.meB.bottom || s.dict.left < s.meB.left || s.dict.right > s.meB.right)) out.push(`the mark is out of its bubble ${J(s.dict)} ${J(s.meB)}`);
  if (s.wordsLeft !== null && Math.abs(s.barLeft - s.wordsLeft) > 2) out.push(`the waveform's first bar (${s.barLeft}) is off the words' start edge (${s.wordsLeft})`);
  // Room under the mark: the bubble's 12px at a pointer's desktop, 20px where a finger takes it and on a phone's layout
  // (a mouse's too, message-actions.css .phn), so its tap ends where the row's rising boxes begin.
  const under = s.meB ? s.meB.bottom - s.dict.bottom : null;
  const want = f.finger ? [19, 21] : [11, 13];
  if (under !== null && (under < want[0] || under > want[1])) out.push(`the bubble's room under the mark is ${under}px (want ${want[0]}..${want[1]})`);
  if (f.finger && s.tlBoxTop !== null && s.dictTapB > s.tlBoxTop) out.push(`the mark's tap (to ${s.dictTapB}) reaches the row's boxes (from ${s.tlBoxTop})`);
  if (s.dict.left < s.me.left - 6 || s.dict.right > s.me.right + 1) out.push(`the mark is out of its message's column ${J(s.dict)} ${J(s.me)}`);
  if (f.finger && (s.dictTap.h < 44)) out.push(`the mark's tap is ${s.dictTap.w}x${s.dictTap.h}`);
  if (open) {
    if (!s.pop) out.push("the popover did not open");
    else {
      if (!inView(s, s.pop)) out.push(`the popover is clipped ${J(s.pop)}`);
      if (s.pop.top < s.hdrBottom) out.push(`the popover crosses the header ${J(s.pop)} (header ends ${s.hdrBottom})`);
      // Below the mark (above it only where the screen's foot leaves no room), never over the message's words.
      if (!(s.pop.top >= s.dict.bottom - 1 || s.pop.bottom <= s.me.top + 1)) out.push(`the popover covers the message ${J(s.pop)} over ${J(s.me)}`);
      if (!/Sent with dictation/.test(s.popText ?? "") || !/agent was told/.test(s.popText ?? "")) out.push(`the popover says ${s.popText}`);
    }
  }
  return out;
};
/** How far the picker's row had to step its chips in (`data-pk-fit`) before the pill came: the pill must not add to it. */
let fitBefore = 0;
const pillChecks = (f) => (s) => {
  const out = [];
  if (s.pkFit > fitBefore) out.push(`the pill made the picker cut its chips (data-pk-fit ${fitBefore} → ${s.pkFit})`);
  if (s.compRec) out.push("still taken over");
  if (!s.pill) return [...out, "no Dictated pill"];
  if (!inView(s, s.pill)) out.push(`the pill is off the screen ${J(s.pill)}`);
  if (s.compR && (s.pill.right > s.compR.right + 1 || s.pill.left < s.compR.left - 1)) out.push("the pill spills out of its row");
  if (f.finger && s.pillX && s.pillX.h < 44) out.push(`its × taps ${s.pillX.w}x${s.pillX.h}`);
  if (!(s.compWords ?? "").includes(LANDED)) out.push(`the words did not land: ${s.compWords}`);
  if (!(s.compWords ?? "").includes(TYPED)) out.push(`the typed words are gone: ${s.compWords}`);
  return out;
};
const answeredChecks = () => (s) => {
  const out = [];
  if (!s.answered.mark) return ["no Dictated mark on the answered ask"];
  if (!(s.answered.text ?? "").includes("Lead with the cache fix")) out.push(`the answer's words are not shown: ${s.answered.text}`);
  if (/Sent with dictation —|homophones/.test(s.answered.text ?? "")) out.push("the answer shows the raw signature");
  if (!inView(s, s.answered.mark)) out.push(`the mark is off the screen ${J(s.answered.mark)}`);
  return out;
};
const queuedChecks = () => (s) => {
  const out = [];
  if (!s.queuedMark) out.push("no dictated mark on the queued row");
  if ((s.queuedText ?? "").includes("dictation")) out.push(`the queued row shows ${s.queuedText}`);
  return out;
};

for (const f of FRAMES) {
  for (const [mode, look] of MODES) {
    if (ONLY.length && !ONLY.includes(`${f.name}-${look}`)) continue;
    const tag = (s) => `${f.name}-${look}-${s}`;
    const T = await newThread(`Release notes ${f.name} ${look}`);
    const sent = await app.run(`__pill.the().send("thread.send", { thread: ${J(T)}, text: ${J(signed(SENT))} }).answer`);
    if (!sent.ok) throw new Error(J(sent));
    await open(f, mode, T);
    await app.until(`!!document.querySelector('.th .msgs article.me .me-dict')`, 20_000);
    // Its turn ends first (the stand-in answers), so the bubble is not moved under the shot.
    await app.until(`((r) => !!r && r.state !== 'running' && !r.turn)(__pill.the().row('thread', ${J(T)}))`, 30_000).catch(() => manifest.notes.push(`${tag("")}: the first turn still ran`));
    await reveal();
    await shoot(tag("1-sent-bubble"), bubble(false, f), { end: false });
    await reveal();
    await app.run(`(document.querySelector('.th .msgs article.me .me-dict').click(), true)`);
    await app.until(`!!document.querySelector('.dict-pop')`, 5_000).catch(() => {});
    await shoot(tag("2-bubble-popover"), bubble(true, f), { end: false });
    await app.run(`(document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), document.querySelector('.dict-pop') && document.querySelector('.th .msgs article.me .me-dict').click(), true)`);
    await app.until(`!document.querySelector('.dict-pop')`, 3_000).catch(() => {});
    await app.run(`__pill.dictation.stage("recording", { since: Date.now() - 4200 })`);
    await app.until(`!!document.querySelector('form.comp.comp-rec .vcb canvas')`, 5_000);
    await sleep(900);
    await shoot(tag("3-recording"), takeover("recording", f));
    await app.run(`__pill.dictation.stage("working")`);
    await app.until(`document.querySelector('form.comp')?.dataset.voicePhase === 'working'`, 5_000);
    await shoot(tag("4-transcribing"), takeover("working", f));
    await app.run(`(() => { const m = document.querySelector('form.comp [data-mic]').dataset.mic; return __pill.dictation.stage(null, { who: m, text: ${J(LANDED)} }); })()`);
    await app.until(`!!document.querySelector('form.comp .vcd-pill')`, 5_000).catch(() => {});
    await shoot(tag("5-dictated-pill"), pillChecks(f));
    // A turn held open, then a dictated message queued behind it.
    const live = await app.run(`__pill.the().send("thread.send", { thread: ${J(T)}, text: ${J(LIVE_ASK)} }).answer`);
    if (!live.ok) manifest.notes.push(`${tag("")}: live ask refused ${J(live)}`);
    await app.until(`__pill.the().row('thread', ${J(T)})?.state === 'running'`, 30_000).catch(() => manifest.notes.push(`${tag("")}: the live turn never ran`));
    await app.run(`__pill.the().send("thread.send", { thread: ${J(T)}, text: ${J(signed(QUEUED))} }).answer`);
    // The strip opens (it starts folded), so its rows and their marks are drawn.
    await app.until(`!!document.querySelector('.qs .qh')`, 10_000).catch(() => {});
    await app.run(`(() => { const h = document.querySelector('.qs .qh'); if (h && h.getAttribute('aria-expanded') !== 'true') h.click(); return true; })()`);
    await app.until(`!!document.querySelector('.qs .qdict')`, 10_000).catch(() => {});
    await shoot(tag("6-queued"), queuedChecks());
    // The draft is put away for the next frame's thread.
    await app.run(`(document.querySelector('form.comp .vcd-x')?.click(), true)`);
    // 7. An ask answered in spoken words (desktop): its answer read whole on its screen, the signature off it and the
    // Dictated mark under it.
    if (f.name === "desktop") {
      const title = `What goes in the notes (${look})`;
      const ran = await app.run(`__pill.the().send("thread.create", { project: ${J(project)}, title: "Notes ask ${look}", harness: "claude-code" }).answer`);
      const asker = ran?.output?.row?.id;
      let raised = null;
      try {
        raised = asker ? cmd(app.hub, "ask.raise", { thread: asker, title, context: "The release notes for the December build.", parts: [{ id: "words", kind: "text", question: "What should the notes lead with?" }] }) : null;
      } catch (e) {
        raised = String(e.message);
      }
      const ask = rows(app.hub, "ask").find((x) => x.title === title)?.id ?? null;
      if (!ask) manifest.notes.push(`${tag("")}: the ask was not raised ${J(raised)?.slice(0, 300)}`);
      else {
        const a = await app.run(`__pill.the().send("ask.answer", { ask: ${J(ask)}, part: "words", value: { kind: "text", text: ${J(signed(ANSWER))} }, through: "web" }).answer`);
        if (!a?.ok) manifest.notes.push(`${tag("")}: the answer was refused ${J(a)}`);
        await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "needs", ask: ${J(ask)} } })`);
        await app.until(`!!document.querySelector('.dec-d .me-dict')`, 15_000).catch(() => manifest.notes.push(`${tag("")}: no mark on the answered ask`));
        await sleep(400);
        await shoot(tag("7-answered-ask"), answeredChecks(), { end: false });
      }
    }
  }
}

writeFileSync(join(OUT, "manifest.json"), J(manifest, null, 2));
console.log(`== ${manifest.shots.length} shots, ${manifest.fails.length} FAIL, notes: ${J(manifest.notes)}`);
await app.close();
process.exit(manifest.fails.length ? 1 : 0);
