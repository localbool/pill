// A channel conversation (board 10k v2) and the settings that shape it,
// against a real hub whose iMessage is a channel plugin: reached from the
// Assistant (Approved, a contact's Chat, Open chat), a contact's
// conversation stitched from their thread: only what was said on the
// channel, her message and the one message the thread sent her
// (`channel.send`, recorded as `channel.sent`), never the thread's own words,
// its steps or the member's word to it, with Full thread the way into the
// thread on every size, a contact
// with no messages yet, a channel's and a contact's Style, a refusal said in
// place, a removed contact's conversation kept (out of Threads all the same),
// the owner's own assistant thread kept out of Threads and surfaced in the
// Assistant with Open chat, and the conversation on a phone.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const events = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "events", JSON.stringify({ rev: 0 }), "--data", hub]).toString()).result.filter((e) => e.kind === kind);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const step = (what) => console.log(`step: ${what}`);
const text = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].map(e => e.textContent.trim())`;
const click = (sel) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`;
// The page's copy holds a row only while something watches it (`Pill.row`): a row no screen on show draws is kept watched
// here, so the page's copy is asked for it whatever the screen; `letGo` stops these watches once the copy has it.
const kept = (kind, key) => `((p) => { const w = (window.__held ??= {}); const k = ${JSON.stringify(`${kind}:${key}`)}; if (!w[k]) { const e = (w[k] = { row: undefined }); e.stop = p.watchRow(${JSON.stringify(kind)}, ${JSON.stringify(key)}, (r) => { e.row = r; }); } return w[k].row; })(__pill.the())`;
const letGo = `(() => { for (const e of Object.values(window.__held ?? {})) e.stop(); window.__held = {}; return true; })()`;
const clickText = (sel, words) => `(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim() === ${JSON.stringify(words)}); if (!e) return false; e.click(); return true; })()`;

/**
 * The name renamed in place in a conversation's bar (section 7.8, Names and groups), touch-tall: the field takes the
 * name's place and keeps its room beside Cancel, nothing clipped, overflowing or under another control; the bar's
 * controls are the same once Escape closes it and the name is back. Returns the bar's controls as shown before.
 * Below the wide frame only (a window under 1200px, `chat.css`): there Cancel alone stays beside the field, while a
 * wide bar keeps its controls as it renames (the 1440 step checks that one apart).
 */
async function renameHasRoom(app, name, where) {
  const width = await app.run(`innerWidth`);
  assert.ok(width < 1200, `${where}: renameHasRoom checks a bar below the wide frame (under 1200px), not one ${width}px wide`);
  const bar = ".s10k .ccbar";
  const shown = `[...document.querySelectorAll(${JSON.stringify(`${bar} .cctools button`)})].filter((e) => e.getClientRects().length).map((e) => e.getAttribute('aria-label'))`;
  const before = await app.run(shown);
  await app.run(`[...document.querySelectorAll(${JSON.stringify(`${bar} .cctools button`)})].find((b) => b.getAttribute('aria-label') === 'Rename').click()`);
  await app.until(`document.activeElement?.matches(${JSON.stringify(`${bar} .ccrn input`)})`);
  const edit = await app.run(`(() => {
    const bar = document.querySelector(${JSON.stringify(bar)});
    const h = bar.getBoundingClientRect();
    const i = bar.querySelector('.ccrn input').getBoundingClientRect();
    const no = [...bar.querySelectorAll('.cctools button')].find((b) => b.getAttribute('aria-label') === 'Cancel')?.getBoundingClientRect();
    const hit = (r) => { const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!e && bar.contains(e); };
    return { input: i.width, cancel: !!no, inside: [i, no].every((r) => r && r.left >= h.left - 0.5 && r.right <= h.right + 0.5), order: !!no && i.right <= no.left, tall: [i, no].every((r) => r && r.height >= 44), free: hit(i) && !!no && hit(no), fits: bar.scrollWidth <= bar.clientWidth && document.documentElement.scrollWidth <= innerWidth };
  })()`);
  assert.ok(edit.input >= 150 && edit.cancel && edit.inside && edit.order && edit.tall && edit.free && edit.fits, `${where}: ${JSON.stringify(edit)}`);
  // Below the wide frame every other control, Find among them, steps aside while the name is edited: Cancel alone stays.
  assert.deepEqual(await app.run(shown), ["Cancel"], `${where}: only Cancel beside the field`);
  await app.run(`document.querySelector(${JSON.stringify(`${bar} .ccrn input`)}).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await app.until(`document.querySelector(${JSON.stringify(`${bar} #cc-t`)})?.textContent === ${JSON.stringify(name)}`);
  assert.deepEqual(await app.run(shown), before, `${where}: the bar's controls come back`);
  return before;
}

test("a contact's conversation on a channel: from the Assistant, the sheet, Full thread, and its Style", async (t) => {
  const app = await openApp({ listen: true, signal: t.signal });
  try {
    step("home");
    const contacts = rows(app.hub, "contact");
    const noor = contacts.find((c) => c.name === "Noor");
    const jordan = contacts.find((c) => c.name === "Jordan Lee");
    assert.ok(noor && jordan, JSON.stringify(contacts));
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    // Home lists the Assistant after the Inbox; it holds contacts' conversations, so Threads leaves them out.
    await app.until(`(${text(".col > ul .row .one")}).slice(0, 2).join() === "Inbox,Assistant"`, 20_000);
    await app.until(`(${text(".col section[aria-label=Threads] .row .one")}).includes("Weekend plans")`);
    assert.ok(!(await app.run(text(".col section[aria-label=Threads] .row .one"))).includes("Lisbon flights"));
    // Getting started has gone: the workspace has threads.
    assert.equal(await app.run(`document.querySelectorAll('.gs').length`), 0);

    step("chat");
    assert.ok(await app.run(clickText(".col > ul .row", "Assistant")));
    await app.until(`document.querySelector('.asx h1')?.textContent === 'Assistant'`);
    await app.until(`(() => { const t = [...document.querySelectorAll('.asx .atabs [data-slot=tabs-tab]')].find(t => t.textContent.trim().startsWith('Approved')); if (!t) return false; t.click(); return true; })()`);
    // Both contacts are approved, one row each; Noor's opens her settings, and Chat her conversation.
    const names = await app.until(`(${text(".asx .alp .ait .anm")}).length >= 2 && ${text(".asx .alp .ait .anm")}`, 20_000);
    assert.ok(names.includes("Noor") && names.includes("Jordan Lee"), JSON.stringify(names));
    await app.run(`[...document.querySelectorAll('.asx .alp .ait')].find(b => b.querySelector('.anm')?.textContent === 'Noor').click()`);
    await app.until(`document.querySelector('.asx .adh h2')?.textContent === 'Noor'`);
    await app.run(`[...document.querySelectorAll('.asx .ads.aviewh [data-slot=segmented-control-item]')].find(b => b.textContent.trim() === 'Chat').click()`);
    assert.ok(await app.until(clickText(".asx .adp .btn", "Open chat")));
    await app.until(`document.querySelector('.s10k #cc-t')?.textContent === 'Noor'`);
    assert.match(await app.run(`location.hash`), /^#\/c\/iMessage\//);
    // The bar (section 7.8): her name, "On iMessage" under it; the transcript is the one log. Opened from her page with
    // the sidebar beside it, its Back is the sidebar's (`.sh-back`), never a second one in the bar (#38479).
    assert.deepEqual(await app.run(text(".s10k .ccbar .sub span")), ["On iMessage"]);
    assert.equal(await app.run(`document.querySelectorAll(".s10k .ccbar .ccback").length`), 0);
    assert.match(await app.run(`document.querySelector(".app.r27 > .sh > .sh-back")?.getAttribute("aria-label") ?? ""`), /^Back to /);
    assert.equal(await app.run(`document.querySelector(".s10k .trx")?.getAttribute("role")`), "log");
    assert.equal(await app.run(`document.querySelectorAll(".s10k :is(textarea, input[type=text])").length`), 0, "no field to write in");
    // Noor writes on the channel (channel.received), and what the thread sent her with channel.send (channel.sent) is her one message.
    // She writes only once the stand-in's first turn in her conversation has ended (`demo/run.mjs`), which on a slow
    // machine can take most of half a minute: a minute is waited for it.
    await app.until(`document.querySelector('.s10k .rn[data-from=them] .bu')?.textContent.startsWith('Morning!')`, 60_000).catch(async (e) => {
      // What the transcript holds instead, and what the page said.
      const held = await app.run(`({ runs: [...document.querySelectorAll('.s10k .rn')].map((r) => (r.dataset.from ?? '?') + ': ' + r.textContent.trim().slice(0, 80)), empty: document.querySelector('.s10k .trx')?.innerText.slice(0, 200) ?? null })`);
      throw new Error(`${e.message}\n${JSON.stringify(held)}\n${JSON.stringify(app.said.filter((m) => /error|warn/i.test(m.level)).slice(-10).map((m) => String(m.text).slice(0, 300)))}`);
    });
    // Her messages only: a turn still being written shows a Writing bubble of its own, not a message.
    const out = await app.until(`(${text(".s10k .rn[data-from=assistant]:not([aria-label*=writing]) .bu")}).length > 0 && ${text(".s10k .rn[data-from=assistant]:not([aria-label*=writing]) .bu")}`, 60_000);
    assert.deepEqual(out, ["found two. the 6pm one’s $64 cheaper and Sam’s free by then, want me to hold it?"]);
    const lisbon = rows(app.hub, "thread").find((t) => t.title === "Lisbon flights");
    const sent = events(app.hub, "channel.sent").filter((e) => e.row.id === lisbon?.id);
    assert.equal(sent.length, 1, JSON.stringify(sent));
    assert.deepEqual(sent[0].detail.messages, out);
    assert.equal(sent[0].detail.contact, noor.id);
    assert.equal(sent[0].detail.channel, "iMessage");
    // It is drawn after the turn it answers, and nothing marks a turn's end as sent.
    assert.equal(await app.run(`document.querySelector('.s10k .rn[data-from=them]').compareDocumentPosition(document.querySelector('.s10k .rn[data-from=assistant]')) & Node.DOCUMENT_POSITION_FOLLOWING`), 4);
    assert.equal(lisbon.reply_sent, undefined, JSON.stringify(lisbon));
    // The thread's own work is the full thread's: no seam, no steps, no words of its turn, no word the member typed to it.
    assert.equal(await app.run(`document.querySelectorAll('.s10k :is(.seam, .ttx, .ev, .cag, .cags)').length`), 0);
    // Nor the hub's carry-on after a cut: the thread's own words, from no line, never hers.
    await app.until(`!!document.querySelector('.s10k .rn[data-from=assistant] .bu')`, 30_000);
    const bubbles = await app.run(text(".s10k .bu"));
    assert.ok(!bubbles.some((b) => b.includes("I’ll keep") || b.startsWith("Noor’s booking") || b.includes("Your last turn was cut short")), JSON.stringify(bubbles));
    // When the thread began, as the board writes it.
    assert.match(await app.run(`document.querySelector('.s10k .dy').textContent`), /^Today, \d\d:\d\d$/);
    // The contact beside the sheet.
    const kvs = await app.run(`[...document.querySelectorAll('.s10k .ccx .u-facts div')].map(d => [d.querySelector('dt').textContent, d.querySelector('dd').textContent])`);
    assert.deepEqual(kvs[0], ["iMessage address", "+1 415 555 0142"]);
    assert.ok(kvs.some(([k, v]) => k === "Style" && v === "Texting"), JSON.stringify(kvs));
    assert.deepEqual(await app.run(text(".s10k .ccx .ccths .u-row-n")), ["Lisbon flights"]);

    step("full thread");
    // Full thread, in the read-only foot on every size, opens what the thread did: its steps are there.
    assert.equal(await app.run(`document.querySelector('.s10k .ccfoot p')?.textContent`), "Read only. Your assistant answers here.");
    const full = `document.querySelector('.s10k .ccfoot .u-btn')`;
    assert.equal(await app.run(`${full}?.textContent.trim()`), "Full thread");
    assert.equal(await app.run(`${full}.getAttribute('aria-label')`), "Full thread, Noor");
    assert.notEqual(await app.run(`getComputedStyle(${full}).display`), "none");
    await app.run(click(".s10k .ccfoot .u-btn"));
    await app.until(`document.querySelector('#th-title')?.textContent === 'Lisbon flights'`);

    step("a contact's threads in the Assistant: her live conversation is current, a settled one is history, her routine's run is neither");
    const send = (name, args) => app.run(`__pill.the().send(${JSON.stringify(name)}, ${JSON.stringify(args)}).answer`);
    const earlier = await send("thread.create", { title: "Earlier dinner", harness: "claude-code", origin: { kind: "channel", channel: "iMessage", contact: noor.id } });
    assert.equal(earlier.ok, true, JSON.stringify(earlier));
    const earlierId = earlier.output.row.id;
    assert.equal((await send("thread.archive", { thread: earlierId })).ok, true);
    // Noor's own Assistant routine, run now: its thread is tagged for her, made by the routine, and newer than both.
    const upsert = await send("assistant.routine.upsert", { name: "Morning weather", owner: noor.id, line: "iMessage", when: { kind: "at", at: { times: [420], days: [] } }, text: "Tell Noor the weather." });
    assert.equal(upsert.ok, true, JSON.stringify(upsert));
    const weather = rows(app.hub, "routine").find((r) => r.name === "Morning weather");
    assert.equal((await send("routine.run_now", { routine: weather.id })).ok, true);
    let run;
    for (let i = 0; i < 100 && !(run = rows(app.hub, "thread").find((t) => t.origin?.kind === "routine" && t.origin.routine === weather.id)); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(run, "the routine ran");
    assert.equal(run.assistant?.contact_id, noor.id, JSON.stringify(run.assistant));
    // Neither is on any screen shown now (the full thread is): the page's copy is asked for both, and has them.
    await app.until(`!!${kept("thread", run.id)} && ${kept("thread", earlierId)}?.state === "archived"`, 20_000);
    await app.run(letGo);
    await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "approved", sel: ${JSON.stringify(noor.id)} } })`);
    await app.until(`document.querySelector('.asx .adh h2')?.textContent === 'Noor'`, 20_000);
    await app.run(`[...document.querySelectorAll('.asx .ads.aviewh [data-slot=segmented-control-item]')].find(b => b.textContent.trim() === 'Chat').click()`);
    // Her chat, now she has written: her message on the channel on the left, what the thread sent her on the right;
    // never the thread's own words or the member's word to it. Full thread opens the thread.
    await app.until(`(${text(".asx .athr .atm:not(.ame) .abub")}).some(t => t.startsWith('Morning!'))`, 20_000);
    await app.until(`(${text(".asx .athr .atm.ame .abub")}).includes("found two. the 6pm one’s $64 cheaper and Sam’s free by then, want me to hold it?")`, 20_000);
    const said = await app.run(text(".asx .athr .abub"));
    assert.ok(!said.some((t) => t.includes("I’ll keep") || t.startsWith("Noor’s booking") || t.includes("Your last turn was cut short")), JSON.stringify(said));
    assert.equal(await app.run(`document.querySelector('.asx .athh .btn[aria-label^="Full thread"]')?.textContent.trim()`), "Full thread");
    const NT = `document.querySelector('.asx [data-sec=threads]')`;
    await app.until(`${NT}?.querySelectorAll('.athc').length === 1 && ${NT}.querySelectorAll('.athi').length === 1`, 20_000);
    assert.equal(await app.run(`${NT}.querySelector('.athc .atht').textContent`), "Lisbon flights");
    assert.equal(await app.run(`${NT}.querySelector('.athi').dataset.id`), earlierId);
    assert.ok((await app.run(`${NT}.querySelector('.athi').textContent`)).endsWith("Settled"));
    assert.equal(await app.run(`!!document.querySelector(${JSON.stringify(`.asx [data-sec=threads] [data-id="${run.id}"]`)})`), false, "the run is the routine's");
    // Her chat stitches her conversation only: the run is not its newest thread.
    assert.ok(await app.until(clickText(".asx .adp .btn", "Open chat")));
    await app.until(`document.querySelector('.s10k #cc-t')?.textContent === 'Noor'`);
    // The contact column reads her threads as it opens: wait for them, then the run is not among them.
    await app.until(`(${text(".s10k .ccx .ccths .u-row-n")}).length > 0`, 20_000);
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(await app.run(text(".s10k .ccx .ccths .u-row-n")), ["Lisbon flights"]);

    step("empty");
    await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: ${JSON.stringify(jordan.id)} } })`);
    await app.until(`document.querySelector('.s10k #cc-t')?.textContent === 'Jordan Lee'`);
    // A chat with nothing written yet is one line, where the first message will stand.
    assert.equal(await app.run(`document.querySelector('.s10k .trx .emp')?.textContent`), "Messages with Jordan Lee on iMessage will show here.");
    assert.equal(await app.run(`document.querySelectorAll('.s10k .ccfoot .u-btn').length`), 0, "no thread to open");

    step("channel style, in the Assistant: how it writes on the channel, never in Settings");
    await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "lines", sel: "line:iMessage" } })`);
    const STY = `.asx .adp .lnsty`;
    const chip = await app.until(`document.querySelector('${STY} .styc')?.getAttribute('aria-label')`, 20_000);
    assert.equal(chip, "Style for iMessage: Texting");
    await app.run(click(`${STY} .styc`));
    await app.until(`[...document.querySelectorAll('.stylb [data-slot=listbox-item], .stylb ui-listbox-item')].length === 4`);
    // Every preset, each its one example line.
    assert.deepEqual(await app.run(text(".stylb .pkn")), ["Texting", "Casual", "Direct", "Custom"]);
    await app.run(clickText(".stylb .pkn", "Casual").replace("e.click()", "e.closest('[data-slot=listbox-item], ui-listbox-item').click()"));
    for (let i = 0; i < 100 && rows(app.hub, "channel").find((c) => c.name === "iMessage")?.style?.preset !== "casual"; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(rows(app.hub, "channel").find((c) => c.name === "iMessage")?.style?.preset, "casual");
    await app.until(`document.querySelector('${STY} .styc')?.getAttribute('aria-label') === 'Style for iMessage: Casual'`);

    step("channel remove, refused");
    // Settings has no channels (7.8): "Remove channel" ends the channel's own page in the Assistant, and no Style is in
    // Settings at all. A channel in use is not asked a question whose answer is no: what holds it, and Close.
    await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "general" } })`);
    await app.until(`!!document.querySelector('.us-page')`, 15_000);
    assert.equal(await app.run(`!!document.querySelector('.us-page .styc')`), false, "no Style in Settings");
    await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "lines", sel: "line:iMessage" } })`);
    assert.ok(await app.until(clickText(".asx .adp .lnrm button", "Remove channel"), 20_000));
    const held = `document.querySelector('.u-sheet')`;
    await app.until(`${held}?.querySelector('.u-sheet-h > :first-child')?.textContent === 'iMessage is in use'`);
    const holds = await app.run(`Object.fromEntries([...${held}.querySelectorAll('.lnheld h3')].map((h) => [h.textContent, [...h.nextElementSibling.querySelectorAll('li')].map((li) => li.textContent)]))`);
    assert.ok(holds["People reached on it"]?.includes("Noor") && holds["People reached on it"]?.includes("Jordan Lee"), JSON.stringify(holds));
    assert.ok(holds["Routines"]?.includes("Morning weather"), JSON.stringify(holds));
    assert.equal(await app.run(`[...${held}.querySelectorAll('button')].some((b) => /^Remove/.test(b.textContent.trim()))`), false, "nothing to remove it with");
    await app.run(`[...${held}.querySelectorAll('.u-sheet-f button')].find((b) => b.textContent.trim() === 'Close').click()`);
    await app.until(`!document.querySelector('.u-sheet')`);
    assert.ok(rows(app.hub, "channel").some((c) => c.name === "iMessage"));

    step("contact style, in the Assistant: a contact's channels, each with its Style");
    // Contacts are the Assistant's, split by channel; a channel's page has no Contacts of its own.
    assert.ok(!(await app.run(`[...document.querySelectorAll('.asx .adp h2, .asx .adp h3')].map((h) => h.textContent)`)).includes("Contacts"));
    await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "approved", sel: ${JSON.stringify(noor.id)} } })`);
    const chans = `document.querySelector('.asx .adp [data-sec=channels]')`;
    // Noor's row on iMessage starts As channel; Custom waits for its words, then sends them.
    const own = await app.until(`${chans}?.querySelector('.styc')?.getAttribute('aria-label')`, 20_000);
    assert.equal(own, "Style for Noor on iMessage: As channel, Casual");
    await app.run(`${chans}.querySelector('.styc').click()`);
    // The first choice names the channel's style it follows, Casual since the step above: "As channel, {style}" (7.8).
    await app.until(`[...document.querySelectorAll('.stylb .pkn')].map(e => e.textContent).join('|') === 'As channel, Casual|Texting|Casual|Direct|Custom'`);
    await app.run(clickText(".stylb .pkn", "Custom").replace("e.click()", "e.closest('[data-slot=listbox-item], ui-listbox-item').click()"));
    await app.until(`!!${chans}.querySelector('.stya')`);
    assert.equal(rows(app.hub, "contact").find((c) => c.id === noor.id)?.channels, undefined, "no Custom sent without its words");
    await app.run(`(() => { const t = ${chans}.querySelector('.stya'); t.value = 'Short and warm.'; t.dispatchEvent(new Event('blur')); t.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); })()`);
    let mine;
    for (let i = 0; i < 100 && !(mine = rows(app.hub, "contact").find((c) => c.id === noor.id)?.channels?.[0]?.style); i++) await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(mine, { preset: "custom", instructions: "Short and warm." });
    // A channel whose plugin lists no voices: no Voice row.
    assert.equal(await app.run(`[...${chans}.querySelectorAll('.styk')].some(k => k.textContent.trim() === 'Voice')`), false);

    step("removed contact");
    // Noor removed, her conversation stays the Assistant's: it never comes back into Threads, and opened by its
    // address the conversation itself shows a removed contact.
    assert.ok(await app.run(click(".asx .adp button[aria-label='Remove Noor']")));
    // Asked once more, in place.
    await app.until(`[...document.querySelectorAll('.asx .adp .arm button')].some((b) => b.textContent.trim() === 'Remove contact')`).catch(async (e) => {
      // Whether the page still draws at all (a halted runtime draws nothing new), and what it said.
      // What the contact's page holds now (read before anything moves), then whether the page still draws a move at all.
      const state = await app.run(`(() => { const here = { arm: !!document.querySelector('.asx .adp .arm'), acts: [...document.querySelectorAll('.asx .adp .aacts')].map((a) => a.className + ':' + a.textContent.trim().slice(0, 60)), head: document.querySelector('.asx .adh h2')?.textContent ?? null, removeBtn: [...document.querySelectorAll('.asx .adp button')].filter((b) => /^Remove /.test(b.getAttribute('aria-label') ?? '')).map((b) => b.getAttribute('aria-label')), hash: location.hash }; const before = document.querySelector('.asx .atabs [aria-selected=true]')?.textContent.trim() ?? null; __pill.go({ project: null, screen: { kind: "assistant", tab: "requests" } }); return new Promise((r) => setTimeout(() => r({ here, before, after: document.querySelector('.asx .atabs [aria-selected=true]')?.textContent.trim() ?? null, hash: location.hash }), 800)); })()`);
      const said = app.said.filter((m) => /error|warn/i.test(m.level)).slice(-12).map((m) => m.text.slice(0, 300));
      throw new Error(`${e.message}\n${JSON.stringify(state)}\n${JSON.stringify(said)}`);
    });
    await app.run(`[...document.querySelectorAll('.asx .adp .arm button')].find((b) => b.textContent.trim() === 'Remove contact').click()`);
    for (let i = 0; i < 100 && rows(app.hub, "contact").some((c) => c.id === noor.id); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(!rows(app.hub, "contact").some((c) => c.id === noor.id));
    await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: ${JSON.stringify(noor.id)} } })`);
    await app.until(`document.querySelector('.s10k #cc-t')?.textContent === 'Removed contact'`);
    await app.until(`document.querySelector('.s10k .rn[data-from=them] .bu')?.textContent.startsWith('Morning!')`, 20_000);
    // The device has dropped her now: her conversations still stay out of Threads.
    assert.equal(await app.run(`!!__pill.the().row("contact", ${JSON.stringify(noor.id)})`), false);
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await app.until(`(${text(".col section[aria-label=Threads] .row .one")}).includes("Weekend plans")`);
    await app.until(`document.querySelectorAll(".home-th .ht-name").length > 0`);
    for (const where of [".col section[aria-label=Threads] .row .one", ".home-th .ht-name"]) {
      const shown = await app.run(text(where));
      assert.ok(!shown.includes("Lisbon flights") && !shown.includes("Earlier dinner"), `${where}: ${JSON.stringify(shown)}`);
    }
    // Her earlier conversation is settled, so it would sit in the Settled fold were it a thread of work: opened, the
    // fold lists a settled thread of work and never it.
    const errand = await send("thread.create", { title: "Old errand", harness: "claude-code" });
    assert.equal(errand.ok, true, JSON.stringify(errand));
    assert.equal((await send("thread.archive", { thread: errand.output.row.id })).ok, true);
    const SETTLED = ".col .tfl[aria-label=Settled]";
    await app.until(`!!document.querySelector('${SETTLED} .fh')`, 15_000);
    await app.run(`(() => { const f = document.querySelector('${SETTLED} .fh'); if (f.getAttribute('aria-expanded') !== 'true') f.click(); })()`);
    await app.until(`(${text(`${SETTLED} .row .one`)}).includes("Old errand")`, 15_000);
    const settled = await app.run(text(`${SETTLED} .row .one`));
    assert.ok(!settled.includes("Earlier dinner") && !settled.includes("Lisbon flights"), `Settled: ${JSON.stringify(settled)}`);

    step("your own assistant thread: hidden from Threads, surfaced per contact in the Assistant");
    // iMessage made your assistant line: the workspace's own assistant thread is made, tagged yours as it is made.
    const turnedOn = await app.run(`__pill.the().send("channel.update", { channel: "iMessage", assistant: true }).answer`);
    assert.equal(turnedOn.ok, true, JSON.stringify(turnedOn));
    let ownThread;
    for (let i = 0; i < 100 && !(ownThread = rows(app.hub, "workspace")[0]?.assistant_thread); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(ownThread, "the workspace names its assistant thread");
    const ownRow = rows(app.hub, "thread").find((t) => t.id === ownThread);
    assert.equal(ownRow?.origin?.kind, "member", JSON.stringify(ownRow));
    assert.equal(ownRow?.assistant?.contact_tier, "owner", JSON.stringify(ownRow?.assistant));
    await app.until(`!!${kept("thread", ownThread)}`);
    await app.run(letGo);
    const ownTitle = ownRow.title;
    // Neither the sidebar's Threads nor Home's list it, nor any contact's conversation.
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await app.until(`(${text(".col section[aria-label=Threads] .row .one")}).includes("Weekend plans")`);
    // Home's own list is windowed: whatever it draws, none of it is the Assistant's.
    await app.until(`document.querySelectorAll(".home-th .ht-name").length > 0`);
    await new Promise((r) => setTimeout(r, 300));
    for (const where of [".col section[aria-label=Threads] .row .one", ".home-th .ht-name"]) {
      const shown = await app.run(text(where));
      assert.ok(!shown.includes(ownTitle) && !shown.includes("Lisbon flights"), `${where}: ${JSON.stringify(shown)}`);
    }
    // Opened by its address, it takes messages and still stays out of Threads.
    await app.run(`__pill.go({ project: null, screen: { kind: "thread", id: ${JSON.stringify(ownThread)} } })`);
    await app.until(`document.querySelector('#th-title')?.textContent === ${JSON.stringify(ownTitle)}`);
    await app.until(`!!document.querySelector('section[aria-labelledby=th-title] .cmp')`);
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!(await app.run(text(".col section[aria-label=Threads] .row .one"))).includes(ownTitle));
    // In the Assistant: You, Chat, your thread as Current with no history yet, and Open chat opens it live.
    await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "approved", sel: "you-0" } })`);
    await app.until(`document.querySelector('.asx .adh h2')?.textContent === 'You'`, 20_000);
    await app.run(`[...document.querySelectorAll('.asx .ads.aviewh [data-slot=segmented-control-item]')].find(b => b.textContent.trim() === 'Chat').click()`);
    await app.until(`document.querySelector('.asx [data-sec=threads] .athc')?.dataset.id === ${JSON.stringify(ownThread)}`, 20_000);
    assert.equal(await app.run(`document.querySelector('.asx [data-sec=threads] .athc .atht').textContent`), ownTitle);
    assert.equal(await app.run(`document.querySelectorAll('.asx [data-sec=threads] .athi').length`), 0);
    // Full thread beside Open chat opens your thread.
    assert.equal(await app.until(`document.querySelector('.asx .athh .btn[aria-label^="Full thread"]')?.getAttribute('aria-label')`), `Full thread, ${ownTitle}`);
    assert.ok(await app.until(clickText(".asx .adp .btn", "Open chat")));
    await app.until(`document.querySelector('.s10k #cc-t')?.textContent === 'You' || (${text(".s10k .ccx .ccths .u-row-n")}).includes(${JSON.stringify(ownTitle)})`);
    assert.match(await app.run(`location.hash`), /^#\/c\/iMessage\//);
    await app.until(`(${text(".s10k .ccx .ccths .u-row-n")}).includes(${JSON.stringify(ownTitle)})`);
    // Not a chat without threads: its thread is listed and Full thread opens it. With no message in it yet, the
    // transcript holds the one empty-chat line where the first message will stand (U4-A R5), as a quiet chat does.
    assert.ok(await app.run(`!!document.querySelector('.s10k .ccfoot [aria-label^="Full thread"]')`), "your conversation is not empty of threads");
    // Back in the Assistant, the Chat's Open thread opens it.
    await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "approved", sel: "you-0" } })`);
    await app.until(`document.querySelector('.asx .adh h2')?.textContent === 'You'`);
    await app.run(`[...document.querySelectorAll('.asx .ads.aviewh [data-slot=segmented-control-item]')].find(b => b.textContent.trim() === 'Chat').click()`);
    await app.until(`!!document.querySelector('.asx [data-sec=threads] .athc button')`);
    await app.run(click(".asx [data-sec=threads] .athc button"));
    await app.until(`document.querySelector('#th-title')?.textContent === ${JSON.stringify(ownTitle)}`);
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
  } finally {
    await app.close();
  }
});

test("a contact's conversation on a phone: the transcript is the screen, Full thread in its foot above the dock", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    const noor = rows(app.hub, "contact").find((c) => c.name === "Noor");
    // Opened in place, as a link from outside opens it: nothing behind it, so Back goes up to her page (#31374).
    await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: ${JSON.stringify(noor.id)} } }, { replace: true })`);
    await app.until(`document.querySelector('.s10k .ccbar #cc-t')?.textContent === 'Noor'`, 20_000);
    assert.equal(await app.run(`document.querySelectorAll('.s10k .ccx').length`), 0);
    await app.until(`document.querySelector('.s10k .ccfoot .u-btn[aria-label="Full thread, Noor"]')?.textContent.trim() === 'Full thread'`, 20_000);
    // On a touch screen, tall enough to tap: 44px.
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), true);
    assert.ok((await app.run(`document.querySelector('.s10k .ccfoot .u-btn').getBoundingClientRect().height`)) >= 44);
    // Renamed in place at 390, touch-tall: the field keeps its room beside Cancel, and the bar comes back as it was.
    assert.deepEqual(await renameHasRoom(app, "Noor", "Noor at 390"), ["Find", "Rename", "About this contact"]);
    // Nothing wider than the window.
    assert.equal(await app.run(`document.documentElement.scrollWidth <= innerWidth`), true);
    // Back goes up to her page in Approved, and says so.
    assert.equal(await app.run(`document.querySelector(".s10k .ccbar .ccback")?.getAttribute("aria-label")`), "Back to Noor");
    await app.run(click(".s10k .ccbar .ccback"));
    await app.until(`location.hash === ${JSON.stringify(`#/assistant/approved/${encodeURIComponent(noor.id)}`)}`);
    // Her chat in the Assistant: Open chat and Full thread, each 44px to the touch.
    await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "approved", sel: ${JSON.stringify(noor.id)} } })`);
    await app.until(`!!document.querySelector('.asx .ads.aviewh [data-slot=segmented-control-item]')`, 20_000);
    await app.run(`[...document.querySelectorAll('.asx .ads.aviewh [data-slot=segmented-control-item]')].find(b => b.textContent.trim() === 'Chat').click()`);
    const sizes = await app.until(`(() => { const bs = [...document.querySelectorAll('.asx .athh>.btn')]; return bs.some(b => b.textContent.trim() === 'Full thread') && bs.map(b => [b.textContent.trim(), b.getBoundingClientRect().height]); })()`, 20_000);
    assert.ok(sizes.every(([, h]) => h >= 44), JSON.stringify(sizes));
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  } finally {
    await app.close();
  }
});

test("a group's conversation renamed in place on a phone and an iPad upright: People in the bar before and after, aside while the name is edited", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    // A group on iMessage, reached at its own id: its bar carries People in this group beside Rename, and while the name
    // is edited below the wide frame People steps aside with the rest, Cancel alone beside the field.
    cmd(app.hub, "contact.add", { name: "Weekend crew", addresses: [{ channel: "iMessage", address: "group:weekend", kind: "group_id" }] });
    const crew = rows(app.hub, "contact").find((c) => c.name === "Weekend crew");
    const noor = rows(app.hub, "contact").find((c) => c.name === "Noor");
    assert.ok(crew && noor);
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const open = async (who, name) => {
      await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "iMessage", contact: ${JSON.stringify(who.id)} } })`);
      await app.until(`document.querySelector('.s10k .ccbar #cc-t')?.textContent === ${JSON.stringify(name)}`, 20_000);
      await app.until(`[...document.querySelectorAll('.s10k .ccbar .cctools button')].some((b) => b.getAttribute('aria-label') === 'Rename')`, 20_000);
    };

    step("390: the group's title renames in place beside Cancel, People steps aside, and the bar comes back with it");
    await open(crew, "Weekend crew");
    assert.ok((await renameHasRoom(app, "Weekend crew", "group at 390")).includes("People in this group"));

    for (const [width, height] of [[768, 1024], [834, 1194]]) {
      step(`${width}: the bar, a group's and a contact's, renamed in place to a finger`);
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
      await open(crew, "Weekend crew");
      // The group's People in this group is in the bar before the rename and once it is over; it steps aside while the
      // name is edited.
      assert.ok((await renameHasRoom(app, "Weekend crew", `group at ${width}`)).includes("People in this group"), `group at ${width}: People in this group`);
      await open(noor, "Noor");
      // A contact's way into what the assistant did, Full thread (in the transcript's foot here), is there before the
      // rename and once it is over.
      const fullThread = `!!document.querySelector('.s10k .ccfoot [aria-label^="Full thread"]')?.getClientRects().length`;
      await app.until(fullThread, 20_000);
      await renameHasRoom(app, "Noor", `Noor at ${width}`);
      assert.equal(await app.run(fullThread), true, `Noor at ${width}: Full thread is back`);
    }

    step("1440: a wide bar keeps its controls while it renames");
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
    await open(crew, "Weekend crew");
    await app.run(`[...document.querySelectorAll('.s10k .ccbar .cctools button')].find((b) => b.getAttribute('aria-label') === 'Rename').click()`);
    await app.until(`document.activeElement?.matches('.s10k .ccbar .ccrn input')`);
    // The group's people stay drawn while it renames (main's check): at this width they are the contact column's
    // (`.ccx`, beside the transcript from 880px of the pane), else People in this group in the bar.
    const wide = await app.run(`(() => { const h = document.querySelector('.s10k .ccbar'); const named = (w) => [...h.querySelectorAll('.cctools button')].some((b) => b.getAttribute('aria-label') === w && b.getClientRects().length > 0); const col = document.querySelector('.s10k .ccx'); return { width: h.clientWidth, cancel: named('Cancel'), ppl: named('People in this group') || (!!col && col.getClientRects().length > 0 && !!col.querySelector('.ccpeople')), input: h.querySelector('.ccrn input').getBoundingClientRect().width, fits: h.scrollWidth <= h.clientWidth }; })()`);
    assert.ok(wide.width >= 640 && wide.cancel && wide.ppl && wide.input >= 150 && wide.fits, JSON.stringify(wide));
    await app.run(`document.querySelector('.s10k .ccbar .ccrn input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await app.until(`document.querySelector('.s10k .ccbar #cc-t')?.textContent === 'Weekend crew'`);
  } finally {
    await app.close();
  }
});
