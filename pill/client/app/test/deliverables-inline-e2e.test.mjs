// Where a thread's deliverable cards stand, in a real Chromium on the real demo hub (waves/active #18911;
// DELIVERABLES_UNIFIED_SPEC 9.1, 11.1). A file made in a thread's first turn stays in that turn while later turns go on
// under it: never stuck after the last turn above the composer. A file revised in a later turn leaves one quiet line
// where it was made and its live card where it was changed. A file whose turn is above Show earlier is not drawn until
// that turn is read in, and More opens it meanwhile. More's quick list opens a file as its card does: beside the
// thread on a desktop, Expanded on a tablet (under 900px of host), Full screen on a phone.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { seedInline, seedPaged } from "./deliverables-inline-seed.mjs";

const J = JSON.stringify;
const step = (what) => console.log(`step: ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const msgs = `document.querySelector('.th .msgs')`;
const held = (id) => `__pill.the().thread(${J(id)})`;
const card = (id) => `document.querySelector(${J(`.th .msgs .dlc[data-deliverable="${id}"]`)})`;
const folded = (id) => `document.querySelector(${J(`.th .msgs .dlc-folded[data-deliverable="${id}"]`)})`;
const menuOpen = `document.querySelector('[data-slot=menu-content]:popover-open')`;
const quick = `[...document.querySelectorAll('[data-slot=menu-content]:popover-open .dlmi:not(.dlmi-more)')]`;

/** Where every card and folded row stands: the agent turn it is in (its index among the turns drawn), and its box. */
const LAYOUT = `(() => {
  const m = ${msgs};
  const ags = [...m.querySelectorAll(':scope > article.ag')];
  const where = (el) => { const a = el.closest('article.ag'); return a && a.parentElement === m ? ags.indexOf(a) : -1; };
  const box = (el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom) }; };
  return {
    turns: ags.map((a) => ({ k: a.dataset.k, ...box(a), cards: a.querySelectorAll('.dlc').length, folded: a.querySelectorAll('.dlc-folded').length })),
    cards: [...m.querySelectorAll('.dlc')].map((c) => ({ id: c.dataset.deliverable, turn: where(c), ...box(c) })),
    folded: [...m.querySelectorAll('.dlc-folded')].map((c) => ({ id: c.dataset.deliverable, turn: where(c), ...box(c) })),
    loose: m.querySelectorAll(':scope > .dlc-list, :scope > .dlc-loose').length,
    lastChild: [...m.children].filter((e) => e.matches('[data-k], .dlc-list')).pop()?.tagName ?? null,
  };
})()`;

async function openThread(app, project, thread) {
  await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(thread)} } })`);
  await app.until(`${msgs} && ${held(thread)} && !${held(thread)}.loading && ${msgs}.querySelectorAll(':scope > article.ag').length > 0`, 30_000);
}

/** The page again at the size just set, so the app reads its frame (phone, tablet) afresh. */
async function reload(app) {
  await app.send("Page.reload", { ignoreCache: false });
  await sleep(500);
  await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
}

async function more(app) {
  await app.run(`document.querySelector('.thh [aria-label=More]').click()`);
  await app.until(`!!${menuOpen}`);
}

async function closeMenu(app) {
  await app.run(`${menuOpen} && document.querySelector('.thh [aria-label=More]').click()`);
  await app.until(`!${menuOpen}`).catch(() => app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" }));
}

test("a file stays in the turn that made it; a revision folds the earlier card; More opens each file by the host's rule", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    await app.listen();
    const project = app.world.projects[0];
    step("four turns: the note made after the first, the budget and the venues after the second, both revised after the third");
    const w = await seedInline(app.hub, project);
    console.log(`seeded ${J(w)}`);

    step("opened at 1440, held at its end: both live cards in turn 3, both earlier revisions in turn 2, nothing under turn 4");
    await openThread(app, project, w.thread);
    // A long thread draws only the turns near the screen (virtual.ts): at its end, turns 2 to 4 at least.
    await app.until(`!!${card(w.budget)} && !!${card(w.venue)} && !!${folded(w.budget)} && !!${folded(w.venue)}`, 30_000);
    await sleep(800);
    const laid = await app.run(LAYOUT);
    const n = laid.turns.length;
    assert.ok(n >= 3, `at least turns 2 to 4 drawn: ${J(laid)}`);
    for (const id of [w.budget, w.venue]) assert.equal(laid.cards.find((c) => c.id === id)?.turn, n - 2, `${id}'s live card in turn 3, the one before the last: ${J(laid)}`);
    assert.deepEqual(laid.folded.map((c) => c.turn), [n - 3, n - 3], `both earlier revisions' lines in turn 2: ${J(laid)}`);
    assert.deepEqual(laid.folded.map((c) => c.id).sort(), [w.budget, w.venue].sort(), J(laid));
    assert.equal(laid.turns[n - 1].cards + laid.turns[n - 1].folded, 0, `the last turn changed no file: ${J(laid)}`);
    assert.equal(laid.loose, 0, `no cards after the turns: ${J(laid)}`);
    assert.equal(laid.lastChild, "ARTICLE", `the last turn is the end of the flow: ${J(laid)}`);
    assert.ok(Math.max(...laid.cards.filter((c) => c.turn === n - 2).map((c) => c.bottom)) < laid.turns[n - 1].top, `the live cards end above the last turn: ${J(laid)}`);
    const [r0, r1] = laid.folded;
    assert.ok(r1.top >= r0.bottom, `two folded rows, the second under the first, never over it: ${J(laid.folded)}`);
    assert.ok(r0.bottom - r0.top <= 48 && r1.bottom - r1.top <= 48, `one line each, never a crop: ${J(laid.folded)}`);
    assert.equal(await app.run(`${folded(w.budget)}.querySelector('.dlc-crop')`), null);
    assert.match(await app.run(`${folded(w.budget)}.textContent`), /Budget plan\.md\s*Earlier revision/);
    assert.equal(await app.run(`${folded(w.budget)}.closest('.dlc-list').getAttribute('role')`), "group", "a group in the turn, not a landmark");
    // No scrollbar chrome in a crop: every scrolling part inside it draws none.
    const bars = await app.run(`[...document.querySelectorAll('.th .msgs .dlc-crop *')].filter((e) => { const cs = getComputedStyle(e); return /(auto|scroll)/.test(cs.overflowY + cs.overflowX) && cs.scrollbarWidth !== 'none'; }).length`);
    assert.equal(bars, 0, "a scrolling part of a crop that would draw a scrollbar");

    step("read again (the 20s poll's path): the same card elements, none mounted again");
    await app.run(`(window.__cards = [${card(w.budget)}, ${folded(w.budget)}, ${card(w.venue)}, ${folded(w.venue)}], true)`);
    await sleep(21_500);
    assert.equal(await app.run(`window.__cards[0] === ${card(w.budget)} && window.__cards[1] === ${folded(w.budget)} && window.__cards[2] === ${card(w.venue)} && window.__cards[3] === ${folded(w.venue)}`), true, "the same nodes after a read");

    step("scrolled to the top: the note's card in turn 1, ending above turn 2");
    for (let i = 0; i < 20 && !(await app.run(`!!${card(w.note)}`)); i++) {
      await app.run(`(${msgs}.scrollTop = 0, true)`);
      await sleep(300);
    }
    await app.until(`!!${card(w.note)}`, 10_000);
    const top = await app.run(LAYOUT);
    const note = top.cards.find((c) => c.id === w.note);
    assert.equal(note?.turn, 0, `in the first agent turn: ${J(top)}`);
    assert.ok(top.turns.length >= 2 && note.bottom < top.turns[1].top, `the note's card ends above the second turn: ${J(top)}`);
    assert.equal(top.turns[0].cards, 1, J(top));
    await app.run(`(${msgs}.scrollTop = ${msgs}.scrollHeight, true)`);
    await app.until(`!!${folded(w.budget)}`, 10_000);

    step("the folded line opens the file beside the thread");
    await app.run(`${folded(w.budget)}.querySelector('button').click()`);
    await app.until(`${card(w.budget)}?.querySelector('.dlc-act')?.getAttribute('aria-pressed') === 'true'`, 15_000);
    assert.ok(await app.run(`!!document.querySelector('.th > .dlp')`), "the Side Panel");

    step("More lists both files, newest first, Beside on the one beside the thread; the head keeps its tools and the compact Deliverables and files control");
    const tools = await app.run(`[...document.querySelectorAll('.thh > :is(button, [role=button]):not(.bk)')].map((b) => b.getAttribute('aria-label') ?? b.textContent.trim())`);
    // Wave N13 (owner-approved): Deliverables and files joins Lineage and More once the thread has any.
    assert.ok(tools.length <= 3 && tools.includes("More"), `the head's tools: ${J(tools)}`);
    assert.equal(tools.filter((t) => /^Deliverables and files, \d+$/.test(t)).length, 1, `one Deliverables and files control with its count: ${J(tools)}`);
    await more(app);
    const rows1 = await app.run(`${quick}.map((m) => ({ name: m.querySelector('.dlmi-n').textContent, meta: m.querySelector('.mt')?.textContent ?? '' }))`);
    assert.deepEqual(rows1, [{ name: "Venue shortlist.md", meta: "Rev 2" }, { name: "Budget plan.md", meta: "Beside" }, { name: "Launch note.md", meta: "" }], J(rows1));
    assert.equal(await app.run(`${menuOpen}.querySelector('.mi-lbl')?.textContent.trim()`), "Deliverables", "the files' heading");
    assert.equal(await app.run(`!!${menuOpen}.querySelector('.mi-lbl')?.closest('[role=menuitem]')`), false, "the heading is nothing to press");
    await app.run(`${quick}.find((m) => m.textContent.includes('Launch note.md')).click()`);
    // The note's turn may be out of the drawn turns at the thread's end: Beside is read off More and the budget's card.
    await app.until(`${card(w.budget)}?.querySelector('.dlc-act')?.getAttribute('aria-pressed') !== 'true' && !!document.querySelector('.th > .dlp')`, 15_000);
    assert.equal(await app.run(`location.hash.includes('deliverable/')`), false, "beside the thread, not Expanded");
    await more(app);
    const rows2 = await app.run(`${quick}.map((m) => m.querySelector('.mt')?.textContent ?? '')`);
    assert.deepEqual(rows2, ["Rev 2", "Rev 2", "Beside"], J(rows2));
    await closeMenu(app);

    step("a tablet (834, a finger): More opens the file Expanded");
    await app.send("Emulation.setDeviceMetricsOverride", { width: 834, height: 1194, deviceScaleFactor: 2, mobile: false });
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await reload(app);
    await openThread(app, project, w.thread);
    await app.until(`!!${card(w.budget)} && !!${folded(w.budget)} && !!${folded(w.venue)}`, 20_000);
    const tablet = await app.run(LAYOUT);
    assert.equal(tablet.loose, 0, J(tablet));
    assert.ok(tablet.cards.every((c) => c.turn >= 0) && tablet.folded.every((c) => c.turn >= 0), `every card in a turn: ${J(tablet)}`);
    const rowsT = await app.run(`[...document.querySelectorAll('.th .msgs .dlc-folded button')].map((b) => { const r = b.closest('.dlc-folded').getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(b.getBoundingClientRect().height) }; })`);
    assert.equal(rowsT.length, 2, J(rowsT));
    assert.ok(rowsT.every((r) => r.h >= 44), `a finger's rows: ${J(rowsT)}`);
    assert.ok(rowsT[1].top >= rowsT[0].bottom, `the second folded row under the first: ${J(rowsT)}`);
    await more(app);
    await app.run(`${quick}.find((m) => m.textContent.includes('Launch note.md')).click()`);
    await app.until(`location.hash.includes(${J(`deliverable/${w.note}`)})`, 15_000);
    await app.until(`!!document.querySelector('section.dlv:not([data-placement=inline])')`, 15_000);

    step("a phone (390, a finger): More opens the file Full screen");
    await app.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await reload(app);
    await openThread(app, project, w.thread);
    await app.until(`!!${card(w.budget)}`, 20_000);
    const phone = await app.run(LAYOUT);
    assert.equal(phone.loose, 0, J(phone));
    assert.ok(phone.cards.every((c) => c.turn >= 0), `every card in a turn: ${J(phone)}`);
    if (phone.folded.length === 2) assert.ok(phone.folded[1].top >= phone.folded[0].bottom, `folded rows apart on a phone: ${J(phone.folded)}`);
    await more(app);
    await app.run(`${quick}.find((m) => m.textContent.includes('Budget plan.md')).click()`);
    await app.until(`location.hash.includes(${J(`deliverable/${w.budget}`)})`, 15_000);
    await app.until(`!!document.querySelector('section.dlv:not([data-placement=inline])')`, 15_000);
    const placement = await app.run(`document.querySelector('section.dlv:not([data-placement=inline])').dataset.placement`);
    assert.ok(["mobile", "fullpage"].includes(placement), placement);
    const errors = app.said.filter((s) => s.level === "error").map((s) => s.text.slice(0, 300));
    if (errors.length) console.log(`the page said: ${J(errors.slice(0, 10))}`);
  } finally {
    await app.close();
  }
});

test("a file whose turn is above Show earlier is not drawn at the end; More opens it; it lands in its turn once read in", async (t) => {
  const app = await openApp({ width: 1440, height: 900, hover: true, signal: t.signal });
  try {
    const project = app.world.projects[0];
    step("a file after the first turn, then two tall turns: the first turn starts above the first window");
    const w = await seedPaged(app.hub, project);
    console.log(`seeded ${J(w)}`);
    await openThread(app, project, w.thread);
    await sleep(2_500);
    const win = await app.run(`(() => { const w = ${held(w.thread)}; return { more: w.more, n: w.pieces.length }; })()`);
    assert.equal(win.more, true, `older pieces are still to come: ${J(win)}`);
    // The cards are read as the thread opens; a beat for the read and a draw.
    await sleep(1_500);
    const laid = await app.run(LAYOUT);
    assert.equal(laid.cards.length + laid.folded.length, 0, `no card anywhere in the thread: ${J(laid)}`);
    assert.equal(laid.loose, 0, `nothing stuck after the last turn: ${J(laid)}`);

    step("More lists it, and opens it beside the thread");
    await more(app);
    const names = await app.run(`${quick}.map((m) => m.querySelector('.dlmi-n').textContent)`);
    assert.deepEqual(names, ["Rollout plan.md"]);
    await app.run(`${quick}[0].click()`);
    await app.until(`!!document.querySelector('.th > .dlp section.dlv')`, 15_000);

    step("Show earlier, until the first turn is read in: the card lands in it");
    for (let i = 0; i < 6 && !(await app.run(`!!${card(w.old)}`)); i++) {
      await app.run(`${msgs}.scrollTop = 0; document.querySelector('.th .th-earlier button')?.click(); true`);
      await app.until(`!${held(w.thread)}.loading`, 15_000).catch(() => null);
      await sleep(1_000);
    }
    await app.until(`!!${card(w.old)}`, 15_000);
    const after = await app.run(LAYOUT);
    assert.equal(after.cards.find((c) => c.id === w.old)?.turn, 0, `in the first agent turn: ${J(after)}`);
    assert.equal(after.loose, 0, J(after));
  } finally {
    await app.close();
  }
});
