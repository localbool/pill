// Pictures and measures of a machine's Storage and Disk cleanup (Settings, Places, a machine's page; GC-3, waves/active
// #59485) for the UI Quality Gate's look by eye: the real app on a real hub that offers `disk_retention_ui`, its
// machines played here over the hub's own line, so each figure on screen is one a machine reported. At the desktop
// (1440x900, a mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger), each in Dark and Light. First what
// the page does: a fresh look and a cleanup wait for the machine's own report, refusals are said in place, a setting
// reaches the machine, and a hub that does not offer the part draws none of it. Every measure is said (`facts.json`);
// one that misses is said again at the end and the run exits 1. Not a test of the suite.
//
// With `rtl` the whole run is right to left, its figures' order measured too: each number before its unit.
//
//   CHROME=… node test/nodeStorage-shots.mjs <folder> [rtl]

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "node-storage-shots");
mkdirSync(out, { recursive: true });
const RTL = process.argv[3] === "rtl";
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MB = 1024 ** 2;
const GB = 1024 ** 3;
const HOUR = 3_600_000;

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
];
const facts = [];
const misses = [];
const shots = [];
function hold(at, what, ok, got) {
  facts.push({ at, what, ok: !!ok, got });
  if (!ok) misses.push(`${at}: ${what} ${J(got)}`);
  console.log(`${ok ? "ok  " : "MISS"} ${at}: ${what} ${J(got)}`);
}
async function attempt(at, fn) {
  try {
    await fn();
  } catch (e) {
    misses.push(`${at}: ${String(e.message).slice(0, 300)}`);
    console.log(`MISS ${at}: ${String(e.stack).slice(0, 900)}`);
  }
}

// ------------------------------------------------------------------ the machines
/** Whole bytes, as the hub reads them: it drops a report with a part of one. */
const harness = (id, size, sessions, cap = 6 * GB, bytes = Math.round(size)) => ({ harness: id, bytes, sessions, cap_bytes: cap, over_cap_bytes: cap ? Math.max(0, bytes - cap) : 0 });
/** Its parts added up, as a machine's report has them. */
const summed = (r) => ({ ...r, total_bytes: r.threads_bytes + r.worktrees_bytes + r.engine_bytes + r.database_bytes + r.other_bytes + r.harnesses.reduce((a, h) => a + h.bytes, 0) });
/** A machine's harnesses, all held to its one cap, Claude Code past it (or, after a cleanup, at it). */
const harnesses = (claude = 7.2) => [harness("antigravity", 2.1 * GB, 86), harness("claude-code", claude * GB, 1204), harness("codex", 3.4 * GB, 412), harness("codex-security", 310 * MB, 18), harness("pi", 96 * MB, 31)];
/** A report whose parts add up to its total, as a machine's do. */
function report(more = {}) {
  const r = {
    measured_at: Date.now() - 4 * 60_000, automatic_enabled: true, reclaimable_bytes: 3.6 * GB, disk_free_bytes: 212 * GB, disk_total_bytes: 926 * GB,
    threads_bytes: 2.3 * GB, thread_dirs: 148, worktrees_bytes: 16.4 * GB, worktrees: 23, engine_bytes: 1.9 * GB, database_bytes: 640 * MB, other_bytes: 380 * MB,
    harnesses: harnesses(),
    last_sweep: { at: Date.now() - 2 * HOUR, dry_run: false, bytes_freed: 1.4 * GB, journals: 40, sessions: 12, thread_dirs: 6, worktrees: 3, packs: 0, docs_pruned: 9, errors: 0 },
    last_error: null, ...more,
  };
  for (const k of Object.keys(r)) if (k.endsWith("_bytes")) r[k] = Math.round(r[k]);
  if (r.last_sweep) r.last_sweep.bytes_freed = Math.round(r.last_sweep.bytes_freed);
  return summed(r);
}

const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const nodeRow = (hub, id) => rows(hub, "node").find((n) => n.id === id);
function cmd(hub, name, args) {
  return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
}
async function settle(test, what, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) {
    const got = test();
    if (got) return got;
  }
  throw new Error(`not in time: ${what}`);
}

/** A machine paired with the hub and played on its line: `speaks`, one with disk cleanup. `orders`: what it was told. */
async function machine(hub, name, os, { speaks = true, says = null } = {}) {
  const paired = JSON.parse(execFileSync(HUB, ["pair", name, "--data", hub]).toString());
  if (!paired.node || !paired.key) throw new Error(`${name} was not paired: ${J(paired)}`);
  const ws = new WebSocket(`ws://${readFileSync(join(hub, "nodes.addr"), "utf8").trim()}/`);
  const m = { id: paired.node, name, orders: [], retention: {}, report: says, send: (frame) => ws.send(J(frame)), leave: () => ws.close() };
  m.say = (more) => m.send({ frame: "storage", ...(m.report = summed({ ...m.report, ...more })) });
  await new Promise((ok, no) => {
    const late = setTimeout(() => no(new Error(`${name}: no welcome`)), 20_000);
    ws.addEventListener("open", () =>
      m.send({
        frame: "hello", wire: 1, protocol_version: 1, features: speaks ? ["node_storage_gc"] : [], node: paired.node, key: paired.key, engine: "stand-in", version: "0.1.0", binary_version: "0.1.0", os,
        carries: { harnesses: [{ name: "claude-code", installed: true, version: "1" }] },
      }),
    );
    ws.addEventListener("close", (e) => no(new Error(`${name}: the line closed: ${e.code} ${e.reason}`)));
    ws.addEventListener("message", ({ data }) => {
      const f = JSON.parse(String(data));
      if (f.frame === "welcome") return void (clearTimeout(late), ok());
      if (f.frame === "settings") m.retention = f.retention ?? {};
      if (f.frame === "storage_refresh" || f.frame === "run_gc") m.orders.push(f);
      if (typeof f.id === "string") m.send({ frame: "applied", id: f.id, ok: true });
    });
  });
  if (says) {
    m.say({});
    await settle(() => nodeRow(hub, m.id)?.storage?.measured_at === says.measured_at, `${name}'s report on its row`);
  }
  return m;
}
async function machines(hub) {
  const main = await machine(hub, "MacBook Pro", "macOS 26.1", { says: report() });
  // Turned off by its environment (no setting of the member's), its last sweep a dry run, and something it could not do.
  const off = await machine(hub, "Build server", "Ubuntu 24.04", {
    says: report({ automatic_enabled: false, last_error: "3 could not be removed: tried again next sweep", last_sweep: { ...report().last_sweep, dry_run: true }, harnesses: [harness("codex", 1.1 * GB, 1, 0), harness("some-new-harness", 700 * MB, 9, 0)] }),
  });
  const away = await machine(hub, "Old laptop", "macOS 15.6", { says: report({ measured_at: Date.now() - 26 * HOUR, last_sweep: { ...report().last_sweep, at: Date.now() - 27 * HOUR } }) });
  const older = await machine(hub, "Mac mini", "macOS 15.6", { speaks: false });
  const zero = await machine(hub, "Fresh box", "Debian 13", { says: report({ reclaimable_bytes: 0, threads_bytes: 0, thread_dirs: 0, worktrees_bytes: 0, worktrees: 0, engine_bytes: 0, database_bytes: 0, other_bytes: 0, harnesses: [], last_sweep: null, disk_total_bytes: 0, disk_free_bytes: 0 }) });
  // Limits set to values the page does not offer, by a tool or an API; the cap is the one its report is held to.
  cmd(hub, "node.retention_configure", { node: main.id, harness_max_mb: 6144, open_worktree_keep_hours: 36 });
  cmd(hub, "node.retention_configure", { node: away.id, thread_dir_keep_hours: 0 });
  away.leave();
  return { main, off, away, older, zero };
}

// ------------------------------------------------------------------ the page
async function prepare(app, width, height, finger) {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
  if (finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
  }
}
async function load(app, mode) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp === true`, 30_000);
  if (RTL) await app.run(`(document.documentElement.dir = 'rtl', true)`);
  await wait(400);
}
const SEC = (name) => `document.querySelector('.us-page section[data-sec-name=${J(name)}]')`;
async function open(app, m, drawn = `!!${SEC("Storage")}`) {
  await app.run(`(__pill.go(${J({ project: null, screen: { kind: "settings-page", area: "places", path: [m.id] } })}), true)`);
  await app.until(`document.querySelector('.us-page #us-t')?.textContent.trim() === ${J(m.name)} && !!${SEC("Machine")} && ${drawn}`, 20_000);
  await wait(400);
}
const text = (app, name) => app.run(`${SEC(name)}?.innerText ?? ''`);
const button = (label) => `[...(${SEC("Storage")}?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === ${J(label)})`;
const click = (app, label) => app.run(`(${button(label)}.click(), true)`);
/** A row's own select set to an option, as a person's pick does. */
const pick = (app, name, value) =>
  app.run(`(() => { const li = [...${SEC("Disk cleanup")}.querySelectorAll('li')].find((l) => l.querySelector('.us-row-n')?.textContent.trim() === ${J(name)}); const s = li.querySelector('select'); s.value = ${J(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value; })()`);
const picked = (app, name) => app.run(`[...${SEC("Disk cleanup")}.querySelectorAll('li')].find((l) => l.querySelector('.us-row-n')?.textContent.trim() === ${J(name)}).querySelector('select').selectedOptions[0].textContent.trim()`);

const MEASURE = (finger) => `(() => {
  const page = document.querySelector('.us-page');
  const vw = document.documentElement.clientWidth;
  const secs = [...page.querySelectorAll('.nsto')];
  const col = secs[0].getBoundingClientRect();
  const all = secs.flatMap((s) => [...s.querySelectorAll('*')]).filter((e) => e.getClientRects().length && !e.closest('.u-sr, .sr'));
  const say = (e) => e.tagName.toLowerCase() + '.' + [...e.classList].join('.') + ' ' + (e.textContent || '').trim().slice(0, 40);
  const px = (v) => parseFloat(v) || 0;
  const bar = secs[0].querySelector('.nsto-bar');
  return {
    sideways: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - vw,
    past: all.filter((e) => { const r = e.getBoundingClientRect(); return r.right > col.right + 1 || r.left < col.left - 1; }).map(say),
    legacy: [...page.querySelectorAll('.sec, table')].filter((e) => e.getClientRects().length).map(say),
    middots: (page.innerText.match(/\\u00b7/g) || []).length,
    nan: /NaN|undefined|Infinity/.test(page.innerText),
    cut: all.filter((e) => e.matches('.us-row-v, .us-row-n, .us-row-s, .nsto-stats span, .u-chip') && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map(say),
    square: all.filter((e) => e.matches('.u-btn, .u-chip, .nsto-bar:empty, .nsto-bar > span, .nsto-key')).filter((e) => px(getComputedStyle(e).borderTopLeftRadius) < Math.min(e.offsetHeight, e.offsetWidth) / 2 - (e.matches('.u-btn') ? 4 : 0)).map(say),
    shadowed: all.filter((e) => getComputedStyle(e).boxShadow !== 'none').map(say),
    small: ${finger} ? all.filter((e) => e.matches('button, [role=switch], .us-row.us-pick') && !e.closest('[aria-hidden=true]')).filter((e) => e.getBoundingClientRect().height < 43.5 && (e.closest('.us-row')?.getBoundingClientRect().height ?? 0) < 43.5).map(say) : [],
    air: (() => { const d = secs[0].querySelector('.nsto-stats'); if (!d) return null; const r = d.getBoundingClientRect(); const next = d.nextElementSibling.getBoundingClientRect(); return [r.top - bar.getBoundingClientRect().bottom, next.top - r.bottom].map(Math.round); })(),
    figures: [...secs[0].querySelectorAll('.nsto-stats > div')].reduce((lines, d) => { const y = Math.round(d.getBoundingClientRect().top); lines[y] = (lines[y] ?? 0) + 1; return lines; }, {}),
    lines: Math.max(0, ...[...secs[0].querySelectorAll('.nsto-facts')].map((f) => new Set([...f.children].map((c) => Math.round(c.getBoundingClientRect().top))).size)),
    lanes: bar ? [...bar.children].map((c) => Math.round(c.getBoundingClientRect().width)) : null,
    bar: bar ? Math.round(bar.getBoundingClientRect().width) : null,
    steps: bar && bar.children.length ? (() => {
      const g = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
      const lum = (c) => { g.clearRect(0, 0, 1, 1); g.fillStyle = c; g.fillRect(0, 0, 1, 1); const [r, gr, b] = [...g.getImageData(0, 0, 1, 1).data].map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * gr + 0.0722 * b + 0.05; };
      const tones = [...bar.children].map((c) => lum(getComputedStyle(c).backgroundColor));
      let under = secs[0].querySelector('.us-rows'); while (under && /rgba\\(0, 0, 0, 0\\)|transparent/.test(getComputedStyle(under).backgroundColor)) under = under.parentElement;
      const all = [...tones, lum(getComputedStyle(under ?? document.body).backgroundColor)];
      return all.slice(1).map((v, i) => Math.round((Math.max(v, all[i]) / Math.min(v, all[i])) * 100) / 100);
    })() : null,
    subs: [...secs[0].querySelectorAll('.nsto-sub')].map((li) => ({ h: Math.round(li.getBoundingClientRect().height), over: !!li.querySelector('.nsto-over') })),
    // Words drawn out of their own order: the first of them right of the last, by the boxes of the characters painted.
    turned: all.filter((e) => e.matches('.nsto-stats dd > span, .nsto-facts > span, .us-row-v, .nsto-over, .nsto-note > .num, .sel-v, .us-none.fault')).filter((e) => {
      const words = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); const t = words.nextNode(); if (!t || t.data.trim().length < 2) return false;
      const box = (i) => { const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + 1); return r.getBoundingClientRect(); };
      const end = t.data.trimEnd().length - 1, a = box(0), b = box(end);
      return Math.abs(a.top - b.top) < 4 && a.left > b.left;
    }).map(say),
    options: [...page.querySelectorAll('.nsto option')].filter((o) => getComputedStyle(o).unicodeBidi !== 'plaintext').length,
    chevrons: [...page.querySelectorAll('.nsto .sel')].filter((s) => s.getClientRects().length && getComputedStyle(s).opacity !== '0').filter((s) => { const r = s.getBoundingClientRect(), c = s.querySelector('.ic').getBoundingClientRect(); const mid = (c.left + c.right) / 2; return ${RTL} ? mid > r.left + 32 : mid < r.right - 32; }).map(say),
    // How far in a harness's line starts, and how far its name stands from the start of its part's.
    inset: (() => {
      const part = secs[0].querySelector('[data-part-row="harnesses"]'), subs = [...secs[0].querySelectorAll('.nsto-sub')]; if (!part || !subs.length) return null;
      const start = (li) => { const r = li.querySelector('.us-row-n').getBoundingClientRect(); return ${RTL} ? -r.right : r.left; };
      return subs.map((li) => [px(getComputedStyle(li.querySelector('.us-row')).paddingInlineStart), Math.round((start(li) - start(part)) * 10) / 10]);
    })(),
    acts: (() => { const a = secs[0].querySelector('.us-acts'), l = secs[0].querySelector('.us-rows'); return a && l ? Math.round(l.getBoundingClientRect().top - a.getBoundingClientRect().bottom) : null; })(),
  };
})()`;
/** With the section's head near the top (as `shoot` leaves it): what stands clear of the phone's dock, or of the pane's foot. */
const REACH = `(() => {
  const s = document.querySelector('.us-page section[data-sec-name="Storage"]');
  const dock = [...document.querySelectorAll('.u-dock')].find((d) => d.getClientRects().length);
  const foot = dock ? dock.getBoundingClientRect().top : innerHeight;
  const under = (e) => Math.round(foot - e.getBoundingClientRect().bottom);
  return { dock: !!dock, acts: under(s.querySelector('.us-acts')), rows: under(s.querySelector('.us-rows')) };
})()`;
/** A choice's words: their colour, on the phone the row's own and elsewhere the select's (a finger's, drawn over it). */
const inkOf = (app, name) =>
  app.run(`(() => { const li = [...${SEC("Disk cleanup")}.querySelectorAll('li')].find((l) => l.querySelector('.us-row-n')?.textContent.trim() === ${J(name)}); const e = [li.querySelector('.us-pick-v'), li.querySelector('.sel-v'), li.querySelector('select')].find((x) => x && x.getClientRects().length); return getComputedStyle(e).color; })()`);
async function measure(app, at, finger) {
  const m = await app.run(MEASURE(finger));
  hold(at, "nothing runs sideways", m.sideways <= 0 && !m.past.length, { sideways: m.sideways, past: m.past });
  hold(at, "no .sec card, no table", !m.legacy.length, m.legacy);
  hold(at, "no mid-dot", m.middots === 0, m.middots);
  hold(at, "no number that is none", !m.nan, m.nan);
  hold(at, "no words cut", !m.cut.length, m.cut);
  hold(at, "full pills, no shadow", !m.square.length && !m.shadowed.length, { square: m.square, shadowed: m.shadowed });
  if (m.air) hold(at, "the figures stand clear of the bar and of what follows (>= 12px)", m.air.every((v) => v >= 12), m.air);
  const across = Object.values(m.figures);
  if (across.length > 1) hold(at, "no figure left alone on a line", across.every((n) => n === across[0]), across);
  hold(at, "a row's facts on one line", m.lines <= 1, m.lines);
  if (m.acts !== null) hold(at, "the buttons right over the rows", m.acts >= 8 && m.acts <= 24, m.acts);
  hold(at, "a harness is one 32 line, taller only where a badge takes its room", m.subs.every((r) => r.h === 32 || (r.over && r.h <= 52)), m.subs);
  hold(at, "every figure in its own order", !m.turned.length && !m.options, { turned: m.turned, options: m.options });
  hold(at, "a choice's chevron at its pill's end", !m.chevrons.length, m.chevrons);
  if (m.inset) hold(at, "a harness 16 in from its row's start, its name under its part's", m.inset.every(([pad, off]) => pad === 16 && Math.abs(off) <= 1), m.inset);
  if (finger) hold(at, "a finger's 44", !m.small.length, m.small);
  return m;
}
async function shoot(app, name, section) {
  // The section's head near the top of what scrolls, its room above it kept.
  await app.run(`(() => { const s = ${SEC(section)}; s.scrollIntoView({ block: 'start' }); for (let p = s.parentElement; p; p = p.parentElement) if (p.scrollHeight > p.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(p).overflowY)) { p.scrollTop -= 24; break; } return true; })()`);
  await wait(400);
  const { data } = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
  shots.push(`${name}.png`);
  console.log(`shot ${name}.png`);
}

/** The app on a hub started with `env` more. */
async function appOn(env, opts) {
  process.env.PILL_DEMO_HUB_ENV = J(env);
  return openApp({ quiet: true, scale: 1, ...opts });
}
const OFFERED = { PILL_HUB_FEATURES: "disk_retention_ui" };

// ---------- a hub that does not offer the part: none of it ----------
await attempt("not offered", async () => {
  const app = await appOn({}, { width: 1440, height: 900, hover: true });
  try {
    const m = await machine(app.hub, "MacBook Pro", "macOS 26.1", { says: report() });
    await load(app, "ink");
    await open(app, m, `!!${SEC("Isolated VM")}`);
    hold("not offered", "a Stable hub's page has neither section", await app.run(`!${SEC("Storage")} && !${SEC("Disk cleanup")} && !document.querySelector('.nsto')`), await app.run(`[...document.querySelectorAll('.us-page section')].map((s) => s.dataset.secName)`));
    hold("not offered", "and asks nothing of the machine", m.orders.length === 0, m.orders);
  } finally {
    await app.close();
  }
});

for (const [view, width, height, finger] of VIEWS) {
  await attempt(view, async () => {
    const app = await appOn(OFFERED, { width, height, hover: !finger });
    try {
      await prepare(app, width, height, finger);
      const { main, off, away, older, zero } = await machines(app.hub);
      for (const mode of ["ink", "paper"]) {
        const tag = (s) => `${s}-${view}-${mode === "ink" ? "dark" : "light"}`;
        await load(app, mode);

        await attempt(tag("storage"), async () => {
          const at = tag("storage");
          await open(app, main);
          const order = await app.run(`[...document.querySelectorAll('.us-page section')].map((s) => s.dataset.secName)`);
          const i = order.indexOf("Storage");
          hold(at, "Storage, then Disk cleanup, right before Isolated VM", order[i + 1] === "Disk cleanup" && order[i + 2] === "Isolated VM", order);
          const m = await measure(app, at, finger);
          hold(at, "four lanes that fill the bar", m.lanes.length === 4 && m.lanes.every((w) => w >= 4) && Math.abs(m.lanes.reduce((a, b) => a + b, 0) + 9 - m.bar) <= 3, { lanes: m.lanes, bar: m.bar });
          const said = await text(app, "Storage");
          for (const w of ["Used", "Reclaimable", "Disk free", "Last cleanup", "Cleaned 1.4 GB", "148 folders", "23 worktrees", "1,751 sessions", "Cap 6 GB each", "1,204 sessions", "Over cap +1.2 GB", "Codex Security"]) hold(at, `says ${w}`, said.includes(w), said.includes(w) || said);
          hold(at, "the cap said once", (said.match(/Cap /g) ?? []).length === 1, said.match(/Cap [^\n]*/g));
          hold(at, "the lanes' tones a clear step apart, the last clear of what it lies on", m.steps.length === 4 && m.steps.slice(0, 3).every((v) => v >= 1.6) && m.steps[3] >= 3, m.steps);
          hold(at, "no standing chip while all is well", !/Offline|Automatic off/.test(said), null);
          await shoot(app, at, "Storage");
          const reach = await app.run(REACH);
          hold(at, "the buttons and every row in sight at once, clear of the dock", reach.dock === (view === "phone") && reach.acts > 0 && reach.rows > 0, reach);
          hold(at, "what was set stands out, what is left to the machine is quiet", (await inkOf(app, "Harness cap")) !== (await inkOf(app, "Idle sessions")) && (await inkOf(app, "Idle sessions")) === (await inkOf(app, "Archived sessions")), [await inkOf(app, "Harness cap"), await inkOf(app, "Idle sessions")]);
          hold(at, "a value the page does not offer is kept", (await picked(app, "Harness cap")) === "6 GB" && (await picked(app, "Idle worktrees")) === "36 hours", [await picked(app, "Harness cap"), await picked(app, "Idle worktrees")]);
          await shoot(app, tag("cleanup"), "Disk cleanup");
        });
        await attempt(tag("automatic-off"), async () => {
          const at = tag("automatic-off");
          await open(app, off);
          await measure(app, at, finger);
          const said = await text(app, "Storage");
          for (const w of ["Automatic off", "Dry run 1.4 GB", "3 could not be removed", "1 session", "Some new harness"]) hold(at, `says ${w}`, said.includes(w), said.includes(w) || said);
          hold(at, "the switch says so too", (await app.run(`${SEC("Disk cleanup")}.querySelector('[role=switch]').getAttribute('aria-checked')`)) === "false", null);
          hold(at, "nothing set, so nothing to reset", !(await text(app, "Disk cleanup")).includes("Reset defaults"), null);
          await shoot(app, at, "Storage");
        });
        await attempt(tag("offline"), async () => {
          const at = tag("offline");
          await open(app, away);
          await app.until(`${SEC("Storage")}.innerText.includes('Offline')`, 20_000);
          await measure(app, at, finger);
          hold(at, "Refresh and Run cleanup cannot be pressed", await app.run(`${button("Refresh")}.disabled && ${button("Run cleanup")}.disabled`), null);
          const set = await text(app, "Disk cleanup");
          hold(at, "its settings can, for when it is back", set.includes("Applies when online") && (await app.run(`![...${SEC("Disk cleanup")}.querySelectorAll('select, button')].some((e) => e.disabled)`)), set);
          await shoot(app, at, "Storage");
        });
        await attempt(tag("no-report"), async () => {
          const at = tag("no-report");
          await open(app, older);
          await measure(app, at, finger);
          await click(app, "Refresh");
          await app.until(`!!${SEC("Storage")}.querySelector('.why')`, 10_000);
          const said = await text(app, "Storage");
          hold(at, "an older machine: the hub's own reason, in place", /No storage report yet/.test(said) && /update it/.test(said), said);
          hold(at, "refused, so not waiting", await app.run(`${button("Refresh")}?.getAttribute('aria-busy') !== 'true'`), null);
          await shoot(app, at, "Storage");
        });
        await attempt(tag("empty"), async () => {
          const at = tag("empty");
          await open(app, zero);
          const m = await measure(app, at, finger);
          hold(at, "an empty track, no lane", m.lanes.length === 0 && m.bar > 0, m.lanes);
          hold(at, "no disk it cannot tell, no cleanup it never ran", !/Disk free|Last cleanup/.test(await text(app, "Storage")), await text(app, "Storage"));
          await shoot(app, at, "Storage");
        });
      }

      // ---------- what it does, once under a mouse and once under a finger ----------
      if (view !== "tablet") {
        const live = view === "desktop" ? "live" : `live-${view}`;
        await attempt(live, async () => {
          await load(app, "ink");
          await open(app, main);
          const asked = (frame) => main.orders.filter((o) => o.frame === frame);

          // The cap set here holds in Storage at once, though the machine only says its last report again.
          const caps = async () => ((await text(app, "Storage")).match(/(?:Over cap|Cap) [^\n]*/g) ?? []).join(", ");
          const capped = async (mb, want) => {
            await settle(() => main.retention.harness_max_mb === mb, `the cap at the machine: ${mb}`);
            main.say({});
            await app.until(`(${SEC("Storage")}.innerText.match(/(?:Over cap|Cap) [^\\n]*/g) ?? []).join(", ") === ${J(want)}`, 5_000).catch(() => {});
            hold(live, `a cap of ${mb} MB said at once`, (await caps()) === want, await caps());
          };
          await pick(app, "Harness cap", "16384");
          await capped(16384, "Cap 16 GB each");
          await pick(app, "Harness cap", "2048");
          await capped(2048, "Cap 2 GB each, Over cap +5.2 GB, Over cap +1.4 GB, Over cap +102 MB");
          await pick(app, "Harness cap", "0");
          await capped(0, "");
          cmd(app.hub, "node.retention_configure", { node: main.id, harness_max_mb: 6144 });
          await capped(6144, "Cap 6 GB each, Over cap +1.2 GB");

          // The app off its hub, as the engine's status would say it (the real line stays up, so an order let through would reach the machine).
          const line = (up) =>
            app.run(`(() => { const p = __pill.the(); if (!window.__line) { window.__line = { up: true }; const fns = [...p.statusListeners]; p.statusListeners.clear(); for (const fn of fns) p.statusListeners.add((s) => fn(window.__line.up ? s : { ...s, line: 'offline' })); } window.__line.up = ${up}; for (const fn of [...p.statusListeners]) fn(p.status); return true; })()`);
          const WHY = `${SEC("Storage")}.querySelector('.why')?.textContent.trim()`;
          const NO_LINE = "Can't reach your hub. Nothing was sent.";
          await line(false);
          for (const label of ["Refresh", "Run cleanup"]) {
            const waits = await app.run(`(async () => { const b = ${button(label)}; b.click(); await new Promise((r) => setTimeout(r, 50)); return { busy: b.getAttribute('aria-busy'), says: b.textContent.trim() }; })()`);
            hold(live, `${label} off the hub is refused in place, waiting on nothing`, waits.busy === null && waits.says === label && (await app.run(WHY)) === NO_LINE, { ...waits, why: await app.run(WHY) });
          }
          await wait(800);
          hold(live, "and nothing is sent", main.orders.length === 0, main.orders);
          await shoot(app, `${live}-no-line`, "Storage");
          main.say({ measured_at: Date.now() - 60_000 });
          await app.until(`!${WHY}`, 5_000).catch(() => {});
          hold(live, "a refusal goes as a fresh report comes", !(await app.run(WHY)), await app.run(WHY));
          await click(app, "Refresh");
          await app.until(`${WHY} === ${J(NO_LINE)}`, 5_000);
          await line(true);
          await app.until(`!${WHY}`, 5_000).catch(() => {});
          hold(live, "and as the line is back, with nothing sent late", !(await app.run(WHY)) && main.orders.length === 0, { why: await app.run(WHY), orders: main.orders });

          await click(app, "Refresh");
          await settle(() => asked("storage_refresh").length === 1, "the fresh look asked of the machine");
          await wait(600);
          hold(live, "Refresh waits for the machine's report, not the hub's answer", await app.run(`${button("Refreshing…")}?.getAttribute('aria-busy') === 'true'`), null);
          main.say({ measured_at: Date.now() });
          await app.until(`!!${button("Refresh")}`, 5_000);
          hold(live, "and is done with it", /Updated \d+ s ago/.test(await text(app, "Storage")), (await text(app, "Storage")).slice(0, 60));

          await click(app, "Run cleanup");
          await settle(() => asked("run_gc").length === 1, "the cleanup asked of the machine");
          hold(live, "a cleanup, never a dry run", !asked("run_gc")[0].dry_run, asked("run_gc")[0]);
          main.say({ measured_at: Date.now() });
          await wait(600);
          hold(live, "a measure alone does not end a cleanup", await app.run(`${button("Cleaning…")}?.getAttribute('aria-busy') === 'true'`), null);
          await shoot(app, `${live}-cleaning`, "Storage");
          main.say({ measured_at: Date.now(), reclaimable_bytes: 0, worktrees_bytes: Math.round(14 * GB), worktrees: 19, harnesses: harnesses(6), last_sweep: { ...main.report.last_sweep, at: Date.now(), bytes_freed: Math.round(3.6 * GB) } });
          await app.until(`${SEC("Storage")}.querySelector('.nsto-result')?.textContent.trim() === 'Cleaned 3.6 GB' && !!${button("Run cleanup")}`, 5_000);
          hold(live, "its result the figure over the button, just in, and said", /Last cleanup\s+Cleaned 3\.6 GB/.test(await text(app, "Storage")) && (await app.run(`!!${SEC("Storage")}.querySelector('.nsto-stats > [data-fresh]')`)), "Cleaned 3.6 GB");
          hold(live, "and what it took is gone from the figures and the rows", /Reclaimable\s+0 B/.test(await text(app, "Storage")) && !(await text(app, "Storage")).includes("Over cap"), (await text(app, "Storage")).slice(0, 200));
          await shoot(app, `${live}-cleaned`, "Storage");
          await app.until(`!${SEC("Storage")}.querySelector('.nsto-result')?.textContent.trim()`, 15_000);
          hold(live, "news no more, kept as the last cleanup", !(await app.run(`!!${SEC("Storage")}.querySelector('[data-fresh]')`)) && /Last cleanup\s+Cleaned 3\.6 GB/.test(await text(app, "Storage")), null);

          const rowTop = () => app.run(`Math.round([...${SEC("Disk cleanup")}.querySelectorAll('li')].find((l) => l.querySelector('.us-row-n')?.textContent.trim() === 'Idle sessions').getBoundingClientRect().top - ${SEC("Disk cleanup")}.getBoundingClientRect().top)`);
          const stood = await rowTop();
          await pick(app, "Idle sessions", "2160");
          await settle(() => main.retention.open_session_keep_hours === 2160, "the setting at the machine");
          await pick(app, "Harness cap", "own");
          await settle(() => main.retention.harness_max_mb === undefined, "the cap given back");
          hold(live, "a choice reaches the machine, and Machine default gives it back", true, main.retention);
          await app.run(`(${SEC("Disk cleanup")}.querySelector('[role=switch]').click(), true)`);
          await settle(() => main.retention.enabled === false, "the switch at the machine");
          await app.until(`${SEC("Storage")}.innerText.includes('Automatic off')`, 5_000);
          await app.run(`(() => { const b = [...${SEC("Disk cleanup")}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Reset defaults'); b.focus(); b.click(); return true; })()`);
          await settle(() => Object.keys(main.retention).length === 0, "everything given back");
          await app.until(`!${SEC("Disk cleanup")}.innerText.includes('Reset defaults') && !${SEC("Storage")}.innerText.includes('Automatic off')`, 5_000);
          hold(live, "Reset defaults gives everything back, and goes", true, main.retention);
          await app.until(`document.activeElement === ${SEC("Disk cleanup")}.querySelector('[role=switch]')`, 2_000).catch(() => {});
          hold(live, "the focus it held goes to the section's first control", await app.run(`document.activeElement === ${SEC("Disk cleanup")}.querySelector('[role=switch]')`), await app.run(`document.activeElement?.outerHTML.slice(0, 120)`));
          hold(live, "and no row moves as it comes or goes", (await rowTop()) === stood, [stood, await rowTop()]);

          // No report ever comes: let go after 15 seconds.
          await click(app, "Run cleanup");
          await app.until(`!!${button("Cleaning…")}`, 5_000);
          await app.until(`!!${button("Run cleanup")}`, 20_000);
          hold(live, "a machine that never answers does not hold the button", true, null);
          main.say({ measured_at: Date.now(), last_sweep: { ...main.report.last_sweep, at: Date.now(), bytes_freed: 0 } });
          await app.until(`${SEC("Storage")}.querySelector('.nsto-result')?.textContent.trim() === 'Nothing to free'`, 5_000);
          hold(live, "a late result is still said", true, "Nothing to free");
        });
      }
    } finally {
      await app.close();
    }
  });
}

writeFileSync(join(out, "facts.json"), J({ facts, misses, shots }, null, 2));
console.log(`\n${shots.length} shots, ${facts.length} measures, ${misses.length} missed`);
for (const m of misses) console.log(`MISS ${m}`);
process.exit(misses.length ? 1 : 0);
