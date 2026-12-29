// A contact's own permission for public pill.link cards (PC-4b): which contacts have the choice, that it is on until the
// owner turns it off, what a press sends (`contact.update { contact, cards_public_links }`) and how presses are held
// until the hub has them (`pressSaver`); then its switch, first on the stand-in (a person, a group, Read only,
// Fine-tuned, blocked, the owner, a refusal), then on real hubs: one that says `feat:pill_link_cards` (a press kept,
// two at once, one left behind and come back to, the line down), and one that does not, where nothing of it is drawn.
// Each turn is in the contact's Changes, whose Undo moves the switch back.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NOOR, contactWikis } from "../demo/seed.mjs";
import { openApp } from "./browser.mjs";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const asId = (prefix, n) => `${prefix}_01JDAS${String(n).padStart(20, "0")}`;
const NO_CHROME = !process.env.CHROME && "CHROME is not set";
const L = await load("assistant/logic");

test("only a contact whose conversation makes cards has the choice, as the hub's contact_may says", () => {
  const offered = (tier, caps) => L.publicCardsOffered(tier, L.capsOf(tier, caps));
  assert.equal(offered("trusted"), true);
  assert.equal(offered("read_only"), false, "it makes no cards at all");
  assert.equal(offered("blocked"), false);
  assert.equal(offered("owner"), false, "the owner's shares are the Assistant's own setting");
  assert.equal(offered("custom", { auto_reply: true, run_tools: true }), true);
  assert.equal(offered("custom", { auto_reply: true, run_tools: false }), false);
  assert.equal(offered("custom", { auto_reply: false, run_tools: true }), false);
  const hub = readFileSync(resolve(HERE, "../../../crates/hub/src/tools.rs"), "utf8");
  assert.match(hub, /if crate::cards::is_tool\(name\) \{\s*return caller\.cards && caps\.auto_reply && caps\.run_tools && /, "the hub's rule changed: change publicCardsOffered with it");
});

test("on until it is turned off, and a press sends that field alone", () => {
  for (const c of [null, undefined, {}, { cards_public_links: null }, { cards_public_links: true }]) assert.equal(L.publicCardsOn(c), true, J(c));
  assert.equal(L.publicCardsOn({ cards_public_links: false }), false);
  assert.deepEqual(L.publicCardsArgs("ctc_1", false), { contact: "ctc_1", cards_public_links: false });
  assert.deepEqual(L.publicCardsArgs("ctc_1", true), { contact: "ctc_1", cards_public_links: true });
  assert.equal(L.publicCardsNote(false), "Without asking you");
  assert.equal(L.publicCardsNote(true), "For anyone in the group, without asking you");
  for (const words of [L.PUBLIC_CARDS_NAME(), L.publicCardsNote(false), L.publicCardsNote(true)]) assert.deepEqual(L.hygiene(words), [], words);
});

/** A saver whose sends the test answers by hand: what was sent, what was said of a refusal, and what `ctc_1` shows. */
function heldPresses() {
  const sent = [];
  const said = [];
  const saver = L.pressSaver((contact, on) => new Promise((answer) => sent.push({ contact, on, answer })), (name, reason) => said.push([name, reason]));
  const answer = async (i, end) => {
    sent[i].answer(end);
    await new Promise((r) => setTimeout(r, 0));
  };
  return { sent, said, saver, answer, shows: (hub, rev) => saver.shown("ctc_1", hub, rev) };
}

test("a press shows until the contact's row is at the hub's answer, whichever comes first", async () => {
  const p = heldPresses();
  assert.equal(p.shows(true, 5), true, "nothing pressed: the row's");
  p.saver.press("ctc_1", false, "Sam");
  assert.equal(p.shows(true, 5), false, "at once");
  assert.equal(p.saver.shown("ctc_2", true, 5), true, "that contact's alone");
  await p.answer(0, { ok: true, rev: 9 });
  assert.equal(p.shows(true, 5), false, "answered, its row not here yet");
  assert.equal(p.shows(false, 9), false);
  assert.equal(p.shows(true, 12), true, "changed elsewhere since: the row's again");
});

test("two quick presses: sent one at a time, the last one shown all along, whatever rows pass by", async () => {
  const p = heldPresses();
  p.saver.press("ctc_1", false, "Sam");
  p.saver.press("ctc_1", true, "Sam");
  assert.deepEqual(p.sent.map((s) => s.on), [false], "the second waits for the first");
  assert.equal(p.shows(true, 5), true);
  assert.equal(p.shows(false, 9), true, "the first press's row is never drawn");
  await p.answer(0, { ok: true, rev: 9 });
  assert.deepEqual(p.sent.map((s) => s.on), [false, true]);
  assert.equal(p.shows(false, 9), true);
  await p.answer(1, { ok: true, rev: 10 });
  assert.equal(p.shows(false, 9), true, "its row not here yet");
  assert.equal(p.shows(true, 10), true);
  // Back to what is already on its way: nothing more to send.
  p.saver.press("ctc_1", false, "Sam");
  p.saver.press("ctc_1", true, "Sam");
  p.saver.press("ctc_1", false, "Sam");
  await p.answer(2, { ok: true, rev: 11 });
  assert.deepEqual(p.sent.map((s) => s.on), [false, true, false]);
  assert.equal(p.shows(true, 10), false);
  assert.deepEqual(p.said, []);
});

test("a refusal goes back to what the hub has, and is said only for the press still shown", async () => {
  const p = heldPresses();
  p.saver.press("ctc_1", false, "Sam");
  await p.answer(0, { ok: false, reason: "No" });
  assert.equal(p.shows(true, 5), true);
  assert.deepEqual(p.said, [["Sam", "No"]], "whose it was, with why");
  // Taken back before it was refused: nothing to say, nothing to send.
  p.saver.press("ctc_1", false, "Sam");
  p.saver.press("ctc_1", true, "Sam");
  await p.answer(1, { ok: false, reason: "No" });
  assert.equal(p.shows(true, 5), true);
  assert.equal(p.sent.length, 2);
  assert.equal(p.said.length, 1);
  // The first kept, the second refused: the first stands, before its row comes too.
  p.saver.press("ctc_1", false, "Sam");
  p.saver.press("ctc_1", true, "Sam");
  await p.answer(2, { ok: true, rev: 9 });
  await p.answer(3, { ok: false, reason: "Not now" });
  assert.equal(p.shows(true, 5), false);
  assert.equal(p.shows(false, 9), false);
  assert.deepEqual(p.said.at(-1), ["Sam", "Not now"]);
});

test("a hub switch or restore lets go of the row a press waited for, and one still out marks nothing after it", async () => {
  const hub = await load("shell/hubSwitch");
  const p = heldPresses();
  const stop = hub.onHubSwitch(() => p.saver.forget());
  // Held at 1000; the hub restored from a backup counts from below it: the row's again, never the old press.
  p.saver.press("ctc_1", false, "Sam");
  await p.answer(0, { ok: true, rev: 1000 });
  assert.equal(p.shows(true, 500), false, "held before the restore is known");
  hub.hubSwitched();
  assert.equal(p.shows(true, 500), true);
  // Out across it: still shown while it is out, and its answer's revision, the old count's, holds nothing.
  p.saver.press("ctc_1", false, "Sam");
  hub.hubSwitched();
  assert.equal(p.shows(true, 500), false, "still on its way");
  await p.answer(1, { ok: true, rev: 1001 });
  assert.equal(p.shows(true, 501), true);
  assert.equal(p.shows(false, 502), false);
  // The next one waits for its row again, at the new count.
  p.saver.press("ctc_1", true, "Sam");
  await p.answer(2, { ok: true, rev: 510 });
  assert.equal(p.shows(false, 502), true);
  assert.equal(p.shows(false, 511), false, "changed elsewhere since");
  // Queued behind one that was out: still sent, in order.
  p.saver.press("ctc_1", true, "Sam");
  p.saver.press("ctc_1", false, "Sam");
  hub.hubSwitched();
  await p.answer(3, { ok: true, rev: 1002 });
  assert.deepEqual(p.sent.map((x) => x.on), [false, false, true, true, false]);
  await p.answer(4, { ok: true, rev: 520 });
  assert.equal(p.shows(true, 515), false);
  stop();
  assert.match(asEnglish(readFileSync(resolve(HERE, "../src/assistant/Approved.tsx"), "utf8")), /onHubSwitch\(\(\) => cardPresses\.forget\(\)\);/);
});

const ROW = `document.querySelector('.asx .adp [data-cap=public_cards]')`;
const SAID = `(() => { const li = ${ROW}; if (!li) return null; const s = li.querySelector('[role=switch]'), n = s.getAttribute('aria-describedby'); return { on: s.getAttribute('aria-checked'), label: s.getAttribute('aria-label'), note: li.querySelector('.aq')?.textContent ?? null, tied: n ? document.getElementById(n)?.textContent ?? null : null }; })()`;
const press = (app) => app.run(`(${ROW}.querySelector('[role=switch]').click(), true)`);
const is = (app, on) => app.until(`${ROW}?.querySelector('[role=switch]').getAttribute('aria-checked') === ${J(String(on))}`, 15_000);
/** The contact's Changes, newest first: what each says, and whether it is undone or can be. */
const CHANGES = `[...document.querySelectorAll('.asx .adp .aaud > li')].map((li) => [li.querySelector('.aw').textContent, li.classList.contains('aundone') ? 'undone' : li.querySelector('.btn') ? 'undo' : null])`;
const turned = (name, on) => `${name}: sharing public pill.link cards turned ${on ? "on" : "off"}`;
/** Presses Undo beside the newest change that says `words`. */
const undoes = (app, words) => app.run(`([...document.querySelectorAll('.asx .adp .aaud > li')].find((li) => li.querySelector('.aw').textContent === ${J(words)} && li.querySelector('.btn')).querySelector('.btn').click(), true)`);
const open = async (app, sel) => {
  await app.run(`__pill.go(${J({ project: null, screen: { kind: "assistant", tab: "approved", sel } })})`);
  await app.until(`location.hash.endsWith(${J(`/${sel}`)}) && !!document.querySelector('.asx .adp .adh')`, 20_000);
  await new Promise((r) => setTimeout(r, 200));
};

test("the switch, on the stand-in", { skip: NO_CHROME, timeout: 240_000 }, async (t) => {
  const app = await openApp({ signal: t.signal });
  const [SAM, ALI, FAMILY, OMAR, SPAM, WEEKEND] = [2, 3, 4, 5, 6, 8].map((n) => asId("ctc", n));
  const ALONE = L.publicCardsNote(false);
  const NOTE = L.publicCardsNote(true);
  const CARD = `(() => { const li = ${ROW}; return { list: li.parentElement.getAttribute('aria-label'), after: li.previousElementSibling?.dataset.cap ?? null, height: Math.round(li.getBoundingClientRect().height) }; })()`;
  try {
    await app.until(`!!__pill.assistant && !!__pill.inApp`, 30_000);
    await app.run(`__pill.assistant.fixture({ wikis: true })`);
    await open(app, SAM);
    assert.equal(await app.run(SAID), null, "nothing where the hub says no cards");
    // Cards come on while the page is open, as a hub's next welcome brings them.
    await app.run(`__pill.inApp.cards({ cards: [] })`);
    await app.until(`!!${ROW}`, 15_000);
    assert.deepEqual(await app.run(SAID), { on: "true", label: `${L.PUBLIC_CARDS_NAME()} for Sam`, note: ALONE, tied: ALONE });
    const card = await app.run(CARD);
    assert.deepEqual([card.list, card.after], ["Cards", null], "Trusted: a card of its own");

    await press(app);
    await is(app, false);
    assert.equal((await app.run(SAID)).note, null, "off says nothing");
    assert.deepEqual(await app.run(CARD), card, "nothing moves under the press");
    assert.deepEqual(await app.run(`__pill.assistant.sent().at(-1)`), { name: "contact.update", args: { contact: SAM, cards_public_links: false } });

    // Another contact's page says that contact's own; a group says who can ask, while it is on.
    await open(app, WEEKEND);
    assert.deepEqual(await app.run(SAID), { on: "true", label: `${L.PUBLIC_CARDS_NAME()} for Weekend plans`, note: NOTE, tied: NOTE });
    await press(app);
    await is(app, false);
    assert.equal((await app.run(SAID)).note, null);

    await open(app, SAM);
    assert.equal((await app.run(SAID)).on, "false", "kept");
    await press(app);
    await is(app, true);
    assert.deepEqual(await app.run(`__pill.assistant.sent().at(-1)`), { name: "contact.update", args: { contact: SAM, cards_public_links: true } });

    // Both turns are in Sam's Changes, newest first; undone one by one, the switch goes back with each.
    assert.deepEqual((await app.run(CHANGES)).slice(0, 2), [[turned("Sam", true), "undo"], [turned("Sam", false), "undo"]]);
    assert.deepEqual(L.hygiene(turned("Sam", false)), []);
    await undoes(app, turned("Sam", true));
    await is(app, false);
    await undoes(app, turned("Sam", false));
    await is(app, true);
    assert.deepEqual((await app.run(CHANGES)).slice(0, 2), [[turned("Sam", true), "undone"], [turned("Sam", false), "undone"]]);

    // Fine-tuned: in its capabilities, right after what it goes with, and gone as that is turned off.
    await open(app, ALI);
    assert.deepEqual(await app.run(SAID), { on: "true", label: `${L.PUBLIC_CARDS_NAME()} for Ali`, note: ALONE, tied: ALONE });
    const fine = await app.run(CARD);
    assert.deepEqual([fine.list, fine.after], ["Capabilities", "run_tools"]);
    assert.equal(await app.run(`document.querySelectorAll('.asx .adp .acapl').length`), 1, "no second card");
    await app.run(`(document.querySelector('.asx .adp [data-cap=run_tools] [role=switch]').click(), true)`);
    await app.until(`!${ROW}`, 15_000);

    for (const [who, sel] of [["a Read only person", OMAR], ["a Read only group", FAMILY], ["a blocked contact", SPAM], ["the owner", "you-0"]]) {
      await open(app, sel);
      assert.equal(await app.run(SAID), null, who);
    }
    await open(app, SAM);
    await app.run(`__pill.inApp.cards(null)`);
    await app.until(`!${ROW}`, 15_000);

    // Refused: back to what the hub has, and why, in words.
    await app.run(`__pill.assistant.fixture({ refuse: true })`);
    await app.run(`__pill.inApp.cards({ cards: [] })`);
    await open(app, SAM);
    await press(app);
    await app.until(`!!document.querySelector('.u-toast-item[data-toast="assistant-status"]')`, 15_000);
    await is(app, true);
    const refusal = await app.run(`document.querySelector('.u-toast-item[data-toast="assistant-status"]').textContent`);
    assert.ok(refusal.includes("Couldn't update Sam"), refusal);
    assert.deepEqual(L.hygiene(refusal), []);
  } finally {
    await app.close();
  }
});

/** What the switch shows from now on, each change once it is drawn: read with `seen`, which stops it. */
const watch = (app) => app.run(`(() => { const s = ${ROW}.querySelector('[role=switch]'); window.__seen = []; window.__watch = new MutationObserver(() => window.__seen.push(s.getAttribute('aria-checked'))); window.__watch.observe(s, { attributes: true, attributeFilter: ['aria-checked'] }); return true; })()`);
const seen = (app) => app.run(`(window.__watch.disconnect(), window.__seen)`);
const keeps = async (kept, id, want) => {
  for (let i = 0; i < 80 && kept(id) !== want; i++) await sleep(100);
  assert.equal(kept(id), want);
};

/** Presses while the hub is slow (each command goes out `window.__slow` ms late), then with the line down. */
async function presses(app, ids, kept, cmd) {
  await app.run(`(() => { const p = __pill.the(), send = p.send.bind(p); window.__slow = 0; p.send = (name, args, opts) => (name === 'contact.update' && window.__slow ? { id: '', answer: new Promise((r) => setTimeout(r, window.__slow)).then(() => send(name, args, opts).answer) } : send(name, args, opts)); return true; })()`);
  // Off and on again before the hub has the first: off, then on, and never back.
  await open(app, ids.trusted);
  await app.run(`(window.__slow = 400, true)`);
  await watch(app);
  await press(app);
  await sleep(150);
  await press(app);
  await sleep(2500);
  assert.deepEqual(await seen(app), ["false", "true"], "two quick presses");
  assert.equal(kept(ids.trusted), null);

  // Off, then another contact and back before the hub has it: still off, its own page alone.
  await app.run(`(window.__slow = 3000, true)`);
  await press(app);
  await is(app, false);
  await open(app, ids.trustedGroup);
  assert.equal((await app.run(SAID)).on, "true", "another contact's own");
  await open(app, ids.trusted);
  assert.equal((await app.run(SAID)).on, "false", "come back to");
  assert.equal(kept(ids.trusted), null, "the hub not told yet");
  await watch(app);
  await keeps(kept, ids.trusted, false);
  await sleep(500);
  assert.deepEqual(await seen(app), [], "nor does it move as the hub's row comes");
  await app.run(`(window.__slow = 0, true)`);
  await press(app);
  await keeps(kept, ids.trusted, null);

  // Refused once another contact is open: said of the one it was, never of the page's.
  const TOAST = `document.querySelector('.u-toast-item[data-toast="assistant-status"]:not([data-leaving])')`;
  await app.run(`(() => { const p = __pill.the(); window.__send = p.send; p.send = (n, a, o) => (n === 'contact.update' ? { id: '', answer: new Promise((r) => setTimeout(() => r({ id: '', ok: false, reason: 'Not now' }), 1500)) } : window.__send(n, a, o)); return true; })()`);
  await press(app);
  await open(app, ids.trustedGroup);
  await app.until(`!!${TOAST}`, 15_000);
  const refusal = await app.run(`${TOAST}.textContent`);
  assert.ok(refusal.includes(`Couldn't update ${NOOR.name}`) && refusal.includes("Not now."), refusal);
  assert.equal((await app.run(SAID)).on, "true", "the open contact's own");
  await open(app, ids.trusted);
  assert.equal((await app.run(SAID)).on, "true", "put back");

  // A hub restored counts from a lower revision: a press answered at one its rows never reach again is let go.
  await app.run(`(() => { __pill.the().send = (n, a, o) => { const s = window.__send(n, a, o); return n === 'contact.update' ? { id: s.id, answer: s.answer.then((x) => ({ ...x, rev: x.rev + 1e9 })) } : s; }; return true; })()`);
  await press(app);
  await keeps(kept, ids.trusted, false);
  cmd("contact.update", { contact: ids.trusted, cards_public_links: true });
  await keeps(kept, ids.trusted, null);
  await sleep(800);
  assert.equal((await app.run(SAID)).on, "false", "held, as before a restore is known");
  await app.run(`__pill.line.hubSwitched().then(() => true)`);
  await is(app, true);
  await app.run(`(__pill.the().send = window.__send, true)`);

  // The line down: it takes no press; back, it does.
  const r = await fetch(`http://127.0.0.1:${app.port}/__demo/update`, { method: "POST", body: J({ hold_ms: 5000 }) });
  assert.ok(r.ok, `the hub did not go: ${r.status}`);
  const down = await app.until(`(() => { const s = ${ROW}?.querySelector('[role=switch]'); if (__pill.the().status.line !== 'offline' || !s?.disabled) return null; s.click(); return { on: s.getAttribute('aria-checked') }; })()`, 10_000);
  assert.deepEqual(down, { on: "true" });
  await app.until(`__pill.the().status.line === 'open' && __pill.the().status.caughtUp && ${ROW}?.querySelector('[role=switch]').disabled === false`, 45_000);
  assert.equal((await app.run(SAID)).on, "true");
  assert.equal(kept(ids.trusted), null, "nothing was sent");
}

for (const [name, env, said] of [
  ["a hub that says cards keeps it", { PILL_HUB_FEATURES: "pill_link_cards" }, true],
  ["a hub that says none draws nothing of it", {}, false],
]) {
  test(name, { skip: NO_CHROME, timeout: 240_000 }, async (t) => {
    const had = process.env.PILL_DEMO_HUB_ENV;
    process.env.PILL_DEMO_HUB_ENV = J(env);
    let app;
    try {
      app = await openApp({ restartable: said, signal: t.signal });
      const cmd = (n, args) => JSON.parse(execFileSync(HUB, ["cmd", n, J(args), "--data", app.hub]).toString());
      const rows = (kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", app.hub]).toString()).result.map((r) => r.row);
      const kept = (id) => rows("contact").find((c) => c.id === id).cards_public_links ?? null;
      const ids = contactWikis({ cmd, rows });
      assert.ok(ids?.trusted && ids.trustedGroup && ids.readOnly, J(ids));
      await app.until(`__pill.the().status.caughtUp`, 30_000);
      assert.equal(await app.run(`(__pill.the().status.features ?? []).includes('feat:pill_link_cards')`), said);
      for (const sel of [ids.trusted, ids.trustedGroup]) {
        await open(app, sel);
        await app.until(`document.querySelector('.asx .adp [data-sec=access] .aacc')?.dataset.tier === 'trusted'`, 20_000);
        assert.equal((await app.run(SAID))?.on ?? null, said ? "true" : null);
        if (!said) continue;
        // Every value the switch shows from the press on: off, and never on again for a moment before the row comes.
        await watch(app);
        await press(app);
        await is(app, false);
        for (let i = 0; i < 50 && kept(sel) !== false; i++) await new Promise((r) => setTimeout(r, 100));
        assert.equal(kept(sel), false);
        await new Promise((r) => setTimeout(r, 500));
        assert.deepEqual(await seen(app), ["false"]);
        await press(app);
        await is(app, true);
        for (let i = 0; i < 50 && kept(sel) !== null; i++) await new Promise((r) => setTimeout(r, 100));
        assert.equal(kept(sel), null, "on is the default, kept as nothing");
        // Changed elsewhere after that: the switch follows the row, no press held over it.
        cmd("contact.update", { contact: sel, cards_public_links: false });
        await is(app, false);
        cmd("contact.update", { contact: sel, cards_public_links: true });
        await is(app, true);
      }
      if (said) await presses(app, ids, kept, cmd);
      if (said) {
        // The hub's own entry, there as the press is kept: undone from the page, the switch and the row go back.
        const off = turned(NOOR.name, false);
        await press(app);
        await keeps(kept, ids.trusted, false);
        await app.until(`${CHANGES}[0]?.join() === ${J(`${off},undo`)}`, 15_000);
        await undoes(app, off);
        await is(app, true);
        await keeps(kept, ids.trusted, null);
        await app.until(`${CHANGES}.slice(0, 2).map((c) => c.join()).join('|') === ${J(`Undid: ${off},|${off},undone`)}`, 15_000);
      }
      await open(app, ids.readOnly);
      assert.equal(await app.run(SAID), null, "Read only");
    } finally {
      if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
      else process.env.PILL_DEMO_HUB_ENV = had;
      await app?.close();
    }
  });
}
