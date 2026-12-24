// Inbox History on the live app (itm_01MAE8952GXSK4FYZ1ZN6065RP), at every size it is drawn at: Desktop 1440x900 (a
// mouse), Tablet 834x1194 and Phone 390x844 (a finger).
//   Back      an entry opened from deep in the list and gone back from (the app's Back, and the browser's own) finds
//             every page loaded and the scroll where it was, and still does once the list is read again; the page come
//             to afresh, even at once after a Back, starts at the top with its first page. Read again on a line that is
//             down, it stays as it is, and is read once the line is back.
//   Active    a notice dismissed under Notices, Active leaves the list at once and never reads Dismissed there; Undo
//             brings it back; once the hub has it, the list read again keeps the pages it had.
//   Clear     the last active notice dismissed and the filters cleared before the next list is read: the bars, never
//             "No notices yet" and "0 results".
//   Retry     a list come back to that the hub refuses to read again stays as it was left, Not updated in the count's
//             place and Retry beside it, whole down to a 320px phone; pressed and refused again it is seen to read, and
//             says why where a finger reads it, with no toast; answered, it is read again where it stands. A line that
//             is down says neither.
//   Load more a next page the hub refuses leaves the list as it is and says why under its button, which is Retry then,
//             in the room kept there, so nothing moves, down to a 320px phone; in sight wherever the button is, and
//             never pulling back a list scrolled on from; never the store's own words, a toast or a lost keyboard. A
//             line that is down says nothing there. The last page puts the keyboard on the first row it brought.
//   Failed    a list that could not be read at all: its line stands while Retry reads, the keyboard on it, and on the
//             picked tab once the list is there.
//   Late      a next page refused only after the list was asked for again, while that Retry's own refusal waits to be
//             seen: Retry comes back, by the count and by a list not read at all, and reads when pressed. A narrow page's
//             reason stays over the old rows while another tab's list is read.
//   Hub       a hub switched under the open page starts it afresh: filters, search, pages and an open sheet.
//
// With INBOX_HISTORY_SHOTS=<folder> it keeps a picture of the list before the entry, and as it is come back to.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
// The demo's hub is told to offer Inbox History by name (`features.ts`), so it is there at whatever stage it is.
process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "inbox_history" });
const SHOTS = process.env.INBOX_HISTORY_SHOTS ? resolve(process.env.INBOX_HISTORY_SHOTS) : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const made = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? o?.row?.id ?? null;
const FINGER = [
  { name: "hover", value: "none" },
  { name: "pointer", value: "coarse" },
  { name: "any-hover", value: "none" },
  { name: "any-pointer", value: "coarse" },
];
const DEVICES = [
  { name: "desktop", size: { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false }, touch: false },
  { name: "tablet", size: { width: 834, height: 1194, deviceScaleFactor: 0, mobile: false }, touch: true },
  { name: "phone", size: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, touch: true },
];
const ASK = "Which printer takes the reprint?";
const OLDER = 62;
const NEWER = 70;
/** The oldest notice, found by a word no other entry (nor any id: they hold no `i`) has. */
const LONE = "Varnish delivery is late";
/** Every entry: the notices, the lone one with them, and the ask. */
const ALL = OLDER + NEWER + 2;

/** A project of its own: notices, an ask, then more notices, so the ask stands on the list's second page. */
function seed(hub) {
  const name = "Print shop";
  const p = made(cmd(hub, "project.create", { name })) ?? rows(hub, "project").find((x) => x.name === name)?.id;
  assert.ok(p, "project made");
  const t = made(cmd(hub, "thread.create", { project: p, title: "Reprints", harness: "claude-code" })) ?? rows(hub, "thread").find((x) => x.title === "Reprints")?.id;
  assert.ok(t, "thread made");
  const post = (n) => cmd(hub, "notice.post", { project: p, thread: t, text: `Batch ${n} left the press\n\nCounted and boxed.`, key: `ihe-${n}` }, t);
  cmd(hub, "notice.post", { project: p, thread: t, text: `${LONE}\n\nThe courier moved it to Friday.`, key: "ihe-lone" }, t);
  for (let i = 1; i <= OLDER; i++) post(i);
  cmd(hub, "ask.raise", { thread: t, title: ASK, context: "The first run came out too dark.", blocking: false, parts: [{ id: "who", kind: "text", question: ASK }] }, t);
  for (let i = OLDER + 1; i <= OLDER + NEWER; i++) post(i);
  return { project: p };
}

const LIST = `document.querySelector('.main.ih #ih-list')`;
const COUNT = `document.querySelectorAll('.main.ih .ih-row').length`;
const SETTLED = `!!${LIST} && ${LIST}.getAttribute('aria-busy') !== 'true'`;
/** A pressed Retry reads and its fade is over, however late the page began it: it reads at least `RETRY_SEEN_MS`. */
const dimmed = (button) => `${button}?.getAttribute('aria-busy') === 'true' && !${button}.getAnimations().length`;
/** The list as it stands: its rows, its scroll, where the ask's row is drawn, its count and its chips. */
const STATE = `(() => {
  // The box the list scrolls in, whichever it is.
  let b = document.querySelector('.main.ih #ih-list')?.parentElement;
  while (b && !(/auto|scroll/.test(getComputedStyle(b).overflowY) && b.scrollHeight > b.clientHeight + 1)) b = b.parentElement;
  const a = document.querySelector('.main.ih .ih-row[data-kind="ask"]')?.getBoundingClientRect();
  return { hash: location.hash, rows: ${COUNT}, top: b ? Math.round(b.scrollTop) : null, room: b ? Math.round(b.scrollHeight - b.clientHeight) : null, ask: a ? Math.round(a.top) : null, vh: innerHeight, count: document.querySelector('.main.ih .ih-nw')?.textContent.trim() ?? '', why: document.querySelector('.main.ih .ih-why')?.textContent.trim() ?? null, drawn: !!document.querySelector('.main.ih .ih-why:not(.u-sr)'), said: document.querySelector('.main.ih .ih-said')?.textContent.trim() ?? null, toasts: [...document.querySelectorAll('.u-toast-item:not([data-leaving])')].map((t) => t.textContent.trim()), retry: !!document.querySelector('.main.ih .ih-retry'), empty: document.querySelector('.main.ih .u-empty h2')?.textContent.trim() ?? null, bars: !!document.querySelector('.main.ih .u-sk'), fail: !!document.querySelector('.main.ih .u-fail'), chips: [...new Set([...document.querySelectorAll('.main.ih .ih-status')].map((c) => c.textContent.trim()))] };
})()`;

test("Inbox History: Back finds its pages and scroll, Active never shows Dismissed or loses a page, Clear never flashes an empty list, a refused read offers Retry, and a hub switch starts it afresh — desktop, tablet, phone", { timeout: 900_000 }, async (t) => {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  const app = await openApp({ width: 1440, height: 900, signal: t.signal });
  const measured = {};
  try {
    const s = seed(app.hub);
    let total = ALL;
    for (const d of DEVICES) {
      const tag = (what, m) => `${d.name} ${what}: ${J(m)}`;
      await app.send("Emulation.setDeviceMetricsOverride", d.size);
      await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=ink` });
      await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      await app.send("Emulation.setEmulatedMedia", { features: d.touch ? FINGER : [] });
      const go = (screen) => app.run(`(window.__pill.go({ project: ${J(s.project)}, screen: ${J(screen)} }), true)`);
      const state = async (what) => (measured[`${d.name}-${what}`] = await app.run(STATE));
      const press = (words) => app.run(`(() => { const b = [...document.querySelectorAll('.main.ih button')].find((x) => x.textContent.trim().startsWith(${J(words)})); if (!b) return false; b.click(); return true; })()`);
      const more = async (want) => {
        assert.equal(await press("Load more"), true, `${d.name}: Load more is there`);
        await app.until(`${COUNT} === ${want}`, 10_000);
      };

      // Back.
      await go({ kind: "needs" });
      await sleep(400);
      await go({ kind: "needs", history: true });
      await app.until(`${COUNT} === 40 && ${SETTLED}`, 20_000);
      await more(80);
      await more(120);
      await app.run(`(document.querySelector('.main.ih .ih-row[data-kind="ask"]').scrollIntoView({ block: 'center' }), true)`);
      await sleep(300);
      const left = await state("left");
      assert.ok(left.top > 1000 && left.room > left.top, `scrolled well down: ${tag("left", left)}`);
      if (SHOTS) await app.shot(join(SHOTS, `${d.name}-left.png`));
      for (const [how, back] of [
        ["app", `(window.__pill.nav.back(), true)`],
        ["browser", `(history.back(), true)`],
      ]) {
        await app.run(`(document.querySelector('.main.ih .ih-row[data-kind="ask"]').click(), true)`);
        await app.until(`location.hash.includes('/inbox/ask_') && !document.querySelector('.main.ih')`, 10_000);
        await sleep(500);
        await app.run(back);
        await app.until(`location.hash.endsWith('/inbox/history') && !!${LIST}`, 10_000);
        await sleep(120);
        const at = await state(`back-${how}`);
        assert.equal(at.rows, 120, `every page at once: ${tag(how, at)}`);
        assert.ok(Math.abs(at.top - left.top) <= 2, `scrolled as it was left (${left.top}): ${tag(how, at)}`);
        await app.until(SETTLED, 10_000);
        await sleep(500);
        const read = await state(`back-${how}-read`);
        assert.equal(read.rows, 120, `and once it is read again: ${tag(how, read)}`);
        assert.ok(Math.abs(read.top - left.top) <= 2 && Math.abs(read.ask - left.ask) <= 2, `the same row at the same place: ${tag(how, read)}`);
        if (SHOTS && how === "app") await app.shot(join(SHOTS, `${d.name}-back.png`));
      }
      // The line down as it is come back to: the list as it was left, never an error in its place; read once it is up.
      await app.run(`(document.querySelector('.main.ih .ih-row[data-kind="ask"]').click(), true)`);
      await app.until(`location.hash.includes('/inbox/ask_') && !document.querySelector('.main.ih')`, 10_000);
      await app.run(`(() => { const e = window.__pill.the(), own = e.read; window.__iheAsked = 0; window.__iheUp = () => (e.read = own); e.read = (n, ...a) => (n === 'inbox.history' ? (window.__iheAsked++, Promise.reject(new Error('offline'))) : own.call(e, n, ...a)); return true; })()`);
      await app.run(`(history.back(), true)`);
      await app.until(`location.hash.endsWith('/inbox/history') && window.__iheAsked > 0 && ${SETTLED}`, 10_000);
      await sleep(200);
      const down = await state("back-line-down");
      assert.ok(down.rows === 120 && Math.abs(down.top - left.top) <= 2 && !(await app.run(`!!document.querySelector('.main.ih .u-fail')`)), `the list stays: ${tag("down", down)}`);
      assert.ok(!down.retry && /results$/.test(down.count), `the app says Offline, not the list: ${tag("down", down)}`);
      await app.run(`(window.__iheUp(), window.__pill.line.open(), true)`);
      await sleep(600);
      await app.until(SETTLED, 10_000);
      const up = await state("back-line-up");
      assert.ok(up.rows === 120 && Math.abs(up.top - left.top) <= 2, `and once the line is back: ${tag("up", up)}`);

      // Come to afresh, by the Inbox's link right after a Back: from the top, its first page.
      await app.run(`(window.__pill.nav.back(), true)`);
      await app.until(`!document.querySelector('.main.ih')`, 10_000);
      await go({ kind: "needs", history: true });
      await app.until(`${COUNT} > 0 && ${SETTLED}`, 10_000);
      const fresh = await state("fresh");
      assert.ok(fresh.rows === 40 && fresh.top === 0, `afresh, from the top: ${tag("fresh", fresh)}`);

      // Active.
      await press("Notices");
      await app.until(`${SETTLED} && !document.querySelector('.main.ih .ih-row[data-kind="ask"]')`, 10_000);
      // On a narrow page (the tablet's and the phone's) the filters are in their sheet.
      const sheeted = await app.run(`!!document.querySelector('.main.ih .ih-fb')`);
      const filters = async (run) => {
        if (sheeted) {
          await app.run(`(document.querySelector('.main.ih .ih-fb').click(), true)`);
          await app.until(`!!document.querySelector('.ih-sheet select[aria-label="Status"]')`, 5_000);
        }
        const got = await app.run(run);
        if (sheeted) {
          await app.run(`([...document.querySelectorAll('.ih-sheet button')].find((b) => b.textContent.trim() === 'Done').click(), true)`);
          await app.until(`!document.querySelector('.ih-sheet')`, 5_000);
        }
        return got;
      };
      const STATUS = `document.querySelector(':is(.main.ih, .ih-sheet) select[aria-label="Status"]')`;
      await filters(`(() => { const e = ${STATUS}; e.value = 'open'; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      await sleep(300);
      await app.until(`${SETTLED} && ${COUNT} === 40`, 10_000);
      await more(80);
      const active = await state("active");
      const shown = Number.parseInt(active.count, 10);
      assert.equal(shown, total - 1, `the active notices: ${tag("active", active)}`);
      // Every chip the list draws from here on, kept: Dismissed must never be one, not even for a frame.
      await app.run(`(() => { window.__chips = new Set(); const look = () => { for (const c of document.querySelectorAll('.main.ih .ih-status')) window.__chips.add(c.textContent.trim()); }; look(); window.__chipsOff?.disconnect(); window.__chipsOff = new MutationObserver(look); window.__chipsOff.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true }); return true; })()`);
      const dismiss = async (n) => {
        const id = await app.run(`document.querySelectorAll('.main.ih .ih-row')[${n}].dataset.entry`);
        await app.run(`(document.querySelector('.main.ih .ih-row[data-entry=${J(id)}]').scrollIntoView({ block: 'center' }), document.querySelector('.main.ih .ih-row[data-entry=${J(id)}]').click(), true)`);
        await app.until(`[...document.querySelectorAll('.u-sheet.mbi-sheet button')].some((b) => b.textContent.trim() === 'Dismiss')`, 10_000);
        await app.run(`([...document.querySelectorAll('.u-sheet.mbi-sheet button')].find((b) => b.textContent.trim() === 'Dismiss').click(), true)`);
        await app.until(`!document.querySelector('.main.ih .ih-row[data-entry=${J(id)}]')`, 2_000);
        return id;
      };
      // (Undo by its mark: its words carry the key hint.)
      const undone = await dismiss(50);
      const held = await state("held");
      assert.ok(held.rows === 79 && Number.parseInt(held.count, 10) === shown - 1, `gone at once, the count with it: ${tag("held", held)}`);
      await app.until(`!!document.querySelector('.u-toast-item .u-toast-a[data-undo]')`, 5_000);
      await app.run(`(document.querySelector('.u-toast-item .u-toast-a[data-undo]').click(), true)`);
      await app.until(`document.querySelectorAll('.main.ih .ih-row')[50]?.dataset.entry === ${J(undone)}`, 5_000);
      await dismiss(50);
      // Its toast gone, the hub has it and the list is read again: eighty rows still, the next one drawn in.
      await app.until(`${COUNT} === 80 && ${SETTLED}`, 30_000);
      await sleep(400);
      const after = await state("sent");
      total -= 1;
      assert.ok(after.rows === 80 && Number.parseInt(after.count, 10) === shown - 1, `its pages kept: ${tag("sent", after)}`);
      assert.ok(after.top > 500, `and its scroll: ${tag("sent", after)}`);
      assert.deepEqual(await app.run(`(window.__chipsOff.disconnect(), [...window.__chips])`), ["Active"], `${d.name}: never Dismissed in a list of the active ones`);

      // Hub: with a search typed and a notice open over the list.
      await app.run(`(() => { const i = document.querySelector('.main.ih .ih-search input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'Batch 1'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await sleep(400);
      await app.until(`${SETTLED} && ${COUNT} > 0 && ${COUNT} < 80`, 10_000);
      await app.run(`(document.querySelector('.main.ih .ih-row').click(), true)`);
      await app.until(`!!document.querySelector('.u-sheet.mbi-sheet')`, 10_000);
      await app.run(`window.__pill.line.hubSwitched().then(() => true)`);
      await app.until(`!document.querySelector('.u-sheet.mbi-sheet') && ${SETTLED} && ${COUNT} === 40`, 10_000);
      const status = await filters(`${STATUS}.value`);
      const swapped = await app.run(`({ q: document.querySelector('.main.ih .ih-search input').value, status: ${J(status)}, clear: [...document.querySelectorAll('.main.ih button')].some((b) => b.textContent.trim() === 'Clear'), count: document.querySelector('.main.ih .ih-n').textContent.trim() })`);
      measured[`${d.name}-hub`] = swapped;
      assert.deepEqual(swapped, { q: "", status: "all", clear: false, count: `${ALL} results` }, `${d.name}: afresh`);
      // The line that opens next reads it once more; the page stands.
      await app.run(`(window.__pill.line.open(), true)`);
      await sleep(600);
      await app.until(`${SETTLED} && ${COUNT} === 40`, 10_000);

      // Clear: the one notice an active list shows dismissed, its filters cleared while the next read is on its way.
      await press("Notices");
      await filters(`(() => { const e = ${STATUS}; e.value = 'open'; e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      await app.run(`(() => { const i = document.querySelector('.main.ih .ih-search input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'varnish'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await app.until(`${SETTLED} && ${COUNT} === 1`, 10_000);
      await dismiss(0);
      const none = await state("clear-none");
      assert.ok(none.empty === "No matches" && none.count === "0 results", `the last one gone: ${tag("none", none)}`);
      await app.run(`(() => { const e = window.__pill.the(), own = e.read; const go = new Promise((r) => (window.__iheGo = () => (e.read = own, r()))); e.read = (n, ...a) => (n === 'inbox.history' ? go.then(() => own.call(e, n, ...a)) : own.call(e, n, ...a)); return true; })()`);
      assert.equal(await press("Clear all"), true, `${d.name}: Clear all is there`);
      await sleep(250);
      const wait = await state("clear-wait");
      assert.ok(wait.empty === null && wait.count === "" && wait.bars, `the bars until it is read: ${tag("wait", wait)}`);
      await app.run(`(window.__iheGo(), true)`);
      await app.until(`${SETTLED} && ${COUNT} === 40`, 10_000);
      await app.until(`!!document.querySelector('.u-toast-item .u-toast-a[data-undo]')`, 5_000);
      await app.run(`(document.querySelector('.u-toast-item .u-toast-a[data-undo]').click(), true)`);

      // Retry: come back to on a hub that refuses the read.
      await press("All");
      await app.until(`${SETTLED} && ${COUNT} === 40 && document.querySelector('.main.ih .ih-n').textContent.trim() === '${ALL} results'`, 10_000);
      await more(80);
      await app.run(`(document.querySelector('.main.ih .ih-row[data-kind="ask"]').scrollIntoView({ block: 'center' }), true)`);
      await sleep(300);
      const kept = await state("retry-left");
      await app.run(`(document.querySelector('.main.ih .ih-row[data-kind="ask"]').click(), true)`);
      await app.until(`location.hash.includes('/inbox/ask_') && !document.querySelector('.main.ih')`, 10_000);
      await app.run(`(() => { const e = window.__pill.the(), own = e.read; window.__iheAsked = 0; window.__iheUp = () => (e.read = own); e.read = (n, ...a) => (n === 'inbox.history' ? (window.__iheAsked++, Promise.reject(new Error('Too many reads at once'))) : own.call(e, n, ...a)); return true; })()`);
      await app.run(`(history.back(), true)`);
      await app.until(`!!document.querySelector('.main.ih .ih-retry') && ${SETTLED}`, 10_000);
      await sleep(200);
      const same = (at) => at.rows === 80 && !at.fail && Math.abs(at.top - kept.top) <= 2;
      const WHY = "Too many reads at once";
      const RETRY = `document.querySelector('.main.ih .ih-retry')`;
      const refused = await state("retry-refused");
      assert.ok(same(refused) && refused.count === "Not updated", `the list stays, and says so: ${tag("refused", refused)}`);
      // Why: beside it on a wide page; on a narrow one said to a screen reader alone, no line of its own yet (the rows stay put).
      assert.ok(refused.why === WHY && refused.drawn === !sheeted && refused.said === null, `and why: ${tag("refused", refused)}`);
      if (SHOTS) await app.shot(join(SHOTS, `${d.name}-not-updated.png`));
      const BOX = `(() => { const r = ${RETRY}.getBoundingClientRect(), n = document.querySelector('.main.ih .ih-n'), q = n.getBoundingClientRect(), t = document.querySelector('.main.ih .ih-tabs').getBoundingClientRect(), last = document.querySelector('#ih-tab-notices').getBoundingClientRect(), words = ['all', 'asks', 'notices'].map((k) => { const g = document.createRange(); g.selectNodeContents(document.querySelector('#ih-tab-' + k)); return g.getBoundingClientRect(); }); return { apart: Math.round(Math.max(words[1].left - words[0].right, words[2].left - words[1].right)), words: Math.round(q.left - words[2].right), w: Math.round(r.width), h: Math.round(r.height), clear: Math.round(r.left - q.right), cut: n.scrollWidth > n.clientWidth + 1, room: Math.round(q.left - last.right), tabs: [...document.querySelectorAll('.main.ih .ih-tab')].map((b) => Math.round(b.getBoundingClientRect().width)), inside: r.top >= t.top - 0.5 && r.bottom <= t.bottom + 0.5, wide: document.scrollingElement.scrollWidth - innerWidth, title: n.title }; })()`;
      const stands = async (at) => {
        const box = (measured[`${d.name}-retry-box${at ? `-${at}` : ""}`] = await app.run(BOX));
        assert.ok(box.clear >= 8 && !box.cut && box.room >= 0 && box.inside && box.wide <= 0 && box.title === WHY, `Retry stands clear on the tabs' line: ${tag(`box ${at}`, box)}`);
        assert.ok(box.words > box.apart, `never read as a fourth tab: ${tag(`box ${at}`, box)}`);
        if (d.touch) assert.ok(box.w >= 44 && box.h >= 44 && box.tabs.every((w) => w >= 44), `a finger's press: ${tag(`box ${at}`, box)}`);
      };
      await stands("");
      // The narrowest phones: whole there too.
      if (d.name === "phone") {
        for (const [width, height] of [[344, 882], [320, 568]]) {
          await app.send("Emulation.setDeviceMetricsOverride", { ...d.size, width, height });
          await app.until(`innerWidth === ${width}`, 5_000);
          await sleep(200);
          await stands(String(width));
        }
        await app.send("Emulation.setDeviceMetricsOverride", d.size);
        await app.until(`innerWidth === ${d.size.width}`, 5_000);
        await sleep(200);
        await app.run(`(() => { let b = ${LIST}.parentElement; while (b && b.scrollHeight <= b.clientHeight + 1) b = b.parentElement; b.scrollTop = ${kept.top}; return true; })()`);
        await sleep(100);
      }
      // Refused again, at once: seen to read (Updating, Retry dimmed, a mouse still on it or not), then said again with
      // why, the keyboard still on Retry; no toast over it.
      if (!d.touch) {
        const [x, y] = await app.run(`(() => { const r = ${RETRY}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
      }
      await app.run(`(${RETRY}.focus(), ${RETRY}.click(), true)`);
      await app.until(dimmed(RETRY), 5_000);
      const busy = await state("retry-reading");
      const dim = await app.run(`({ o: Number(getComputedStyle(${RETRY}).opacity), busy: ${RETRY}.getAttribute('aria-busy'), hover: ${RETRY}.matches(':hover') })`);
      assert.ok(same(busy) && busy.count === "Updating" && busy.why === null && dim.busy === "true" && Math.abs(dim.o - 0.45) < 0.02 && (d.touch || dim.hover), `seen to read: ${tag("busy", { ...busy, ...dim })}`);
      await app.until(`window.__iheAsked === 2 && ${SETTLED}`, 10_000);
      await sleep(150);
      const again = await state("retry-again");
      assert.ok(same(again) && again.count === "Not updated" && again.why === WHY && (await app.run(`document.activeElement === ${RETRY}`)), `refused again: ${tag("again", again)}`);
      assert.ok(again.said === (sheeted ? WHY : null) && !again.toasts.some((x) => x.includes(WHY)), `why, where a finger reads it: ${tag("again", again)}`);
      if (SHOTS) await app.shot(join(SHOTS, `${d.name}-refused-again.png`));
      if (!d.touch) await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1, button: "none" });
      // Answered: the count is back, Retry gone, the keyboard on the picked tab.
      await app.run(`(window.__iheUp(), ${RETRY}.click(), true)`);
      await app.until(`!${RETRY} && ${SETTLED}`, 10_000);
      await sleep(200);
      const read = await state("retry-read");
      assert.ok(same(read) && read.count === `${ALL} results` && read.said === null, `read again where it stands: ${tag("read", read)}`);
      assert.equal(await app.run(`document.activeElement?.id`), "ih-tab-all", `${d.name}: the keyboard on the picked tab`);

      // Load more, refused: from the list's end, by the keyboard. `__iheWhy` is what the hub says; none, it answers.
      await app.run(`(() => { const e = window.__pill.the(), own = e.read; window.__iheAsked = 0; window.__iheWhy = null; window.__iheUp = () => (e.read = own); e.read = (n, ...a) => (n === 'inbox.history' && (window.__iheAsked++, window.__iheWhy !== null) ? Promise.reject(new Error(window.__iheWhy)) : own.call(e, n, ...a)); return true; })()`);
      const refuse = (why) => app.run(`(window.__iheWhy = ${J(why)}, true)`);
      const MORE = `document.querySelector('.main.ih .ih-more > .u-btn')`;
      const END = `(() => { const b = ${MORE}, w = document.querySelector('.main.ih .ih-more-w'); if (!b) return null; const r = b.getBoundingClientRect(), q = w?.getBoundingClientRect(), p = document.querySelector('.main.ih').getBoundingClientRect(); return { words: b.textContent.trim(), why: w?.textContent.trim() ?? null, top: Math.round(r.top), mid: Math.round(r.left + r.width / 2), w: Math.round(r.width), h: Math.round(r.height), off: q ? Math.round(Math.abs(q.left + q.width / 2 - r.left - r.width / 2)) : null, clear: q ? Math.round(q.top - r.bottom) : null, inside: (q ?? r).right <= p.right && (q ?? r).left >= p.left && (q ?? r).bottom <= document.querySelector('.main.ih .ih-scroll').getBoundingClientRect().bottom, quiet: !!w && getComputedStyle(w).color === getComputedStyle(document.querySelector('.main.ih .ih-n')).color, wide: document.scrollingElement.scrollWidth - innerWidth, o: Number(getComputedStyle(b).opacity), busy: b.getAttribute('aria-disabled') === 'true', on: document.activeElement === b }; })()`;
      const end = async (what) => (measured[`${d.name}-more-${what}`] = await app.run(END));
      const again_ = () => app.run(`(${MORE}.focus({ preventScroll: true }), ${MORE}.click(), true)`);
      await app.run(`(() => { let b = ${LIST}.parentElement; while (b && b.scrollHeight <= b.clientHeight + 1) b = b.parentElement; b.scrollTop = b.scrollHeight; return true; })()`);
      await sleep(200);
      const rest = await end("rest");
      const bottom = await state("more-rest");
      assert.ok(rest.words === `Load more (${ALL - 80})` && rest.why === null, tag("rest", rest));
      const stays = (at) => at.rows === 80 && at.top === bottom.top && at.room === bottom.room && at.count === `${ALL} results` && !at.fail && !at.retry && at.toasts.length <= bottom.toasts.length;
      await refuse("sqlite: database is locked");
      await again_();
      await app.until(`!!document.querySelector('.main.ih .ih-more-w')`, 5_000);
      await sleep(200);
      const no = await end("refused");
      assert.ok(no.words === "Retry" && no.why === "Couldn't load more" && no.on && !no.busy, `says so, in the app's words: ${tag("no", no)}`);
      const put = (at) => Math.abs(at.top - rest.top) <= 1 && Math.abs(at.mid - rest.mid) <= 1 && at.off <= 1 && at.clear === 8 && at.inside;
      assert.ok(put(no) && !no.quiet, `under its button, nothing moved: ${tag("no", { rest, no })}`);
      if (d.touch) assert.ok(no.w >= 44 && no.h >= 44, `a finger's press: ${tag("no", no)}`);
      const noList = await state("more-refused");
      assert.ok(stays(noList), `the list as it was: ${tag("list", noList)}`);
      if (SHOTS) await app.shot(join(SHOTS, `${d.name}-more-refused.png`));
      // Pressed again: seen to read, then said again, another reason as the hub says it.
      await refuse("Too many reads at once");
      await again_();
      await app.until(dimmed(MORE), 5_000);
      const reads = await end("reading");
      assert.ok(reads.words === "Retry" && reads.why === "Loading" && reads.busy && reads.on && reads.quiet && put(reads) && Math.abs(reads.o - 0.45) < 0.02, `seen to read, where it was: ${tag("reads", reads)}`);
      await app.until(`document.querySelector('.main.ih .ih-more-w')?.textContent.trim() === 'Too many reads at once'`, 5_000);
      await sleep(200);
      const no2 = await end("refused-again");
      assert.ok(no2.words === "Retry" && no2.on && !no2.busy && no2.o === 1 && !no2.quiet && put(no2) && stays(await state("more-refused-again")), `refused again: ${tag("no2", no2)}`);
      if (d.name === "phone") {
        await app.send("Emulation.setDeviceMetricsOverride", { ...d.size, width: 320, height: 568 });
        await app.until(`innerWidth === 320`, 5_000);
        await app.run(`(document.querySelector('.main.ih .ih-more-w').scrollIntoView({ block: 'end' }), true)`);
        await sleep(200);
        const small = await end("320");
        assert.ok(small.off <= 1 && small.clear === 8 && small.inside && small.wide <= 0 && small.w >= 44 && small.h >= 44, `whole on the narrowest phone: ${tag("320", small)}`);
        await app.send("Emulation.setDeviceMetricsOverride", d.size);
        await app.until(`innerWidth === ${d.size.width}`, 5_000);
        await sleep(200);
      }
      // The button at the pane's very end, its room under it out of sight: why is brought into sight as it is said.
      const PANE = `document.querySelector('.main.ih .ih-scroll')`;
      await refuse("offline");
      await again_();
      await app.until(`!document.querySelector('.main.ih .ih-more-w')`, 5_000);
      await app.run(`(() => { const p = ${PANE}, b = ${MORE}; p.scrollTop += b.getBoundingClientRect().bottom - p.getBoundingClientRect().bottom; return true; })()`);
      await sleep(100);
      await refuse("Too many reads at once");
      await again_();
      await app.until(`!!document.querySelector('.main.ih .ih-more-w')`, 5_000);
      await sleep(100);
      const cut = await end("refused-at-edge");
      assert.ok(cut.inside && cut.why === "Too many reads at once", `why in sight: ${tag("cut", cut)}`);
      // Scrolled on from while it reads: said there, the list left where it is.
      await again_();
      await app.run(`(${PANE}.scrollTop = 0, true)`);
      await app.until(`document.querySelector('.main.ih .ih-more-w')?.textContent.trim() === 'Too many reads at once'`, 5_000);
      await sleep(100);
      assert.equal(await app.run(`${PANE}.scrollTop`), 0, `${d.name}: never pulled back to it`);
      await app.run(`(${PANE}.scrollTop = ${PANE}.scrollHeight, true)`);
      await sleep(100);
      // The line down: the app says it, not the list.
      await refuse("offline");
      await again_();
      await app.until(`!document.querySelector('.main.ih .ih-more-w')`, 5_000);
      const quiet = await end("line-down");
      assert.ok(quiet.words === `Load more (${ALL - 80})` && !quiet.busy, `nothing said here: ${tag("quiet", quiet)}`);
      // Answered after a refusal: the page drawn in, the keyboard still on the button; the last one takes the button with
      // it, and the keyboard reads on from the first row it brought, the whole of it in sight.
      await refuse("Too many reads at once");
      await again_();
      await app.until(`${MORE}.textContent.trim() === 'Retry'`, 5_000);
      await refuse(null);
      await again_();
      await app.until(`${COUNT} === 120`, 10_000);
      await sleep(100);
      const next = await end("read");
      assert.ok(next.words === `Load more (${ALL - 120})` && next.why === null && next.on, `read on: ${tag("next", next)}`);
      await again_();
      await app.until(`${COUNT} === ${ALL} && !${MORE}`, 10_000);
      await sleep(100);
      const on = (measured[`${d.name}-more-last`] = await app.run(`(() => { const a = document.activeElement, r = a.getBoundingClientRect(), p = document.querySelector('.main.ih .ih-scroll').getBoundingClientRect(); return { row: [...document.querySelectorAll('.main.ih .ih-row')].indexOf(a), over: Math.round(p.top - r.top), under: Math.round(r.bottom - Math.min(p.bottom, innerHeight)) }; })()`));
      assert.ok(on.row === 120 && on.over <= 0 && on.under <= 0, `the button gone, the keyboard on the first new row: ${tag("last", on)}`);
      if (SHOTS) await app.shot(join(SHOTS, `${d.name}-more-last.png`));

      // Failed: another tab's list the hub refuses, with none of its own to show.
      const AGAIN = `document.querySelector('.main.ih .u-fail > .u-btn')`;
      const LINE = `({ text: document.querySelector('.main.ih .u-fail > p')?.textContent.trim() ?? null, busy: ${AGAIN}?.getAttribute('aria-disabled') === 'true', o: ${AGAIN} ? Number(getComputedStyle(${AGAIN}).opacity) : null, on: !!${AGAIN} && document.activeElement === ${AGAIN}, bars: !!document.querySelector('.main.ih .u-sk'), said: document.querySelector('.main.ih .ih-n').textContent.trim(), quiet: ['p', '.u-ic'].map((k) => document.querySelector('.main.ih .u-fail > ' + k)).every((e) => !!e && getComputedStyle(e).color === getComputedStyle(document.querySelector('.main.ih .ih-n')).color) })`;
      const line = async (what) => (measured[`${d.name}-failed-${what}`] = await app.run(LINE));
      await refuse("sqlite: database is locked");
      await press("Notices");
      await app.until(`!!${AGAIN}`, 10_000);
      const failed = await line("first");
      assert.ok(failed.text === "Couldn't load Inbox history" && failed.said === "" && !failed.busy && !failed.quiet, `in the app's words, said once: ${tag("failed", failed)}`);
      await app.run(`(${AGAIN}.focus(), ${AGAIN}.click(), true)`);
      await app.until(dimmed(AGAIN), 5_000);
      const trying = await line("reading");
      assert.ok(trying.on && trying.busy && Math.abs(trying.o - 0.45) < 0.02 && !trying.bars && trying.quiet && trying.text === failed.text && trying.said === "Loading", `it stands while it reads, the keyboard on it: ${tag("trying", trying)}`);
      if (SHOTS) await app.shot(join(SHOTS, `${d.name}-failed-reading.png`));
      await app.until(`${AGAIN}?.getAttribute('aria-disabled') !== 'true'`, 5_000);
      await sleep(200);
      const still = await line("again");
      assert.ok(still.on && still.o === 1 && !still.quiet && still.said === failed.text, `refused again, and said again: ${tag("still", still)}`);
      await refuse(null);
      await app.run(`(${AGAIN}.click(), true)`);
      await app.until(`!${AGAIN} && ${SETTLED} && ${COUNT} === 40`, 10_000);
      await sleep(100);
      assert.equal(await app.run(`document.activeElement?.id`), "ih-tab-notices", `${d.name}: read, the keyboard on the picked tab`);
      // A last page with nothing on it (what it held is gone since): no row to go to, so the picked tab.
      await app.run(`(() => { const e = window.__pill.the(), own = e.read; window.__iheFull = () => (e.read = own); e.read = (n, a, ...r) => (n === 'inbox.history' && a?.cursor ? Promise.resolve({ entries: [], total: 40, has_more: false, next_cursor: null }) : own.call(e, n, a, ...r)); return true; })()`);
      await again_();
      await app.until(`!${MORE}`, 10_000);
      await sleep(100);
      assert.equal(await app.run(`document.activeElement?.id`), "ih-tab-notices", `${d.name}: an empty last page, the keyboard on the picked tab`);
      await app.run(`(window.__iheFull(), window.__iheUp(), true)`);
      await press("All");
      await app.until(`${SETTLED} && ${COUNT} === 40 && !!${MORE}`, 10_000);
      await press("Notices");
      await app.until(`${SETTLED} && !!${MORE}`, 10_000);

      // Late: every read held until it is told how it ends (`__iheEnd`: refused with a reason, or answered by the hub).
      await app.run(`(() => {
        const e = window.__pill.the(), own = e.read, held = [];
        window.__iheUp = () => (e.read = own);
        e.read = (n, ...a) => (n !== 'inbox.history' ? own.call(e, n, ...a) : new Promise((ok, no) => held.push({ next: !!a[0]?.cursor, kind: a[0]?.kind ?? 'all', no, ok: () => own.call(e, n, ...a).then(ok, no) })));
        const until = async (what, f) => { for (const t = Date.now(); Date.now() - t < 5000; await new Promise((r) => setTimeout(r, 5))) { const v = f(); if (v) return v; } throw new Error('never: ' + what); };
        window.__iheHeld = (next, kind) => until((next ? 'next page of ' : 'list of ') + kind, () => held.find((h) => h.next === next && h.kind === kind));
        window.__iheEnd = async (next, kind, why) => { const h = await window.__iheHeld(next, kind); held.splice(held.indexOf(h), 1); why === null ? h.ok() : h.no(new Error(why)); return true; };
        // Retry pressed and refused at once; then, its refusal still waiting to be seen, the older next page refused too.
        window.__iheLate = async (sel, kind, why) => {
          const b = document.querySelector(sel), busy = () => document.querySelector(sel)?.getAttribute('aria-disabled') === 'true';
          await window.__iheHeld(true, 'notices');
          b.focus({ preventScroll: true });
          b.click();
          await window.__iheEnd(false, kind, why);
          await new Promise((r) => setTimeout(r, 60));
          const waiting = busy();
          await window.__iheEnd(true, 'notices', 'Too late');
          await new Promise((r) => setTimeout(r, 20));
          return { waiting, still: busy() };
        };
        return true;
      })()`);
      const ends = (next, kind, why) => app.run(`window.__iheEnd(${next}, ${J(kind)}, ${J(why)})`);
      const free = (el) => `!!${el} && ${el}.getAttribute('aria-disabled') !== 'true'`;
      // By the count: Notices left for a tab that is refused and come back to, refused too, so its rows stand Not updated.
      await press("All");
      await ends(false, "all", WHY);
      await app.until(`!!${AGAIN}`, 5_000);
      // That tab's own Retry refused as well: it is no press of the Retry this one's rows come back with.
      await app.run(`(${AGAIN}.click(), true)`);
      await ends(false, "all", WHY);
      await app.until(free(AGAIN), 5_000);
      await press("Notices");
      await ends(false, "notices", WHY);
      await app.until(free(RETRY), 5_000);
      const unpressed = await state("late-unpressed");
      assert.ok(unpressed.rows === 40 && unpressed.count === "Not updated" && unpressed.said === null, `another tab's refused Retry says nothing under these: ${tag("unpressed", unpressed)}`);
      await app.run(`(${MORE}.click(), true)`);
      const late = (measured[`${d.name}-late-count`] = await app.run(`window.__iheLate('.main.ih .ih-retry', 'notices', ${J(WHY)})`));
      assert.ok(late.waiting && late.still, `the next page refused inside Retry's wait: ${tag("late", late)}`);
      await app.until(free(RETRY), 5_000).catch(() => assert.fail(`${d.name}: Retry by the count reads forever after a late Load more`));
      await sleep(100);
      const back = await state("late-count-after");
      const backEnd = await end("late-count-after");
      assert.ok(back.rows === 40 && back.count === "Not updated" && back.why === WHY && back.said === (sheeted ? WHY : null), `Retry's own refusal is said: ${tag("back", back)}`);
      assert.ok(backEnd.words.startsWith("Load more") && backEnd.why === null && !backEnd.busy, `and nothing of the late one: ${tag("backEnd", backEnd)}`);
      // It reads when pressed.
      await app.run(`(${RETRY}.click(), true)`);
      await ends(false, "notices", WHY);
      await app.until(free(RETRY), 5_000);
      // Another tab, a next page still on its way: the old rows stay until it is read, the reason over them as it was.
      await app.run(`(${MORE}.click(), window.__iheHeld(true, 'notices').then(() => true))`);
      const before = await app.run(`Math.round(${LIST}.getBoundingClientRect().top)`);
      await press("All");
      await app.run(`window.__iheHeld(false, 'all').then(() => true)`);
      await sleep(100);
      const over = await state("late-tab-reading");
      const overTop = await app.run(`Math.round(${LIST}.getBoundingClientRect().top)`);
      assert.ok(over.rows === 40 && over.count === "Updating" && over.said === (sheeted ? WHY : null) && Math.abs(overTop - before) <= 1, `the rows move once, as the list comes: ${tag("over", { ...over, before, overTop })}`);
      if (SHOTS) await app.shot(join(SHOTS, `${d.name}-late-tab-reading.png`));
      // By a list not read at all: that tab refused, its Retry refused, then the older next page.
      await ends(false, "all", WHY);
      await app.until(free(AGAIN), 5_000);
      assert.equal((await state("late-tab-refused")).said, null, `${d.name}: the reason gone with the rows it was about`);
      const lateTab = (measured[`${d.name}-late-tab`] = await app.run(`window.__iheLate('.main.ih .u-fail > .u-btn', 'all', ${J(WHY)})`));
      assert.ok(lateTab.waiting && lateTab.still, `the next page refused inside Retry's wait: ${tag("lateTab", lateTab)}`);
      await app.until(free(AGAIN), 5_000).catch(() => assert.fail(`${d.name}: Retry by a list not read reads forever after a late Load more`));
      await app.run(`(${AGAIN}.click(), true)`);
      await ends(false, "all", null);
      await app.until(`!${AGAIN} && ${SETTLED} && ${COUNT} === 40`, 10_000);
      await app.run(`(window.__iheUp(), true)`);
    }
  } finally {
    await app.close();
    if (SHOTS) writeFileSync(join(SHOTS, "measured.json"), J(measured, null, 2));
    console.log(`INBOX_HISTORY_MEASURED ${J(measured)}`);
  }
});
