// Pictures for the visual audit and the owner's sign-off of PC-3b (pill.link cards drawn in project threads and
// discussions), on the live app: at a computer's 1440x900 with a mouse, an iPad's 834x1194 and a phone's 390x844 with a
// finger, in Ink (dark) and Paper (light). A real project thread and a real discussion of the demo hub's own project,
// their transcripts said as a node says them (`/__demo/say`): an agent's reply naming cards (`[[pill:card:crd_…]]`),
// and the member's own message naming one; the cards are stand-in cards of that project (`__pill.inApp.cards`), one of
// them walled off from the discussion (`shownIn`), as the hub's `cards::app::shown_in` holds them.
//
//   thread-cards          A project thread: the member's message naming a compare card, the agent's reply naming a
//                         price card, a stat card and a mini-app, each in its place between the words.
//   thread-member-card    The member's own message naming a card: a whole card's width, one tone step off its bubble.
//   thread-miniapp-open   The mini-app expanded from the thread (Expand). The desktop presses the poll inline first:
//                         the action must reach the hub's stand-in (`__pill.inApp.cardActions`).
//   discussion-cards      A discussion: a timeline, a checklist and a breakdown in the agent's reply, and a card of
//                         another thread's said so in a line ("Not a card of this thread").
//   discussion-share      Share as pill.link from a discussion's card: expiry, password, Hide preview.
//
// Each picture's page is read for what it must show; anything found is noted in notes.json and the script exits 1.
// SHOTS_DEVICES=desktop,phone and SHOTS_MODES=ink take only those.
// CHROME=… node test/thread-cards-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cards, id } from "./cards-fixture.mjs";

const out = resolve(process.argv[2] ?? "thread-cards-shots");
mkdirSync(join(out, "webp"), { recursive: true });
const J = JSON.stringify;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const screens = [];

const ONLY = (process.env.SHOTS_DEVICES ?? "").split(",").filter(Boolean);
const MODES = (process.env.SHOTS_MODES ?? "ink,paper").split(",").filter(Boolean);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((d) => !ONLY.length || ONLY.includes(d.name));

// Sideways: the page, a card's own content past its edge, or a card past the thread's column.
const SIDEWAYS = `(() => { const d = document.documentElement; const out = d.scrollWidth > innerWidth + 1 ? ['page ' + d.scrollWidth + '>' + innerWidth] : []; for (const b of document.querySelectorAll('.u-sheet-b')) { if (b.scrollWidth > b.clientWidth + 1) out.push('sheet ' + b.scrollWidth + '>' + b.clientWidth); const t = b.querySelector('.iac-share-t'); if (t && t.getBoundingClientRect().top < b.getBoundingClientRect().top - 0.5) out.push('the name of the shared card is cut by its sheet'); } for (const c of document.querySelectorAll('.tcard .iac-card')) if (c.scrollWidth > c.clientWidth + 1) out.push((c.dataset.card || 'card') + ' ' + c.scrollWidth + '>' + c.clientWidth); for (const t of document.querySelectorAll('.tcard')) { const col = t.parentElement.getBoundingClientRect(); const r = t.getBoundingClientRect(); if (r.right > col.right + 1 || r.left < col.left - 1) out.push('past its column ' + (t.dataset.cardIn || '')); } return out; })()`;

// A card's quiet strip: one row, its first word in line with the card's title, and none of the metadata the owner took
// off (ask_01MADHHEGA4CB1K6J174MT4Z4F): no in-app badge, no type word over the title, no days left that are days away.
const QUIET = `(() => { const out = []; for (const c of document.querySelectorAll('.iac-card[data-card]')) { const n = c.dataset.card.slice(-2); const said = c.innerText; if (/in-app only|\\d+d left|No expiry/i.test(said)) out.push(n + ' says ' + /in-app only|\\d+d left|No expiry/i.exec(said)[0]); if (c.firstElementChild?.firstElementChild?.className !== 'iac-card-t') out.push(n + ' does not lead with its title'); const s = c.querySelector(':scope > .iac-card-acts'); if (!s) continue; const kids = [...s.children].map((k) => k.getBoundingClientRect()); const mid = (r) => (r.top + r.bottom) / 2; if (kids.some((r) => Math.abs(mid(r) - mid(kids[0])) > 2)) out.push(n + ' strip on two rows'); const t = c.querySelector('.iac-card-t').getBoundingClientRect().left; const w = s.firstElementChild.firstElementChild?.getBoundingClientRect().left ?? t; if (Math.abs(w - t) > 1) out.push(n + ' strip ' + Math.round((w - t) * 10) / 10 + 'px off its title'); } return out; })()`;

// What each card in a picture shows: drawn (not a placeholder), its strip's buttons, its width.
const DRAWN = `[...document.querySelectorAll('.tcard')].map((t) => { const c = t.querySelector('.iac-card'); const r = t.getBoundingClientRect(); return { id: t.dataset.cardIn, drawn: !!t.querySelector('[data-card]') && !t.querySelector('.iac-card-ph'), gone: t.querySelector('.iac-card-gone')?.textContent ?? '', strip: [...t.querySelectorAll('.iac-card-acts button')].map((b) => b.textContent.trim()), w: Math.round(r.width), ring: c ? getComputedStyle(c).boxShadow : '' }; })`;

async function setup(app, d) {
  await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
  if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
}
async function load(app, d, mode) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!__pill.inApp && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }, { name: "prefers-color-scheme", value: mode === "ink" ? "dark" : "light" }] });
  else await app.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: mode === "ink" ? "dark" : "light" }] });
  await wait(300);
}
async function shot(app, d, mode, scene, check) {
  const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${scene}.png`;
  await wait(700);
  await app.shot(join(out, file));
  const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 70, clip: { x: 0, y: 0, width: d.width, height: d.height, scale: Number(process.env.SHOTS_SCALE ?? (d.name === "phone" ? 1 : 0.6)) } });
  writeFileSync(join(out, "webp", file.replace(/\.png$/, ".webp")), Buffer.from(g.data, "base64"));
  const found = (await app.run(SIDEWAYS)).map((x) => `sideways: ${x}`);
  const seen = check ? await check(found) : {};
  screens.push({ file, ...seen, found });
  if (found.length) notes.push(`${file}: ${found.join("; ")}`);
}
const go = (app, place) => app.run(`__pill.go(${J(place)})`);
const center = (app, n) => app.run(`(() => { const c = document.querySelector('.tcard[data-card-in="${id(n)}"]'); if (!c) return false; c.scrollIntoView({ block: 'center' }); return true; })()`);
const token = (n) => `[[pill:card:${id(n)}]]`;
/** Whether card `n` stands inside the window (its top band at least), so a picture of it shows it. */
const inView = (n) => `(() => { const t = document.querySelector('.tcard[data-card-in="${id(n)}"]'); if (!t) return false; const r = t.getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight - 160 && r.bottom > 160; })()`;
/** Card `n` centred once the log has settled (a thread's log follows its live end; it moves as it fills). */
const settle = async (app, n) => {
  for (let i = 0; i < 4; i++) {
    await center(app, n);
    await wait(700);
    if (await app.run(inView(n))) return true;
  }
  return false;
};

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  try {
    await setup(app, d);
    await load(app, d, MODES[0] ?? "ink");
    const project = await app.run(`new Promise((done) => { const off = __pill.the().watchList({ kind: "project" }, (keys) => { if (keys.length) { off(); done(keys[0]); } }); setTimeout(() => done(null), 5000); })`);
    if (!project) throw new Error("the demo has no project");
    const member = { kind: "member", member: await app.run(`__pill.the().status.member`) };
    const made = async (name, args) => {
      const a = await app.run(`__pill.the().send(${J(name)}, ${J(args)}).answer`);
      const thread = a?.output?.row?.id ?? a?.output?.thread ?? a?.output?.id;
      if (!a?.ok || !thread) throw new Error(`${name}: ${J(a)}`);
      return thread;
    };
    const say = async (thread, entries) => {
      const said = await fetch(`http://127.0.0.1:${app.port}/__demo/say`, { method: "POST", body: J({ thread, entries }) }).then((r) => r.json());
      if (!said.ok) throw new Error(J(said));
      await wait(900);
    };
    const thread = await made("thread.create", { project, title: "Flat hunt and the Q4 numbers", harness: "claude-code" });
    const discussion = await made("discussion.create", { project, title: "Launch review", first_message: "Where are the visa and the budget at?" });
    // Its first message starts the demo's own turn, which streams a long change of files: the cards are said once it
    // has ended, so no live turn below them pulls the log off them.
    const ended = `((p, id) => { const w = (window.__rows ??= {}); if (!w[id]) { const e = (w[id] = { row: null }); e.stop = p.watchRow("thread", id, (r) => { e.row = r; }); } const r = w[id].row; return !!r && r.state !== "running" && r.state !== "queued" && !!r.last_turn; })(__pill.the(), ${J(discussion)})`;
    await app.until(ended, 90_000).catch(() => notes.push(`${d.name}: the discussion's own turn did not end`));
    await say(thread, [
      { kind: "message", from: member, text: `Pin this one in the thread too:\n\n${token(3)}\n\nAnd how are ENBD and my weight doing?` },
      { kind: "text", text: `ENBD is up this month; the password stays on its link.\n\n${token(1)}\n\nYour weight is trending down, 1.2% under last month:\n\n${token(2)}\n\nAnd for Thursday's lunch, vote here:\n\n${token(7)}\n\nThe link to the poll stays in-app until you share it.` },
    ]);
    await say(discussion, [
      { kind: "text", text: `The visa is in review, two steps done:\n\n${token(5)}\n\nWhat's left to buy before Friday:\n\n${token(4)}\n\nDecember's spend so far:\n\n${token(6)}\n\nThe Q4 draft sits with another thread:\n\n${token(9)}` },
    ]);
    for (const mode of MODES) {
      try {
        await load(app, d, mode);
        // The project's cards, made by the thread; the Q4 draft kept to another thread of no project's (walled off).
        const all = cards(project, thread).map((c) => (c.card.id === id(9) ? { ...c, card: { ...c.card, project: null, thread: "thr_01JDPC3B0000000000000000E1" } } : c));
        await app.run(`__pill.inApp.cards(${J({ cards: all, shownIn: { [id(9)]: ["thr_01JDPC3B0000000000000000E1"] } })})`);

        await go(app, { project, screen: { kind: "thread", id: thread } });
        await app.until(`document.querySelectorAll('.tcard [data-card]').length >= 4`, 20_000).catch(() => notes.push(`${d.name} ${mode}: the thread's cards were not drawn`));
        if (!(await settle(app, 1))) notes.push(`${d.name} ${mode}: the thread's first card is not in view`);
        await shot(app, d, mode, "thread-cards", async (found) => {
          if (!(await app.run(inView(1)))) found.push("the price card is not in view");
          const cs = await app.run(DRAWN);
          for (const n of [3, 1, 2, 7]) {
            const c = cs.find((x) => x.id === id(n));
            if (!c?.drawn) found.push(`card ${n} not drawn ${J(c)}`);
          }
          if (cs.some((c) => c.ring && c.ring !== "none")) found.push(`a ring on a card ${J(cs.map((c) => c.ring))}`);
          found.push(...(await app.run(QUIET)));
          // The member's own message draws its card between its words, never inside a paragraph.
          if (await app.run(`!!document.querySelector('p .tcard, p.utx .tcard')`)) found.push("a card inside a paragraph");
          const s = await app.run(`({ member: !!document.querySelector('.th article.me .tcard[data-card-in="${id(3)}"]'), agent: document.querySelectorAll('.th article:not(.me) .tcard').length })`);
          if (!s.member) found.push("the member's card is not in the member's message");
          if (s.agent < 3) found.push(`the reply draws ${s.agent} cards`);
          return { cards: cs, ...s };
        });

        // The member's own message: its card a whole card's width, one tone step off the bubble.
        if (!(await settle(app, 3))) notes.push(`${d.name} ${mode}: the member's card is not in view`);
        await shot(app, d, mode, "thread-member-card", async (found) => {
          if (!(await app.run(inView(3)))) found.push("the member's card is not in view");
          const s = await app.run(`(() => { const t = document.querySelector('.th article.me .tcard[data-card-in="${id(3)}"]'); if (!t) return null; const b = t.closest('.me-b'); const c = t.querySelector('.iac-card'); const p = t.closest('article.me')?.parentElement; const ps = p ? getComputedStyle(p) : null; const col = p ? p.clientWidth - parseFloat(ps.paddingLeft) - parseFloat(ps.paddingRight) : 0; return { w: Math.round(t.getBoundingClientRect().width), bubble: b ? Math.round(b.getBoundingClientRect().width) : 0, cap: Math.round(Math.min(472, col * 0.88, 560)), cardBg: getComputedStyle(c).backgroundColor, bubbleBg: b ? getComputedStyle(b).backgroundColor : '' }; })()`);
          if (!s) found.push("no card in the member's message");
          else {
            // As wide as a card may be in a message (a whole card's 472, or the message's own cap: 88% of its column),
            // and the card the bubble's whole width inside its padding.
            if (s.bubble < s.cap - 2) found.push(`the member's bubble is ${s.bubble} wide, under its ${s.cap}`);
            if (s.w < s.bubble - 40) found.push(`the member's card is ${s.w} wide in a ${s.bubble} bubble`);
            if (s.cardBg === s.bubbleBg) found.push(`the member's card has the bubble's own tone ${s.cardBg}`);
          }
          return { member: s };
        });

        await center(app, 7);
        await app.until(`(document.querySelector('[data-card="${id(7)}"] .iac-frame')?.getBoundingClientRect().height ?? 0) > 150`, 10_000).catch(() => {});
        if (!d.finger && mode === MODES[0]) {
          let actions = [];
          const hits = [];
          for (let i = 0; i < 3 && !actions.length; i++) {
            await center(app, 7);
            await wait(800);
            // What is under the pointer where it presses: the poll's frame, or what covers it.
            const r = await app.run(`(() => { const f = document.querySelector('[data-card="${id(7)}"] iframe'); const b = f.getBoundingClientRect(); const x = b.x + b.width / 2, y = b.y + 62; const e = document.elementFromPoint(x, y); return { x, y, top: Math.round(b.top), h: Math.round(b.height), hit: e === f ? 'frame' : (e ? e.tagName.toLowerCase() + '.' + String(e.className?.baseVal ?? e.className ?? '').split(' ').slice(0, 3).join('.') : 'none') }; })()`);
            hits.push(r);
            for (const type of ["mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
            await wait(900);
            actions = await app.run(`__pill.inApp.cardActions()`);
          }
          // To this thread, the one it is drawn in (R1 P2-2).
          if (J(actions) !== J([{ card: id(7), payload: { choice: "Zuma" }, thread }])) notes.push(`${d.name} ${mode}: the thread's poll press reached ${J(actions)}; pressed ${J(hits)}`);
        }
        await app.run(`[...document.querySelectorAll('[data-card="${id(7)}"] .iac-card-acts button')].find((b) => b.textContent.trim() === 'Expand')?.click()`);
        await app.until(`!!document.querySelector('.iac-card-sheet iframe')`, 8_000).catch(() => notes.push(`${d.name} ${mode}: Expand drew no sheet`));
        await wait(900);
        await shot(app, d, mode, "thread-miniapp-open", async (found) => {
          const h = await app.run(`document.querySelector('.iac-card-sheet .iac-frame')?.getBoundingClientRect().height ?? 0`);
          if (h < 180 || h === 560) found.push(`expanded frame ${h}`);
          return { h };
        });
        await app.run(`document.querySelector('.iac-card-sheet .u-sheet-x')?.click()`);
        await app.until(`!document.querySelector('.iac-card-sheet')`, 5_000).catch(() => {});

        await go(app, { project, screen: { kind: "thread", id: discussion } });
        await app.until(`document.querySelectorAll('.tcard [data-card]').length >= 3 && !!document.querySelector('.tcard[data-card-in="${id(9)}"] .iac-card-gone')`, 20_000).catch(() => notes.push(`${d.name} ${mode}: the discussion's cards were not drawn`));
        if (!(await settle(app, 5))) notes.push(`${d.name} ${mode}: the discussion's first card is not in view`);
        await shot(app, d, mode, "discussion-cards", async (found) => {
          if (!(await app.run(inView(5)))) found.push("the timeline card is not in view");
          const cs = await app.run(DRAWN);
          for (const n of [5, 4, 6]) if (!cs.find((x) => x.id === id(n))?.drawn) found.push(`card ${n} not drawn`);
          const walled = cs.find((x) => x.id === id(9));
          if (walled?.gone !== "Not a card of this thread" || walled.drawn) found.push(`the walled card ${J(walled)}`);
          found.push(...(await app.run(QUIET)));
          return { cards: cs };
        });

        await settle(app, 4);
        await app.run(`[...document.querySelectorAll('[data-card="${id(4)}"] .iac-card-acts button')].find((b) => b.textContent.trim() === 'Share')?.click()`);
        await app.until(`[...document.querySelectorAll('.u-sheet')].some((s) => /Share as pill\\.link/.test(s.textContent))`, 8_000).catch(() => notes.push(`${d.name} ${mode}: no Share sheet`));
        await shot(app, d, mode, "discussion-share", async (found) => {
          const s = await app.run(`(() => { const s = [...document.querySelectorAll('.u-sheet')].find((x) => /Share as pill\\.link/.test(x.textContent)); return s ? { text: s.innerText, hide: !!s.querySelector('[role=switch], input[type=checkbox]') } : null; })()`);
          if (!s) found.push("no Share sheet");
          else for (const want of ["7 days", "Password", "Hide preview"]) if (!s.text.includes(want)) found.push(`no ${want}`);
          return {};
        });
        await app.run(`[...document.querySelectorAll('.u-sheet button')].find((b) => b.textContent.trim() === 'Cancel')?.click()`);
        await wait(400);
      } catch (e) {
        notes.push(`${d.name} ${mode}: ${String(e?.message ?? e).slice(0, 400)}`);
        await app.shot(join(out, `${d.name}-${mode}-error.png`)).catch(() => {});
      }
    }
  } catch (e) {
    notes.push(`${d.name}: ${String(e?.message ?? e).slice(0, 400)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.json"), J({ notes, screens }, null, 2));
console.log(J({ notes, screens }, null, 2));
process.exit(notes.length ? 1 : 0);
