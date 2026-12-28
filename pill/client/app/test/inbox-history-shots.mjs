// Pictures of Inbox History (`#/inbox/history`; owner, 21 Dec 2026) on the live app, for the UI gate's visual audit and
// the owner's sign-off: Desktop 1440x900 (a mouse), a small desktop window 900x900 (scenes 2, 2b, 3a, 3 and 8), Tablet
// 834x1194 upright and 1194x834 on its side (2, 3a, 3 and 8), Phone 390x844, a small Phone 375x667 (a finger; scenes
// 1 to 3 and 8) and the narrowest, 320x568 (those and 9 to 13), in Ink (dark) and Paper (light). A step the build lacks is
// noted and its picture taken as the screen stands; what each picture measured is kept in `notes.json`. The demo hub is
// seeded with its own commands from src/demo/inboxHistoryFixtures.ts.
//
//   1  the Inbox, its head carrying History
//   2  Inbox History, everything (All)
//   2b a narrow page's filters open in their sheet, at rest
//   3a a filter alone (Answered, Last 7 days); on a narrow page picked in the sheet, 3b drawn with it still open
//   3  Inbox History searched and filtered (`venue`, Asks, Answered)
//   4  a dismissed plain notice, read only in its sheet over History
//   5  an answered ask on its own screen, Back to Inbox history
//   6  a dismissed notice that delivers a file, in Notice Focus (read only)
//   7  an answered access request on its own screen
//   8  a project's own History; 9 no matches; 10 a hub too old for the read (the page's own read refused as it does)
//   11 the list come back to and refused when read again: as it was, Not updated and Retry in the count's place; 11b Retry
//      pressed, reading; 11c refused again: why, beside it on a wide page and under the tabs on a narrow one
//   13 another tab picked while the list says so, before it is read: the rows, and a narrow page's reason, as they were
//   12 the next page refused: Retry in Load more's place and why under it; 12b Retry pressed, reading (the demo's few entries
//      are read eight at a time for it); 10b a list not read at all, its Retry reading
//
// The run fails when a picture breaks what the redesign holds: a search painted under 44px on a finger's frame (40 under
// a mouse), tabs over 44px or filled, a status or a filter with a fill at rest, a control over another, tools on more
// than one line, a Clear as loud as a value, a page wider than its window, or a step it could not take.
//
// CHROME=… node test/inbox-history-shots.mjs <folder>
//   SHOT_DEVICES (phone,phone-small,phone-320,tablet,tablet-wide,desktop,desktop-narrow) and SHOT_MODES (dark,light) take a part of the set.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openAppWithRoom as openApp } from "./browser.mjs";
import { HUB, cmd, rows, seedDeliverables } from "./deliverables-seed.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";
import { load } from "./ts.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/inbox-history");
mkdirSync(out, { recursive: true });
const only = (v) => (v ? new Set(v.split(",").map((x) => x.trim()).filter(Boolean)) : null);
const ONLY_DEVICES = only(process.env.SHOT_DEVICES);
const ONLY_MODES = only(process.env.SHOT_MODES);
const notes = [];
const missed = [];
const measured = {};
const taken = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const made = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? o?.row?.id ?? null;
const F = await load("demo/inboxHistoryFixtures");

// Inbox History is on by name, at whatever stage it is.
process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "inbox_history" });
const app = await openApp({ width: 1440, height: 900 });
const tryStep = async (what, fn) => {
  try {
    return await fn();
  } catch (e) {
    missed.push(`${what}: ${String(e.message ?? e).slice(0, 300)}`);
    return null;
  }
};

/** The history: asks of every ending, notices active and dismissed, a delivered file dismissed, an answered request. */
async function seed(hub) {
  const projects = app.world.projects ?? [];
  const threads = {};
  for (const [key, t] of Object.entries(F.HISTORY_THREADS)) {
    const project = t.project === null ? null : (projects[t.project] ?? projects[0] ?? null);
    const id = made(cmd(hub, "thread.create", { ...(project ? { project } : {}), title: t.title, harness: "claude-code" }));
    threads[key] = id ?? rows(hub, "thread").find((x) => x.title === t.title)?.id;
  }
  for (const a of F.HISTORY_ASKS) {
    await tryStep(`ask ${a.title}`, async () => {
      const thread = threads[a.thread];
      cmd(hub, "ask.raise", { thread, title: a.title, context: F.HISTORY_CONTEXT, blocking: !!a.blocking, parts: a.parts }, thread);
      const id = rows(hub, "ask").find((x) => x.title === a.title)?.id;
      if (!id) throw new Error("not raised");
      for (const answer of a.answers ?? []) cmd(hub, "ask.answer", { ask: id, part: answer.part, value: answer.value, note: answer.note ?? "", through: "web" });
      if (a.withdraw) cmd(hub, "ask.withdraw", { ask: id, note: a.withdraw });
    });
    await sleep(40);
  }
  // A notice that delivers a file, dismissed (its ask stays open).
  await tryStep("delivered file", async () => {
    const d = seedDeliverables(hub);
    if (d.notice) cmd(hub, "notice.dismiss", { notice: d.notice });
  });
  for (const n of F.HISTORY_NOTICES) {
    await tryStep(`notice ${n.key}`, async () => {
      const thread = threads[n.thread];
      const row = rows(hub, "thread").find((t) => t.id === thread);
      cmd(hub, "notice.post", { ...(row?.project ? { project: row.project } : {}), thread, text: n.text, key: n.key }, thread);
      if (n.dismiss) {
        const id = rows(hub, "notice").find((x) => String(x.key ?? "").endsWith(n.key))?.id;
        if (!id) throw new Error("not posted");
        cmd(hub, "notice.dismiss", { notice: id });
      }
    });
    await sleep(40);
  }
  // An integration access request, answered: a thread in the project asks for GitHub (the stand-in node's
  // "show me integrations"), and the member allows it once.
  await tryStep("access request", async () => {
    const project = projects[0] ?? null;
    const studio = rows(hub, "node").find((x) => /studio/i.test(String(x.name))) ?? rows(hub, "node")[0];
    cmd(hub, "integration.connect", { integration_id: "github", default_node: studio?.id });
    cmd(hub, "integration.profile_add", { integration_id: "github", name: "Work", account_label: "octo-work", capability_tier: "standard", git: { forge: "github", clone_mode: "ssh", prs_enabled: true } });
    // Signed in: an unchecked profile is used by nothing, so no thread could ask for access to it (as mobile-inbox-shots.mjs).
    const signed = signInSeeded(HUB, hub);
    if (signed.refused.length) throw new Error(`not signed in: ${signed.refused.join("; ")}`);
    const work = rows(hub, "integration_profile").find((p) => p.integration_id === "github" && p.name === "Work");
    if (project && work) cmd(hub, "integration.set_access", { place: { kind: "project", project }, integration_id: "github", all_profiles: false, max_capability_tier: "standard", profiles: [{ profile: work.id, max_capability_tier: "read_only" }] });
    const asker = made(cmd(hub, "thread.create", { ...(project ? { project } : {}), title: "Checkout errors", harness: "claude-code" })) ?? rows(hub, "thread").find((t) => t.title === "Checkout errors")?.id;
    cmd(hub, "thread.send", { thread: asker, text: "show me integrations" });
    for (let i = 0; i < 60 && !rows(hub, "integration_access_request").length; i++) await sleep(500);
    const req = rows(hub, "integration_access_request")[0];
    if (!req) throw new Error("no access request came");
    cmd(hub, "integration.resolve_access_request", { request: req.id, decision: "allow_once" });
  });
  return { threads, project: projects[0] ?? null };
}

const DEVICES = [
  { name: "desktop", size: { width: 1440, height: 900, deviceScaleFactor: 0, mobile: false }, touch: false },
  { name: "desktop-narrow", size: { width: 900, height: 900, deviceScaleFactor: 0, mobile: false }, touch: false, small: true },
  { name: "tablet", size: { width: 834, height: 1194, deviceScaleFactor: 0, mobile: false }, touch: true },
  { name: "tablet-wide", size: { width: 1194, height: 834, deviceScaleFactor: 0, mobile: false }, touch: true, small: true },
  { name: "phone", size: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, touch: true },
  { name: "phone-small", size: { width: 375, height: 667, deviceScaleFactor: 2, mobile: true }, touch: true, small: true },
  { name: "phone-320", size: { width: 320, height: 568, deviceScaleFactor: 2, mobile: true }, touch: true, small: true, refused: true },
];

/** What a picture shows, measured: the head, the rows, the controls under 44px on a finger, overflow, mid-dots. */
const MEASURE = (finger) => `(() => {
  const r = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; };
  const shown = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const root = document.querySelector('.main.ih') ?? document.querySelector('.main');
  const press = root ? [...root.querySelectorAll('button, select, input, a[href]')].filter(shown) : [];
  return {
    hash: location.hash,
    h1: document.querySelector('.main h1, .u-sheet .u-sheet-h')?.textContent?.trim() ?? null,
    back: [...document.querySelectorAll('.u-bar .u-cr-it[data-parent]>.u-cr-a, .akv-nav .u-cr-it[data-parent]>.u-cr-a, .pgh .u-cr-it[data-parent]>.u-cr-a')].filter(shown).map((b) => b.getAttribute('aria-label') || b.textContent.trim()).slice(0, 2),
    history: [...document.querySelectorAll('.ih-link')].filter(shown).map((b) => ({ label: b.getAttribute('aria-label'), s: r(b) })),
    rows: document.querySelectorAll('.ih-row').length,
    count: document.querySelector('.ih-nw')?.textContent?.trim() ?? null,
    // The list not read again: what its place says, why (drawn beside it, or on a line of its own), Retry as painted.
    stale: (() => { const b = document.querySelector('.main.ih .ih-retry'), n = document.querySelector('.main.ih .ih-n'); if (!b || !n) return null; const q = b.getBoundingClientRect(), c = getComputedStyle(b), v = parseFloat(c.borderTopWidth) + parseFloat(c.borderBottomWidth), last = document.querySelector('#ih-tab-notices').getBoundingClientRect(), w = (e) => { const g = document.createRange(); g.selectNodeContents(e); return g.getBoundingClientRect(); }, words = ['all', 'asks', 'notices'].map((k) => w(document.querySelector('#ih-tab-' + k))); return { apart: Math.round(Math.max(words[1].left - words[0].right, words[2].left - words[1].right)), words: Math.round(n.getBoundingClientRect().left - words[2].right), box: r(b), painted: Math.round(q.height - v), corner: c.borderTopLeftRadius, opacity: Number(c.opacity), clear: Math.round(q.left - n.getBoundingClientRect().right), room: Math.round(n.getBoundingClientRect().left - last.right), beside: document.querySelector('.main.ih .ih-why:not(.u-sr)')?.textContent.trim() ?? null, under: document.querySelector('.main.ih .ih-said')?.textContent.trim() ?? null }; })(),
    chips: [...new Set([...document.querySelectorAll('.ih-status, .mbi-chip, .akn-chip')].map((c) => c.textContent.trim()))],
    // Under 44px for a finger: by its box, or, drawn smaller, by where a press still lands on it (21px over and under its middle).
    small: ${finger} ? press.filter((b) => !b.closest('.u-dock, .sidebar, nav.side')).filter((b) => { const q = b.getBoundingClientRect(), x = q.left + q.width / 2, y = q.top + q.height / 2; return q.height < 44 && ![-21, 21].every((d) => { const at = document.elementFromPoint(x, y + d); return !!at && (at === b || b.contains(at)); }); }).map((b) => ({ k: (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 28), s: r(b) })) : [],
    midDots: (root?.textContent ?? '').includes('\\u00b7'),
    // Every row's preview line is drawn (never squashed to nothing in the wide ledger).
    pre: (() => { const all = [...document.querySelectorAll('.main.ih .ih-pre')]; return { n: all.length, zero: all.filter((e) => e.getBoundingClientRect().height < 1).length }; })(),
    // The next page refused: why under Retry, on its middle, both on the list's.
    more: (() => { const w = document.querySelector('.main.ih .ih-more-w'), b = document.querySelector('.main.ih .ih-more > .u-btn'); if (!w || !b) return null; const q = w.getBoundingClientRect(), r = b.getBoundingClientRect(); return { says: w.textContent.trim(), press: b.textContent.trim(), off: Math.round(Math.max(...[q, document.querySelector('.main.ih .ih-list').getBoundingClientRect()].map((x) => Math.abs(x.left + x.width / 2 - r.left - r.width / 2)))), clear: Math.round(q.top - r.bottom), s: [Math.round(r.width), Math.round(r.height)], opacity: Number(getComputedStyle(b).opacity) }; })(),
    // The page's head as painted: the search less its clear borders, the tabs, what is filled that should be a word,
    // and any two of its controls that meet.
    head: document.querySelector('.main.ih') ? (() => {
      const main = document.querySelector('.main.ih'), box = (e) => e.getBoundingClientRect(), css = (e) => getComputedStyle(e), clear = (e) => css(e).backgroundColor === 'rgba(0, 0, 0, 0)';
      const find = main.querySelector('.ih-search'), all = [...main.querySelectorAll('.ih-tab, .ih-n, .ih-retry, .ih-said, .ih-search, .ih-filters select, .ih-fb, .ih-clear, .ih-on-w')].filter(shown), meet = [];
      all.forEach((a, i) => all.slice(i + 1).forEach((b) => { const p = box(a), q = box(b); if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1) meet.push(a.className + ' / ' + b.className); }));
      return {
        search: [Math.round(box(find).width), Math.round(box(find).height - parseFloat(css(find).borderTopWidth) - parseFloat(css(find).borderBottomWidth))],
        tabs: [...main.querySelectorAll('.ih-tab')].map(r), lines: new Set([...main.querySelectorAll('.ih-search, .ih-filters select, .ih-fb')].filter(shown).map((e) => Math.round(box(e).top + box(e).height / 2))).size,
        filled: [...main.querySelectorAll('.ih-tab, .ih-status, .ih-state, .ih-filters select')].filter((e) => shown(e) && !clear(e)).map((e) => e.className || e.getAttribute('aria-label')),
        cut: [...main.querySelectorAll('.ih-n, .ih-tab, .ih-status')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent.trim()),
        meet,
        // A row's mark on its title's first line, whatever the row's height.
        mark: [...main.querySelectorAll('.ih-row')].filter((e) => css(e).display === 'grid').map((e) => { const t = e.querySelector('.ih-title'), k = box(e.querySelector('.ih-mark')); return Math.round(k.top + k.height / 2 - box(t).top - parseFloat(css(t).lineHeight) / 2); }).filter((d) => Math.abs(d) > 1).length,
        page: main.clientWidth, sheeted: !!main.querySelector('.ih-fb'),
        // Clear's ink against a value's: the same ink is as loud.
        loud: (() => { const c = main.querySelector('.ih-clear'), v = main.querySelector('.ih-on-w, .ih-sel.on > .sel-v, .ih-sel.on > select'); return !!c && !!v && css(c).color === css(v).color; })(),
        // One edge at the end, a scrollbar there or not: a row's time against the count over it, and what ends a narrow
        // page's tools against a row's time.
        edge: (() => { const t = main.querySelector('.ih-row .ih-at'), n = main.querySelector('.ih-retry') ?? main.querySelector('.ih-n'); return t && n?.textContent.trim() ? Math.round(box(t).right - box(n).right) : null; })(),
        end: (() => { const f = main.querySelector('.ih-fb > :last-child, .ih-filters > :last-child:not(.ih-sel)'), t = main.querySelector('.ih-row .ih-at'); return f && t ? Math.round(box(f).right - box(t).right) : null; })(),
      };
    })() : null,
    // The filters' sheet: each value ends on its row's edge, and under a finger its press is the whole row.
    filters: [...document.querySelectorAll('.ih-sheet .ih-f')].map((f) => { const b = f.getBoundingClientRect(), s = f.querySelector('select').getBoundingClientRect(), i = f.querySelector('.ic').getBoundingClientRect(); return { end: Math.round(i.right - b.right), whole: s.left <= b.left && s.right >= b.right }; }),
    // The History press: its clock and its word on one centre line, apart.
    link: [...document.querySelectorAll('.ih-link')].filter(shown).map((b) => { const i = b.querySelector('.u-ic')?.getBoundingClientRect(); const w = [...b.querySelectorAll('span')].find((x) => x.textContent.trim())?.getBoundingClientRect(); return { centre: i && w ? Math.round(Math.abs((i.top + i.height / 2) - (w.top + w.height / 2))) : null, gap: i && w ? Math.round(w.left - i.right) : null }; }),
    overflow: document.scrollingElement.scrollWidth - innerWidth,
    sheet: document.querySelector('.u-sheet.mbi-sheet') ? { dismiss: [...document.querySelectorAll('.u-sheet.mbi-sheet button')].some((b) => b.textContent.trim() === 'Dismiss'), past: !!document.querySelector('.u-sheet.mbi-sheet .mbi-chip') } : null,
  };
})()`;

try {
  const s = await seed(app.hub);
  notes.push(`seeded threads: ${J(s.threads)}`);
  const shot = async (name, finger) => {
    await sleep(500);
    measured[name] = await app.run(MEASURE(finger)).catch((e) => ({ error: String(e) }));
    await app.shot(join(out, `${name}.png`));
    taken.push(`${name}.png`);
  };
  const go = async (project, screen) => {
    await app.run(`(window.__pill.go({ project: ${J(project)}, screen: ${J(screen)} }), true)`);
    await sleep(700);
  };
  const scrollTop = () => app.run(`(() => { for (const b of document.querySelectorAll('.main .u-body, .main')) b.scrollTop = 0; return true; })()`);
  const rowsIn = `document.querySelectorAll('.main.ih .ih-row').length`;
  const clickRow = (title) => app.run(`(() => { const b = [...document.querySelectorAll('.main.ih .ih-row')].find((x) => x.querySelector('.ih-title')?.textContent.includes(${J(title)})); if (!b) return false; b.click(); return true; })()`);
  for (const d of DEVICES) {
    if (ONLY_DEVICES && !ONLY_DEVICES.has(d.name)) continue;
    await app.send("Emulation.setDeviceMetricsOverride", d.size);
    await app.send("Emulation.setTouchEmulationEnabled", d.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    // A tablet's and a phone's scroll bars lie over the page and are gone at rest.
    await app.send("Emulation.setScrollbarsHidden", { hidden: d.touch });
    for (const [mode, theme] of [
      ["ink", "dark"],
      ["paper", "light"],
    ]) {
      if (ONLY_MODES && !ONLY_MODES.has(theme)) continue;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      await app.send("Emulation.setEmulatedMedia", { features: d.touch ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [] });
      const tag = `${d.name}-${theme}`;
      const finger = d.touch;

      await go(null, { kind: "needs" });
      await tryStep(`${tag} inbox`, () => app.until(`!!document.querySelector('.ih-link')`, 20_000));
      await shot(`${tag}-1-inbox-history-link`, finger);

      await tryStep(`${tag} history link`, async () => {
        await app.run(`(() => { const b = [...document.querySelectorAll('.ih-link')].find((x) => x.getBoundingClientRect().width > 0); b.click(); return true; })()`);
        await app.until(`location.hash.endsWith('/inbox/history') && ${rowsIn} > 0`, 20_000);
      });
      await scrollTop();
      await shot(`${tag}-2-history-all`, finger);

      const narrowAt = await app.run(`!!document.querySelector('.main.ih .ih-fb')`);
      const pick = (label, v) => app.run(`(() => { const s = [...document.querySelectorAll('.ih-sheet select, .main.ih .ih-filters select')].find((x) => x.getAttribute('aria-label') === ${J(label)}); if (!s) throw new Error('no ' + ${J(label)}); s.value = ${J(v)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      // Pressed as a member presses it, never by a script's click: the focus that comes back to Filter is then no keyboard's.
      const press = async (el) => {
        const [x, y] = await app.run(`(() => { const b = ${el}.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
        for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1, button: "none" });
      };
      const openFilters = async () => {
        if (!narrowAt) return;
        await press(`document.querySelector('.main.ih .ih-fb')`);
        await app.until(`!!document.querySelector('.ih-sheet select')`, 5_000);
        await sleep(450);
      };
      const closeFilters = async () => {
        if (!narrowAt) return;
        await press(`[...document.querySelectorAll('.ih-sheet button')].find((b) => b.textContent.trim() === 'Done')`);
        await app.until(`!document.querySelector('.ih-sheet select')`, 5_000);
        await sleep(300);
      };
      const clear = `(() => { const b = [...document.querySelectorAll('.main.ih .ih-clear')].find((x) => x.getBoundingClientRect().width > 0); b?.click(); return !!b; })()`;
      if (narrowAt) {
        await tryStep(`${tag} filter sheet`, openFilters);
        await shot(`${tag}-2b-filter-sheet`, finger);
      }
      await tryStep(`${tag} filters`, async () => {
        await pick("Status", "answered");
        await pick("When", "7d");
        await app.until(`[...document.querySelectorAll('.main.ih .ih-row')].every((r) => r.dataset.status === 'answered') && ${rowsIn} > 0`, 10_000);
      });
      if (narrowAt) {
        await shot(`${tag}-3b-filter-sheet-on`, finger);
        await tryStep(`${tag} done`, closeFilters);
      }
      await shot(`${tag}-3a-history-filtered`, finger);
      await tryStep(`${tag} clear filters`, async () => {
        if (!(await app.run(clear))) throw new Error("no Clear");
        await app.until(`${rowsIn} > 5`, 10_000);
      });

      await tryStep(`${tag} search and filter`, async () => {
        await app.run(`(() => { const i = document.querySelector('.main.ih .ih-search input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${J(F.ACTIVE_SEARCH.query)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
        await sleep(400);
        await app.run(`(() => { const b = [...document.querySelectorAll('.main.ih .ih-tab')].find((x) => x.textContent.trim() === 'Asks'); b?.click(); return !!b; })()`);
        await sleep(300);
        await openFilters();
        await pick("Status", F.ACTIVE_SEARCH.status);
        await closeFilters();
        await app.until(`(document.querySelector('.main.ih .ih-n')?.textContent ?? '').length > 0 && [...document.querySelectorAll('.main.ih .ih-row')].every((r) => r.dataset.status === 'answered')`, 10_000);
      });
      await scrollTop();
      await shot(`${tag}-3-history-search-filter`, finger);

      await tryStep(`${tag} clear`, async () => {
        await app.run(clear);
        // One press after another, as a member's: two in one tick would each start from the filters before either.
        await sleep(100);
        await app.run(`(document.querySelector('.main.ih .u-search-x')?.click(), true)`);
        await sleep(100);
        await app.run(`(document.querySelector('#ih-tab-all').click(), true)`);
        await app.until(`${rowsIn} > 5 && document.querySelector('.main.ih .ih-search input').value === '' && !document.querySelector('.main.ih .ih-clear')`, 10_000);
      });
      if (s.project) {
        await go(s.project, { kind: "needs", history: true });
        await tryStep(`${tag} project history`, () => app.until(`location.hash.startsWith('#/p/') && ${rowsIn} > 0`, 10_000));
        await shot(`${tag}-8-project-history`, finger);
        await go(null, { kind: "needs", history: true });
        await tryStep(`${tag} home history`, () => app.until(`${rowsIn} > 5`, 10_000));
      }
      // An entry opened, and gone back from to a hub that refuses the list: as it was left. Retry pressed, its read is
      // held for its picture and then refused too; at last it is answered.
      const moreScenes = async () => {
        const MORE = `document.querySelector('.main.ih .ih-more > .u-btn')`;
        await tryStep(`${tag} load more refused`, async () => {
          await app.run(`(() => { const e = window.__pill.the(), own = e.read; window.__ihOwn = own; e.read = (n, a, ...r) => (n !== 'inbox.history' ? own.call(e, n, a, ...r) : a.cursor ? Promise.reject(new Error('sqlite: database is locked')) : own.call(e, n, { ...a, limit: 8 }, ...r)); document.querySelector('#ih-tab-asks').click(); return true; })()`);
          await sleep(400);
          await app.run(`(window.__ihAsks = document.querySelector('.main.ih .ih-n').textContent.trim(), document.querySelector('#ih-tab-all').click(), true)`);
          // The rows of Asks are eight as well: All's own, by its count, before the list is scrolled to its end.
          await app.until(`${rowsIn} === 8 && !!${MORE} && document.querySelector('#ih-list').getAttribute('aria-busy') !== 'true' && document.querySelector('.main.ih .ih-n').textContent.trim() !== window.__ihAsks`, 10_000);
          await app.run(`(() => { const p = document.querySelector('.main.ih .ih-scroll'); p.scrollTop = p.scrollHeight; return true; })()`);
          await sleep(200);
          await press(MORE);
          await app.until(`document.querySelector('.main.ih .ih-more-w')?.textContent.trim() === "Couldn't load more"`, 5_000);
        });
        await shot(`${tag}-12-more-refused`, finger);
        await tryStep(`${tag} load more, reading`, async () => {
          await app.run(`(() => { const e = window.__pill.the(), own = window.__ihOwn; e.read = (n, ...a) => (n === 'inbox.history' ? new Promise((_, no) => (window.__ihNo = () => no(new Error('Too many reads at once')))) : own.call(e, n, ...a)); return true; })()`);
          await press(MORE);
          await app.until(`document.querySelector('.main.ih .ih-more-w')?.textContent.trim() === 'Loading'`, 5_000);
        });
        await shot(`${tag}-12b-more-reading`, finger);
        await tryStep(`${tag} load more, again`, async () => {
          await app.run(`(window.__ihNo(), window.__pill.the().read = window.__ihOwn, true)`);
          await app.until(`document.querySelector('.main.ih .ih-more-w')?.textContent.trim() === 'Too many reads at once'`, 5_000);
          await app.run(`(document.querySelector('#ih-tab-asks').click(), true)`);
          await sleep(400);
          await app.run(`(document.querySelector('#ih-tab-all').click(), true)`);
          await app.until(`${rowsIn} > 8 && !document.querySelector('.main.ih .ih-more-w')`, 10_000);
        });
        await scrollTop();
      };
      const refusedScenes = async () => {
        await tryStep(`${tag} ask`, async () => {
          if (!(await clickRow(F.OPENED_ASK))) throw new Error("no row for the ask");
          await app.until(`location.hash.includes('/inbox/ask_') && !!document.querySelector('.main .akv-a, .main .akv')`, 10_000);
          await sleep(600);
        });
        if (!d.small) await shot(`${tag}-5-history-ask`, finger);
        await tryStep(`${tag} back to history`, async () => {
          await app.run(`(() => { const e = window.__pill.the(), own = e.read; window.__ihOwn = own; e.read = (n, ...a) => (n === 'inbox.history' ? Promise.reject(new Error('Too many reads at once')) : own.call(e, n, ...a)); return true; })()`);
          await app.run(`(window.__pill.back ? window.__pill.back() : history.back(), true)`);
          await app.until(`location.hash.endsWith('/inbox/history') && ${rowsIn} > 0 && document.querySelector('.main.ih .ih-nw')?.textContent.trim() === 'Not updated'`, 10_000);
        });
        await shot(`${tag}-11-not-updated`, finger);
        await tryStep(`${tag} retry, reading`, async () => {
          await app.run(`(() => { const e = window.__pill.the(), own = window.__ihOwn; e.read = (n, ...a) => (n === 'inbox.history' ? new Promise((_, no) => (window.__ihNo = () => no(new Error('Too many reads at once')))) : own.call(e, n, ...a)); return true; })()`);
          await press(`document.querySelector('.main.ih .ih-retry')`);
          await app.until(`document.querySelector('.main.ih .ih-nw')?.textContent.trim() === 'Updating'`, 5_000);
        });
        await shot(`${tag}-11b-updating`, finger);
        await tryStep(`${tag} retry, refused again`, async () => {
          await app.run(`(window.__ihNo(), true)`);
          await app.until(`document.querySelector('.main.ih .ih-nw')?.textContent.trim() === 'Not updated'`, 5_000);
        });
        await shot(`${tag}-11c-refused-again`, finger);
        // Another tab picked while it says so, its read held: the rows and a narrow page's reason stand until it is read.
        await tryStep(`${tag} another tab, reading`, async () => {
          await press(`document.querySelector('#ih-tab-asks')`);
          await app.until(`document.querySelector('#ih-tab-asks').getAttribute('aria-selected') === 'true' && document.querySelector('.main.ih .ih-nw')?.textContent.trim() === 'Updating'`, 5_000);
        });
        await shot(`${tag}-13-tab-reading`, finger);
        await tryStep(`${tag} read again`, async () => {
          await app.run(`(window.__pill.the().read = window.__ihOwn, document.querySelector('#ih-tab-all').click(), true)`);
          await app.until(`!document.querySelector('.main.ih .ih-retry') && ${rowsIn} > 5`, 10_000);
        });
      };
      const failedScenes = async () => {
        await tryStep(`${tag} no matches`, async () => {
          await app.run(`(() => { const i = document.querySelector('.main.ih .ih-search input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'zeppelin'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
          await app.until(`!!document.querySelector('.main.ih .u-empty')`, 10_000);
        });
        await shot(`${tag}-9-no-matches`, finger);
        await tryStep(`${tag} older hub`, async () => {
          await app.run(`(() => { const e = window.__pill.the(), own = e.read; window.__ihOwn = own; e.read = (n, ...a) => (n === 'inbox.history' ? Promise.reject(new Error('\`inbox.history\` is not one of the reads')) : own.call(e, n, ...a)); document.querySelector('.main.ih .u-search-x').click(); return true; })()`);
          await app.until(`!!document.querySelector('.main.ih .u-fail')`, 10_000);
        });
        await shot(`${tag}-10-older-hub`, finger);
        await tryStep(`${tag} failed, reading`, async () => {
          await app.run(`(() => { const e = window.__pill.the(), own = window.__ihOwn; e.read = (n, ...a) => (n === 'inbox.history' ? new Promise((_, no) => (window.__ihNo = () => no(new Error('sqlite: database is locked')))) : own.call(e, n, ...a)); return true; })()`);
          await press(`document.querySelector('.main.ih .u-fail button')`);
          await app.until(`document.querySelector('.main.ih .u-fail button')?.getAttribute('aria-busy') === 'true'`, 5_000);
        });
        await shot(`${tag}-10b-failed-reading`, finger);
        await tryStep(`${tag} failed again`, async () => {
          await app.run(`(window.__ihNo(), true)`);
          await app.until(`document.querySelector('.main.ih .u-fail button')?.getAttribute('aria-busy') !== 'true'`, 5_000);
        });
        await tryStep(`${tag} read again`, async () => {
          await app.run(`(() => { window.__pill.the().read = window.__ihOwn; document.querySelector('.main.ih .u-fail button').click(); return true; })()`);
          await app.until(`${rowsIn} > 5`, 10_000);
        });
      };
      if (d.small) {
        if (d.refused) {
          await failedScenes();
          await moreScenes();
          await refusedScenes();
        }
        continue;
      }
      await failedScenes();
      await tryStep(`${tag} notice sheet`, async () => {
        if (!(await clickRow(F.SHEET_NOTICE))) throw new Error("no row for the notice");
        await app.until(`!!document.querySelector('.u-sheet.mbi-sheet')`, 10_000);
        await sleep(400);
      });
      await shot(`${tag}-4-history-notice-sheet`, finger);
      await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true`);
      await sleep(400);

      await moreScenes();
      await refusedScenes();

      await tryStep(`${tag} delivered notice`, async () => {
        if (!(await clickRow("The Q4 budget is final"))) throw new Error("no row for the delivered notice");
        await app.until(`location.hash.includes('/inbox/notice/') && !!document.querySelector('.main.akn-focus')`, 15_000);
        await sleep(1500);
      });
      await shot(`${tag}-6-history-delivered-notice`, finger);
      await go(null, { kind: "needs", history: true });
      await tryStep(`${tag} rows again`, () => app.until(`${rowsIn} > 0`, 10_000));

      await tryStep(`${tag} access request`, async () => {
        if (!(await app.run(`(() => { const b = document.querySelector('.main.ih .ih-row[data-kind="access_request"]'); if (!b) return false; b.click(); return true; })()`))) throw new Error("no access request row");
        await app.until(`location.hash.includes('/inbox/irq_') && !!document.querySelector('.main.um-int-rqp')`, 10_000);
        await sleep(800);
      });
      await shot(`${tag}-7-history-access-request`, finger);
    }
  }
} finally {
  await app.close();
}
// The checks the visual audit asked for (V1, V2): previews drawn on every frame, the History press's clock centred
// beside its word and apart from it.
const broken = [];
for (const [name, m] of Object.entries(measured)) {
  if (m?.pre?.zero) broken.push(`${name}: ${m.pre.zero} of ${m.pre.n} previews drawn 0px tall`);
  if (m?.error) broken.push(`${name}: ${m.error}`);
  if (m?.overflow > 0) broken.push(`${name}: ${m.overflow}px sideways`);
  const h = m?.head;
  const st = m?.stale;
  if (/-11c?-/.test(name) || name.endsWith("-11b-updating")) {
    const reading = name.endsWith("-11b-updating"), why = "Too many reads at once";
    if (!st) broken.push(`${name}: no Retry`);
    else {
      if (st.clear < 8 || st.room < 0) broken.push(`${name}: Not updated ${st.clear}px from Retry, ${st.room}px from the tabs`);
      if (st.words <= st.apart) broken.push(`${name}: Not updated ${st.words}px from Notices, the tabs ${st.apart}px apart: a fourth tab`);
      if (st.painted !== (name.startsWith("desktop") ? 28 : 32)) broken.push(`${name}: Retry painted ${st.painted}px tall`);
      if (reading ? Math.abs(st.opacity - 0.45) > 0.02 : st.opacity !== 1) broken.push(`${name}: Retry at ${st.opacity}`);
      if (st.beside !== (h?.sheeted || reading ? null : why)) broken.push(`${name}: beside it ${J(st.beside)}`);
      if (st.under !== (h?.sheeted && name.endsWith("-11c-refused-again") ? why : null)) broken.push(`${name}: under the tabs ${J(st.under)}`);
    }
  }
  if (/-13-/.test(name) && (!st || st.under !== (h?.sheeted ? "Too many reads at once" : null) || Math.abs(st.opacity - 0.45) > 0.02)) broken.push(`${name}: ${J(st)}`);
  if (/-12b?-/.test(name)) {
    const mr = m?.more, reading = name.endsWith("-12b-more-reading");
    if (!mr) broken.push(`${name}: nothing said by Load more`);
    else if (mr.says !== (reading ? "Loading" : "Couldn't load more") || mr.press !== "Retry" || mr.off > 1 || mr.clear !== 8 || (reading ? Math.abs(mr.opacity - 0.45) > 0.02 : mr.opacity !== 1)) broken.push(`${name}: ${J(mr)}`);
  }
  const finger = !name.startsWith("desktop");
  if ((m?.filters ?? []).some((f) => f.end !== 0 || (finger && !f.whole))) broken.push(`${name}: the sheet's values ${J(m.filters)}`);
  if (h) {
    if (h.search[1] < (finger ? 44 : 40)) broken.push(`${name}: the search is painted ${h.search[1]}px tall`);
    if (h.tabs.some((t) => t[1] > 44 || (finger && (t[0] < 44 || t[1] < 44)))) broken.push(`${name}: tabs ${J(h.tabs)}`);
    if (m.small.length) broken.push(`${name}: under 44px for a finger: ${J(m.small)}`);
    if (h.lines !== 1) broken.push(`${name}: the search and its filters on ${h.lines} lines`);
    if (h.search[0] < 176) broken.push(`${name}: the search is ${h.search[0]}px wide`);
    if (h.sheeted !== h.page < 640) broken.push(`${name}: a page ${h.page}px wide ${h.sheeted ? "has its filters in a sheet" : "has them beside the search"}`);
    if (h.mark) broken.push(`${name}: ${h.mark} rows' marks off their titles' line`);
    if (h.edge) broken.push(`${name}: the rows end ${h.edge}px off the count's edge`);
    if (h.loud) broken.push(`${name}: Clear in a value's ink`);
    if (finger && h.sheeted && h.end !== null && Math.abs(h.end) > 1) broken.push(`${name}: the Filter press ends ${h.end}px off the rows' own end`);
    if (h.filled.length || h.meet.length || h.cut.length) broken.push(`${name}: ${J({ filled: h.filled, meet: h.meet, cut: h.cut })}`);
  }
  for (const l of m?.link ?? []) if (l.centre !== null && (l.centre > 2 || l.gap < 4)) broken.push(`${name}: History press clock ${l.centre}px off its word's centre, ${l.gap}px apart`);
}
broken.push(...missed.map((m) => `not taken: ${m}`));
notes.push(...broken);
writeFileSync(join(out, "notes.json"), J({ taken, notes, measured }, null, 2));
console.log(J({ taken: taken.length, notes, measured }, null, 2));
if (broken.length) process.exitCode = 1;
