// The Assistant's own screens (Approved, Pre-approve, Channels & routines) on a real hub with the built-in channel
// plugins, after WhatsApp links and Telegram is paired (Wave P4b follow-up, P2-3). WhatsApp's link moves your address
// there to its opaque `user:…` id and gives the line one of its own; Telegram's bot and its people are numeric
// `user_id`s. None of those is ever shown: not on your rows, a contact's page, their channels, nor a channel's row or
// page (the page Settings › Assistant's form became, UNIFIED_SPEC 7.8); a handle written by a person (a phone number, a
// username) still is. WhatsApp reaches only you, so neither "Add your contact" nor Pre-approve offers it: the record
// refuses a contact there, and your own account is learned from your first message.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const hubRows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (what) => console.log(`step: ${what}`);

/** A command to the hub, as the member. */
const send = (app, name, args) => app.run(`__pill.the().send(${J(name)}, ${J(args)}).answer.then((a) => ({ ok: a.ok, reason: a.reason ?? '' }))`);
async function must(app, name, args) {
  const r = await send(app, name, args);
  assert.ok(r.ok, `${name}: ${J(r)}`);
}

/** Every opaque id the hub was given: none may be on screen. */
const OPAQUE = /user:4242|user:9001|7123456789|5550001|5550002|5550003/;

/** The Assistant on a tab; with `sel`, until that row is the current one and its page is drawn (never the page before). */
async function go(app, tab, sel = null) {
  await app.run(`__pill.go({ project: null, screen: ${J({ kind: "assistant", tab, ...(sel ? { sel } : {}) })} })`);
  // Your channels are one You row (UX-15): a page of any of yours (`you-N`) makes that row the current one.
  const row = sel ? `document.querySelector(${J(/^you-\d+$/.test(sel) ? `.asx .alp .ait[data-id^="you-"]` : `.asx .alp :is(.ait, .chrow)[data-id=${J(sel)}]`)})` : "";
  await app.until(`!!document.querySelector('.asx .alp')${sel ? ` && ${row}?.getAttribute('aria-current') === 'true' && !!document.querySelector('.asx .adp .adh h2')` : ""}`, 15_000);
  await sleep(200);
}
const screenText = (app) => app.run(`document.querySelector('.asx').innerText`);
/** A contact's Changes: the hub's own audit lines (written with the address a group member was named at). */
const changesText = (app) => app.run(`[...document.querySelectorAll('.asx .adp .ads')].find((s) => s.querySelector(':scope > h3')?.textContent === 'Changes')?.innerText ?? ''`);
/** The screen's text but a contact's Changes. */
const textButChanges = (app) =>
  app.run(`(() => { let t = document.querySelector('.asx').innerText; for (const s of document.querySelectorAll('.asx .adp .ads')) if (s.querySelector(':scope > h3')?.textContent === 'Changes') t = t.replace(s.innerText, ''); return t; })()`);
/** What the open page's header says under its name. */
const detailMeta = (app) => app.run(`document.querySelector('.asx .adp .adh .ameta')?.innerText.trim() ?? ''`);
/** A channel's page: its state row says the account's label over the channel's own address, else its name alone (7.8). */
const stateRow = (app) => app.run(`document.querySelector('.asx .adp .lnst .lnk')?.innerText.trim() ?? ''`);

test("Assistant: opaque user ids never shown, and self-only WhatsApp never offered for a handle", async (t) => {
  const app = await openApp({ bare: true, plugins: true, width: 1440, height: 900, signal: t.signal });
  try {
    assert.ok(hubRows(app.hub, "plugin").some((p) => p.id === "dev.pill.whatsapp"), "the built-in WhatsApp plugin is installed");
    assert.ok(hubRows(app.hub, "plugin").some((p) => p.id === "dev.pill.telegram"), "the built-in Telegram plugin is installed");

    step("channels: two Telegram bots, an iMessage line and WhatsApp, your own line; nowhere real is reached");
    await must(app, "channel.add", { name: "Telegram", plugin: "dev.pill.telegram", settings: { base_url: "http://127.0.0.1:9" }, secrets: [{ name: "bot_token", value: "1:tg-a" }], assistant: false });
    await must(app, "channel.add", { name: "Telegram desk", plugin: "dev.pill.telegram", settings: { base_url: "http://127.0.0.1:9" }, secrets: [{ name: "bot_token", value: "2:tg-b" }], assistant: false });
    await must(app, "channel.add", { name: "iMessage", plugin: "dev.pill.sendblue", settings: { from_number: "+12025550199", base_url: "http://127.0.0.1:9" }, secrets: [{ name: "api_key_id", value: "sb-id" }, { name: "api_secret", value: "sb-secret" }], assistant: false });
    await must(app, "channel.add", { name: "WhatsApp", plugin: "dev.pill.whatsapp", settings: { base_url: "http://127.0.0.1:9" }, secrets: [{ name: "api_key", value: "wa-key" }], assistant: true });
    await must(app, "assistant.contact.add_owner_line", { line: "Telegram", handle: "@owner_me" });

    step("the record refuses a contact on WhatsApp: it reaches only you");
    const refused = await send(app, "contact.add", { name: "Nobody", addresses: [{ channel: "WhatsApp", address: "+12025550100", kind: "phone" }] });
    assert.equal(refused.ok, false, "a contact on a self-only line");

    step("Add your contact: WhatsApp, not yet yours, is still never offered; Telegram desk and iMessage are");
    await go(app, "approved", "you-0");
    assert.ok(await app.run(`[...document.querySelectorAll('.asx .adp button')].some((b) => b.textContent.trim() === 'Add your contact')`), "Add your contact, for Telegram desk and iMessage");
    await app.run(`[...document.querySelectorAll('.asx .adp button')].find((b) => b.textContent.trim() === 'Add your contact').click()`);
    await app.until(`!!document.querySelector('.asx .adp form.aaddl select')`);
    const offered = await app.run(`[...document.querySelectorAll('.asx .adp form.aaddl select option')].filter((o) => !o.disabled).map((o) => o.value)`);
    assert.deepEqual([...offered].sort(), ["Telegram desk", "iMessage"], J(offered));
    await app.run(`[...document.querySelectorAll('.asx .adp form.aaddl button')].find((b) => b.textContent.trim() === 'Cancel').click()`);

    step("Pre-approve: only the channels that reach other people");
    await app.run(`document.querySelector('.asx .apreb').click()`);
    await app.until(`!!document.querySelector('.apd form.apf')`);
    const lines = await app.run(`[...document.querySelectorAll('.apd .aseg[aria-labelledby=ap-ll] [data-slot=segmented-control-item]')].map((b) => b.textContent.trim())`);
    assert.deepEqual([...lines].sort(), ["Telegram", "Telegram desk", "iMessage"], J(lines));
    assert.doesNotMatch(await app.run(`document.querySelector('.apd').innerText`), /WhatsApp/);
    // Cancel and Pre-approve are the kit sheet's foot (7.8, "Pre-approve").
    await app.run(`[...document.querySelectorAll('.apd .u-sheet-f button')].find((b) => b.textContent.trim() === 'Cancel').click()`);
    await app.until(`!document.querySelector('.apd')`);

    step("WhatsApp links and Telegram pairs: opaque ids, as the record writes them");
    await must(app, "channel.update", { channel: "WhatsApp", member_address: { kind: "user_id", address: "user:4242" }, own_address: { kind: "user_id", address: "user:9001" } });
    await must(app, "channel.update", { channel: "Telegram", own_address: { kind: "user_id", address: "7123456789" } });
    await must(app, "channel.update", { channel: "iMessage", own_address: { kind: "phone", address: "+12025550199" } });
    await must(app, "contact.add", { name: "Sam", addresses: [{ channel: "Telegram", address: "5550001", kind: "user_id" }] });
    await must(app, "contact.add", { name: "Lee", addresses: [{ channel: "iMessage", address: "+12025550123", kind: "phone" }] });
    const contacts = hubRows(app.hub, "contact");
    const owner = contacts.find((c) => c.access?.tier === "owner");
    assert.ok(owner, "the owner contact");
    let wa = -1;
    for (let i = 0; i < 50 && wa < 0; i++, await sleep(100)) wa = (hubRows(app.hub, "contact").find((c) => c.id === owner.id)?.addresses ?? []).findIndex((a) => a.channel === "WhatsApp");
    assert.ok(wa >= 0, "your WhatsApp address, moved by the link");
    assert.equal(hubRows(app.hub, "contact").find((c) => c.id === owner.id).addresses[wa].address, "user:4242", "the record keeps the opaque id");
    const sam = contacts.find((c) => c.name === "Sam");
    const lee = contacts.find((c) => c.name === "Lee");
    await must(app, "assistant.contact.set_tier", { contact: sam.id, access: { tier: "trusted" } });
    await must(app, "assistant.contact.set_tier", { contact: lee.id, access: { tier: "read_only" } });

    step("Approved, your WhatsApp: WhatsApp, and no id; your Channels, listed once: your Telegram handle, and WhatsApp alone");
    await go(app, "approved", `you-${wa}`);
    await app.until(`document.querySelectorAll('.asx .adp [data-sec=chats] .achat').length === 2`, 10_000);
    assert.doesNotMatch(await screenText(app), OPAQUE);
    assert.match(await detailMeta(app), /WhatsApp/);
    const yours = await app.run(`[...document.querySelectorAll('.asx .adp [data-sec=chats] .achat')].map((b) => [b.querySelector('.anm'), b.querySelector('.al2')].filter(Boolean).map((e) => e.textContent.trim()))`);
    assert.deepEqual(
      yours.sort((a, b) => a[0].localeCompare(b[0])),
      [["Telegram", "@owner_me"], ["WhatsApp"]],
      J(yours),
    );
    assert.equal(await app.run(`[...document.querySelectorAll('.asx .adp button')].some((b) => b.textContent.trim() === 'Add your contact')`), true, "Telegram desk and iMessage are still free");

    step("Sam, reached by a Telegram user id: Telegram, and no id, in the header and their Channels");
    await go(app, "approved", sam.id);
    assert.doesNotMatch(await screenText(app), OPAQUE);
    assert.match(await detailMeta(app), /Telegram/);
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.asx .adp .achl .achh .aq')].map((e) => e.textContent)`), []);

    step("a Telegram group whose people are user ids: unnamed, Someone with no handle and none in the field; named, the name alone; a username still shows");
    await must(app, "contact.add", { name: "Gym", addresses: [{ channel: "Telegram", address: "-100777", kind: "group_id" }] });
    const gym = hubRows(app.hub, "contact").find((c) => c.name === "Gym");
    await must(app, "assistant.contact.set_tier", { contact: gym.id, access: { tier: "trusted" } });
    const tg = (address, kind, name) => ({ channel: "Telegram", address, kind, name });
    // A person is kept once named, and stays when the name is cleared: as the line would have listed them, unnamed.
    await must(app, "assistant.contact.update", { contact: gym.id, member_names: [tg("5550002", "user_id", "x"), tg("5550003", "user_id", "Coach"), tg("@kai", "username", "x"), tg("5550001", "user_id", "x")] });
    await must(app, "assistant.contact.update", { contact: gym.id, member_names: [tg("5550002", "user_id", ""), tg("@kai", "username", ""), tg("5550001", "user_id", "")] });
    assert.deepEqual(
      hubRows(app.hub, "contact").find((c) => c.id === gym.id).members.map((m) => [m.address, m.kind, m.name ?? null]).sort(),
      [["5550001", "user_id", null], ["5550002", "user_id", null], ["5550003", "user_id", "Coach"], ["@kai", "username", null]].sort(),
      "the row keeps each one's kind",
    );
    await go(app, "approved", gym.id);
    await app.until(`document.querySelectorAll('.asx .adp [data-sec=people] .amems > li').length === 4`, 10_000);
    console.log(`gym: an id on the whole screen: ${(await screenText(app)).match(OPAQUE)?.[0] ?? "none"}; Changes: ${J(await changesText(app))}`);
    // The People section, and the rest of the page: never an id. (Its Changes are the hub's own audit lines, which
    // name the address a member was named at: hub-side follow-up itm_01MA0KS22PSF564ZEP9TA941AE.)
    assert.doesNotMatch(await app.run(`document.querySelector('.asx .adp [data-sec=people]').innerText`), OPAQUE);
    assert.doesNotMatch(await textButChanges(app), OPAQUE, `Changes: ${await changesText(app)}`);
    const people = await app.run(
      `[...document.querySelectorAll('.asx .adp [data-sec=people] .amems > li')].map((li) => [li.querySelector('.amemb .anm, .amemn > b')?.textContent, li.querySelector('.amemb .al2, .amemn > .aq')?.textContent ?? '', li.querySelector('.amemb .aat')?.textContent.trim() ?? ''])`,
    );
    assert.deepEqual(
      people.sort((a, b) => a[0].localeCompare(b[0])),
      [["@kai", "", "Name"], ["Coach", "", "Rename"], ["Sam", "", "Rename"], ["Someone", "", "Name"]],
      J(people),
    );

    step("naming Someone on the group's page: the field has no id under it or in it, and its label names them Someone");
    await app.run(`[...document.querySelectorAll('.asx .adp [data-sec=people] .amems > li button.amemb')].find((b) => b.querySelector('.anm')?.textContent === 'Someone').click()`);
    await app.until(`!!document.querySelector('.asx .adp [data-sec=people] input.arn-in')`);
    assert.equal(await app.run(`document.querySelector('.asx .adp [data-sec=people] input.arn-in').getAttribute('aria-label')`), "Name for Someone");
    assert.equal(await app.run(`document.querySelector('.asx .adp [data-sec=people] .amemh')`), null, "no handle under the field");
    assert.equal(await app.run(`document.querySelector('.asx .adp [data-sec=people] input.arn-in').value`), "", "no id in the field");
    assert.doesNotMatch(await app.run(`document.querySelector('.asx .adp [data-sec=people]').innerText`), OPAQUE);
    await app.run(`document.querySelector('.asx .adp [data-sec=people] .arn-x').click()`);
    await app.until(`!document.querySelector('.asx .adp [data-sec=people] input.arn-in')`);

    step("the group's chat on Telegram: its People read the same, and no id on screen, nor in the field that names Someone");
    await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: "Telegram", contact: ${J(gym.id)} } })`);
    await app.until(`document.querySelectorAll('.s10k .ccpeople .ccmem').length === 4`, 20_000);
    const chatPeople = await app.run(`document.querySelector('.s10k .ccpeople').innerText`);
    assert.doesNotMatch(chatPeople, OPAQUE);
    for (const who of ["Someone", "Coach", "Sam", "@kai"]) assert.ok(chatPeople.includes(who), `${who} in ${J(chatPeople)}`);
    assert.doesNotMatch(await app.run(`document.querySelector('.s10k').innerText`), OPAQUE);
    await app.run(`[...document.querySelectorAll('.s10k .ccpeople .ccmem button')].find((b) => /Name Someone/.test(b.getAttribute('aria-label') ?? b.textContent)).click()`);
    await app.until(`!!document.querySelector('.s10k .ccpeople .ccmemf input')`);
    assert.equal(await app.run(`document.querySelector('.s10k .ccpeople .ccmemf input').getAttribute('placeholder') ?? ''`), "", "no id as the field's placeholder");
    assert.equal(await app.run(`document.querySelector('.s10k .ccpeople .ccmemf .cchand')`), null, "no handle under the field");
    assert.doesNotMatch(await app.run(`document.querySelector('.s10k').innerText`), OPAQUE);

    step("Lee, reached by a phone number: still shown");
    await go(app, "approved", lee.id);
    assert.match(await detailMeta(app), /\+12025550123/);
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.asx .adp .achl .achh .aq')].map((e) => e.textContent)`), ["+12025550123"]);

    step("Sam's chat on Telegram: no address among the facts beside it, and no id on screen; Lee's iMessage number still shows (M2)");
    const chatFacts = async (channel, contact, name) => {
      await app.run(`__pill.go({ project: null, screen: { kind: "chat", channel: ${J(channel)}, contact: ${J(contact)} } })`);
      await app.until(`document.querySelector('.s10k #cc-t')?.textContent === ${J(name)} && !!document.querySelector('.s10k .ccx .u-facts dt')`, 15_000);
      await sleep(200);
      return app.run(`[...document.querySelectorAll('.s10k .ccx .u-facts div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd').textContent])`);
    };
    const samFacts = await chatFacts("Telegram", sam.id, "Sam");
    assert.ok(!samFacts.some(([k]) => /address/.test(k)), J(samFacts));
    assert.doesNotMatch(await app.run(`document.querySelector('.s10k').innerText`), OPAQUE);
    const leeFacts = await chatFacts("iMessage", lee.id, "Lee");
    assert.deepEqual(leeFacts[0], ["iMessage address", "+12025550123"], J(leeFacts));

    step("Channels & routines: no channel's row or page shows the bot's or WhatsApp's own id; iMessage's number still shows");
    await go(app, "lines", "line:iMessage");
    assert.match(await stateRow(app), /\+12025550199/);
    await go(app, "lines", "line:Telegram");
    assert.doesNotMatch(await screenText(app), OPAQUE);
    assert.equal(await stateRow(app), "Telegram", "the bot's own id is never its address");
    await go(app, "lines", "line:WhatsApp");
    assert.doesNotMatch(await screenText(app), OPAQUE);
    assert.equal(await stateRow(app), "WhatsApp", "WhatsApp's own id is never its address");
    // The channel row (R1): its second line is left out when it has nothing to say.
    const rows = await app.run(`Object.fromEntries([...document.querySelectorAll('.asx .alp .chrow[data-id^="line:"]')].map((b) => [b.dataset.id, b.querySelector('.u-row-s')?.textContent ?? '']))`);
    assert.equal(rows["line:Telegram"], "", J(rows));
    assert.equal(rows["line:WhatsApp"], "", J(rows));
    assert.equal(rows["line:iMessage"], "+12025550199", J(rows));
    assert.ok(Object.values(rows).every((t) => !OPAQUE.test(t)), J(rows));

    step("Add your contact, iMessage chosen by hand: the toast names iMessage, never the channel left free once it is taken");
    await go(app, "approved", "you-0");
    await app.run(`[...document.querySelectorAll('.asx .adp button')].find((b) => b.textContent.trim() === 'Add your contact').click()`);
    await app.until(`!!document.querySelector('.asx .adp form.aaddl select')`);
    await app.run(`(() => { const s = document.querySelector('.asx .adp form.aaddl select'); s.value = 'iMessage'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await app.until(`document.querySelector('.asx .adp form.aaddl select')?.value === 'iMessage'`);
    await app.run(`(() => { const i = document.querySelector('.asx .adp form.aaddl input[name=handle]'); i.value = '+12025550142'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await app.run(`[...document.querySelectorAll('.asx .adp form.aaddl button')].find((b) => b.textContent.trim() === 'Add as you').click()`);
    await app.until(`!!document.querySelector('.u-toast-item[data-toast="assistant-status"]:not([data-leaving]) .u-toast-t')?.textContent.includes('Added you on')`, 10_000);
    assert.equal(await app.run(`document.querySelector('.u-toast-item[data-toast="assistant-status"]:not([data-leaving]) .u-toast-t').textContent`), "Added you on iMessage");
    await app.until(`document.querySelectorAll('.asx .adp [data-sec=chats] .achat').length === 3`, 10_000);
    assert.ok(
      hubRows(app.hub, "contact").find((c) => c.id === owner.id).addresses.some((a) => a.channel === "iMessage" && a.address === "+12025550142"),
      "your iMessage, on the hub",
    );

    step("each channel's own page in the Assistant (Settings has no Assistant area, 7.8): its Plugin row; no address for Telegram's bot id or WhatsApp's; iMessage's number still shows");
    const page = async (name) => {
      await go(app, "lines", `line:${name}`);
      return {
        rows: await app.run(`[...document.querySelectorAll('.asx .adp .lnr .lnk')].map((k) => k.firstChild?.textContent.trim() ?? '')`),
        state: await stateRow(app),
        text: await app.run(`document.querySelector('.asx .adp').innerText`),
      };
    };
    for (const name of ["Telegram", "WhatsApp"]) {
      const { rows, state, text } = await page(name);
      assert.ok(rows.includes("Plugin"), `${name}: its rows are drawn ${J(rows)}`);
      assert.equal(state, name, `${name}: ${J(state)}`);
      assert.doesNotMatch(text, OPAQUE, name);
    }
    const imessage = await page("iMessage");
    assert.match(imessage.state, /\+12025550199/, J(imessage.state));
  } finally {
    await app.close();
  }
});

test("Pre-approve with WhatsApp alone: only why, and Close, focused; nothing to fill in or send", async (t) => {
  const app = await openApp({ bare: true, plugins: true, width: 1440, height: 900, signal: t.signal });
  try {
    await must(app, "channel.add", { name: "WhatsApp", plugin: "dev.pill.whatsapp", settings: { base_url: "http://127.0.0.1:9" }, secrets: [{ name: "api_key", value: "wa-key" }], assistant: true });
    await go(app, "requests");
    await app.until(`!!document.querySelector('.asx .apreb')`, 15_000);
    await app.run(`document.querySelector('.asx .apreb').click()`);
    await app.until(`!!document.querySelector('.apd [data-empty]')`, 10_000);
    assert.equal(await app.run(`document.querySelector('.apd form')`), null, "no form");
    assert.equal(await app.run(`document.querySelectorAll('.apd input, .apd select, .apd textarea, .apd [role=radio], .apd [role=switch]').length`), 0, "nothing to fill in");
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.apd button')].map((b) => b.getAttribute('aria-label') || b.textContent.trim())`), ["Close"], "Close alone");
    assert.equal(await app.run(`document.querySelector('.apd [data-empty] .aq').textContent`), "None of your channels reach other people.");
    await app.until(`document.activeElement === document.querySelector('.apd button[aria-label=Close]')`, 5_000);
    assert.doesNotMatch(await app.run(`document.querySelector('.apd').innerText`), /WhatsApp|Choose a channel/);
    await app.run(`document.querySelector('.apd button[aria-label=Close]').click()`);
    await app.until(`!document.querySelector('.apd')`, 5_000);
  } finally {
    await app.close();
  }
});

// UX-15 (Review 2 P2-1, Minor 5): your channels are one page. Switching between them in its channel switcher keeps the
// page as it was: Chat stays Chat, and the focus stays on the channel just checked, never dropped to the page.
test("Approved > You: switching your channel keeps Chat open and the focus on the switcher", async (t) => {
  const app = await openApp({ bare: true, plugins: true, width: 1440, height: 900, signal: t.signal });
  try {
    await must(app, "channel.add", { name: "Telegram", plugin: "dev.pill.telegram", settings: { base_url: "http://127.0.0.1:9" }, secrets: [{ name: "bot_token", value: "1:tg-a" }], assistant: false });
    await must(app, "channel.add", { name: "iMessage", plugin: "dev.pill.sendblue", settings: { from_number: "+12025550199", base_url: "http://127.0.0.1:9" }, secrets: [{ name: "api_key_id", value: "sb-id" }, { name: "api_secret", value: "sb-secret" }], assistant: false });
    await must(app, "assistant.contact.add_owner_line", { line: "Telegram", handle: "@owner_me" });
    await must(app, "assistant.contact.add_owner_line", { line: "iMessage", handle: "+12025550123" });

    step("your page, then its Chat");
    await go(app, "approved", "you-0");
    const SW = `document.querySelector('.asx .adp .ayl')`;
    await app.until(`!!${SW} && ${SW}.querySelectorAll('[data-slot=segmented-control-item]').length >= 2`, 15_000);
    await app.run(`[...document.querySelectorAll('.asx .adp .aviewh [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'Chat').click()`);
    const chatOn = `[...document.querySelectorAll('.asx .adp .aviewh [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'Chat')?.getAttribute('aria-checked') === 'true' || [...document.querySelectorAll('.asx .adp .aviewh [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'Chat')?.getAttribute('data-state') === 'on' || [...document.querySelectorAll('.asx .adp .aviewh [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'Chat')?.getAttribute('aria-selected') === 'true'`;
    await app.until(chatOn, 10_000);

    step("switch to your other channel: the same page, Chat still open, the focus on the channel checked");
    const page = await app.run(`(() => { window.__waveBPage = document.querySelector('.asx .adp .adh'); return !!window.__waveBPage; })()`);
    assert.ok(page, "your page's head");
    await app.run(`(() => { const items = [...${SW}.querySelectorAll('[data-slot=segmented-control-item]')]; items[1].focus(); items[1].click(); })()`);
    await app.until(`location.hash.includes('you-1')`, 10_000);
    await sleep(300);
    assert.equal(await app.run(`document.querySelector('.asx .adp .adh') === window.__waveBPage`), true, "the page is kept, not drawn again");
    assert.equal(await app.run(chatOn), true, "Chat stays open");
    const focus = await app.run(`(() => { const a = document.activeElement; const items = [...${SW}.querySelectorAll('[data-slot=segmented-control-item]')]; return { inSwitcher: !!a && ${SW}.contains(a), index: items.indexOf(a.closest('[data-slot=segmented-control-item]')), body: a === document.body }; })()`);
    assert.equal(focus.body, false, `the focus never drops to the page: ${J(focus)}`);
    assert.equal(focus.inSwitcher && focus.index === 1, true, `the focus on the channel checked: ${J(focus)}`);

    step("a stale address (you-9) opens your first channel, its switcher and Style on that one");
    await go(app, "approved", "you-9");
    await app.until(`!!${SW}`, 10_000);
    const checked = await app.run(`[...${SW}.querySelectorAll('[data-slot=segmented-control-item]')].findIndex((b) => b.getAttribute('aria-checked') === 'true' || b.getAttribute('data-state') === 'on' || b.getAttribute('aria-selected') === 'true')`);
    assert.equal(checked, 0, "the first channel checked");
  } finally {
    await app.close();
  }
});
