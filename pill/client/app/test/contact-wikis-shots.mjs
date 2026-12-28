// Pictures of contact wikis (S2) for the Layer 3 visual audit (board waves/active #15797, Layer 4 subpage inventory):
// your page with its Wiki row; a Trusted contact's page, its Access comparison with Contact wiki, Fine-tune with the
// Contact wiki choice, and Remove's warning; a Trusted and a Read-only group's Member wikis and their Remove; a
// contact's wiki (the list, a doc, the editor, Move to; on a phone the root, a pushed doc and Back); no wiki at a
// blocked contact's, a group's (a blocked one's too) or an unknown contact's address; Back from a deeper doc to `you-1`; an archived doc's row and
// Remove count (Review 2, n5); and a project's wiki beside them, as it was. At a computer's 1440x900 with a mouse, an iPad's 834x1194 and a phone's 390x844 with a
// finger, in Ink (dark) and Paper (light). After each picture the screen's chrome is read for what only a project's
// wiki has (Hive Review, Playbooks) on a contact's wiki, and for a mid-dot or an internal id: anything found is noted in
// notes.json and the script exits 1. A step that fails is noted and its picture taken as the screen stands.
// CHROME=… node test/contact-wikis-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { contactWikis } from "../demo/seed.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const hubCmd = (hub) => (name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), "--data", hub]).toString());
const hubRows = (hub) => (kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const out = resolve(process.argv[2] ?? "contact-wikis-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const screens = [];

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];

/** What the screen says in its own chrome (a doc's written body aside), one a line, labels and titles included. */
const CHROME_WORDS = `(() => {
  const said = [];
  for (const root of document.querySelectorAll('.wk, .asx, .u-sheet, .u-menu, [role=dialog]')) {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) if (!t.parentElement?.closest('.wk-md, script, style')) said.push(t.textContent);
    for (const el of root.querySelectorAll('[aria-label], [title], [placeholder]')) for (const a of ['aria-label', 'title', 'placeholder']) if (el.hasAttribute(a)) said.push(el.getAttribute(a));
  }
  return said.join('\\n');
})()`;
const INTERNAL = /\b(?:ctc|prj|thr|wk|was)_[0-9A-HJKMNP-TV-Z]{6,}|·/;

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  const cmd = hubCmd(app.hub);
  const ids = contactWikis({ cmd: (n, a) => cmd(n, a), rows: hubRows(app.hub) });
  if (!ids) notes.push(`${d.name}: contact wikis not seeded`);
  const project = app.world.projects[0];
  // A second channel of yours, so your page has a `you-1` to open your wiki from (n2).
  if (ids) {
    try {
      cmd("assistant.contact.add_owner_line", { line: "iMessage", handle: "+1 415 555 0101" });
    } catch (e) {
      notes.push(`${d.name}: no second channel of yours: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }
  const tryStep = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      notes.push(`${d.name} ${what}: ${String(e?.message ?? e).slice(0, 240)}`);
    }
  };
  const key = async (key, code, keyCode) => {
    for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: keyCode });
  };
  const shot = async (name, mode, contactWiki = false) => {
    await wait(500);
    const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${name}.png`;
    await app.shot(join(out, file));
    const words = String(await app.run(CHROME_WORDS));
    const found = [];
    if (INTERNAL.test(words)) found.push(`internal: ${words.match(INTERNAL)[0]}`);
    if (contactWiki && (await app.run(`!!document.querySelector('.wk .wk-hive, .wkr')`))) found.push("Hive Review on a contact's wiki");
    if (contactWiki && (await app.run(`[...document.querySelectorAll('.wk .wk-sh, .wk .wk-bn, .wk .wk-pushn')].some((e) => e.textContent.trim() === 'Playbooks')`))) found.push("Playbooks on a contact's wiki");
    // The trail names the contact whole where the bar has room ("Jordan Lee", never "Jorda…" on a tablet).
    if (contactWiki && (await app.run(`[...document.querySelectorAll('.wk nav.u-cr .u-cr-it[data-parent] .u-cr-l')].some((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1)`))) found.push("the trail's name cut");
    screens.push({ file, hash: await app.run("location.hash"), found });
    if (found.length) notes.push(`${file}: ${found.join("; ")}`);
  };
  const go = async (place, ready) => {
    await app.run(`__pill.go(${J(place)})`);
    await app.until(ready, 20_000);
    await wait(600);
  };
  const approved = (sel) => ({ project: null, screen: { kind: "assistant", tab: "approved", sel } });
  const wikiOf = (contact, at = {}) => ({ project: null, screen: { kind: "wiki", contact, ...at } });
  const into = (sel) => app.run(`document.querySelector(${J(sel)})?.scrollIntoView({ block: "center" })`);
  const openMore = async (pick) => {
    await app.until(`!!document.querySelector('.wk .wk-bar .wk-more')`, 10_000);
    await app.run(`document.querySelector('.wk .wk-bar .wk-more').click()`);
    await app.until(`document.querySelectorAll('.u-menu .u-menu-i').length > 0`, 10_000);
    await wait(300);
    const ok = await app.run(`(() => { const m = [...document.querySelectorAll('.u-menu .u-menu-i')].find(m => (m.querySelector('.u-menu-l')?.firstChild?.textContent ?? m.textContent).trim() === ${J(pick)}); if (!m) return false; m.click(); return true; })()`);
    if (!ok) throw new Error(`no "${pick}" under More`);
  };
  const remove = async (name) => {
    await app.run(`document.querySelector(${J(`button[aria-label="Remove ${name}"]`)})?.click()`);
    await app.until(`!!document.querySelector('.arm .arw')`, 10_000);
    await into(".arm");
  };
  const cancelRemove = () => app.run(`[...document.querySelectorAll('.arm button')].find((b) => b.textContent.trim() === 'Cancel')?.click()`);
  const DETAIL = `!!document.querySelector('.asx .adh')`;
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of ["ink", "paper"]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
      if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      if (!ids) break;

      // 1. Your page: the Wiki row under Channels.
      await tryStep(`${mode} owner`, async () => {
        await go(approved("you-0"), `${DETAIL} && document.querySelector('.ads[data-sec=wiki] .al2')?.textContent === '4 docs'`);
        await into(".ads[data-sec=wiki]");
        await shot("01-owner-wiki-row", mode);
      });
      // 2. A Trusted contact: the Wiki row, Access with Contact wiki, Fine-tune's choice, Remove's warning.
      await tryStep(`${mode} trusted`, async () => {
        await go(approved(ids.trusted), `${DETAIL} && document.querySelector('.ads[data-sec=wiki] .al2')?.textContent === '2 docs'`);
        await into(".ads[data-sec=wiki]");
        await shot("02-trusted-wiki-row", mode);
        await into("[data-sec=access]");
        await shot("02-trusted-access", mode);
        await remove("Noor");
        await shot("02-trusted-remove", mode);
        await cancelRemove();
      });
      await tryStep(`${mode} trusted fine-tune`, async () => {
        await go(approved(ids.trusted), `!!document.querySelector('[data-sec=access] .aacs')`);
        await app.run(`[...document.querySelectorAll('[data-sec=access] .aacs [data-slot=segmented-control-item]')].find((b) => b.textContent.trim() === 'Fine-tune')?.click()`);
        await app.until(`!!document.querySelector('[data-sec=access] .acapl [data-cap=wiki] select')`, 10_000);
        await into("[data-sec=access] .acapl [data-cap=wiki]");
        await shot("02-trusted-finetune", mode);
        cmd("assistant.contact.set_tier", { contact: ids.trusted, access: { tier: "trusted" } });
      });
      // 3. Groups: Member wikis, no wiki of their own, and Remove.
      for (const [name, id, title] of [
        ["03-trusted-group", ids.trustedGroup, "Lisbon trip"],
        ["04-readonly-group", ids.readOnlyGroup, "Building chat"],
      ]) {
        await tryStep(`${mode} ${name}`, async () => {
          await go(approved(id), `${DETAIL} && document.querySelectorAll('[data-sec=member-wikis] .awiki').length > 0`);
          await into("[data-sec=member-wikis]");
          await shot(`${name}-member-wikis`, mode);
          await remove(title);
          await shot(`${name}-remove`, mode);
          await cancelRemove();
        });
      }
      // 4. A contact's wiki: the list, a doc, the editor, Move to; Noor's for "← Noor".
      const LIST = d.name === "phone" ? `!!document.querySelector('.wk .wk-rootn, .wk .wk-pushn') && document.querySelectorAll('.wk .wk-nav :is(.wk-row, .wk-sec)').length >= 4` : `!!document.querySelector('.wk .wk-bar')`;
      await tryStep(`${mode} contact wiki`, async () => {
        await go(wikiOf(ids.owner), LIST);
        await shot("05-wiki-index", mode, true);
        await go(wikiOf(ids.owner, { slug: "preferences/food" }), `document.getElementById('wk-dt')?.textContent === 'Food'`);
        await shot("05-wiki-doc", mode, true);
        if (d.name === "phone") {
          // Back from the pushed doc: to the list, then from the list to your page.
          await app.run(`document.querySelector('.wk .wk-bar .u-cr-it[data-parent]>.u-cr-a').click()`);
          await app.until(`location.hash === ${J(`#/assistant/wiki/${ids.owner}`)}`, 10_000);
          await wait(400);
          await shot("05-wiki-back-to-list", mode, true);
          await app.run(`document.querySelector('.wk .wk-bar .u-cr-it[data-parent]>.u-cr-a').click()`);
          await app.until(`location.hash === '#/assistant/approved/you-0'`, 10_000);
          await shot("05-wiki-back-to-you", mode);
          await go(wikiOf(ids.owner, { slug: "preferences/food" }), `document.getElementById('wk-dt')?.textContent === 'Food'`);
        }
        if (d.name === "phone") await openMore("Edit");
        else await app.run(`document.querySelector('.wk .wk-bar .wk-edit').click()`);
        await app.until(`!!document.querySelector('.wk .wk-ed input[name=title]')`, 10_000);
        await shot("05-wiki-edit", mode, true);
        await app.run(`[...document.querySelectorAll('.wk .wk-ed button')].find((b) => b.textContent.trim() === 'Cancel')?.click()`);
        await app.until(`!document.querySelector('.wk .wk-ed')`, 10_000);
        await openMore("Move to");
        await app.until(`!!document.querySelector('.wkm input[name=name]')`, 10_000);
        await shot("05-wiki-move", mode, true);
        await key("Escape", "Escape", 27);
        await wait(400);
        await go(wikiOf(ids.trusted), LIST.replace(">= 4", ">= 2"));
        await shot("06-wiki-noor", mode, true);
      });
      // 4b. No wiki at the address (Review 2, n5): a blocked contact's (the way back to it said), a group's, an unknown
      // contact's; each with Back to the contact's page.
      const UNAV = (words) => `document.querySelector('.wk .wk-unav p')?.textContent === ${J(words)}`;
      await tryStep(`${mode} no wiki`, async () => {
        cmd("assistant.contact.block", { contact: ids.readOnly });
        try {
          await go(wikiOf(ids.readOnly), UNAV("Unblock Jordan Lee to open their wiki"));
          await shot("08-nowiki-blocked", mode, true);
        } finally {
          cmd("assistant.contact.set_tier", { contact: ids.readOnly, access: { tier: "read_only" } });
        }
        await go(wikiOf(ids.trustedGroup), UNAV("Groups use their members’ wikis"));
        await shot("08-nowiki-group", mode, true);
        // A blocked group: still its members' wikis, never "Unblock" (S2 Polish M1).
        cmd("assistant.contact.block", { contact: ids.readOnlyGroup });
        try {
          await go(wikiOf(ids.readOnlyGroup), UNAV("Groups use their members’ wikis"));
          await shot("08-nowiki-blocked-group", mode, true);
        } finally {
          cmd("assistant.contact.set_tier", { contact: ids.readOnlyGroup, access: { tier: "read_only" } });
        }
        await go(wikiOf("ctc_01JDAS0000000000000000ZZZZ"), UNAV("No contact at this address"));
        await shot("08-nowiki-unknown", mode, true);
      });
      // 4c. Back from a doc deep in your wiki, opened from your second channel's page: Back names `you-1` (n2).
      await tryStep(`${mode} you-1 back`, async () => {
        // On a fresh load: the walk above already opened your wiki, and a move to a screen still in the history's trail
        // steps back to that entry (route.ts `go`), whose way back is the page it was first opened from.
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/assistant/approved/you-1` });
        await app.until(`typeof __pill !== 'undefined' && ${DETAIL} && !!document.querySelector('.ads[data-sec=wiki] .awiki')`, 30_000);
        if (d.finger) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
        await wait(600);
        await app.run(`document.querySelector('.ads[data-sec=wiki] .awiki').click()`);
        await app.until(`location.hash === ${J(`#/assistant/wiki/${ids.owner}`)}`, 10_000);
        await wait(300);
        // Walked as the app walks it (each screen an entry that says where it came from), never by a typed address.
        await go(wikiOf(ids.owner, { slug: "preferences/food" }), `document.getElementById('wk-dt')?.textContent === 'Food' && !!document.querySelector('.wk .wk-md a.wk-lnk')`);
        await app.run(`document.querySelector('.wk .wk-md a.wk-lnk').click()`);
        await app.until(`document.getElementById('wk-dt')?.textContent === 'Mornings'`, 10_000);
        if (d.name === "phone") {
          // The phone's Back is on the wiki's root: back there (a step back through the docs' entries).
          await app.run(`__pill.go(${J(wikiOf(ids.owner))})`);
          await app.until(`!!document.querySelector('.wk .wk-bar .u-cr-it[data-parent]>.u-cr-a')`, 10_000);
          await wait(400);
        }
        const href = await app.run(`document.querySelector('.wk nav.u-cr a[href*="/approved/"]')?.getAttribute('href')`);
        if (href !== "#/assistant/approved/you-1") notes.push(`${d.name} ${mode}: Back from a deeper doc names ${href}, not you-1`);
        await shot("09-you1-deep-doc", mode, true);
        await app.run(`document.querySelector('.wk nav.u-cr a[href*="/approved/"]').click()`);
        await app.until(`location.hash === '#/assistant/approved/you-1'`, 10_000);
        await shot("09-you1-back", mode);
      });
      // 4d. A contact with an archived doc: the row counts the live one, Remove every doc it deletes (n5).
      await tryStep(`${mode} archived remove`, async () => {
        cmd("wiki.archive", { contact: ids.trusted, slug: "preferences/food" });
        try {
          await go(approved(ids.trusted), `${DETAIL} && document.querySelector('.ads[data-sec=wiki] .al2')?.textContent === '1 doc'`);
          await into(".ads[data-sec=wiki]");
          await shot("10-archived-wiki-row", mode);
          await remove("Noor");
          await app.until(`document.querySelector('.arm .arw')?.textContent.trim() === 'Removes Noor and permanently deletes their 2 wiki docs.'`, 10_000);
          await shot("10-archived-remove", mode);
          await cancelRemove();
        } finally {
          cmd("wiki.unarchive", { contact: ids.trusted, slug: "preferences/food" });
        }
      });
      // 5. A project's wiki, as it was: Hive Review, Playbooks, the fixed Rules.
      await tryStep(`${mode} project wiki`, async () => {
        await go({ project, screen: { kind: "wiki" } }, `!!document.querySelector('.wk .wk-bar')`);
        await shot("07-project-wiki", mode);
        const hive = await app.run(`!!document.querySelector('.wk .wk-hive, .wk .wk-pages')`);
        if (!hive) notes.push(`${d.name} ${mode}: no Hive Review on the project's wiki`);
      });
    }
  } finally {
    await app.close();
  }
}

const flagged = screens.filter((s) => s.found.length);
writeFileSync(join(out, "notes.json"), J({ taken: screens.length, flagged: flagged.map((s) => s.file), screens, notes }, null, 2));
console.log(`taken ${screens.length} pictures in ${out}; flagged ${flagged.length}`);
for (const n of notes) console.log(`note: ${n}`);
if (flagged.length || notes.length) process.exitCode = 1;
