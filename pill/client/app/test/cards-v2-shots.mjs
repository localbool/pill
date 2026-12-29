// Pictures of the cards' second design on the running app (`architecture/pill-link-cards/design-v2` §7, §8), for the UI
// quality gate and the owner's sign-off: the In-app chat, a project thread, a discussion and the member's own message, on
// a hub that says `cards_ux_v2` (its stand-in, `__pill.inApp.cards({ features })`). At a computer's 1440x900 with a
// mouse, an iPad's 834x1194 and a phone's 390x844 with a finger; and three small windows with a mouse, 700x900, 604x900
// (the smallest the desktop's layout has) and 390x844 (the phone's layout). Dark and light.
//
//   price … report      The ten blocks, the old templates in them, a mini-app, a table and a picture.
//   bars, previews      A plot of bars, one that goes under zero; a website, a video, a deliverable.
//   state-*             Being read, just updated, offline, no longer kept, expired, files removed, turned off, removed,
//                       ending today, empty, from a newer Pill.
//   extreme-*           Figures and words far too long, six options, twelve parts, fifty steps.
//   words-*             The agent's own words: a verdict, each option's note and a summary; a headline; a change in words.
//   pick-last, parts-*  A pick in the last column; three parts, eight, and the eight expanded.
//   figures-long        Millions side by side, and three facts as long; words-figure, a stat's own words; price-small, a small low.
//   figures-uneven      A short figure beside a long one, their bars on one line; words-minus, words-scale, the agent's own
//                       words with a minus and with a scale, and each under a hand (words-minus-read, words-scale-read).
//   title-*             A long title beside "Link expired", and beside "Under 1h" and a link.
//   reply, scrub, menu, expand, expand-price, share, revoke
//   thread, member, discussion
//   rtl                 A page that reads right to left.
//   phone-zh-…          On the phone in each Chinese: a price, a goal, a whole of six parts and one of eight.
//
// Each picture's page is read for what it must show; what is wrong is noted, and the script then exits 1.
//   SHOTS_DEVICES=desktop SHOTS_MODES=ink SHOTS_ONLY=price,states CHROME=... node test/cards-v2-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cmd, openApp } from "./browser.mjs";
import { V2, cardsV2, id, statesV2 } from "./cards-v2-fixture.mjs";
import { REPLIES } from "./cards-reply.mjs";

const out = resolve(process.argv[2] ?? "cards-v2-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const env = (k, or) => (process.env[k] ?? or).split(",").filter(Boolean);
const ONLY = env("SHOTS_ONLY", "");
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
  // A small window with a mouse, and the smallest there is (the chat at its 320px floor, `MIN_MAIN_W`): React and
  // Reply stand beside a card, and must fit.
  { name: "narrow", width: 700, height: 900, finger: false },
  { name: "narrowest", width: 604, height: 900, finger: false },
  { name: "phone-mouse", width: 390, height: 844, finger: false },
].filter((d) => env("SHOTS_DEVICES", "desktop,tablet,phone,narrow,narrowest,phone-mouse").includes(d.name));
const notes = [];
const at = (min) => Date.now() - min * 60_000;
const RUNS = [
  ["How's ENBD doing? And my weight", [1, 2]],
  ["And the store this week?", [3]],
  ["Which flat should I take?", [4]],
  ["December spend, and where my visa is at", [5, 6]],
  ["What's left to buy? And is the flight on time", [7, 8]],
  ["Ask the team about lunch, then plan my savings", [9, 10]],
  ["Cloud costs, oil, the Q4 draft and the new hero", [11, 12, 13, 14]],
];
function feed() {
  const all = cardsV2();
  let m = 200;
  const messages = RUNS.flatMap(([text, ns], r) => [
    { message_id: `q${r}`, side: "out", text, at: at((m -= 8)), read_at: at(m - 1) },
    ...ns.map((n) => ({ message_id: `c${n}`, side: "in", text: "", at: at((m -= 0.5)), card: { id: id(n), title: all[n - 1].card.title, view: all[n - 1].card } })),
  ]);
  return { rev: 9, thread: "thr_stand_in", typing: false, messages, reactions: {} };
}
/** The states' feed, a card to a message, and what its stand-in needs beside the cards. */
function states() {
  const { cards, gone, ...more } = statesV2();
  const messages = cards.map((c, i) => ({ message_id: `s${i}`, side: "in", text: "", at: at(cards.length - i), card: { id: c.card.id, title: c.card.title, view: c.card, gone: gone.includes(c.card.id) } }));
  return { cards: { cards, features: V2, ...more }, feed: { rev: 9, thread: "thr_stand_in", typing: false, messages, reactions: {} } };
}
// What must hold in every picture: nothing past an edge, no ring or line round a card, no orange, targets a finger can hit.
const HELD = `((finger) => { const out = []; for (const l of document.querySelectorAll('.iac-log')) if (l.scrollWidth > l.clientWidth || l.scrollLeft) out.push('the chat goes sideways ' + l.scrollWidth + '>' + l.clientWidth + ' at ' + l.scrollLeft); for (const e of document.querySelectorAll('.iac-card-sheet .c2-bs *')) { const b = e.closest('.u-sheet-b')?.getBoundingClientRect(); if (!b || e.closest('svg, number-flow') || e.classList.contains('u-sr') || !e.getClientRects().length) continue; const r = e.getBoundingClientRect(); if (r.right > b.right + 1 || r.left < b.left - 1) { out.push('the sheet: ' + (e.className || e.tagName) + ' past its edge'); break; } } const d = document.documentElement; if (d.scrollWidth > innerWidth + 1) out.push('page sideways'); for (const c of document.querySelectorAll('.iac-card.v2')) { const n = c.dataset.card.slice(-2); if (c.scrollWidth > c.clientWidth + 1) out.push(n + ' sideways ' + c.scrollWidth + '>' + c.clientWidth); const s = getComputedStyle(c); for (const g of c.querySelectorAll('.c2-ring')) if (Math.abs(g.querySelector('svg').getBoundingClientRect().width - g.clientWidth) > 1) out.push(n + ' its ring is ' + Math.round(g.querySelector('svg').getBoundingClientRect().width) + ' of ' + g.clientWidth); if (s.boxShadow !== 'none' || parseFloat(s.borderTopWidth)) out.push(n + ' has an edge'); const box = c.getBoundingClientRect(); for (const e of c.querySelectorAll('.c2-bs *')) { if (e.closest('svg, number-flow, .iac-card-sheet') || !e.getClientRects().length || e.classList.contains('u-sr') || e.tagName === 'BDI') continue; const r = e.getBoundingClientRect(); if (r.right > box.right + 1 || r.left < box.left - 1) { out.push(n + ' ' + (e.className || e.tagName) + ' past the edge'); break; } } const hd = c.querySelector('.iac-card-t'), top = c.querySelector('.c2-top'); if (hd && top) { const w = document.createRange(); w.selectNodeContents(hd); const b = top.getBoundingClientRect(); for (const r of w.getClientRects()) if (r.right > b.left + 1 && r.left < b.right - 1 && r.bottom > b.top + 1 && r.top < b.bottom - 1) { out.push(n + ' its title is under its note or its buttons'); break; } } const nt = top?.querySelector('.iac-card-n'); if (hd && nt) { const w = document.createRange(); w.selectNodeContents(hd); const a = w.getClientRects()[0], b = nt.getBoundingClientRect(); const off = Math.abs((a.top + a.bottom - b.top - b.bottom) / 2); if (off > 1.5) out.push(n + ' its note is ' + off + ' off its title'); } for (const e of c.querySelectorAll('.c2-tag > b')) if (e.getBoundingClientRect().height > 21) out.push(n + ' its label is on two lines'); for (const e of c.querySelectorAll('.c2-bs .c2-row > span, .c2-key span, .c2-facts dd, .c2-ml, .c2-stop b, .c2-gk, .c2-gk b')) if (!e.classList.contains('u-sr') && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') out.push(n + ' words cut: ' + e.textContent.slice(0, 20)); for (const e of c.querySelectorAll('.c2-fig small')) if (e.scrollWidth > e.clientWidth) out.push(n + ' small words of a figure cut: ' + e.textContent); for (const f of c.querySelectorAll('.c2-fig')) { const p = (f.closest('.c2-m, .c2-hub') ?? c).getBoundingClientRect(); if (f.lastElementChild.getBoundingClientRect().right > p.right + 0.5) out.push(n + ' a figure past its place: ' + f.getAttribute('aria-label')); } const rows = new Map(); for (const m of c.querySelectorAll('.c2-m')) { const b = m.querySelector('.c2-mini'); if (!b) continue; const y = Math.round(m.getBoundingClientRect().top); rows.set(y, [...(rows.get(y) ?? []), b.getBoundingClientRect().bottom]); } for (const v of rows.values()) { const step = Math.max(...v) - Math.min(...v); if (step > 0.01) out.push(n + ' bars side by side stand ' + step.toFixed(2) + 'px apart'); } if (finger) for (const b of c.querySelectorAll('.c2-bs button, .c2-top button')) { const r = b.getBoundingClientRect(); const a = getComputedStyle(b, '::after'); const h = r.height + (a.content !== 'none' ? 2 * Math.abs(parseFloat(a.top) || 0) : 0); if (h < 43.5) out.push(n + ' a target ' + Math.round(h) + ' high: ' + (b.textContent || b.getAttribute('aria-label'))); } } return out; })`;

async function load(app, d, mode) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!__pill.inApp && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  const scheme = { name: "prefers-color-scheme", value: mode === "ink" ? "dark" : "light" };
  await app.send("Emulation.setEmulatedMedia", { features: d.finger ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }, scheme] : [scheme] });
  await app.run(`__pill.inApp.cards(${J({ cards: cardsV2(), features: V2 })})`);
}
const want = (name) => !ONLY.length || ONLY.includes(name);
async function take(app, d, name, settle = 900) {
  await wait(settle);
  const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 86, clip: { x: 0, y: 0, width: d.width, height: d.height, scale: d.width <= 600 ? 1 : 0.75 } });
  writeFileSync(join(out, `${name}.webp`), Buffer.from(g.data, "base64"));
  for (const f of await app.run(`${HELD}(${d.finger})`)) if (!notes.includes(`${name}: ${f}`)) notes.push(`${name}: ${f}`);
}
const toTop = (app, n) => app.run(`(() => { const l = document.querySelector('.iac-log'); const c = document.querySelector('[data-card="${id(n)}"]'); if (!l || !c) return false; l.scrollTop += c.getBoundingClientRect().top - l.getBoundingClientRect().top - 14; return true; })()`);
const escape = async (app) => {
  for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await wait(500);
};
const rect = (app, sel) => app.run(`(() => { const r = document.querySelector(${J(sel)})?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; })()`);

const SCENES = [
  ["price", 1],
  ["metrics", 3],
  ["compare", 4],
  ["breakdown", 5],
  ["list", 7],
  ["poll", 9],
  ["costs", 11],
  ["report", 13],
];
for (const d of DEVICES) {
  // Words as wide as a screen draws them: hinted, headless Chrome draws small ones up to a tenth wider, their spaces closed.
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger, chrome: ["--font-render-hinting=none"] });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.finger && d.width <= 600 });
    if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    // A real thread of the demo hub's own project, its reply naming three cards between its words.
    let thread = null;
    if (want("thread") || want("member") || want("discussion")) {
      await load(app, d, "ink");
      const project = await app.run(`new Promise((done) => { const off = __pill.the().watchList({ kind: "project" }, (keys) => { if (keys.length) { off(); done(keys[0]); } }); setTimeout(() => done(null), 5000); })`);
      const a = await app.run(`__pill.the().send("thread.create", ${J({ project, title: "December numbers", harness: "claude-code" })}).answer`);
      const t = a?.output?.row?.id ?? a?.output?.id;
      const token = (n) => `[[pill:card:${id(n)}]]`;
      const text = `Cloud spend is up on compute alone; everything else held.\n\n${token(11)}\n\nThe store had its best week since October:\n\n${token(3)}\n\nOil slipped again, which helps shipping:\n\n${token(12)}\n\nI'll refresh all three on Monday.`;
      const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", body: J({ thread: t, entries: [{ kind: "text", text }] }) }).then((r) => r.json());
      if (!said.ok) notes.push(`${d.name}: the thread said nothing ${J(said)}`);
      const member = { kind: "member", member: await app.run(`__pill.the().status.member`) };
      const say = (id, entries) => fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", body: J({ thread: id, entries }) }).then((r) => r.json());
      const mine = await say(t, [{ kind: "message", from: member, text: `Keep these where we can both see them:\n\n${token(4)}\n\n${token(1)}\n\nWhich one first?` }]);
      if (!mine.ok) notes.push(`${d.name}: the member said nothing ${J(mine)}`);
      // A discussion: its first message starts the demo's own turn, so its cards are said once that has ended.
      const b = await app.run(`__pill.the().send("discussion.create", ${J({ project, title: "Launch review", first_message: "Where do we stand?" })}).answer`);
      const talk = b?.output?.row?.id ?? b?.output?.thread ?? b?.output?.id;
      if (!talk) notes.push(`${d.name}: no discussion ${J(b)}`);
      const ended = `((p, id) => { const w = (window.__rows ??= {}); if (!w[id]) { const e = (w[id] = { row: null }); e.stop = p.watchRow("thread", id, (r) => { e.row = r; }); } const r = w[id].row; return !!r && r.state !== "running" && r.state !== "queued" && !!r.last_turn; })(__pill.the(), ${J(talk)})`;
      await app.until(ended, 90_000).catch(() => notes.push(`${d.name}: the discussion's own turn did not end`));
      const told = await say(talk, [{ kind: "text", text: `The visa is in review:\n\n${token(6)}\n\nDecember so far:\n\n${token(5)}\n\nLunch is close:\n\n${token(9)}` }]);
      if (!told.ok) notes.push(`${d.name}: the discussion said nothing ${J(told)}`);
      thread = { project, id: t, talk };
      await wait(900);
    }
    for (const mode of env("SHOTS_MODES", "ink,paper")) {
      const tag = `${d.name}-${mode === "ink" ? "dark" : "light"}`;
      try {
        await load(app, d, mode);
        await app.run(`__pill.inApp.standIn(${J({ feed: feed() })})`);
        await app.run(`__pill.go(${J({ project: null, screen: { kind: "in-app" } })})`);
        await app.until(`document.querySelectorAll('.iac .iac-card.v2').length === 14 && !document.querySelector('.iac-card.wait')`, 20_000);
        if (mode === "ink") console.error(`${tag} log: ` + J(await app.run(`(() => { const l = document.querySelector('.iac-log'); const r = l.getBoundingClientRect(); const far = [...l.querySelectorAll('*')].filter((e) => !e.closest('svg, .c2-bs') && e.getBoundingClientRect().right > r.left + l.clientWidth + 0.5).slice(0, 4).map((e) => e.tagName + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().right - r.left - l.clientWidth)); return { scroll: l.scrollWidth, client: l.clientWidth, far }; })()`)));
        for (const [name, n] of SCENES) {
          if (ONLY.length && !ONLY.includes(name)) continue;
          await toTop(app, n);
          await wait(700);
          await toTop(app, n);
          await take(app, d, `${tag}-${name}`);
        }
        // With a mouse: Reply beside a card on hover, whole; and the keyboard on it never moves the chat sideways.
        if (!d.finger && (!ONLY.length || ONLY.includes("reply"))) {
          await toTop(app, 4);
          await wait(400);
          const c = await rect(app, `[data-card="${id(4)}"]`);
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c.x + 40, y: c.y + 24 });
          await wait(400);
          const reply = `(() => { const a = document.querySelector('[data-card="${id(4)}"]').closest('.iac-bw').querySelector('.iac-acts'); const l = document.querySelector('.iac-log'); const r = a.getBoundingClientRect(); const e = l.getBoundingClientRect(); return { seen: getComputedStyle(a).visibility === 'visible', cut: Math.round(r.right - (e.left + l.clientWidth)), card: Math.round(document.querySelector('[data-card="${id(4)}"]').getBoundingClientRect().width), chat: l.clientWidth, left: l.scrollLeft }; })()`;
          const s = await app.run(reply);
          if (!s.seen || s.cut > 0) notes.push(`${tag}-reply: Reply is not whole ${J(s)}`);
          await take(app, d, `${tag}-reply`);
          await app.run(`(() => { const b = [...document.querySelector('[data-card="${id(4)}"]').closest('.iac-bw').querySelectorAll('.iac-act')].at(-1); b.focus({ focusVisible: true }); return true; })()`);
          await wait(200);
          const f = await app.run(reply);
          if (f.left !== 0) notes.push(`${tag}-reply: the keyboard on Reply moved the chat ${J(f)}`);
          console.error(`${tag} reply: ${J(s)} focused ${J(f)}`);
          for (const f of await app.run(`${REPLIES}(14)`)) notes.push(`${tag}-reply: ${f}`);
          await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 4 });
        }
        // Read as they stand: nothing in a poll or a checklist to press. A card of blocks offers no Share, an old one does.
        if (want("poll")) {
          const s = await app.run(`({ poll: document.querySelectorAll('[data-card="${id(9)}"] .c2-bs :is(button, [role=radio], [role=checkbox])').length, list: document.querySelectorAll('[data-card="${id(7)}"] .c2-bs :is(button, [role=checkbox])').length, picked: document.querySelector('[data-card="${id(9)}"] .c2-choice .is-picked .c2-t')?.textContent })`);
          if (s.poll || s.list || !/Tr/.test(s.picked ?? "")) notes.push(`${tag}-poll: ${J(s)}`);
          for (const [n, offered] of [[9, false], [4, true]]) {
            await toTop(app, n);
            await app.run(`document.querySelector('[data-card="${id(n)}"] .c2-top button[aria-label="Card actions"]').click()`);
            await app.until(`!!document.querySelector('.u-menu-i')`, 5_000).catch(() => notes.push(`${tag}-share: card ${n} has no menu`));
            const lines = await app.run(`[...document.querySelectorAll('.u-menu-i')].map((x) => x.textContent.trim())`);
            if (lines.some((l) => /Share/.test(l)) !== offered) notes.push(`${tag}-share: card ${n} offers ${J(lines)}`);
            if (offered) {
              await app.run(`[...document.querySelectorAll('.u-menu-i')].find((x) => /Share/.test(x.textContent))?.click()`);
              await app.until(`!!document.querySelector('.iac-share .u-seg')`, 8_000).catch(() => notes.push(`${tag}-share: no sheet`));
              await take(app, d, `${tag}-share`);
            }
            await escape(app);
          }
          await app.run(`document.querySelector('[data-card="${id(4)}"] .c2-top button[aria-label="Card actions"]').click()`);
          await app.until(`!!document.querySelector('.u-menu-i')`, 5_000).catch(() => {});
          await app.run(`[...document.querySelectorAll('.u-menu-i')].find((x) => /Revoke/.test(x.textContent))?.click()`);
          await app.until(`/Revoke this card/.test(document.body.innerText)`, 8_000).catch(() => notes.push(`${tag}-revoke: nothing asked`));
          await take(app, d, `${tag}-revoke`);
          await escape(app);
        }
        if (!ONLY.length || ONLY.includes("menu")) {
          await toTop(app, 5);
          await wait(400);
          await app.run(`document.querySelector('[data-card="${id(5)}"] .c2-top button[aria-label="Card actions"]').click()`);
          await app.until(`!!document.querySelector('.u-menu-i')`, 5_000).catch(() => notes.push(`${tag}-menu: the menu did not open`));
          await take(app, d, `${tag}-menu`);
          await app.run(`(() => { const i = [...document.querySelectorAll('.u-menu-i')].find((x) => /Expand/.test(x.textContent)); i?.click(); return !!i; })()`);
          await app.until(`!!document.querySelector('.iac-card-sheet .c2-bs.is-full')`, 5_000).catch(() => notes.push(`${tag}-expand: the card did not expand`));
          await take(app, d, `${tag}-expand`);
          await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await wait(500);
          await toTop(app, 1);
          await wait(300);
          await app.run(`document.querySelector('[data-card="${id(1)}"] .c2-top button[aria-label="Card actions"]').click()`);
          await app.until(`!!document.querySelector('.u-menu-i')`, 5_000).catch(() => {});
          await app.run(`(() => { const i = [...document.querySelectorAll('.u-menu-i')].find((x) => /Expand/.test(x.textContent)); i?.click(); return !!i; })()`);
          await app.until(`!!document.querySelector('.iac-card-sheet .c2-bs.is-full .c2-plot')`, 5_000).catch(() => notes.push(`${tag}-expand-price: the card did not expand`));
          await take(app, d, `${tag}-expand-price`);
          await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
          await wait(500);
        }
        if (!ONLY.length || ONLY.includes("scrub")) {
          await toTop(app, 1);
          await wait(500);
          const r = await rect(app, `[data-card="${id(1)}"] .c2-plot-b`);
          const p = { x: r.x + r.w * 0.56, y: r.y + r.h * 0.5 };
          if (d.finger) await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [p] });
          await app.send(...(d.finger ? ["Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: p.x + 6, y: p.y }] }] : ["Input.dispatchMouseEvent", { type: "mouseMoved", ...p }]));
          await wait(400);
          if (!(await app.run(`!!document.querySelector('[data-card="${id(1)}"] .c2-plot.is-on')`))) notes.push(`${tag}-scrub: the line did not take the pointer`);
          await take(app, d, `${tag}-scrub`);
          if (d.finger) await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          else await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 4 });
        }
        if (want("rtl")) {
          await app.run(`(document.documentElement.dir = 'rtl', true)`);
          for (const [name, n] of [["price", 1], ["poll", 9], ["flight", 8], ["steps", 6]]) {
            await toTop(app, n);
            await take(app, d, `${tag}-rtl-${name}`);
          }
          await app.run(`(document.documentElement.removeAttribute('dir'), true)`);
        }
        if (want("states")) {
          const st = states();
          await app.run(`__pill.inApp.cards(${J(st.cards)})`);
          await app.run(`__pill.inApp.standIn(${J({ feed: st.feed })})`);
          await app.until(`document.querySelectorAll('.iac .iac-card.v2').length === ${st.feed.messages.length} && document.querySelectorAll('.iac-card.wait').length === 1`, 20_000);
          const words = (n) => app.run(`document.querySelector('[data-card="${id(n)}"] .iac-card-gone')?.textContent ?? ''`);
          for (const [n, say] of [[34, /files removed/], [35, /Link turned off/], [36, /Card removed/], [37, /Offline/], [38, /no longer kept/]]) if (!say.test(await words(n))) notes.push(`${tag}-state: card ${n} says ${J(await words(n))}`);
          for (const [name, n] of [["bars", 21], ["previews", 23], ["state-read", 31], ["state-ended", 33], ["state-gone", 36], ["state-empty", 39], ["extreme-figures", 42], ["extreme-options", 43], ["extreme-parts", 44], ["extreme-steps", 46], ["extreme-route", 47], ["words-verdict", 51], ["pick-last", 52], ["words-headline", 53], ["parts-three", 54], ["parts-eight", 55], ["title-expired", 56], ["title-ending", 57], ["words-change", 58], ["figures-long", 59], ["words-figure", 60], ["price-small", 63], ["figures-uneven", 64], ["words-minus", 65], ["words-scale", 66]]) {
            await toTop(app, n);
            await wait(700);
            await toTop(app, n);
            await take(app, d, `${tag}-${name}`);
          }
          // Two of them do stand side by side, so what HELD says of their bars is of something; the narrowest stacks them.
          const pair = await app.run(`(() => { const [a, b] = [...document.querySelectorAll('[data-card="${id(64)}"] .c2-m')].map((e) => ({ y: e.getBoundingClientRect().top, bars: e.querySelector('.c2-mini').getBoundingClientRect().bottom, h: e.querySelector('.c2-mv').getBoundingClientRect().height })); return { side: a.y === b.y, step: b.bars - a.bars, drops: b.h > a.h, card: Math.round(document.querySelector('[data-card="${id(64)}"]').getBoundingClientRect().width) }; })()`);
          console.error(`${tag} figures-uneven: ${J(pair)}`);
          if (d.name === "narrowest" ? pair.side : !pair.side || pair.step !== 0) notes.push(`${tag}-figures-uneven: ${J(pair)}`);
          // A hand on the line: the point in the words' own scale, and its day with no hour.
          for (const [name, n, says] of [["words-minus-read", 65, /^\u2212\$3\.3M \d+ [A-Z][a-z]{2}$/], ["words-scale-read", 66, /^AED 0\.90M \d+ [A-Z][a-z]{2}$/]]) {
            await toTop(app, n);
            await app.run(`(document.querySelector('[data-card="${id(n)}"] .c2-plot-b').focus({ focusVisible: true }), true)`);
            // Its third point, where the change is one.
            for (const key of ["Home", "ArrowRight", "ArrowRight"]) for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key, code: key });
            await take(app, d, `${tag}-${name}`);
            const read = await app.run(`(() => { const c = document.querySelector('[data-card="${id(n)}"]'); return c.querySelector('.c2-at').getAttribute('aria-label') + ' ' + c.querySelector('.c2-beside').textContent; })()`);
            if (!says.test(read)) notes.push(`${tag}-${name}: ${J(read)}`);
            await app.run("(document.activeElement.blur(), true)");
          }
          await toTop(app, 43);
          await app.run(`document.querySelector('[data-card="${id(43)}"] .c2-top button[aria-label="Card actions"]').click()`);
          await app.until(`!!document.querySelector('.u-menu-i')`, 5_000).catch(() => {});
          await app.run(`[...document.querySelectorAll('.u-menu-i')].find((x) => /Expand/.test(x.textContent))?.click()`);
          await app.until(`!!document.querySelector('.iac-card-sheet .c2-bs.is-full')`, 5_000).catch(() => notes.push(`${tag}-extreme-expand: the card did not expand`));
          await take(app, d, `${tag}-extreme-expand`);
          await escape(app);
          await toTop(app, 55);
          await app.run(`document.querySelector('[data-card="${id(55)}"] .c2-top button[aria-label="Card actions"]').click()`);
          await app.until(`!!document.querySelector('.u-menu-i')`, 5_000).catch(() => {});
          await app.run(`[...document.querySelectorAll('.u-menu-i')].find((x) => /Expand/.test(x.textContent))?.click()`);
          await app.until(`document.querySelectorAll('.iac-card-sheet .c2-key li').length === 8`, 5_000).catch(() => notes.push(`${tag}-parts-expand: not every part is named`));
          await take(app, d, `${tag}-parts-expand`);
          await escape(app);
          // Changed in place: its next version, pictured while its cue shows (900ms).
          await toTop(app, 32);
          await wait(300);
          const next = { ...st, cards: { ...st.cards, cards: st.cards.cards.map((c) => (c.card.id === id(32) ? { ...c, card: { ...c.card, version: 2 }, content: { ...c.content, data: { ...c.content.data, value: 51_300 } } } : c)) } };
          await app.run(`__pill.inApp.cards(${J(next.cards)})`);
          await app.until(`!!document.querySelector('[data-card="${id(32)}"].fresh')`, 5_000).catch(() => notes.push(`${tag}-state-updated: nothing said it changed`));
          await take(app, d, `${tag}-state-updated`, 60);
        }
        if (thread) {
          await app.run(`__pill.inApp.cards(${J({ cards: cardsV2(thread.project, thread.id), features: V2 })})`);
          const show = async (n, name) => {
            for (let i = 0; i < 3; i++) (await app.run(`document.querySelector('.tcard[data-card-in="${id(n)}"]')?.scrollIntoView({ block: 'start' }); true`), await wait(500));
            await take(app, d, `${tag}-${name}`);
          };
          if (want("thread") || want("member")) {
            await app.run(`__pill.go(${J({ project: thread.project, screen: { kind: "thread", id: thread.id } })})`);
            await app.until(`document.querySelectorAll('.tcard .iac-card.v2[data-card]').length === 5`, 20_000).catch(() => notes.push(`${tag}-thread: its cards were not drawn`));
            if (want("thread")) await show(11, "thread");
            if (want("member")) {
              await show(4, "member");
              const tones = await app.run(`(() => { const t = document.querySelector('.me-b .tcard .iac-card.v2'); return t ? { card: getComputedStyle(t).backgroundColor, bubble: getComputedStyle(t.closest('.me-b')).backgroundColor, w: Math.round(t.getBoundingClientRect().width), room: Math.round(t.parentElement.parentElement.getBoundingClientRect().width) } : null; })()`);
              if (!tones || tones.card === tones.bubble) notes.push(`${tag}-member: ${J(tones)}`);
            }
          }
          if (want("discussion")) {
            await app.run(`__pill.go(${J({ project: thread.project, screen: { kind: "thread", id: thread.talk } })})`);
            await app.until(`document.querySelectorAll('.tcard .iac-card.v2[data-card]').length === 3`, 20_000).catch(() => notes.push(`${tag}-discussion: its cards were not drawn`));
            await show(6, "discussion");
            await show(9, "discussion-poll");
          }
        }
      } catch (e) {
        notes.push(`${tag}: ${String(e?.message ?? e).slice(0, 500)}`);
        await app.shot(join(out, `${tag}-error.png`)).catch(() => {});
      }
    }
  } finally {
    await app.close();
  }
}
// The app in its other languages, on a hub that offers them (a Chinese font must be installed): the words of a card's
// tight rows, Low, High, Goal, Other and how many parts, beside figures as wide as they are.
const phone = DEVICES.find((d) => d.name === "phone");
if (phone && want("language")) {
  const was = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "i18n_chinese" });
  const app = await openApp({ width: phone.width, height: phone.height, hover: false, chrome: ["--font-render-hinting=none"] });
  if (was === undefined) delete process.env.PILL_DEMO_HUB_ENV;
  else process.env.PILL_DEMO_HUB_ENV = was;
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: phone.width, height: phone.height, deviceScaleFactor: 2, mobile: true });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const [locale, says] of [["zh-CN", ["最低", "最高", "目标值", "其他", "2 项"]], ["zh-TW", ["最低", "最高", "目標值", "其他", "2 項"]]]) {
      cmd(app.hub, "member.set_ui_prefs", { locale });
      for (const mode of env("SHOTS_MODES", "ink,paper")) {
        const tag = `phone-${locale}-${mode === "ink" ? "dark" : "light"}`;
        try {
          await load(app, phone, mode);
          await app.until(`document.documentElement.lang.startsWith('zh') && document.documentElement.lang !== 'en'`, 20_000);
          const cards = [...cardsV2(), ...statesV2().cards.filter((c) => c.card.id === id(55))];
          await app.run(`__pill.inApp.cards(${J({ cards, features: V2 })})`);
          const messages = cards.map((c, i) => ({ message_id: `z${i}`, side: "in", text: "", at: at(cards.length - i), card: { id: c.card.id, title: c.card.title, view: c.card } }));
          await app.run(`__pill.inApp.standIn(${J({ feed: { rev: 9, thread: "thr_stand_in", typing: false, messages, reactions: {} } })})`);
          await app.run(`__pill.go(${J({ project: null, screen: { kind: "in-app" } })})`);
          await app.until(`document.querySelectorAll('.iac .iac-card.v2').length === ${cards.length} && !document.querySelector('.iac-card.wait')`, 20_000);
          for (const [name, n] of [["price", 1], ["goal", 2], ["breakdown", 5], ["parts-eight", 55]]) {
            await toTop(app, n);
            await wait(700);
            await toTop(app, n);
            await take(app, phone, `${tag}-${name}`);
          }
          const said = await app.run(`[1, 2, 55].map((n) => document.querySelector('[data-card$="' + String(n).padStart(2, '0') + '"] .c2-bs').innerText).join(' ')`);
          for (const word of says) if (!said.includes(word)) notes.push(`${tag}: nothing says ${word}`);
          // The app's own words alone: "Lowest", "Highest", "To goal" and "past 30 days" are what an agent wrote on the card, and stay so.
          for (const word of [/\bLow\b/, /\bHigh\b/, /\bGoal\b/, /\bparts\b/, /\bpast (?!30 days)/]) if (word.test(said)) notes.push(`${tag}: ${word.source} is in English`);
        } catch (e) {
          notes.push(`${tag}: ${String(e?.message ?? e).slice(0, 500)}`);
          await app.shot(join(out, `${tag}-error.png`)).catch(() => {});
        }
      }
    }
  } finally {
    await app.close();
  }
}
console.log(J({ notes }, null, 1));
process.exit(notes.length ? 1 : 0);
