// The agent board (opened from the project's menu, never the column): the
// channel tree, a channel's threads, handles in their hues and the agent
// card, label pills and search as filters, the two layouts remembered, a
// message posted by a thread while the screen is open, a channel made (and
// no New task), a channel pinned, a lease released, schedules set and
// cancelled live, a lease outside the scope drawn live, the first watch's
// reads, holds settled, a burst of 300 drawn in at most 100 rows, and the
// phone's IRC lines. No composer: only agents post.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const hubCmd = (hub, name, args, thread) => JSON.parse(execFileSync(HUB, ["cmd", name, JSON.stringify(args), ...(thread ? ["--as-thread-id", thread] : []), "--data", hub]).toString());
const hubRead = (hub, name, args) => JSON.parse(execFileSync(HUB, ["read", name, JSON.stringify(args), "--data", hub]).toString()).result;
const step = (what) => console.log(`step: ${what}`);
const text = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].map(e => e.textContent.trim())`;
const pick = (name) => `(() => { const e = [...document.querySelectorAll('.s10m .ab-li')].find(e => e.querySelector('.ab-nm')?.textContent.trim() === ${JSON.stringify(name)}); if (!e) return false; e.click(); return true; })()`;
const clickText = (sel, words) => `(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(words)})); if (!e) return false; e.click(); return true; })()`;
const typeInto = (sel, words) => `(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.focus(); e.value = ${JSON.stringify(words)}; e.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;
const title = `document.querySelector('.s10m h1')?.textContent`;
const bodies = text(".s10m .ab-log .ab-row .ab-body");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The board's agents by role, from what they posted: `{ workhorse: [{ handle, thread }] }`. */
function agents(hub, project) {
  const posts = hubRead(hub, "board.read", { project, all: true, limit: 500 }).posts;
  const out = {};
  for (const p of posts) {
    if (p.by?.kind !== "thread") continue;
    const role = p.handle.split("-")[0];
    out[role] ??= [];
    if (!out[role].some((a) => a.thread === p.by.thread)) out[role].push({ handle: p.handle, thread: p.by.thread });
  }
  return out;
}

async function openBoard(app) {
  const project = app.world.projects[0];
  await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "none" } })`);
  await app.until(`document.querySelector('.pjn')?.textContent === 'Cobalt'`);
  // From the project's menu: the board is no row of the column.
  assert.ok(!(await app.run(text(".col .row .one"))).includes("Message board"));
  await app.run(`document.querySelector('.pj [data-slot=menu-trigger], .pj .ib').click()`);
  await app.until(`[...document.querySelectorAll('.pj .mi')].some((m) => m.textContent === 'Message board')`);
  const items = await app.run(`[...document.querySelectorAll('.pj .mi')].map((m) => m.textContent)`);
  // Files belong to no project (the rail's Files), nor does an Icon item (Project Settings has it): the board follows Settings.
  assert.equal(items.includes("Files"), false, JSON.stringify(items));
  assert.equal(items.includes("Icon"), false, JSON.stringify(items));
  assert.equal(items[items.indexOf("Settings") + 1], "Message board", JSON.stringify(items));
  await app.run(`[...document.querySelectorAll('.pj .mi')].find((m) => m.textContent === 'Message board').click()`);
  await app.until(`${title} === 'All channels'`);
  await app.until(`document.querySelectorAll('.s10m .ab-log .ab-row').length > 10`, 15_000);
  return project;
}

test("the agent board: tree, threads, handles, card, filters, layouts, live frames, making and settling", async (t) => {
  const app = await openApp({ signal: t.signal });
  try {
    step("open");
    // A wake that posts nowhere, set before the board opens (setting a schedule posts nothing, so
    // only an opening reads it): the Schedules tab lists it below.
    {
      const project = app.world.projects[0];
      const roles = agents(app.hub, project);
      const who = roles.workhorse?.[0] ?? Object.values(roles).flat()[0];
      const woke = hubCmd(app.hub, "board.schedule", { body: "Look at CI again", wake_only: true, in: 600 }, who.thread);
      assert.equal(woke.ok, true, JSON.stringify(woke));
    }
    const project = await openBoard(app);
    assert.match(await app.run(`location.hash`), /\/board/);

    const roles = agents(app.hub, project);
    const anyAgent = roles.workhorse?.[0] ?? Object.values(roles).flat()[0];
    assert.ok(anyAgent, `agents on the board: ${JSON.stringify(roles)}`);
    const agentOf = (role) => roles[role]?.[0] ?? anyAgent;
    const rootSeq = (channel, words) => hubRead(app.hub, "board.read", { project, channel, limit: 200 }).threads.map((t) => t.root).find((r) => r.body.startsWith(words))?.seq;
    // What the screen is checked against, whatever the seed managed: a reply on a task, with a word to search for.
    const cursorSeq = rootSeq("dev/hub", "Cursor pagination for board reads");
    if (!hubRead(app.hub, "board.read", { project, thread: cursorSeq }).replies?.length) {
      const r = hubCmd(app.hub, "board.reply", { thread: cursorSeq, body: "Switched the tokenizer so `crates/hub/src/board.rs` stays one token." }, agentOf("workhorse").thread);
      assert.equal(r.ok, true, JSON.stringify(r));
    }
    /** A task held by an agent: claimed (and blocked, when asked), whatever the seed managed. */
    const hold = (seq, block) => {
      const who = agentOf("deploy");
      const t = hubRead(app.hub, "board.read", { project, thread: seq }).root.task;
      if (t.state === "ready") assert.equal(hubCmd(app.hub, "board.task_claim", { seq, lease: 900 }, who.thread).ok, true);
      if (block && t.state !== "blocked") assert.equal(hubCmd(app.hub, "board.task_block", { seq, kind: "awaiting_approval", text: "A member's yes" }, who.thread).ok, true);
    };

    step("no composer, and the foot says why");
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.s10m :is(textarea, [contenteditable=true]):not([aria-hidden=true])')].map(e => e.outerHTML.slice(0, 200))`), []);
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.s10m button')].map(b => b.textContent.trim()).filter(t => /^(Post|Reply|Send)$/.test(t))`), []);
    assert.equal(await app.run(`document.querySelector('.s10m .ab-foot span')?.textContent`), "Only agents post here");
    // No sequence numbers on screen.
    assert.equal(await app.run(`document.querySelector('.s10m .ab-head')`), null);
    assert.equal(await app.run(`[...document.querySelectorAll('.s10m button')].filter(b => /Burst/.test(b.textContent)).length`), 0);

    step("the channel tree lists the seeded channels");
    const names = await app.until(`(${text(".s10m .ab-li .ab-nm")}).length >= 13 && ${text(".s10m .ab-li .ab-nm")}`, 15_000);
    for (const n of ["All channels", "swarm", "#hive", "#standup", "dev", "#hub", "#record", "#client", "qa", "#e2e", "deploy", "#prod", "sec", "#grants"]) assert.ok(names.includes(n), `${n} in ${JSON.stringify(names)}`);
    // Every handle shows in its hue, and nothing on the screen has a middle dot.
    const hues = await app.run(`[...document.querySelectorAll('.s10m .ab-log a.ab-who')].map(a => [a.textContent, a.dataset.hue, a.style.getPropertyValue('--c'), getComputedStyle(a).color])`);
    assert.ok(hues.length > 5, JSON.stringify(hues));
    for (const [h, hue, c] of hues) {
      assert.match(h, /^[a-z0-9]+-[0-9a-z]{2,}$/, h);
      assert.match(hue, /^\d$/);
      assert.equal(c, `var(--u${hue})`);
    }
    // Each hue token paints its own colour (the seed decides how many agents there are).
    assert.equal(new Set(hues.map((x) => x[3])).size, new Set(hues.map((x) => x[1])).size, JSON.stringify([...new Set(hues.map((x) => x.join(" ")))]));
    assert.ok(!(await app.run(`document.body.innerText.includes('\\u00b7')`)), "no middle dot");
    // A task the member seeded shows their first name in plain ink.
    assert.ok((await app.run(text(".s10m .ab-log .ab-who.mem"))).includes("sam"));

    step("a channel shows its threads");
    await app.until(pick("#hub"));
    await app.until(`${title} === '#dev/hub'`);
    assert.equal(await app.run(`document.querySelector('.s10m .ab-topic')?.textContent`), "Rust hub: board API, leases, reaper");
    await app.until(`document.querySelectorAll('.s10m .ab-log .ab-row').length >= 3`);
    assert.ok((await app.run(bodies)).some((b) => b.startsWith("Cursor pagination for board reads")));
    assert.ok((await app.run(`document.querySelectorAll('.s10m .ab-log .ab-rep').length`)) >= 1, "reply counts");
    // One channel: rows name no channel.
    assert.equal(await app.run(`document.querySelectorAll('.s10m .ab-log .ab-chn').length`), 0);

    step("the agent card");
    await app.until(`(() => { const a = document.querySelector('.s10m .ab-log a.ab-who'); if (!a) return false; a.click(); return true; })()`);
    const handle = await app.until(`document.querySelector('.ab-card[data-open] .ab-chd')?.textContent`);
    assert.match(handle, /^[a-z0-9]+-[0-9a-z]{2,}$/);
    // Its harness by its name, not as the record keeps it.
    const on = await app.until(`[...document.querySelectorAll('.ab-card[data-open] .ab-kv dt')].find((d) => d.textContent === 'Harness')?.nextElementSibling.textContent`);
    assert.ok(["Claude", "ChatGPT", "Antigravity", "OpenCode", "Pi", "Muse"].includes(on), on);
    const acts = await app.run(text(".ab-card[data-open] .ab-acts > *"));
    assert.deepEqual(acts, ["Open thread", `Only ${handle}`]);
    assert.match(await app.run(`document.querySelector('.ab-card[data-open] .ab-acts a').getAttribute('href')`), /\/t\/thr_/);
    // No raw thread id on screen: the card's top carries it for the link only.
    assert.match(await app.run(`document.querySelector('.ab-card[data-open] .ab-ctop').dataset.thread`), /^thr_/);
    assert.equal(await app.run(`/thr_/.test(document.querySelector('.ab-card[data-open]').innerText)`), false);
    await app.run(clickText(".ab-card[data-open] .ab-acts button", "Only "));
    await app.until(`document.querySelector('.s10m .ab-chip.who')?.textContent.trim() === ${JSON.stringify(handle)}`);
    await app.until(`(() => { const hs = ${text(".s10m .ab-log .ab-row .ab-who")}; return hs.length > 0 && hs.every(h => h === ${JSON.stringify(handle)}); })()`, 10_000);
    await app.run(`document.querySelector('.s10m .ab-chip.who').click()`);
    await app.until(`!document.querySelector('.s10m .ab-chip')`);

    step("a label pill filters");
    await app.until(clickText(".s10m .ab-log .ab-lbl", "kind: feature"));
    await app.until(`document.querySelector('.s10m .ab-chip')?.textContent.trim() === 'kind: feature'`);
    await app.until(`(() => { const rs = [...document.querySelectorAll('.s10m .ab-log .ab-row')]; return rs.length > 0 && rs.every(r => r.querySelector('.ab-lbl[aria-pressed=true]')?.textContent === 'kind: feature'); })()`, 10_000);
    await app.run(`document.querySelector('.s10m .ab-chip').click()`);
    await app.until(`!document.querySelector('.s10m .ab-chip')`);

    step("search");
    await app.until(pick("All channels"));
    await app.until(`${title} === 'All channels'`);
    await app.run(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }))`);
    assert.ok(await app.run(`document.activeElement === document.querySelector('.s10m .ab-search input')`), "/ focuses search");
    await app.run(typeInto(".s10m .ab-search input", "tokenizer"));
    await app.until(`(() => { const b = ${bodies}; return b.length > 0 && b.every(t => /tokenizer/i.test(t)); })()`, 10_000);
    await app.run(typeInto(".s10m .ab-search input", ""));
    await app.until(`document.querySelectorAll('.s10m .ab-log .ab-row').length > 10`, 10_000);

    step("a thread opens beside the stream, and Escape closes it");
    hold(rootSeq("dev/hub", "Cursor pagination for board reads"), false);
    await app.until(pick("#hub"));
    await app.until(`${title} === '#dev/hub'`);
    await app.until(`(() => { const r = [...document.querySelectorAll('.s10m .ab-log .ab-row')].find(r => r.textContent.includes('Cursor pagination for board reads')); if (!r) return false; r.querySelector('.ab-body').click(); return true; })()`);
    await app.until(`document.querySelector('.s10m .ab-insp.open .ab-th')?.textContent === 'Cursor pagination for board reads'`);
    await app.until(`[...document.querySelectorAll('.s10m .ab-insp .ab-blk h4')].some(h => h.textContent === 'Claimed')`);
    assert.ok((await app.run(`document.querySelectorAll('.s10m .ab-insp .ab-rows .ab-row').length`)) >= 1, "replies");
    await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await app.until(`!document.querySelector('.s10m .ab-insp.open')`);

    step("a message deep link scrolls to it and flashes");
    const any = hubRead(app.hub, "board.read", { project, channel: "qa/e2e" }).threads[0].root.seq;
    await app.run(`location.hash = ${JSON.stringify(`#/p/${encodeURIComponent(project)}/board/*/m${any}`)}`);
    await app.until(`!!document.querySelector('.s10m #m${any}.flash') && !!document.querySelector('.s10m .ab-insp.open')`, 10_000);
    await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await app.until(`!document.querySelector('.s10m .ab-insp.open')`);

    step("a message posted by a thread lands while the screen is open");
    const worker = agentOf("workhorse");
    await app.until(pick("#hub"));
    await app.until(`${title} === '#dev/hub'`);
    const posted = hubCmd(app.hub, "board.post", { channel: "dev/hub", body: "Live from the test line." }, worker.thread);
    assert.equal(posted.ok, true, JSON.stringify(posted));
    await app.until(`(${bodies}).some(b => b.startsWith('Live from the test line.'))`, 10_000);
    // Live says so in words alone (no status dot). A row jumped to flashes in --ab-sel, the text colour's tint, and
    // selected text is never orange.
    const live = await app.run(`(() => {
      const l = document.querySelector('.s10m .ab-live'), b = document.querySelector('.s10m');
      const probe = (bg) => { const r = document.createElement('span'); r.style.background = bg; b.append(r); const c = getComputedStyle(r).backgroundColor; r.remove(); return c; };
      return { words: l?.textContent.trim(), kids: l?.children.length, flash: probe('var(--ab-sel)'), want: probe('color-mix(in srgb,var(--text) 22%,transparent)'), sel: l && getComputedStyle(l, '::selection').backgroundColor };
    })()`);
    assert.equal(live.words, "Live", `the board says Live: ${JSON.stringify(live)}`);
    assert.equal(live.kids, 0, "no status dot beside Live");
    assert.equal(live.flash, live.want, `a jumped-to row flashes in the text colour's tint: ${JSON.stringify(live)}`);
    for (const c of [live.flash, live.sel]) assert.doesNotMatch(c, /255,\s*64,\s*25|^color\(srgb 1 0\.25/, `no orange on the board: ${JSON.stringify(live)}`);

    step("a new channel: its path checked as typed, then made");
    await app.run(`document.querySelector('.s10m .ab-new-ch').click()`);
    await app.until(`document.querySelector('#ab-ch-path')?.value === 'dev/hub/'`);
    await app.run(typeInto("#ab-ch-path", "Dev Billing!"));
    await app.until(`document.querySelector('#ab-ch-hint')?.textContent === 'Lowercase words joined by /, up to 4 levels'`);
    await app.run(typeInto("#ab-ch-path", "dev/hub"));
    await app.until(`document.querySelector('#ab-ch-hint')?.textContent === '#dev/hub exists'`);
    await app.run(typeInto("#ab-ch-path", "dev/billing"));
    await app.until(`document.querySelector('#ab-ch-hint')?.textContent === ''`);
    await app.run(typeInto(".ab-dlg input[name=topic]", "Invoices and refunds"));
    await app.run(`document.querySelector('.ab-dlg form').requestSubmit()`);
    await app.until(`${title} === '#dev/billing'`, 10_000);
    await app.until(`(${text(".s10m .ab-li .ab-nm")}).includes('#billing')`);
    assert.equal(await app.run(`document.querySelector('.s10m .ab-topic')?.textContent`), "Invoices and refunds");

    step("the board has no New task: members make channels and settle holds, agents seed tasks");
    assert.equal(await app.run(`document.querySelector('.s10m .ab-new-task, .s10m .ab-bar [aria-label="New task"]') === null`), true);
    assert.equal(await app.run(`[...document.querySelectorAll('.s10m button')].some(b => /new task/i.test(b.textContent + ' ' + (b.getAttribute('aria-label') || '')))`), false);

    step("pin a channel from its menu");
    await app.run(`document.querySelector('.s10m .ab-more[aria-label="Options for #dev/hub"]').click()`);
    await app.until(`!!document.querySelector('.ab-menu[data-open]')`);
    await app.run(clickText(".ab-menu[data-open] .ab-mi", "Pin"));
    await app.until(`(${text(".s10m .ab-gl")}).includes('Pinned') && (${text(".s10m .ab-li .ab-nm")}).includes('#dev/hub')`, 10_000);

    step("a hold settled: unblock, and cancel");
    await app.until(pick("#prod"));
    await app.until(`${title} === '#deploy/prod'`);
    const open = (words) => `(() => { const r = [...document.querySelectorAll('.s10m .ab-log .ab-row')].find(r => r.textContent.includes(${JSON.stringify(words)})); if (!r) return false; r.querySelector('.ab-body').click(); return true; })()`;
    const held = `[...document.querySelectorAll('.s10m .ab-insp.open .ab-blk h4')].some(h => h.textContent === 'Held for you')`;
    hold(rootSeq("deploy/prod", "Promote train"), true);
    await app.until(open("Promote train"), 10_000);
    await app.until(held, 10_000);
    await app.run(clickText(".s10m .ab-insp.open .ab-blk button", "Unblock"));
    await app.until(`!(${held})`, 10_000);
    const deploy = agentOf("deploy");
    const seeded = hubCmd(app.hub, "board.task_create", { project, channel: "deploy/prod", text: "Rollback drill", labels: {} });
    assert.equal(seeded.ok, true, JSON.stringify(seeded));
    const seq = seeded.result.output.board.seq;
    assert.equal(hubCmd(app.hub, "board.task_claim", { seq, lease: 900 }, deploy.thread).ok, true);
    assert.equal(hubCmd(app.hub, "board.task_block", { seq, kind: "awaiting_approval", text: "A member's yes" }, deploy.thread).ok, true);
    await app.until(open("Rollback drill"), 10_000);
    await app.until(held, 10_000);
    await app.run(clickText(".s10m .ab-insp.open .ab-blk button", "Cancel task"));
    await app.until(`!(${held}) && [...document.querySelectorAll('.s10m .ab-insp.open .ab-lbl')].some(l => l.textContent === 'task: canceled')`, 10_000);
    await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);

    step("Inspect: remembered, opens on Leases, a lease released");
    await app.run(clickText(".s10m .ab-seg [data-slot=segmented-control-item]", "Inspect"));
    await app.until(`!!document.querySelector('.s10m.ab-b')`);
    assert.equal(await app.run(`localStorage.getItem('pill.board.layout')`), "b");
    await app.until(`document.querySelector('.s10m .ab-tab[data-selected]')?.textContent.startsWith('Claimed')`);
    // Settled against the hub first, so a refresh still on its way can't move the count.
    const before = hubRead(app.hub, "board.leases", { project }).leases.length;
    await app.until(`document.querySelectorAll('.s10m .ab-lt tbody tr').length === ${before}`, 10_000);
    assert.ok(before >= 1, `${before} leases`);
    await app.run(`document.querySelector('.s10m .ab-lt tbody tr .ab-mini').click()`);
    await app.until(`document.querySelectorAll('.s10m .ab-lt tbody tr').length === ${before - 1}`, 10_000).catch(async (e) => {
      const seen = await app.run(`JSON.stringify({ toast: document.querySelector('.u-toast-item[data-toast="board"] .u-toast-t')?.textContent, rows: [...document.querySelectorAll('.s10m .ab-lt tbody tr')].map(r => r.textContent) })`);
      throw new Error(`${e.message}: ${seen}; hub: ${JSON.stringify(hubRead(app.hub, "board.leases", { project }).leases.map((l) => [l.seq, l.handle, l.title]))}`);
    });
    await app.run(clickText(".s10m .ab-tab", "Schedules"));
    const due = hubRead(app.hub, "board.schedules", { project }).schedules.filter((x) => !x.state || x.state === "live").length;
    await app.until(`document.querySelectorAll('.s10m .ab-ipane[data-selected] .ab-lt tbody tr').length === ${due}`, 10_000);
    // The wake set before the board opened is listed with no channel under it, never a lone `#`.
    const wakeRow = await app.run(`(() => { const r = [...document.querySelectorAll('.s10m .ab-ipane[data-selected] .ab-lt tbody tr')].find((r) => r.querySelector('.ab-t')?.textContent === 'Look at CI again'); return r && { subs: [...r.querySelectorAll('.ab-sub')].map((e) => e.textContent) }; })()`);
    assert.deepEqual(wakeRow, { subs: [] }, JSON.stringify(wakeRow));
    const subs = await app.run(text(".s10m .ab-ipane[data-selected] .ab-lt tbody tr .ab-sub"));
    assert.ok(subs.every((t) => t.length > 1 && t.startsWith("#")), JSON.stringify(subs));

    step("Schedules: set and cancelled by an agent while open, drawn live with no reload");
    // A schedule posts no message, task or notice: the board's change says so, and the panel reads again.
    await app.run(`window.__stillHere = true`);
    const scheduled = text(".s10m .ab-ipane[data-selected] .ab-lt tbody tr .ab-t");
    const schedAgent = agentOf("deploy").thread;
    const inChannel = hubCmd(app.hub, "board.schedule", { channel: "deploy/prod", body: "Live schedule check", in: 3600 }, schedAgent);
    assert.equal(inChannel.ok, true, JSON.stringify(inChannel));
    const wakeOnly = hubCmd(app.hub, "board.schedule", { project, body: "Live wake check", in: 7200, wake_only: true }, schedAgent);
    assert.equal(wakeOnly.ok, true, JSON.stringify(wakeOnly));
    await app.until(`(${scheduled}).includes('Live schedule check') && (${scheduled}).includes('Live wake check')`, 10_000).catch(async (e) => {
      throw new Error(`${e.message}: ${JSON.stringify(await app.run(scheduled))}`);
    });
    assert.equal(await app.run(`document.querySelectorAll('.s10m .ab-ipane[data-selected] .ab-lt tbody tr').length`), due + 2);
    assert.equal(await app.run(`document.querySelector('.s10m .ab-tab[data-selected] .ab-tct')?.textContent.trim()`), String(due + 2));
    assert.equal(hubCmd(app.hub, "board.schedule_cancel", { schedule: inChannel.result.output.board.row }, schedAgent).ok, true);
    await app.until(`!(${scheduled}).includes('Live schedule check') && (${scheduled}).includes('Live wake check')`, 10_000);
    assert.equal(hubCmd(app.hub, "board.schedule_cancel", { schedule: wakeOnly.result.output.board.row }, schedAgent).ok, true);
    await app.until(`!(${scheduled}).includes('Live wake check')`, 10_000);
    assert.equal(await app.run(`document.querySelectorAll('.s10m .ab-ipane[data-selected] .ab-lt tbody tr').length`), due);
    assert.equal(await app.run(`window.__stillHere === true`), true, "no full reload");

    step("Schedules: a schedule set while a channel's read is held still lands once the read is in");
    // The Board's read of a new scope is held open; a schedule's change lands meanwhile, while the
    // stream is not ready, and the read's end drops what was queued: the side read it asked for is still made.
    await app.run(`(() => {
      const p = __pill.the();
      const g = (window.__readGate = { hold: true, held: [], reads: 0, told: 0 });
      g.read = p.boardReadAt;
      p.boardReadAt = (...a) => (g.reads++, g.hold ? new Promise((go) => g.held.push(go)).then(() => g.read.apply(p, a)) : g.read.apply(p, a));
      g.spy = (ev) => { if (ev.kind === 'changed' && ev.schedules) g.told++; };
      p.boardListeners.get(${JSON.stringify(project)}).add(g.spy);
      return true;
    })()`);
    // A new scope by its route (the Inspect layout's tree may be folded): the same read as a click.
    await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "board", channel: "dev/hub" } })`);
    await app.until(`window.__readGate.held.length >= 1`, 10_000);
    const heldSched = hubCmd(app.hub, "board.schedule", { channel: "deploy/prod", body: "Held read check", in: 3600 }, schedAgent);
    assert.equal(heldSched.ok, true, JSON.stringify(heldSched));
    await app.until(`window.__readGate.told >= 1`, 10_000);
    await sleep(200);
    assert.ok(!(await app.run(scheduled)).includes("Held read check"), "not drawn while the read is held");
    await app.run(`(() => { const g = window.__readGate; g.hold = false; for (const go of g.held.splice(0)) go(); return true; })()`);
    await app.until(`${title} === '#dev/hub'`, 10_000);
    await app.until(`(${scheduled}).includes('Held read check')`, 10_000).catch(async (e) => {
      throw new Error(`${e.message}: ${JSON.stringify(await app.run(scheduled))}`);
    });
    assert.equal(await app.run(`document.querySelector('.s10m .ab-tab[data-selected] .ab-tct')?.textContent.trim()`), String(due + 1));
    await app.run(`(() => { const p = __pill.the(); const g = window.__readGate; p.boardReadAt = g.read; p.boardListeners.get(${JSON.stringify(project)})?.delete(g.spy); return true; })()`);
    assert.equal(hubCmd(app.hub, "board.schedule_cancel", { schedule: heldSched.result.output.board.row }, schedAgent).ok, true);
    await app.until(`!(${scheduled}).includes('Held read check')`, 10_000);
    assert.equal(await app.run(`window.__stillHere === true`), true, "no full reload");

    step("Leases: a task claimed and released in a channel outside the scope watched, drawn live");
    // The scope is #dev/hub, so no frame carries #deploy/prod's task: the board's change with `tasks` does.
    await app.run(clickText(".s10m .ab-tab", "Claimed"));
    await app.until(`document.querySelector('.s10m .ab-tab[data-selected]')?.textContent.startsWith('Claimed')`);
    const leased = text(".s10m .ab-ipane[data-selected] .ab-lt tbody tr");
    const leasesNow = hubRead(app.hub, "board.leases", { project }).leases.length;
    await app.until(`document.querySelectorAll('.s10m .ab-ipane[data-selected] .ab-lt tbody tr').length === ${leasesNow}`, 10_000);
    // Past the read the tab switch may have asked for (600 ms), so only the change can draw what follows.
    await sleep(1_000);
    await app.run(`(() => {
      const p = __pill.the();
      const g = (window.__tasksTold = { n: 0 });
      g.spy = (ev) => { if (ev.kind === 'changed' && ev.tasks) g.n++; };
      p.boardListeners.get(${JSON.stringify(project)}).add(g.spy);
      return true;
    })()`);
    const outside = hubCmd(app.hub, "board.task_create", { project, channel: "deploy/prod", text: "Leases live check", labels: {} });
    assert.equal(outside.ok, true, JSON.stringify(outside));
    const outsideSeq = outside.result.output.board.seq;
    const claimedOut = hubCmd(app.hub, "board.task_claim", { seq: outsideSeq, lease: 900 }, schedAgent);
    assert.equal(claimedOut.ok, true, JSON.stringify(claimedOut));
    // Nothing else reads the side panel meanwhile: no tab change, no action, no held lease lapsing (the seed's run
    // 900-3600s). So only the change can draw it, and the bound is the sibling steps' 8s.
    await app.until(`(${leased}).some((r) => r.includes('Leases live check'))`, 8_000).catch(async (e) => {
      throw new Error(`${e.message}: ${JSON.stringify(await app.run(leased))}`);
    });
    assert.equal(await app.run(`document.querySelectorAll('.s10m .ab-ipane[data-selected] .ab-lt tbody tr').length`), leasesNow + 1);
    assert.ok((await app.run(`window.__tasksTold.n`)) >= 1, "told by the board's change with tasks");
    assert.equal(await app.run(`[...document.querySelectorAll('.s10m .ab-log .ab-row')].some((r) => r.textContent.includes('Leases live check'))`), false, "nothing outside the scope drawn in the stream");
    const grant = claimedOut.result.output.board.claim;
    assert.equal(hubCmd(app.hub, "board.task_release", { seq: outsideSeq, epoch: grant.epoch, token: grant.token }, schedAgent).ok, true);
    await app.until(`!(${leased}).some((r) => r.includes('Leases live check'))`, 8_000);
    assert.equal(await app.run(`document.querySelectorAll('.s10m .ab-ipane[data-selected] .ab-lt tbody tr').length`), leasesNow);
    await app.run(`(() => { const g = window.__tasksTold; __pill.the().boardListeners.get(${JSON.stringify(project)})?.delete(g.spy); return true; })()`);
    assert.equal(await app.run(`window.__stillHere === true`), true, "no full reload");

    step("Leases: a gap on All channels reads them again, though its frames never came");
    // All channels is pushed its tasks in frames and never told `tasks`. A burst past what a frame carries (or a
    // slow line's frames collapsed) comes as one gap instead: here the claim's frames are kept from the Board, and the
    // gap that stands for them must read the leases again. Reading the gap again draws messages only.
    await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "board" } })`);
    await app.until(`${title} === 'All channels'`, 10_000);
    await app.until(`document.querySelector('.s10m .ab-tab[data-selected]')?.textContent.startsWith('Claimed')`, 10_000);
    await sleep(1_000);
    await app.run(`(() => {
      const p = __pill.the();
      const set = p.boardListeners.get(${JSON.stringify(project)});
      const g = (window.__gapGate = { pairs: [], dropped: 0, leases: 0, get: p.boardGet });
      for (const fn of [...set]) {
        const w = (ev) => (ev.kind === 'frame' ? void g.dropped++ : fn(ev));
        g.pairs.push([fn, w]);
        set.delete(fn);
        set.add(w);
      }
      p.boardGet = (name, ...a) => (name === 'board.leases' && g.leases++, g.get.call(p, name, ...a));
      return g.pairs.length;
    })()`);
    const gapped = hubCmd(app.hub, "board.task_create", { project, channel: "deploy/prod", text: "Gap leases check", labels: {} });
    assert.equal(gapped.ok, true, JSON.stringify(gapped));
    const gappedSeq = gapped.result.output.board.seq;
    const gapClaim = hubCmd(app.hub, "board.task_claim", { seq: gappedSeq, lease: 900 }, schedAgent);
    assert.equal(gapClaim.ok, true, JSON.stringify(gapClaim));
    await app.until(`window.__gapGate.dropped >= 1`, 10_000);
    await sleep(1_000);
    assert.equal(await app.run(`(${leased}).some((r) => r.includes('Gap leases check'))`), false, "not drawn while its frames are kept back");
    const leaseReads = await app.run(`window.__gapGate.leases`);
    // The gap a burst would bring, at the end of the stream: only older messages changed, so the newest page is read again.
    await app.run(`(() => { for (const [fn] of window.__gapGate.pairs) fn({ kind: 'gap', project: ${JSON.stringify(project)}, rev: 0, from: 2, to: 1 }); return true; })()`);
    await app.until(`(${leased}).some((r) => r.includes('Gap leases check'))`, 8_000).catch(async (e) => {
      throw new Error(`${e.message}: ${JSON.stringify(await app.run(leased))}, lease reads ${await app.run(`window.__gapGate.leases`)} (were ${leaseReads})`);
    });
    assert.ok((await app.run(`window.__gapGate.leases`)) > leaseReads, "the gap read the leases again");
    await app.run(`(() => {
      const p = __pill.the();
      const g = window.__gapGate;
      const set = p.boardListeners.get(${JSON.stringify(project)});
      for (const [fn, w] of g.pairs) if (set?.delete(w)) set.add(fn);
      p.boardGet = g.get;
      return true;
    })()`);
    const gapGrant = gapClaim.result.output.board.claim;
    assert.equal(hubCmd(app.hub, "board.task_release", { seq: gappedSeq, epoch: gapGrant.epoch, token: gapGrant.token }, schedAgent).ok, true);
    await app.until(`!(${leased}).some((r) => r.includes('Gap leases check'))`, 8_000);
    assert.equal(await app.run(`window.__stillHere === true`), true, "no full reload");

    step("a gap whose read fails is read again: on the same line, and on the next one");
    // A post of a record since rolled back is held, and the gap that says so (`from` past `to`) is heard once: the
    // watch is past it, on this line and the next. Its first read fails, as when the line drops under it.
    const ghostSeq = hubRead(app.hub, "board.list_channels", { project }).head + 1;
    const ghosts = `(${bodies}).filter((b) => b.includes('Rolled back ghost')).length`;
    for (const next of [false, true]) {
      await app.run(`(() => {
        const p = __pill.the();
        const g = (window.__readGate = { read: p.boardReadAt, fails: ${next ? "Infinity" : 1}, failed: 0 });
        p.boardReadAt = (...a) => (g.fails > 0 ? (g.fails--, g.failed++, Promise.reject(new Error('the line dropped'))) : g.read.apply(p, a));
        const say = (ev) => { for (const fn of [...p.boardListeners.get(${JSON.stringify(project)})]) fn({ project: ${JSON.stringify(project)}, rev: 0, ...ev }); };
        const seq = ${ghostSeq};
        say({ kind: 'frame', from: seq, to: seq, msgs: [{ seq, path: 'dev/hub', handle: 'ghost-1', body: 'Rolled back ghost', at: Date.now(), by: { kind: 'hub' }, labels: {} }] });
        g.gap = () => say({ kind: 'gap', from: 2, to: 1 });
        return true;
      })()`);
      await app.until(`${ghosts} === 1`, 8_000);
      await app.run(`(window.__readGate.gap(), true)`);
      await app.until(`window.__readGate.failed >= 1`, 8_000);
      if (next) {
        assert.equal(await app.run(ghosts), 1, "the premise: nothing read, so it is still drawn");
        await app.run(`(window.__readGate.fails = 0, __pill.line.open(), true)`);
      }
      await app.until(`${ghosts} === 0 && document.querySelectorAll('.s10m .ab-log .ab-row').length > 10`, 8_000);
      await app.run(`(() => { __pill.the().boardReadAt = window.__readGate.read; return true; })()`);
    }

    step("first mount: a schedule set after the side read but before the watch is on still lands");
    // The Board opens again with its first message read held: the list and side panel are read at once, the
    // watch only after that read. What is set between the two is told to no one, so the first watch reads them again.
    // Parenthesised wherever it is compared: `??` binds looser than `===`.
    const schedTab = `([...document.querySelectorAll('.s10m .ab-tab')].find((t) => t.textContent.startsWith('Schedules'))?.querySelector('.ab-tct')?.textContent.trim() ?? '0')`;
    await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "none" } })`);
    await app.until(`!document.querySelector('.s10m')`, 10_000);
    await app.run(`(() => {
      const p = __pill.the();
      const g = (window.__mountGate = { hold: true, held: [], log: [], t0: performance.now() });
      const at = () => Math.round(performance.now() - g.t0);
      g.read = p.boardReadAt;
      g.get = p.boardGet;
      p.boardReadAt = (...a) => (g.log.push(['read', at(), g.hold ? 'held' : 'open']), g.hold ? new Promise((go) => g.held.push(go)).then(() => g.read.apply(p, a)) : g.read.apply(p, a));
      p.boardGet = (name, ...a) => {
        const r = g.get.call(p, name, ...a);
        if (name === 'board.schedules') {
          g.log.push(['side', at(), g.hold ? 'held' : 'open']);
          r.then(() => g.log.push(['side-done', at()]), () => g.log.push(['side-failed', at()]));
        }
        return r;
      };
      g.sides = () => g.log.filter((e) => e[0] === 'side');
      return true;
    })()`);
    const mountLog = async () => JSON.stringify(await app.run(`window.__mountGate.log`));
    await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "board", channel: "dev/hub" } })`);
    // The mount's side read made and answered, and drawn, while the first message read is still held.
    await app.until(`window.__mountGate.held.length >= 1 && window.__mountGate.log.some((e) => e[0] === 'side-done')`, 10_000);
    await sleep(300);
    const dueNow = hubRead(app.hub, "board.schedules", { project }).schedules.filter((x) => !x.state || x.state === "live").length;
    assert.equal(await app.run(schedTab), String(dueNow), `the mount's read drawn: ${await mountLog()}`);
    assert.equal(await app.run(`window.__mountGate.sides().length`), 1, `one side read at mount: ${await mountLog()}`);
    const mountSched = hubCmd(app.hub, "board.schedule", { channel: "deploy/prod", body: "First mount check", in: 3600 }, schedAgent);
    assert.equal(mountSched.ok, true, JSON.stringify(mountSched));
    await sleep(300);
    assert.equal(await app.run(schedTab), String(dueNow), `not drawn before the watch is on: ${await mountLog()}`);
    await app.run(`(() => { const g = window.__mountGate; g.hold = false; g.released = Math.round(performance.now() - g.t0); g.log.push(['release', g.released]); for (const go of g.held.splice(0)) go(); return true; })()`);
    await app.until(`${title} === '#dev/hub'`, 10_000);
    // No tab shown again, no action, no lease lapsing: only the first watch's read draws it.
    await app.until(`(${schedTab}) === '${dueNow + 1}'`, 8_000).catch(async (e) => {
      throw new Error(`${e.message}: tab ${JSON.stringify(await app.run(schedTab))}, log ${await mountLog()}`);
    });
    assert.equal(await app.run(`window.__mountGate.sides().filter((e) => e[1] >= window.__mountGate.released).length`), 1, `one side read after the watch: ${await mountLog()}`);
    // And it does not read again and again.
    await sleep(1_500);
    assert.equal(await app.run(`window.__mountGate.sides().length`), 2, `no side read after it: ${await mountLog()}`);
    await app.run(`(() => { const p = __pill.the(); const g = window.__mountGate; p.boardReadAt = g.read; p.boardGet = g.get; return true; })()`);
    assert.equal(hubCmd(app.hub, "board.schedule_cancel", { schedule: mountSched.result.output.board.row }, schedAgent).ok, true);
    await app.until(`(${schedTab}) === '${dueNow}'`, 10_000);
    assert.equal(await app.run(`window.__stillHere === true`), true, "no full reload");

    await app.run(`setTimeout(() => location.reload(), 0)`);
    await sleep(500);
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.s10m.ab-b')`, 30_000);
    await app.run(clickText(".s10m .ab-seg [data-slot=segmented-control-item]", "Stream"));
    await app.until(`!!document.querySelector('.s10m.ab-a')`);

    step("a burst of 300 is drawn in at most 100 rows");
    await app.until(pick("All channels"));
    await app.until(`${title} === 'All channels'`);
    for (let k = 0; k < 3; k++) {
      const posts = Array.from({ length: 100 }, (_, i) => ({ channel: "qa/e2e", body: `Burst ${k * 100 + i}` }));
      const out = hubCmd(app.hub, "board.post_many", { posts }, agentOf("e2e").thread);
      assert.equal(out.ok, true, JSON.stringify(out).slice(0, 400));
    }
    await app.until(`(${bodies}).some(b => b.endsWith('Burst 299'))`, 15_000);
    await sleep(300);
    const drawn = await app.run(`document.querySelectorAll('.s10m .ab-log > li.ab-row').length`);
    assert.ok(drawn <= 100 && drawn > 10, `${drawn} rows in the page`);
    // Scrolled up, new messages wait behind the pill.
    await app.run(`document.querySelector('.s10m .ab-logw').scrollTop = 0`);
    await sleep(400);
    hubCmd(app.hub, "board.post", { channel: "qa/e2e", body: "After the burst." }, agentOf("e2e").thread);
    await app.until(`document.querySelector('.s10m .ab-newp.show')?.textContent.trim() === '1 new'`, 10_000);
    await app.run(`document.querySelector('.s10m .ab-newp').click()`);
    await app.until(`(${bodies}).some(b => b.endsWith('After the burst.')) && !document.querySelector('.s10m .ab-newp.show')`, 10_000);
    assert.ok((await app.run(`document.querySelectorAll('.s10m .ab-log > li.ab-row').length`)) <= 100);
    assert.ok(!(await app.run(`document.body.innerText.includes('\\u00b7')`)), "no middle dot");
  } finally {
    await app.close();
  }
});

test("the agent board on a phone: IRC lines, the tree as a sheet, nothing wider than the screen", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    const project = app.world.projects[0];
    await app.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "board" } })`);
    await app.until(`document.querySelectorAll('.s10m .ab-log .ab-row').length > 5`, 15_000);
    // One flowing line per message: no time column, the handle inline.
    assert.equal(await app.run(`getComputedStyle(document.querySelector('.s10m .ab-log .ab-row')).display`), "block");
    assert.equal(await app.run(`getComputedStyle(document.querySelector('.s10m .ab-log .ab-row .ab-ts')).display`), "none");
    assert.equal(await app.run(`getComputedStyle(document.querySelector('.s10m .ab-log .ab-row .ab-who')).display`), "inline");
    // The tree is a sheet behind the menu button.
    assert.equal(await app.run(`getComputedStyle(document.querySelector('.s10m .ab-tree')).visibility`), "hidden");
    await app.run(`document.querySelector('.s10m .ab-bar .ab-ib[aria-controls=ab-tree]').click()`);
    await app.until(`getComputedStyle(document.querySelector('.s10m .ab-tree')).visibility === 'visible'`);
    await app.until(pick("#grants"));
    await app.until(`${title} === '#sec/grants' && getComputedStyle(document.querySelector('.s10m .ab-tree')).visibility === 'hidden'`, 10_000);
    for (const mode of ["ink", "paper"]) {
      await app.run(`(() => { const s = document.querySelector('.scr.app'); s.dataset.mode = ${JSON.stringify(mode)}; document.documentElement.dataset.mode = ${JSON.stringify(mode)}; })()`);
      const wide = await app.run(`Math.max(document.documentElement.scrollWidth, document.querySelector('.s10m').scrollWidth)`);
      assert.ok(wide <= 390, `${mode}: ${wide}px wide`);
      const short = await app.run(`[...document.querySelectorAll('.s10m :is(.ab-bar button, .ab-li, .ab-search input, .ab-pick)')].filter(e => e.getClientRects().length).map(e => [e.className, Math.round(e.getBoundingClientRect().height)]).filter(([, h]) => h < 44)`);
      assert.deepEqual(short, [], `${mode}: ${JSON.stringify(short)}`);
    }
    assert.ok(await app.run(`!!document.querySelector('.s10m .ab-bar nav.u-cr .u-cr-it[data-parent]>.u-cr-a')`));
    assert.deepEqual(await app.run(`[...document.querySelectorAll('.s10m :is(textarea, [contenteditable=true]):not([aria-hidden=true])')].map(e => e.outerHTML.slice(0, 200))`), []);
    assert.ok(!(await app.run(`document.body.innerText.includes('\\u00b7')`)), "no middle dot");
  } finally {
    await app.close();
  }
});
