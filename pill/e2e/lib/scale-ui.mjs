// The UI under load, in a headless Chrome over CDP: the real app against a
// seeded hub (thousands of threads, busy threads streaming all the while).
//
//   firstLoadMs / coldHydrationMs   navigation to the first column drawn / to the sidebar filled
//   threadSwitch p50/p95            ask → painted, as client/app/bench/switch.mjs measures it (<50 ms)
//   sidebarScroll / boardScroll     frames per second and long frames while scrolling (>=55 FPS, none >50 ms)
//   typing p50/p95                  a key into the composer → its next paint, while threads stream
//   domNodes / jsHeapMB             after the switches, groups as the app opens them: O(viewport), not O(threads)
//   domNodesSidebarExpanded         every "Show N more" list opened (advisory: the sidebar is not virtualized)

import { launchChrome } from "./chrome.mjs";
import { checkSlos, dist, fps } from "./stats.mjs";

/** Every UI metric is required: one that was not measured breaks its SLO, never passes by being null. */
export const UI_SLOS = [
  { metric: "threadSwitchP95Ms", op: "<", limit: 50, required: true },
  { metric: "sidebarFps", op: ">=", limit: 55, required: true },
  { metric: "sidebarLongTasks", op: "<=", limit: 0 },
  { metric: "boardFps", op: ">=", limit: 55, required: true },
  { metric: "typingP95Ms", op: "<", limit: 50, required: true },
  { metric: "domNodes", op: "<", limit: 20_000, required: true },
  { metric: "jsHeapMB", op: "<", limit: 400, required: true },
];

/**
 * The app's scrollers, as client/app draws them: the sidebar is `nav.col`
 * (`.app > .col`, overflow-y auto) holding a row per thread
 * (`[data-thread-id]`), six a list until its "Show N more" row
 * (`.row.sb-more[data-more-toggle=expand]`, N the rows it folds away) is opened;
 * the board is the message board's `.main` (`.app > .main.s10m`). Outcomes have a
 * "Show N more" of their own (outcomes, not threads): never pressed or counted here.
 */
export const SCROLLERS = {
  sidebar: ".app > nav.col, .app > .col",
  board: ".app > .main.s10m, .app > .main",
};

/** The thread lists' own "Show N more" rows (never Outcomes'), each with the N it folds away. */
const SHOW_MORE = `const showMore = () => [...document.querySelectorAll('.app > .col .row.sb-more[data-more-toggle=expand], .app > nav.col .row.sb-more[data-more-toggle=expand]')]
    .filter((el) => !(el.closest && el.closest('section[aria-label^="Outcomes"]')))
    .map((el) => ({ el, m: /^Show\\s+([0-9][0-9,]*)\\s+more$/.exec((((el.querySelector && el.querySelector('.one')) || el).textContent || '').trim()) }))
    .filter((x) => x.m);`;
/** Opens every thread list's "Show N more" row of the sidebar so it lists every thread; how many it opened. */
export const EXPAND_SIDEBAR = `(() => {
  ${SHOW_MORE}
  let opened = 0;
  for (const { el } of showMore()) { el.click(); opened++; }
  return opened;
})()`;
export const SIDEBAR_ROWS = "document.querySelectorAll('.app > .col [data-thread-id], .app > nav.col [data-thread-id]').length";
/** The threads the sidebar holds, opened or not: its rows, plus each "Show N more" list's N (the rows it folds away). */
export const SIDEBAR_TOTAL = `(() => {
  ${SHOW_MORE}
  const rows = document.querySelectorAll('.app > .col [data-thread-id], .app > nav.col [data-thread-id]').length;
  let extra = 0;
  for (const { m } of showMore()) extra += Number(m[1].replace(/,/g, ''));
  return rows + extra;
})()`;

/** The scroller for `which`, marked so later calls find it again; its room to scroll and its height. */
export const FIND_SCROLLER = (which) => `(() => {
  const el = document.querySelector(${JSON.stringify(SCROLLERS[which])});
  document.querySelectorAll('[data-e2e-scroll="${which}"]').forEach((e) => e.removeAttribute('data-e2e-scroll'));
  if (!el) return { found: false, room: 0, height: 0 };
  el.setAttribute('data-e2e-scroll', ${JSON.stringify(which)});
  return { found: true, room: Math.max(0, el.scrollHeight - el.clientHeight), height: el.clientHeight, scrollHeight: el.scrollHeight };
})()`;

async function scrollFps(page, which, frames = 180) {
  const at = await page.run(FIND_SCROLLER(which));
  if (!at?.found || !at.room) return { fps: null, longFrames: null, longTasks: null, room: at?.room ?? 0, found: !!at?.found, height: at?.height ?? 0 };
  await page.resetPerf();
  const times = await page.frameTimes(`{ const el = document.querySelector('[data-e2e-scroll="${which}"]'); if (el) { el.scrollTop = (el.scrollTop + 240) % (el.scrollHeight - el.clientHeight + 1); } }`, frames);
  const perf = await page.perf();
  const f = fps(times);
  return { ...f, longTasks: perf.longTasks.filter((t) => t.ms > 50).length, room: at.room, found: true, height: at.height };
}

/** A scroller with nothing to scroll while it holds more than fits is a broken probe (or a broken list), not a pass. */
export function scrollProblems(m) {
  const out = [];
  const rowPx = 28;
  const side = m.sidebarScroll;
  if (side && !side.found) out.push({ metric: "sidebarScroll", why: "the sidebar scroller was not found" });
  else if (side && side.room === 0 && (m.sidebarRows ?? 0) * rowPx > (side.height || 0)) out.push({ metric: "sidebarScroll", why: `room 0 with ${m.sidebarRows} thread rows in a ${side.height}px sidebar` });
  const board = m.boardScroll;
  if (board && !board.found) out.push({ metric: "boardScroll", why: "the board scroller was not found" });
  else if (board && board.room === 0 && (m.boardPosts ?? 0) > 20) out.push({ metric: "boardScroll", why: `room 0 with ${m.boardPosts} posts on the board` });
  return out;
}

/** The UI's verdict: every SLO (null fails a required one) and every scroll probe that saw no room where it should. */
export function judgeUi(m) {
  return [...checkSlos(m, UI_SLOS), ...scrollProblems(m)];
}

/**
 * @param {{ url: string, world: { projects?: string[], threads?: string[] } }} app
 * @param {{ switches?: number, typing?: number, width?: number, height?: number, chrome?: string }} opts
 */
export async function measureUi(app, { switches = 120, typing = 60, width = 1440, height = 900, chrome, tmp, startLoad = null } = {}) {
  const browser = await launchChrome({ chrome, width, height, ...(tmp ? { tmp } : {}) });
  const m = {};
  try {
    const page = await browser.newPage({ width, height });
    const t0 = Date.now();
    await page.navigate(app.url);
    await page.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 60_000, 25);
    m.firstLoadMs = Date.now() - t0;
    m.firstLoadPageMs = Math.round(await page.run("performance.now()"));
    const project = app.world.projects?.[0];
    const threads = (app.world.threads ?? []).filter(Boolean);
    if (project) await page.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "none" } })`);
    // The sidebar is hydrated when the threads it holds (its rows, and each "Show N more" list's N) stop growing.
    // Measured as the app opens: groups shown six at a time, as client/app/bench/switch.mjs has it.
    // Done when it holds the threads the project was seeded with, or (no count given) once it has not
    // changed for a second.
    const expected = Number(app.world.projectThreads ?? 0);
    const hyd0 = Date.now();
    let last = -1;
    let still = 0;
    for (let i = 0; i < 600; i++) {
      const n = await page.run(SIDEBAR_TOTAL);
      if (expected && n >= expected) break;
      still = n > 0 && n === last ? still + 1 : 0;
      if (!expected && still >= 10) break;
      last = n;
      await new Promise((r) => setTimeout(r, 100));
    }
    m.coldHydrationMs = m.firstLoadMs + (Date.now() - hyd0);
    m.sidebarThreads = await page.run(SIDEBAR_TOTAL);

    if (project && threads.length) {
      const switchSample = async (count, seed) => {
        const pick = [];
        for (let i = 0; i < Math.min(count, threads.length * 3); i++) pick.push(threads[(i * 7919 + seed) % threads.length]);
        const times = await page.runLong(`(async () => {
          const ids = ${JSON.stringify(pick)}; const out = [];
          for (const id of ids) {
            __pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "thread", id } });
            const t0 = __pill.marks.asked;
            for (let i = 0; i < 400 && __pill.marks.shown === 0; i++) await new Promise(r => requestAnimationFrame(r));
            out.push(__pill.marks.shown ? __pill.marks.shown - t0 : NaN);
            await new Promise(r => setTimeout(r, 5));
          }
          return out;
        })()`);
        return dist(times);
      };
      // Switches on the app as client/app/bench/switch.mjs measures them: no load beyond the demo's own.
      const d = await switchSample(switches, 0);
      m.threadSwitch = d;
      m.threadSwitchP50Ms = d.p50;
      m.threadSwitchP95Ms = d.p95;

      // Then busy threads stream for the rest: typing, scrolling, and a second switch sample (advisory).
      if (startLoad) await startLoad();
      await new Promise((r) => setTimeout(r, 1_000));
      const loaded = await switchSample(Math.max(30, Math.floor(switches / 2)), 13);
      m.threadSwitchUnderLoad = loaded;
      m.threadSwitchUnderLoadP95Ms = loaded.p95;

      // Typing into the composer of an open thread, while busy threads stream.
      await page.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "thread", id: ${JSON.stringify(threads[0])} } })`);
      await new Promise((r) => setTimeout(r, 400));
      const focused = await page.run(`(() => {
        const el = document.querySelector('textarea, [contenteditable="true"], [role="textbox"]');
        if (!el) return false;
        el.focus();
        window.__e2eTyping = [];
        el.addEventListener('input', (e) => { const ts = e.timeStamp; requestAnimationFrame(() => setTimeout(() => window.__e2eTyping.push(performance.now() - ts), 0)); });
        return true;
      })()`);
      if (focused) {
        for (let i = 0; i < typing; i++) {
          await page.send("Input.insertText", { text: "abcdefghij"[i % 10] });
          await new Promise((r) => setTimeout(r, 25));
        }
        await new Promise((r) => setTimeout(r, 300));
        const lat = await page.run("window.__e2eTyping || []");
        const td = dist(lat);
        m.typing = td;
        m.typingP50Ms = td.p50;
        m.typingP95Ms = td.p95;
      }
    }

    // DOM and heap after the switches, as the app is used: O(viewport), not O(threads).
    const used = await page.metrics();
    m.domNodes = used.domNodes;
    m.jsHeapMB = used.jsHeapUsedMB;
    // Then every group opened, so the sidebar holds every thread and has room to scroll.
    if (project) await page.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "none" } })`);
    await new Promise((r) => setTimeout(r, 300));
    await page.run(EXPAND_SIDEBAR);
    await new Promise((r) => setTimeout(r, 500));
    m.sidebarRows = await page.run(SIDEBAR_ROWS);
    m.domNodesSidebarExpanded = (await page.metrics()).domNodes;
    const side = await scrollFps(page, "sidebar");
    m.sidebarFps = side.fps;
    m.sidebarLongTasks = side.longTasks;
    m.sidebarScroll = side;
    if (project) {
      const channel = app.world.boardChannel ?? null;
      await page.run(`__pill.go({ project: ${JSON.stringify(project)}, screen: { kind: "board"${channel ? `, channel: ${JSON.stringify(channel)}` : ""} } })`).catch(() => {});
      m.boardPosts = app.world.boardPosts ?? null;
      // The posts load page by page: wait until the board has room or stops growing.
      let prev = -1;
      for (let i = 0; i < 60; i++) {
        const at = await page.run(FIND_SCROLLER("board"));
        if (at?.room > 0 && at.scrollHeight === prev) break;
        prev = at?.scrollHeight ?? -1;
        await new Promise((r) => setTimeout(r, 250));
      }
      const board = await scrollFps(page, "board");
      m.boardFps = board.fps;
      m.boardLongTasks = board.longTasks;
      m.boardScroll = board;
    }
    m.threadsSeeded = threads.length;
    m.chrome = browser.chrome;
  } finally {
    await browser.close();
  }
  m.slosBroken = judgeUi(m);
  return m;
}
