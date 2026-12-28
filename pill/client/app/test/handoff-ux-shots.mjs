#!/usr/bin/env node
// Pictures of the cross-harness handoff UX (NH-4, waves/active #26853) for the UI Quality Gate's look by eye: the
// timeline's handoff seams (Full context, Pruned, Condensed opened on its detail line, Resumed, In place, Failed, an
// effort-only switch, a place move between two long-named places opened on its detail line, and one still Switching…), a running
// thread's composer with a pick staged for another harness (Queue in place of Send, and no hint strip above the
// composer: a condensed history is said by the seam in the thread alone), and the open queue whose line switches
// target twice, each switch a chip in its row, Send now
// gone from rows queued for another harness; and the Queue screen, whose group heads share the strip's class names but
// never its finger sizes. Desktop 1440x900 (mouse), tablet 834x1194 and 1194x834, a phone on its side 844x390 and phone
// 390x844 (touch, coarse pointer), each in Ink (dark) and Paper (light). The seams are told as a node tells them (`/__demo/say`); the
// queue is real (`thread.send` with `execution_target` while a turn holds open). Not a test: what each picture
// measured (seam heights and tap targets, each folded seam's line count, the opened line's text and surface, every queue row's height and each of its controls' box, Send now per row,
// horizontal overflow, any composer hint strip) goes to
// notes.txt beside it, and what the spec forbids as FAIL lines.
//
//   CHROME=/path/to/chrome node test/handoff-ux-shots.mjs [<folder>]   (default test-results/handoff-ux)

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { chipOf, closePicker, isOpen, openPicker, pickRow } from "./model-picker-ui.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const J = JSON.stringify;
const out = resolve(process.argv[2] ?? process.env.SHOTS_OUT ?? join(HERE, "../test-results/handoff-ux"));
mkdirSync(out, { recursive: true });
const notes = [];
const fails = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
// demo/seed.mjs: a turn of live work held open for 20s.
const LIVE_ASK = "show me live work";
// Two places whose names make the opened place-move token over 60 characters: wider than a phone's timeline.
const LONG_FROM = "MacBook Pro Studio Workstation";
const LONG_TO = "Cloud Sandbox Environment";
const PLACE_DETAIL = `From ${LONG_FROM} → ${LONG_TO}`;

const end = (model, harness, effort) => ({ kind: "model", model, ...(harness ? { harness } : {}), ...(effort ? { effort } : {}) });
const handoff = (from, to, state, more = {}) => ({ kind: "handoff", from, to, state, carried: [], left_out: [], ...more });

/** Every seam as drawn, every queue row, Send now per row, and any horizontal overflow. */
const measure = `(() => {
  const box = (e) => e.getBoundingClientRect();
  const msgs = document.querySelector('.th > .msgs') ?? document.querySelector('.th .msgs');
  const mb = msgs ? box(msgs) : null;
  // Inside the timeline's box, a pixel either side.
  const inside = (r) => !mb || (r.left >= mb.left - 1 && r.right <= mb.right + 1);
  const seams = [...document.querySelectorAll('.th .msgs > .hseam')].map((s) => {
    const b = s.querySelector('.hseam-btn');
    const p = s.querySelector('.hseam-p');
    // Lines the folded label is drawn on: its text's own boxes (never its elements'), their tops more than 4px apart.
    const l = s.querySelector('.hseam-l');
    const tops = [];
    if (l) {
      const walk = document.createTreeWalker(l, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const r = document.createRange();
        r.selectNodeContents(n);
        for (const q of r.getClientRects()) if (q.width > 0) tops.push(q.top);
      }
    }
    tops.sort((x, y) => x - y);
    const lines = tops.filter((t, i) => i === 0 || t - tops[i - 1] > 4).length;
    const ps = p ? getComputedStyle(p) : null;
    const h = s.querySelector('.hseam-h');
    const bb = b ? box(b) : null;
    const hb = h ? box(h) : null;
    const opened = p && !p.hidden;
    const sb = box(s);
    return {
      line: (b?.getAttribute('aria-label') ?? '').replace(/^Handoff: /, ''),
      state: s.dataset.state,
      btnH: b ? Math.round(box(b).height) : 0,
      lines,
      cut: l ? [...l.querySelectorAll('.hseam-e')].some((e) => e.scrollWidth > e.clientWidth + 1) : false,
      open: b?.getAttribute('aria-expanded'),
      detail: p && !p.hidden ? [...p.querySelectorAll('.hseam-t')].map((t) => t.textContent.replace(/^·/, '').trim()) : [],
      detailH: p && !p.hidden ? Math.round(box(p).height) : 0,
      surface: ps ? { bg: ps.backgroundColor, border: ps.borderTopWidth, radius: ps.borderTopLeftRadius } : null,
      chips: s.querySelectorAll('.chip, dl, dt, dd').length,
      // The seam, its opened line and each of its tokens inside the timeline; the button centred in its rule.
      inMsgs: inside(sb) && (!opened || (inside(box(p)) && [...p.querySelectorAll('.hseam-t')].every((t) => inside(box(t))))),
      box: { left: Math.round(sb.left), right: Math.round(sb.right), msgs: mb ? [Math.round(mb.left), Math.round(mb.right)] : null },
      offCentre: bb && hb ? Math.round(Math.abs((bb.left + bb.right) / 2 - (hb.left + hb.right) / 2) * 10) / 10 : null,
      tokenCut: opened ? [...p.querySelectorAll('.hseam-t')].filter((t) => t.scrollWidth > t.clientWidth + 1).map((t) => t.title) : [],
    };
  });
  const rows = [...document.querySelectorAll('.cmp .ql > .qr')].map((r) => ({ h: Math.round(box(r).height), chip: r.querySelector('.qx .qxl')?.textContent ?? '', sendNow: [...r.querySelectorAll('button')].some((b) => /Send now/.test(b.textContent)) }));
  // The queued strip's every press target: its header, and each row's grip, buttons and switch chip (a chip that opens
  // its menu; a plain label is no target).
  const controls = [...document.querySelectorAll('.cmp .qs :is(.qh, .qr .qg, .qr .qb, .qr button.qx)')].map((e) => ({ c: ['qh', 'qg', 'qb', 'qx'].find((k) => e.classList.contains(k)), w: Math.round(box(e).width), h: Math.round(box(e).height) }));
  const queue = document.querySelector('.cmp .snd-q');
  const hints = document.querySelectorAll('.cmp .hho').length;
  const over = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  const list = document.querySelector('.cmp .qs .ql');
  // The composer's chips (the model, the place) inside the window: never pushed below it by the strip.
  const chip = ${chipOf(".cmp")};
  const cb = chip ? box(chip) : null;
  const chips = cb ? { top: Math.round(cb.top), bottom: Math.round(cb.bottom), h: Math.round(cb.height), inView: cb.height > 0 && cb.top >= 0 && cb.bottom <= innerHeight } : null;
  return { seams, rows, controls, ql: list ? Math.round(box(list).height) : null, chips, queueBtn: queue ? { text: queue.textContent.trim(), label: queue.getAttribute('aria-label'), h: Math.round(box(queue).height) } : null, hints, overflowX: over };
})()`;

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["tablet", 1194, 834],
  ["tablet", 844, 390],
  ["phone", 390, 844],
]) {
  const touch = device !== "desktop";
  const app = await openApp({ width, height, hover: !touch });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: device === "phone" });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    // The provider Codex runs on, seeded switched off (demo/seed.mjs): turned on, so a pick can cross harnesses.
    notes.push(`${device} OpenRouter on: ${J(await app.run(`__pill.the().send("account.turn_on", { account: "OpenRouter" }).answer.then((a) => a.ok || a.reason)`))}`);
    const memberId = await app.run(`__pill.the().status.member`);
    const member = { kind: "member", member: memberId };
    const newThread = async (title) => {
      const made = await app.run(`__pill.the().send("thread.create", { project: null, title: ${J(title)}, harness: "claude-code" }).answer`);
      if (!made.ok) throw new Error(J(made));
      return made.output.row.id;
    };
    const say = async (thread, entries) => {
      const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", body: J({ thread, entries }) }).then((r) => r.json());
      if (!said.ok) throw new Error(J(said));
      await wait(900);
    };
    // State 1: a timeline with every kind of seam.
    const story = await newThread("Migration plan");
    await say(story, [
      { kind: "message", from: member, text: "Plan the billing migration." },
      { kind: "text", text: "Three steps: freeze writes, copy the ledger, switch reads." },
    ]);
    await say(story, [
      { kind: "message", from: member, text: "Carry on in Pi." },
      handoff(end("Opus 5.5", "claude-code", "high"), end("Opus 5.5", "pi", "high"), "done", { mode: "verbatim", carried_tokens: 412_000, target_window: 1_000_000 }),
      { kind: "text", text: "Picked up from the plan. Writes freeze at 02:00." },
    ]);
    await say(story, [
      { kind: "message", from: member, text: "Now ChatGPT for the copy script." },
      handoff(end("Opus 5.5", "pi"), end("GPT 6.3 Astra", "codex", "high"), "done", { mode: "pruned", carried_tokens: 380_000, target_window: 400_000, left_out: ["older tool output"] }),
      { kind: "text", text: "Copy script ready, dry run clean." },
    ]);
    await say(story, [
      { kind: "message", from: member, text: "DeepSeek for the review." },
      handoff(end("GPT 6.3 Astra", "codex"), end("DeepSeek v4.1", "pi"), "done", { mode: "compacted", carried_tokens: 64_000, target_window: 128_000, carried: ["plan.md", "copy-ledger.sh", "open tasks"], left_out: ["older tool output", "repeated file reads"] }),
      { kind: "text", text: "Two risks flagged in the copy script." },
    ]);
    await say(story, [
      { kind: "message", from: member, text: "Back to Claude." },
      handoff(end("DeepSeek v4.1", "pi"), end("Opus 5.5", "claude-code", "high"), "done", { mode: "resumed_delta", carried_tokens: 18_000, target_window: 1_000_000 }),
      handoff(end("Opus 5.5", "claude-code", "high"), end("Fable 5.2", "claude-code", "high"), "done", { mode: "in_place" }),
      { kind: "text", text: "Both risks fixed." },
    ]);
    await say(story, [
      { kind: "message", from: member, text: "Try ChatGPT again." },
      handoff(end("Fable 5.2", "claude-code"), end("GPT 6.3 Astra", "codex"), "failed", { mode: "verbatim" }),
    ]);
    // A move between two places with long names (a place end is its id; the seam says its name), an effort-only switch
    // in place, and a switch still under way.
    const place = async (name) => {
      const a = await app.run(`__pill.the().send("place.add", ${J({ name, kind: "node", where: "away", provider: "", at_once: 1, when_full: { then: "queue" } })}).answer`);
      const id = a?.output?.row?.id;
      if (!id) throw new Error(`place.add ${name}: ${J(a).slice(0, 200)}`);
      return id;
    };
    const [fromPlace, toPlace] = [await place(LONG_FROM), await place(LONG_TO)];
    await say(story, [
      { kind: "message", from: member, text: "Move this to the cloud." },
      handoff({ kind: "place", place: fromPlace }, { kind: "place", place: toPlace }, "done"),
      { kind: "text", text: "Moved; the ledger copy carries on there." },
    ]);
    await say(story, [
      { kind: "message", from: member, text: "Lower the effort." },
      handoff(end("Opus 5.5", "claude-code", "high"), end("Opus 5.5", "claude-code", "low"), "done", { mode: "in_place" }),
      { kind: "text", text: "Noted." },
    ]);
    await say(story, [
      { kind: "message", from: member, text: "ChatGPT for the last pass." },
      handoff(end("Opus 5.5", "claude-code", "low"), end("GPT 6.3 Astra", "codex"), "running"),
    ]);
    for (const mode of ["ink", "paper"]) {
      const name = `${device}-${width}x${height}${touch ? "-coarse" : ""}-${mode === "ink" ? "dark" : "light"}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      // 1: the timeline, the Condensed seam opened.
      try {
        await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(story)} } })`);
        // A phone draws the thread's tail first: every seam is told, not every one is in the page at once.
        // A short window (a phone on its side) draws fewer of them at once too: one is enough to start walking from.
        await app.until(`document.querySelectorAll('.th .msgs > .hseam').length >= ${touch && (width < 600 || height < 600) ? 1 : 6}`, 20_000);
        // Frames a seam (an expression finding it) in the window: off the tail first, so the thread's follow-along
        // never pulls the list back down as the seam opens, then scrolled to until its line and opened line show.
        const frame = async (seam, block) => {
          for (let i = 0; i < 8; i++) {
            await app.run(`(() => { const sc = [...document.querySelectorAll('.th *')].find((e) => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY) && e.contains(document.querySelector('.th .msgs'))); if (sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight < 80) sc.scrollTop -= 240; return true; })()`);
            await wait(250);
            await app.run(`(${seam}?.scrollIntoView({ block: ${J(block)} }), true)`);
            await wait(450);
            // In view: what the page draws at the middle of its button and of its opened line is the seam itself (never
            // the thread's head or the composer over it, never off the window).
            const seen = await app.run(`(() => { const s = ${seam}; if (!s) return false; const at = (e) => { if (!e || e.hidden) return true; const r = e.getBoundingClientRect(); const x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2; return y > 0 && y < innerHeight && s.contains(document.elementFromPoint(x, y)); }; return at(s.querySelector('.hseam-btn')) && at(s.querySelector('.hseam-p')); })()`);
            if (seen) return true;
          }
          return false;
        };
        // 2: the place move (near the tail), opened on its long names.
        const moved = `[...document.querySelectorAll('.th .msgs > .hseam')].find((s) => (s.querySelector('.hseam-btn')?.getAttribute('aria-label') ?? '') === 'Handoff: Place move')`;
        await app.until(`!!${moved}`, 10_000);
        await app.run(`(${moved}?.querySelector('.hseam-btn[aria-expanded=false]')?.click(), true)`);
        await wait(500);
        if (!(await frame(moved, "center"))) fails.push(`FAIL ${name} 2-seams-place: the opened place move is not in the window for its picture`);
        const mp = await app.run(measure);
        await app.shot(join(out, `${name}-2-seams-place.png`));
        notes.push(`${name} 2-seams-place: ${J(mp)}`);
        const pm = mp.seams.find((s) => s.line === "Place move");
        if (!pm || pm.open !== "true") fails.push(`FAIL ${name} 2-seams-place: the place move did not open (${J(pm ?? null)})`);
        else if (J(pm.detail.slice(0, 1)) !== J([PLACE_DETAIL]) || pm.detail.length !== 2) fails.push(`FAIL ${name} 2-seams-place: the opened place move says ${J(pm.detail)}`);
        const ws = mp.seams.map((s) => s.line);
        for (const want of ["Opus 5.5 · Low · In place", "ChatGPT GPT 6.3 Astra · Switching…"]) if (!ws.includes(want)) fails.push(`FAIL ${name} 2-seams-place: no seam says ${J(want)} (${J(ws)})`);
        const checkSeams = (tag, seams) => {
          for (const s of seams) {
            if (!s.inMsgs) fails.push(`FAIL ${name} ${tag}: a seam leaves the timeline (${s.line}: ${J(s.box)})`);
            if (s.offCentre === null || s.offCentre > 1) fails.push(`FAIL ${name} ${tag}: a seam's button is ${s.offCentre}px off its rule's centre (${s.line})`);
          }
        };
        checkSeams("2-seams-place", mp.seams);
        if (mp.overflowX > 0) fails.push(`FAIL ${name} 2-seams-place: ${mp.overflowX}px of horizontal overflow`);
        // The Condensed seam (Codex → DeepSeek), found where the list draws it: the list is walked up until it is in the page.
        const condensed = `[...document.querySelectorAll('.th .msgs > .hseam')].find((s) => /Condensed/.test(s.querySelector('.hseam-btn')?.getAttribute('aria-label') ?? ''))`;
        for (let i = 0; i < 16 && !(await app.run(`!!${condensed}`)); i++) {
          await app.run(`(document.querySelector('.th .msgs > :is(.hseam, .me, .ag)')?.scrollIntoView({ block: 'end' }), true)`);
          await wait(350);
        }
        if (!(await app.run(`!!${condensed}`))) throw new Error("the Condensed seam was never drawn");
        // Opened once (a press on an open seam would fold it).
        await app.run(`(${condensed}?.querySelector('.hseam-btn[aria-expanded=false]')?.click(), true)`);
        await wait(500);
        // Opened: its line and its whole panel framed together.
        if (!(await frame(condensed, width < 600 ? "start" : "center"))) fails.push(`FAIL ${name} 1-seams: the opened Condensed seam is not in the window for its picture`);
        const m = await app.run(measure);
        await app.shot(join(out, `${name}-1-seams.png`));
        notes.push(`${name} 1-seams: ${J(m)}`);
        checkSeams("1-seams", m.seams);
        const min = touch ? 44 : 32;
        for (const s of m.seams) if (s.btnH < min) fails.push(`FAIL ${name}: a seam's button is ${s.btnH}px, under ${min}px (${s.line})`);
        if (m.overflowX > 0) fails.push(`FAIL ${name} 1-seams: ${m.overflowX}px of horizontal overflow`);
        for (const s of m.seams) if (/[.!?]$/.test(s.line)) fails.push(`FAIL ${name}: a seam says a sentence (${s.line})`);
        if (!m.seams.length) fails.push(`FAIL ${name} 1-seams: no seams measured`);
        // Direction C: every folded seam on one line, the destination and a mode word only; no box, no chips opened.
        for (const s of m.seams) {
          if (s.lines !== 1) fails.push(`FAIL ${name}: a folded seam is drawn on ${s.lines} lines (${s.line})`);
          if (s.cut) fails.push(`FAIL ${name}: a folded seam's destination is cut (${s.line})`);
          if (/Full history kept|\dK|\dM|→|From /.test(s.line)) fails.push(`FAIL ${name}: a folded seam says more than where and how (${s.line})`);
          if (s.chips) fails.push(`FAIL ${name}: a seam holds ${s.chips} chip/row element(s) (${s.line})`);
          if (s.surface && (!/^(transparent|rgba\(0, 0, 0, 0\))$/.test(s.surface.bg) || s.surface.border !== "0px")) fails.push(`FAIL ${name}: a seam's opened line has a surface (${J(s.surface)})`);
        }
        // The Condensed seam (Codex → DeepSeek): its line, then opened on where it came from, its counts and the history.
        const cs = m.seams.find((s) => /Condensed/.test(s.line));
        if (!cs || cs.line !== "Pi DeepSeek v4.1 · Condensed") fails.push(`FAIL ${name}: the Condensed seam's line is ${J(cs?.line ?? null)}`);
        else if (cs.open !== "true") fails.push(`FAIL ${name}: the Condensed seam did not open`);
        else if (J(cs.detail.slice(0, 3)) !== J(["From ChatGPT GPT 6.3 Astra", "64K / 128K", "Full history kept"])) fails.push(`FAIL ${name}: the opened Condensed seam says ${J(cs.detail)}`);
        // Only the two pressed here are open.
        for (const s of m.seams) if (s.open === "true" && !/Condensed$|^Place move$/.test(s.line)) fails.push(`FAIL ${name}: a seam opened unpressed (${s.line})`);
      } catch (e) {
        // Never a silent skip: a seam picture not taken is a FAIL.
        fails.push(`FAIL ${name} 1-seams: ${String(e.message ?? e).slice(0, 300)}`);
      }
      // 3 and 4: a running turn, three messages queued across two switches, then a pick staged for another harness.
      try {
        const live = await newThread(`Ledger copy ${mode}`);
        await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${J(live)} } })`);
        await app.run(`__pill.the().send("thread.send", { thread: ${J(live)}, text: ${J(LIVE_ASK)} }).answer`);
        await app.until(`__pill.the().row('thread', ${J(live)})?.state === 'running'`, 20_000);
        // The line switches model and effort in Claude Code (the demo's Codex runs on a provider it seeds switched off).
        const targets = [null, { harness: "claude-code", model: "Sonnet 5.5" }, { harness: "claude-code", model: "Sonnet 5.5" }, { harness: "claude-code", model: "Haiku 5.5", effort: "Low" }];
        const words = ["Run the dry copy once more", "Write the copy script's tests", "Review the tests", "Draft the rollback note"];
        const queued = [];
        for (const [i, t] of targets.entries()) {
          const a = await app.run(`__pill.the().send("thread.send", ${J({ thread: live, text: words[i], ...(t ? { execution_target: t } : {}) })}).answer`);
          queued.push({ target: t, ok: !!a?.ok, why: a?.ok ? "" : J(a).slice(0, 200) });
        }
        notes.push(`${name} queued: ${J(queued)}`);
        await app.until(`document.querySelector('.cmp .qs .qh')`, 10_000);
        await app.run(`(document.querySelector('.cmp .qs .qh[aria-expanded=false]')?.click(), true)`);
        await wait(500);
        const q = await app.run(measure);
        await app.shot(join(out, `${name}-3-queue.png`));
        notes.push(`${name} 3-queue: ${J(q)}`);
        const heights = new Set(q.rows.map((r) => r.h));
        if (heights.size > 1) fails.push(`FAIL ${name}: queue rows of ${[...heights].join(", ")}px (a drag reads one row height)`);
        if (q.overflowX > 0) fails.push(`FAIL ${name} 3-queue: ${q.overflowX}px of horizontal overflow`);
        // A finger's every press target 44px (the grip, buttons and chip 44px wide too); a mouse's rows and controls 32px.
        const tap = touch ? 44 : 32;
        if (!q.rows.length || !q.controls.some((c) => c.c === "qg")) fails.push(`FAIL ${name} 3-queue: no queue rows measured`);
        for (const r of q.rows) if (r.h !== tap) fails.push(`FAIL ${name} 3-queue: a row is ${r.h}px, not ${tap}px`);
        for (const c of q.controls) {
          if (touch ? c.h < 44 : c.h !== 32) fails.push(`FAIL ${name} 3-queue: .${c.c} is ${c.h}px high, ${touch ? "under 44px" : "not 32px"}`);
          if (touch && c.c !== "qh" && c.w < 44) fails.push(`FAIL ${name} 3-queue: .${c.c} is ${c.w}px wide, under 44px`);
        }
        // A phone on its side (a coarse window under 500px tall): two rows in view, the composer's chips still in it,
        // with the strip open and closed.
        const short = touch && height <= 500;
        if (short) {
          if (q.ql === null || q.ql > 88) fails.push(`FAIL ${name} 3-queue: the open list is ${q.ql}px tall, over 88px in a short window`);
          if (!q.chips?.inView) fails.push(`FAIL ${name} 3-queue: the composer's chips are out of the window with the strip open (${J(q.chips)})`);
          await app.run(`(document.querySelector('.cmp .qs .qh[aria-expanded=true]')?.click(), true)`);
          await wait(400);
          const shut = await app.run(measure);
          await app.shot(join(out, `${name}-3-queue-closed.png`));
          notes.push(`${name} 3-queue-closed: ${J({ ql: shut.ql, chips: shut.chips, head: shut.controls.filter((c) => c.c === "qh"), overflowX: shut.overflowX })}`);
          if (shut.ql !== null) fails.push(`FAIL ${name} 3-queue-closed: the list still shows (${shut.ql}px)`);
          for (const c of shut.controls) if (c.h < 44) fails.push(`FAIL ${name} 3-queue-closed: .${c.c} is ${c.h}px high, under 44px`);
          if (!shut.chips?.inView) fails.push(`FAIL ${name} 3-queue-closed: the composer's chips are out of the window (${J(shut.chips)})`);
          if (shut.overflowX > 0) fails.push(`FAIL ${name} 3-queue-closed: ${shut.overflowX}px of horizontal overflow`);
          await app.run(`(document.querySelector('.cmp .qs .qh[aria-expanded=false]')?.click(), true)`);
          await wait(400);
        }
        // 4: a pick staged for another harness while the turn runs: Codex's GPT-6 Sol (its provider turned on for the
        // pictures), else Claude Code's Haiku 5.5.
        for (const [model, harness] of [["GPT-6 Sol", "ChatGPT"], ["Haiku 5.5", "Claude"]]) {
          try {
            await openPicker(app, chipOf(".cmp"));
            await pickRow(app, model, harness, 4_000);
            await wait(300);
            if (await app.run(isOpen)) await closePicker(app);
            notes.push(`${name} 4-staged pick: ${model} · ${harness}`);
            break;
          } catch (e) {
            if (await app.run(isOpen)) await closePicker(app).catch(() => {});
            notes.push(`${name} 4-staged pick ${model}: ${String(e.message ?? e).slice(0, 160)}`);
          }
        }
        await wait(400);
        await app.run(`(document.querySelector('.cmp .comp')?.scrollIntoView({ block: 'end' }), true)`);
        const c = await app.run(measure);
        await app.shot(join(out, `${name}-4-staged.png`));
        notes.push(`${name} 4-staged: ${J(c)}`);
        if (!c.queueBtn) fails.push(`FAIL ${name} 4-staged: no Queue button (the pick was not staged, or the turn ended)`);
        // No hint strip above the composer, with the queue open (3) or a switch staged (4).
        for (const [tag, at] of [["3-queue", q], ["4-staged", c]]) if (at.hints !== 0) fails.push(`FAIL ${name} ${tag}: ${at.hints} .cmp .hho hint strip(s) above the composer`);
        if (c.overflowX > 0) fails.push(`FAIL ${name} 4-staged: ${c.overflowX}px of horizontal overflow`);
      } catch (e) {
        fails.push(`FAIL ${name} 3/4: ${String(e.message ?? e).slice(0, 300)}`);
      }
      // 5: the Queue screen (board 10h), whose group heads are `.qh` and running rows `.qr` too: the strip's finger
      // sizes never reach them. Each head keeps its group's own columns (`--qc`), never a 44px first track, and a
      // place's name is never cut where that track is narrow.
      try {
        await app.run(`window.__pill.go({ project: null, screen: { kind: "queue" } })`);
        await app.until(`document.querySelectorAll('.s10h .qgs > .qg > .qh').length > 0`, 15_000);
        await wait(400);
        const heads = await app.run(`[...document.querySelectorAll('.s10h .qgs > .qg')].map((g) => {
          const h = g.querySelector(':scope > .qh');
          const row = g.querySelector(':scope > .qes :is(.qeb, .qe.rn)');
          const first = (e) => (e ? parseFloat(getComputedStyle(e).gridTemplateColumns.split(' ')[0]) : null);
          const b = h?.querySelector('.qhn b');
          return { name: b?.textContent ?? '', track: first(h), rowTrack: first(row), cut: b ? b.scrollWidth > b.clientWidth + 1 : false, bW: b ? Math.round(b.getBoundingClientRect().width) : 0, h: h ? Math.round(h.getBoundingClientRect().height) : 0 };
        })`);
        const over = await app.run(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
        await app.shot(join(out, `${name}-5-queue-screen.png`));
        notes.push(`${name} 5-queue-screen: ${J({ heads, overflowX: over })}`);
        for (const g of heads) {
          // Its own `--qc` gives the name a wide first track (min(45cqi, 340px), or the whole width but its count);
          // the strip's grid would give it 44px. (Its rows' track is noted, not matched: they sit indented under it.)
          if (!(g.track > 60)) fails.push(`FAIL ${name} 5-queue-screen: a group head's first track is ${g.track}px, a strip-sized one (${g.name})`);
          if (g.cut && g.track < 100) fails.push(`FAIL ${name} 5-queue-screen: a group head's name is cut in a ${g.track}px track (${g.name})`);
        }
        if (over > 0) fails.push(`FAIL ${name} 5-queue-screen: ${over}px of horizontal overflow`);
      } catch (e) {
        fails.push(`FAIL ${name} 5-queue-screen: ${String(e.message ?? e).slice(0, 300)}`);
      }
    }
  } catch (e) {
    notes.push(`${device}: ${String(e.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), [...notes, ...fails].join("\n") + "\n");
console.log([...notes, ...fails].join("\n"));
console.log(`${fails.length} FAIL`);
if (fails.length) process.exitCode = 1;
