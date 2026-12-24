// Pictures of a share's approval (N3b, N3c) on the live app, for the visual audit, the design polish round and the
// owner's sign-off: at a computer's 1440x900 with a mouse, an iPad's 834x1194 and a phone's 390x844 with a finger, in
// Ink (dark) and Paper (light). The asks are real rows of the demo hub, raised by a thread in the gate's own shape
// (`card-approval-ask.mjs`); the chat's messages are a stand-in conversation on that thread.
//
//   inbox-row          Its row in the Inbox list: "Public link", no tick.
//   inbox-split        That row opened: the ask beside the list (1240 and over).
//   inbox              The ask's page in Inbox: the link's terms and password, the answers.
//   inbox-shown        A password typed there, and shown.
//   inbox-password     A password too short: said, Allow held.
//   inbox-guarded      The agent set a password of its own; Home work, so never Always.
//   inbox-replaces     The agent puts its own password in place of the member's: said in the terms.
//   thread             The same ask as its card in the project thread.
//   chat               The In-app chat: the assistant's share, asked for in a bubble.
//   chat-password      A password typed there: the link's preview turns Hidden.
//   chat-answered      Allowed once from the chat: a line in its place.
//
// Each picture's page is read for what it must show; anything found is noted in notes.json and the script exits 1.
// SHOTS_DEVICES=desktop,phone and SHOTS_MODES=ink take only those. Each device and mode ends as one sheet, its scenes
// named (`sheet-<device>-<mode>.png`): what the owner signs off on.
// CHROME=… node test/card-approval-shots.mjs <folder>

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { approvalAsk, approvalTerms } from "./card-approval-ask.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "card-approval-shots");
mkdirSync(join(out, "webp"), { recursive: true });
const J = JSON.stringify;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const notes = [];
const screens = [];
const ONLY = (process.env.SHOTS_DEVICES ?? "").split(",").filter(Boolean);
const MODES = (process.env.SHOTS_MODES ?? "ink,paper").split(",").filter(Boolean);
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, finger: false, split: true, columns: 3, tile: 720 },
  { name: "tablet", width: 834, height: 1194, finger: true, columns: 5, tile: 417 },
  { name: "phone", width: 390, height: 844, finger: true, columns: 5, tile: 300 },
].filter((d) => !ONLY.length || ONLY.includes(d.name));

const NAMES = {
  "inbox-row": "Inbox, its row",
  "inbox-split": "Inbox, beside the list",
  inbox: "Inbox, its page",
  "inbox-shown": "Password shown",
  "inbox-password": "Password too short",
  "inbox-guarded": "Agent's own password, Home",
  "inbox-replaces": "Agent replaces yours",
  thread: "In the thread",
  chat: "In-app chat",
  "chat-password": "In-app chat, password typed",
  "chat-answered": "In-app chat, allowed",
};

// The part as drawn in `root`: whole, in view, nothing past its edge, no ring or box line, a finger's targets 44px.
const READ = (root, finger) => `(() => {
  const el = document.querySelector(${J(root)} + ' .capr'); if (!el) return { found: ['no approval part'] };
  const found = [], r = el.getBoundingClientRect();
  if (document.querySelector('.main .aop')) found.push('the options are drawn a second time');
  const words = document.querySelector('.main.akv .capr + .akv-ctl'); if (words && getComputedStyle(words).backgroundColor !== 'rgba(0, 0, 0, 0)') found.push('Answer in words in an empty panel');
  if (document.querySelector('.main.akv') && ![...(words?.querySelectorAll('button') ?? [])].some((b) => b.textContent.trim() === 'Answer in words')) found.push('no Answer in words');
  if (document.documentElement.scrollWidth > innerWidth + 1) found.push('the page scrolls sideways');
  for (const x of el.querySelectorAll('*:not(.capr-e2e, .capr-dot)')) { const b = x.getBoundingClientRect(); if (b.width && (b.right > r.right + 1 || b.left < r.left - 1)) found.push('past the edge: ' + (x.className || x.tagName)); }
  const buttons = [...el.querySelectorAll('.u-btn')];
  for (const b of buttons) { const c = b.getBoundingClientRect(), s = b.querySelector('span'); if (${finger} && c.height < 44) found.push(b.textContent + ' ' + Math.round(c.height) + 'px'); if (s && s.scrollWidth > s.clientWidth + 1) found.push(b.textContent + ' is cut'); if (parseFloat(getComputedStyle(b).borderRadius) < c.height / 2 - 1) found.push(b.textContent + ' is no pill'); }
  const input = el.querySelector('input'); if (${finger} && input.getBoundingClientRect().height < 44) found.push('field under 44px');
  const lines = new Map(); for (const b of buttons) { const t = Math.round(b.getBoundingClientRect().top); lines.set(t, [...(lines.get(t) ?? []), b.textContent.trim()]); }
  if (lines.size > 1 && [...lines.values()].some((l) => l.length === 1)) found.push('a button alone on its line: ' + JSON.stringify([...lines.values()]));
  if (/An agent wants to share/.test(document.querySelector('.main.akv, .th article.ask')?.innerText ?? '')) found.push('the terms are said twice');
  const alone = document.querySelector('.main.akv .akq-capr'), over = alone ? Math.round(alone.querySelector('.akq-b').getBoundingClientRect().top - alone.getBoundingClientRect().top) : 0; if (over) found.push(over + 'px kept over the terms for a question that is not shown');
  const eye = el.querySelector('.u-reveal-b')?.getBoundingClientRect(), field = input.getBoundingClientRect(); if (!eye || eye.right > field.right + 1 || eye.left < field.left || (${finger} && Math.min(eye.width, eye.height) < 44)) found.push('Show is not in its field, or under 44px');
  const who = el.querySelector('.capr-who'), dot = el.querySelector('.capr-dot').getBoundingClientRect(), [one, two] = [...who.children].map((x) => x.getBoundingClientRect()); if (two.top > one.top + 2 ? dot.right > who.getBoundingClientRect().left + 1 : dot.left < one.right - 13) found.push('the dot hangs, or stands on a word');
  const last = buttons.at(-1).getBoundingClientRect(); if (last.bottom > innerHeight || r.top < 0) found.push('not whole in view: ' + Math.round(r.top) + '..' + Math.round(last.bottom) + ' of ' + innerHeight);
  return { found, words: buttons.map((b) => b.textContent.trim()), facts: [...el.querySelectorAll('.nip-kv > div')].map((d) => [...d.children].map((c) => c.textContent.trim()).join(' ')), held: buttons.filter((b) => b.disabled).map((b) => b.textContent.trim()), hint: el.querySelector('.u-field-h')?.textContent.trim(), who: el.querySelector('.iac-share-note')?.textContent.trim() ?? '', lines: [...lines.values()] };
})()`;

for (const d of DEVICES) {
  const app = await openApp({ width: d.width, height: d.height, hover: !d.finger });
  const go = (place) => app.run(`__pill.go(${J(place)})`);
  const type = (root, words) => app.run(`(() => { const i = document.querySelector(${J(root)} + ' .capr input'); i.value = ${J(words)}; i.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`);
  const center = (root) => app.run(`(document.querySelector(${J(root)} + ' .capr').scrollIntoView({ block: 'center' }), true)`);
  const eye = (root) => app.run(`(document.querySelector(${J(root)} + ' .capr .u-reveal-b').click(), true)`);
  const rows = () => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind: "ask" }), "--data", app.hub]).toString()).result.map((x) => x.row);
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
    if (d.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const member = await app.run(`__pill.the().status.member`);
    const project = app.world.projects[0];
    const thread = async (args) => (await app.run(`__pill.the().send("thread.create", ${J({ harness: "claude-code", ...args })}).answer`)).output.row.id;
    const raise = (id, opts) => {
      execFileSync(HUB, ["cmd", "ask.raise", J({ thread: id, to: member, ...approvalAsk(opts) }), "--as-thread-id", id, "--data", app.hub]);
      return rows().filter((a) => a.thread === id && a.state === "open").at(-1).id;
    };
    const work = await thread({ project, title: "December close" });
    const asked = raise(work, {});
    const guarded = raise(await thread({ title: "Flat hunt" }), { title: "Flats in Dubai Marina", project: false, always: false, password: true, expires: "expires in 1 day" });
    const replaces = raise(await thread({ project, title: "Health check" }), { title: "Weight trend", password: true, expires: "expires in 30 days" });
    const chat = await thread({ title: "Assistant" });
    const sheets = [];
    for (const mode of MODES) {
      const tiles = [];
      sheets.push({ mode, tiles });
      const shot = async (scene, root, check) => {
        await wait(700);
        const file = `${d.name}-${mode === "ink" ? "dark" : "light"}-${scene}.png`;
        await app.shot(join(out, file));
        tiles.push({ scene, file });
        const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 70, clip: { x: 0, y: 0, width: d.width, height: d.height, scale: d.name === "phone" ? 1 : 0.6 } });
        writeFileSync(join(out, "webp", file.replace(/\.png$/, ".webp")), Buffer.from(g.data, "base64"));
        const s = root ? await app.run(READ(root, d.finger)) : { found: [] };
        await check?.(s, s.found);
        screens.push({ file, ...s });
        if (s.found.length) notes.push(`${file}: ${s.found.join("; ")}`);
      };
      const same = (found, what, got, want) => J(got) !== J(want) && found.push(`${what} ${J(got)}`);
      try {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
        await app.until(`typeof __pill !== 'undefined' && !!__pill.inApp && document.documentElement.dataset.mode === ${J(mode)} && __pill.the().status.caughtUp`, 30_000);

        // The gate the hub's welcome opens (`feat:pill_link_cards`), and each ask's terms as `cards.approval` says them.
        await app.run(`__pill.inApp.cards(${J({ cards: [], approvals: { [asked]: approvalTerms(), [guarded]: approvalTerms({ title: "Flats in Dubai Marina", days: 1, by: "agent" }), [replaces]: approvalTerms({ title: "Weight trend", days: 30, by: "agent", replaces: true }) } })})`);
        await go({ project: null, screen: { kind: "needs" } });
        const row = `.main.akn li[data-ask-id="${asked}"]`;
        // Its group may be folded, and shows its first rows alone: the rest on Show more.
        await app.until(`!!document.querySelector(${J(row)}) || ([...document.querySelectorAll('.main.akn button')].filter((b) => /^Show \\d+ more/.test(b.textContent.trim()) || (/^Non-blocking/.test(b.textContent.trim()) && b.getAttribute('aria-expanded') === 'false')).forEach((b) => b.click()), false)`, 30_000);
        await app.run(`(document.querySelector(${J(row)}).scrollIntoView({ block: 'center' }), true)`);
        const listed = (s, found) => {
          s.row = s.row.replace(/\s+/g, " ").trim();
          if (!s.row.includes("Public link")) found.push(`its row says ${J(s.row)}`);
          if (/gets a public pill\.link|An agent wants/.test(s.row)) found.push("its row says its title again");
          if (s.ticks) found.push("its row has a tick");
        };
        const readRow = `(() => { const li = document.querySelector(${J(row)}); return { found: [], row: li.innerText, ticks: li.matches('.tk') || !!li.querySelector('.apr, .mbi-tick') }; })()`;
        await shot("inbox-row", null, async (s, found) => listed(Object.assign(s, await app.run(readRow)), found));
        if (d.split) {
          await app.run(`(document.querySelector(${J(row)} + ' > .ar').click(), true)`);
          await app.until(`!!document.querySelector('.main.akn') && !!document.querySelector('.main.akv .capr[data-terms="ready"] input')`, 30_000);
          await shot("inbox-split", ".main.akv");
        }
        // Opened from the list on a desktop it stands beside it: from another screen it takes the page.
        if (d.split) {
          await go({ project: null, screen: { kind: "usage" } });
          await app.until(`!document.querySelector('.main.akn')`, 15_000);
        }
        await go({ project: null, screen: { kind: "needs", ask: asked } });
        await app.until(`!!document.querySelector('.main.akv .capr input')`, 30_000);
        await center(".main.akv");
        await shot("inbox", ".main.akv", (s, found) => {
          same(found, "answers", s.words, ["Allow once", "Always in project", "Keep in-app", "Decline"]);
          same(found, "terms", s.facts, ["Card December payroll", "Type Stat", "Expires In 7 days", "Password None", "Link preview Shown"]);
        });
        await type(".main.akv", "open sesame");
        await eye(".main.akv");
        await shot("inbox-shown", ".main.akv", (s, found) => same(found, "who opens it", s.who, "Anyone with the link and password can open it · not end-to-end encrypted"));
        await eye(".main.akv");
        await type(".main.akv", "abc");
        await shot("inbox-password", ".main.akv", (s, found) => {
          same(found, "held", s.held, ["Allow once", "Always in project"]);
          same(found, "hint", s.hint, "At least 6 characters");
        });
        await go({ project: null, screen: { kind: "needs", ask: guarded } });
        await app.until(`document.querySelector('.main.akv .capr input') && document.querySelector('.main.akv .capr .nip-kv')?.innerText.includes('Set by the agent')`, 30_000);
        await shot("inbox-guarded", ".main.akv", (s, found) => {
          same(found, "answers", s.words, ["Allow once", "Keep in-app", "Decline"]);
        });
        await go({ project: null, screen: { kind: "needs", ask: replaces } });
        await app.until(`document.querySelector('.main.akv .capr .nip-kv')?.innerText.includes('in place of yours')`, 30_000);
        await center(".main.akv");
        await shot("inbox-replaces", ".main.akv", (s, found) => same(found, "password", s.facts[3], "Password Set by the agent, in place of yours"));
        await go({ project, screen: { kind: "thread", id: work } });
        await app.until(`!!document.querySelector('.th article.ask .capr input')`, 30_000);
        await center(".th article.ask");
        await shot("thread", ".th article.ask");

        const inChat = raise(chat, { project: false });
        await app.run(`__pill.inApp.cards(${J({ cards: [], approvals: { [inChat]: approvalTerms() } })})`);
        const now = Date.now();
        const at = (min) => now - min * 60_000;
        const messages = [
          { message_id: "o1", side: "out", text: "Can you send Lina the December payroll?", at: at(4), read_at: at(3.9) },
          { message_id: "i1", side: "in", text: "Made it a card. It needs your OK before it goes out as a link.", at: at(3) },
        ];
        await app.run(`__pill.inApp.standIn(${J({ feed: { rev: 1, thread: chat, typing: false, reactions: {}, messages } })})`);
        await go({ project: null, screen: { kind: "in-app" } });
        await app.until(`document.querySelectorAll('.iac-appr .capr input').length === 1`, 20_000);
        await shot("chat", ".iac-appr", (s, found) => {
          same(found, "answers", s.words, ["Allow once", "Always in Assistant", "Keep in-app", "Decline"]);
          same(found, "terms", s.facts, ["Type Stat", "Expires In 7 days", "Password None", "Link preview Shown"]);
          same(found, "who opens it", s.who, "Anyone with the link can open it · not end-to-end encrypted");
        });
        await type(".iac-appr", "open sesame");
        await shot("chat-password", ".iac-appr", (s, found) => {
          same(found, "terms", s.facts, ["Type Stat", "Expires In 7 days", "Password Set by you", "Link preview Hidden"]);
          same(found, "who opens it", s.who, "Anyone with the link and password can open it · not end-to-end encrypted");
        });
        await type(".iac-appr", "");
        await app.run(`([...document.querySelectorAll('.iac-appr .u-btn')].find((b) => b.textContent.trim() === 'Allow once').click(), true)`);
        await app.until(`!document.querySelector('.iac-appr') && [...document.querySelectorAll('.iac-stamp')].some((p) => p.textContent === 'Allowed once')`, 15_000);
        await shot("chat-answered", null);
        if (rows().find((a) => a.id === inChat)?.state !== "answered") notes.push(`${d.name} ${mode}: the chat's answer did not reach the hub`);
      } catch (e) {
        notes.push(`${d.name} ${mode}: ${String(e?.message ?? e).slice(0, 400)}`);
        await app.shot(join(out, `${d.name}-${mode}-error.png`)).catch(() => {});
      }
    }
    // Each mode's scenes on one sheet, named, drawn by the same browser.
    for (const { mode, tiles } of sheets) {
      const width = d.columns * d.tile + (d.columns + 1) * 16;
      const tileHeight = Math.round((d.tile * d.height) / d.width);
      const height = Math.ceil(tiles.length / d.columns) * (tileHeight + 44) + 16;
      const dark = mode === "ink";
      const figures = tiles.map((t) => `<figure><img src="data:image/png;base64,${readFileSync(join(out, t.file)).toString("base64")}"><figcaption>${NAMES[t.scene]}</figcaption></figure>`).join("");
      const html = `<style>body{margin:0;padding:16px;box-sizing:border-box;width:${width}px;display:grid;grid-template-columns:repeat(${d.columns},${d.tile}px);gap:16px;background:${dark ? "#2c2c2a" : "#d9d7d2"};color:${dark ? "#eee" : "#222"};font:600 14px/20px system-ui,sans-serif}figure{margin:0}img{display:block;width:100%;height:${tileHeight}px;border-radius:10px}figcaption{padding-top:8px;height:20px}</style>${figures}`;
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
      await app.send("Page.navigate", { url: "about:blank" });
      const { frameTree } = await app.send("Page.getFrameTree");
      await app.send("Page.setDocumentContent", { frameId: frameTree.frame.id, html });
      await app.until(`document.images.length === ${tiles.length} && [...document.images].every((i) => i.complete && i.naturalWidth)`, 30_000);
      const sheet = await app.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height, scale: 1 } });
      writeFileSync(join(out, `sheet-${d.name}-${dark ? "dark" : "light"}.png`), Buffer.from(sheet.data, "base64"));
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.json"), J({ notes, screens }, null, 2));
console.log(J({ notes, screens }, null, 2));
process.exit(notes.length ? 1 : 0);
