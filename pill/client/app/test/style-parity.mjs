// Two builds' stylesheets on one page: whether a change to the app's CSS draws anything differently. The page is the new
// build's, its DOM never touched: each screen is read, the other build's sheets put in place of its own (same files by
// name, in the same order), read again, then its own put back and read a third time. Every element's computed style, all
// of it, its box, its ::before and ::after and its selection's and Find's colours are compared; then all its words are
// selected and the screen's pixels compared. What the third reading does not repeat is the page itself moving (a clock,
// a live run), and is left out. As the DOM is one, a rule moved from a `:has()` to an attribute is held to the `:has()`
// it replaced on every element there. Builds split into other sheets (chunks.ts) are compared whole: the other build's
// first sheets, in its page's order, for all of this one's, then the twins of what came with a later screen. Not a test:
// a tool, run with both builds beside each other.
//
//   CHROME=… node test/style-parity.mjs --new <dist> --base <dist> --out <file.json> [--engine chromium|webkit]
//     [--views desktop,tablet,phone,phone-land] [--modes ink,paper] [--only <text>] [--shots <folder>]

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startRichDemo } from "./webkit-qa/pane-cq-census.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NEW = resolve(arg("new", "dist")), BASE = resolve(arg("base", "")), OUT = resolve(arg("out", "/tmp/style-parity.json"));
const ENGINE = arg("engine", "chromium"), ONLY = arg("only", ""), SHOTS = arg("shots", "");
if (!existsSync(join(BASE, "assets"))) throw new Error("--base <dist>: the other build");
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const HUB = resolve(import.meta.dirname, "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub], { maxBuffer: 64 << 20 }).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const VIEWS = [
  { id: "desktop", width: 1440, height: 900, coarse: false },
  { id: "tablet", width: 834, height: 1194, coarse: true },
  { id: "phone", width: 390, height: 844, coarse: true },
  { id: "phone-land", width: 844, height: 390, coarse: true },
].filter((v) => arg("views", "desktop,tablet,phone,phone-land").split(",").includes(v.id));
const MODES = arg("modes", "ink,paper").split(",");

// Both builds' files in one folder; each sheet of the new one with the base's of the same name (`index-<hash>.css`).
const SERVE = mkdtempSync(join(tmpdir(), "pill-parity-"));
cpSync(BASE, SERVE, { recursive: true });
cpSync(NEW, SERVE, { recursive: true });
const cssOf = (dist) => readdirSync(join(dist, "assets")).filter((f) => f.endsWith(".css"));
const stem = (f) => f.replace(/-[\w-]{8}\.css$/, "");
const pair = {};
{
  const left = new Map();
  for (const f of cssOf(BASE)) left.set(stem(f), [...(left.get(stem(f)) ?? []), f]);
  const text = (d, f) => readFileSync(join(d, "assets", f), "utf8");
  const mine = cssOf(NEW).map((f) => [f, text(NEW, f)]);
  // The same file first, then the nearest in size among those of its name.
  for (const [f, t] of mine) {
    const same = (left.get(stem(f)) ?? []).find((b) => text(BASE, b) === t);
    if (same) (pair[f] = same), left.set(stem(f), left.get(stem(f)).filter((b) => b !== same));
  }
  for (const [f, t] of mine.filter(([f]) => !pair[f])) {
    const near = (left.get(stem(f)) ?? []).sort((a, b) => Math.abs(text(BASE, a).length - t.length) - Math.abs(text(BASE, b).length - t.length))[0];
    if (!near) continue;
    (pair[f] = near), left.set(stem(f), left.get(stem(f)).filter((b) => b !== near));
  }
}
/** Null where every sheet has its twin; else the base's own first sheets, in the order its page links them. */
const WHOLE = cssOf(NEW).every((f) => pair[f]) ? null : [...readFileSync(join(BASE, "index.html"), "utf8").matchAll(/<link rel="stylesheet"[^>]*href="[^"]*?([^"/]+\.css)"/g)].map((m) => m[1]);
if (WHOLE) console.log(`parity: other sheets in the two builds; the base's first ${WHOLE.length} stand for all of the new one's`);
const changed = Object.entries(pair).filter(([a, b]) => readFileSync(join(NEW, "assets", a), "utf8") !== readFileSync(join(BASE, "assets", b), "utf8"));
console.log(`parity: ${Object.keys(pair).length} sheets, ${changed.length} differ: ${changed.map(([a]) => a).join(", ")}`);

/** In the page: the sheets swapped, the page read, two readings compared. */
const TOOLS = `(() => {
  const pair = ${J(pair)}, whole = ${J(WHOLE)};
  const P = (window.__parity = {});
  const still = document.createElement('style');
  still.textContent = '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}canvas,video,iframe,img{visibility:hidden!important}';
  document.head.append(still);
  // Each sheet's twin is loaded beside it and kept off (\`media\`), then the two change places in one task: the page is
  // never without its styles, so nothing is laid out, scrolled or measured in between.
  const twins = new Map();
  const twin = (href, put) => { const t = document.createElement('link'); t.rel = 'stylesheet'; t.media = 'not all'; t.dataset.twin = ''; const had = new Promise((res, rej) => { t.onload = res; t.onerror = () => rej(new Error('no ' + href)); }); t.href = href; put(t); return had.then(() => t); };
  let set = null;
  const useWhole = async (base) => {
    // Every sheet the page holds now, then the base's in their own order after them: one set or the other is on.
    const mine = [...document.querySelectorAll('link[rel=stylesheet]:not([data-twin])')];
    const names = [...whole, ...mine.map((l) => pair[l.getAttribute('href').split('/').pop()]).filter((n) => n && !whole.includes(n))];
    const dir = mine[0].getAttribute('href').replace(/[^/]*$/, '');
    if (!set || set.names !== names.join()) {
      for (const t of set?.twins ?? []) t.remove();
      let at = mine.at(-1);
      const twins = await Promise.all(names.map((n) => twin(dir + n, (t) => { at.after(t); at = t; })));
      set = { names: names.join(), twins };
    }
    for (const l of mine) l.media = base ? 'not all' : 'all';
    for (const t of set.twins) t.media = base ? 'all' : 'not all';
  };
  P.use = async (base) => {
    if (whole) await useWhole(base);
    else await Promise.all([...document.querySelectorAll('link[rel=stylesheet]:not([data-twin])')].map((l) => {
      const name = l.getAttribute('href').split('/').pop();
      if (twins.has(l) || !pair[name] || pair[name] === name) return null;
      const t = document.createElement('link');
      t.rel = 'stylesheet'; t.media = 'not all'; t.dataset.twin = '';
      twins.set(l, t);
      return new Promise((res, rej) => { t.onload = res; t.onerror = () => rej(new Error('no ' + pair[name])); t.href = l.getAttribute('href').replace(name, pair[name]); l.after(t); });
    }));
    for (const [l, t] of twins) { l.media = base ? 'not all' : 'all'; t.media = base ? 'all' : 'not all'; }
    document.body.offsetWidth;
    // A sheet put in place brings its own @font-face, not read yet: code drawn in the fallback is another width.
    await Promise.all([...document.fonts].map((f) => f.load().catch(() => null)));
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  };
  P.read = () => {
    const out = new Map();
    const all = (cs) => { let s = ''; for (let i = 0; i < cs.length; i++) s += cs[i] + ':' + cs.getPropertyValue(cs[i]) + ';'; return s; };
    for (const el of document.querySelectorAll('body, body *')) {
      if (el.closest('svg') && el.tagName !== 'svg') continue;
      const r = el.getBoundingClientRect();
      const o = { box: [r.left, r.top, r.width, r.height].map((x) => Math.round(x * 4) / 4).join(','), own: all(getComputedStyle(el)) };
      for (const p of ['::before', '::after']) { const cs = getComputedStyle(el, p); if (cs.content !== 'none' && cs.content !== 'normal') o[p] = all(cs); }
      o.text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join('');
      out.set(el, o);
    }
    return out;
  };
  const name = (el) => { const up = []; for (let e = el; e && e !== document.body && up.length < 5; e = e.parentElement) up.unshift(e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\\s+/).slice(0, 3).join('.') : '')); return up.join('>'); };
  const split = (s) => new Map(s.split(';').filter(Boolean).map((d) => { const i = d.indexOf(':'); return [d.slice(0, i), d.slice(i + 1)]; }));
  P.diff = (a, b, a2) => {
    const diffs = []; let compared = 0, moving = 0, held = 0, told = 0;
    for (const [el, x] of a) {
      const y = b.get(el), z = a2.get(el);
      if (!y || !z) { moving++; continue; }
      compared++;
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (x[k] === y[k]) continue;
        if (x[k] !== z[k]) { moving++; continue; }
        if (k === 'box' || k === 'text' || x[k] === undefined || y[k] === undefined) { diffs.push({ el: name(el), k, new: String(x[k]).slice(0, 200), base: String(y[k]).slice(0, 200) }); continue; }
        const m = split(x[k]), n = split(y[k]); const props = {};
        for (const p of new Set([...m.keys(), ...n.keys()])) if (n.get(p) !== m.get(p)) props[p] = [m.get(p) ?? null, n.get(p) ?? null];
        // The composer's room, said on the composer now and not on the whole pane (app.css): only the composer reads it.
        for (const p of ['--_cmp-desk', '--_cmp-more']) if (p in props && !el.closest('.th>.cmp')) delete props[p], held++;
        // What a deliverable hands its marks (rtl-chevrons.css): a mark's own \`scale\`, compared like the rest, is all it is
        // for, and nothing else reads it.
        if ('--mark-turn' in props) delete props['--mark-turn'], told++;
        if (Object.keys(props).length) diffs.push({ el: name(el), k, props });
      }
    }
    // One of each kind (the same properties on the same sort of element), so a common one never hides another.
    const kinds = new Map();
    for (const d of diffs) { const k = d.el.split('>').pop() + d.k + Object.keys(d.props ?? {}).join(); if (!kinds.has(k)) kinds.set(k, d); }
    return { compared, moving, held, told, n: diffs.length, diffs: [...kinds.values()].slice(0, 25) };
  };
  /** Every word on the screen selected, as Select all would. */
  P.selectAll = () => { const s = getSelection(); s.removeAllRanges(); const r = document.createRange(); r.selectNodeContents(document.body); s.addRange(r); return s.toString().length; };
  P.pixels = async (urls) => {
    const data = await Promise.all(urls.map(async (u) => { const i = new Image(); i.src = u; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(i, 0, 0); return x.getImageData(0, 0, c.width, c.height); }));
    const [a, b, a2] = data; let differ = 0, faint = 0, moving = 0, box = null;
    for (let i = 0; i < a.data.length; i += 4) {
      const same = (p, q) => p.data[i] === q.data[i] && p.data[i + 1] === q.data[i + 1] && p.data[i + 2] === q.data[i + 2];
      if (!same(a, a2)) { moving++; continue; }
      if (same(a, b)) continue;
      // An edge's smoothing drawn again, a shade or three of 255: counted apart.
      if ([0, 1, 2].every((c) => Math.abs(a.data[i + c] - b.data[i + c]) <= 3)) { faint++; continue; }
      differ++; const x = (i / 4) % a.width, y = Math.floor(i / 4 / a.width);
      box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)] : [x, y, x, y];
    }
    return { differ, faint, moving, box };
  };
  return true;
})()`;

async function main() {
  const pw = createRequire(join(resolve(process.env.PLAYWRIGHT_DIR || "."), "package.json"))(process.env.PLAYWRIGHT_DIR ? "playwright" : "playwright-core");
  const demo = await startRichDemo({ dist: SERVE });
  const hub = demo.hub;
  const project = rows(hub, "thread").find((t) => t.project && !t.archived_at)?.project;
  const make = async (title, words) => {
    cmd(hub, "thread.create", { project, title, harness: "claude-code" });
    let id;
    for (let i = 0; i < 100 && !id; i++) (id = rows(hub, "thread").find((t) => t.title === title)?.id) || (await sleep(200));
    if (words) cmd(hub, "thread.send", { thread: id, text: words });
    return id;
  };
  const done = async (id, ms = 90_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
      const t = rows(hub, "thread").find((x) => x.id === id);
      if (t && !t.turn && t.state !== "running" && Number(t.last_seq ?? 0) > 1) return;
    }
    console.log(`parity: ${id} still runs`);
  };
  const steps = await make("Parity steps", "show me many steps 40");
  const run = await make("Parity run", "show me a long run of work 120 tall");
  const live = await make("Parity live", "show me live work");
  const empty = await make("Parity empty", null);
  const edited = await make("Parity edited", "Draft the release notes");
  await done(edited);
  const seq = JSON.parse(execFileSync(HUB, ["get", "transcript", J({ thread: edited, after: 0, limit: 500 }), "--data", hub]).toString()).result.find((p) => p.entry?.kind === "message" && p.entry?.from?.kind === "member").seq;
  cmd(hub, "thread.edit", { thread: edited, message: seq, text: "Draft the release notes, three lines at most" });
  await done(steps), await done(run);
  await sleep(3000);
  for (const w of ["Then check the tests", "And the docs"]) cmd(hub, "thread.send", { thread: live, text: w });
  const all = rows(hub, "thread").filter((t) => !t.archived_at);
  const ask = rows(hub, "ask").find((a) => a.state === "open")?.id ?? rows(hub, "ask")[0]?.id;
  const outcome = rows(hub, "outcome")[0];
  const contact = rows(hub, "contact").find((c) => c.name === "Noor")?.id;
  const TH = "!!document.querySelector('.th .msgs [data-k]')", MAIN = "!!document.querySelector('.app.r27>.main')";
  const thread = (id) => ({ project: rows(hub, "thread").find((t) => t.id === id)?.project ?? null, screen: { kind: "thread", id } });
  const click = (sel) => (page) => page.evaluate(`document.querySelector(${J(sel)})?.click()`);
  const over = (sel) => async (page) => {
    const b = await page.evaluate(`(() => { const e = [...document.querySelectorAll(${J(sel)})].filter((x) => { const r = x.getBoundingClientRect(); return r.top > 60 && r.bottom < innerHeight - 120 && r.width; }).at(-1); if (!e) return null; const r = e.getBoundingClientRect(); return [r.left + Math.min(40, r.width / 2), r.top + Math.min(12, r.height / 2)]; })()`);
    if (!b) return "no such element in view";
    await page.mouse.move(b[0], b[1]);
  };
  // The thread opens at its end, the member's message above the screen: brought into view once the opening is over.
  const overMine = async (page) => {
    const M = "[...document.querySelectorAll('.th .msgs>article.me')].at(-1)";
    await sleep(1500);
    await page.evaluate(`${M}?.scrollIntoView({ block: 'center' })`);
    await sleep(700);
    const at = await page.evaluate(`(() => { const e = ${M}; if (!e) return null; const r = e.getBoundingClientRect(); const b = (e.querySelector('.me-b') ?? e).getBoundingClientRect(); return r.top > 40 && r.bottom < innerHeight - 60 ? [b.left + b.width / 2, b.top + b.height / 2] : null; })()`);
    if (!at) return "no such element in view";
    await page.mouse.move(at[0], at[1]);
    await sleep(400);
    const on = await page.evaluate(`${M}.matches(':hover')`);
    if (!on) return "the pointer is not on it";
  };
  const terminal = async (page) => {
    await page.evaluate(`document.querySelector('.thh button[aria-label="More"], .thh [data-slot=menu-trigger]')?.click()`);
    for (let i = 0; i < 40; i++) {
      if (await page.evaluate(`(() => { const m = [...document.querySelectorAll('[data-slot=menu-content] .mi')].find((x) => x.textContent.trim() === 'Terminal'); m?.click(); return !!m; })()`)) break;
      await sleep(100);
    }
    await sleep(700);
    if (!(await page.evaluate(`!!document.querySelector('.th>.term')`))) return "no Terminal opened";
  };
  const find = async (page) => {
    // WebKit says it is a Mac, whose Find is Cmd+F.
    for (const k of ["Control+f", "Meta+f"]) if (!(await page.evaluate(`!!document.querySelector('.tf-in')`))) await page.keyboard.press(k), await sleep(400);
    if (!(await page.evaluate(`!!document.querySelector('.tf-in')`))) await page.evaluate(`document.querySelector('.thh button[aria-label^="Find"]')?.click()`), await sleep(400);
    await page.evaluate(`document.querySelector('.tf-in')?.focus()`);
    await page.keyboard.type("rows");
    await sleep(900);
    if (!(await page.evaluate(`(CSS.highlights?.get('pill-find')?.size ?? 0) > 0`))) return "Find painted nothing";
  };
  const keys = async (page) => {
    await page.evaluate(`document.querySelector('.comp .rte')?.focus()`);
    await page.evaluate(`globalThis.__pillKeyboardInset?.(336)`);
    await sleep(500);
  };
  const wide = (v) => v.id === "desktop", fine = (v) => !v.coarse, handheld = (v) => v.id !== "desktop";
  const states = [
    ["thread:steps", thread(steps), TH],
    ["thread:steps:hover-reply", thread(steps), TH, over(".th .msgs>.ag .txb"), fine],
    ["thread:edited:hover-message", thread(edited), TH, overMine, fine],
    ["thread:edited", thread(edited), TH],
    ["thread:edited:editing", thread(edited), TH, click(".me-edit")],
    ["thread:run", thread(run), TH],
    ["thread:run:open", thread(run), TH, click(".th .btw .fold.wk")],
    ["thread:live-queued", thread(live), TH],
    ["thread:live-queued:open", thread(live), TH, async (p) => { for (const s of [".qs .qh", ".th-qnext button", ".tray button"]) await click(s)(p), await sleep(200); }],
    ["thread:terminal", thread(steps), TH, terminal, (v) => v.id !== "phone"],
    ["thread:live-terminal", thread(live), TH, terminal, (v) => v.id !== "phone"],
    ["thread:keys", thread(live), TH, keys, handheld],
    ["thread:new-keys", thread(empty), "!!document.querySelector('.th>.desk[data-desk=new]')", keys, handheld],
    ["thread:empty", thread(empty), "!!document.querySelector('.th>.desk[data-desk=new]')"],
    ["thread:find", thread(steps), TH, find],
    ["thread:scrolled", thread(steps), TH, async (p) => { await p.evaluate(`(() => { const s = document.querySelector('.th .msgs'); s.dispatchEvent(new WheelEvent('wheel', { deltaY: -600, bubbles: true })); s.scrollTop -= 900; })()`); await sleep(500); }],
    ["new-discussion", { project, screen: { kind: "new" } }, "!!document.querySelector('.th.fresh')"],
    ["home", { project: null, screen: { kind: "none" } }, "!!document.querySelector('.home-th, .main')"],
    ["project", { project, screen: { kind: "none" } }, "!!document.querySelector('.app.r27>:is(.main,.th)')"],
    ["inbox", { project: null, screen: { kind: "needs" } }, MAIN],
    ...(ask ? [["ask", { project, screen: { kind: "needs", ask } }, MAIN]] : []),
    ...(outcome ? [["outcome", { project: outcome.project ?? project, screen: { kind: "outcome", id: outcome.id } }, MAIN]] : []),
    ...(contact ? [["chat", { project: null, screen: { kind: "chat", channel: "iMessage", contact } }, "!!document.querySelector('.s10k')"]] : []),
    ["wiki", { project, screen: { kind: "wiki" } }, MAIN],
    ["roles", { project, screen: { kind: "roles" } }, MAIN],
    ["board", { project, screen: { kind: "board" } }, MAIN],
    ["files", { project: null, screen: { kind: "files" } }, MAIN],
    ["assistant", { project: null, screen: { kind: "assistant" } }, MAIN],
    ["in-app", { project: null, screen: { kind: "in-app" } }, "!!document.querySelector('.iac, .main')"],
    ["settings", { project: null, screen: { kind: "settings-page", area: "general" } }, "!!document.querySelector('.us-page, .db, .psb, .main')"],
    // Every area, and a project's own settings: what most of the later screens' sheets are for (`src/design/late.ts`).
    ...["models", "skills", "integrations", "memory", "vault", "voice", "places", "devices", "notifications", "updates"].map((area) => [`settings:${area}`, { project: null, screen: { kind: "settings-page", area } }, "!!document.querySelector('.us-page')"]),
    ["settings:project", { project: null, screen: { kind: "settings-page", area: "projects", path: [project] } }, "!!document.querySelector('.pjp, .us-page')"],
    ...(demo.file ? [["file", { project: demo.file.project, screen: { kind: "deliverable", id: demo.file.deliverable } }, "!!document.querySelector('.dlv')"]] : []),
    // Right to left: every mark that points somewhere, turned.
    ...[["thread:steps", thread(steps), TH], ["thread:run", thread(run), TH, click(".th .btw .fold.wk")], ["home", { project: null, screen: { kind: "none" } }, "!!document.querySelector('.home-th, .main')"], ["inbox", { project: null, screen: { kind: "needs" } }, MAIN], ["board", { project, screen: { kind: "board" } }, MAIN], ["wiki", { project, screen: { kind: "wiki" } }, MAIN], ["files", { project: null, screen: { kind: "files" } }, MAIN], ["settings", { project: null, screen: { kind: "settings-page", area: "general" } }, MAIN], ["places", { project: null, screen: { kind: "settings-page", area: "places" } }, MAIN], ...(demo.file ? [["file", { project: demo.file.project, screen: { kind: "deliverable", id: demo.file.deliverable } }, "!!document.querySelector('.dlv')"]] : [])].map(([n, place, ready, act]) => [
      `rtl:${n}`,
      place,
      ready,
      async (page) => {
        await act?.(page);
        await page.evaluate("(document.documentElement.dir = 'rtl', true)");
        await sleep(300);
        if (!(await page.evaluate(`[...document.querySelectorAll('svg:has(> use:is([href="#i-chev"], [href="#i-back"], [href="#i-forward"], [href="#i-arrow-l"], [href="#bi-back"]))')].some((s) => getComputedStyle(s).scale !== 'none')`))) return "no mark turned";
      },
    ]),
    // The seeded threads: asks, helpers, cards, plans, failures.
    ...all.filter((t) => !/^Parity /.test(String(t.title))).slice(0, 14).map((t) => [`seeded:${t.title}`, thread(t.id), "!!document.querySelector('.th.pane')"]),
  ].filter(([n]) => n.includes(ONLY));
  const browser = await pw[ENGINE].launch(ENGINE === "chromium" && process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const report = { engine: ENGINE, states: 0, compared: 0, moving: 0, held: 0, told: 0, faint: 0, retaken: 0, failed: [], skipped: [] };
  try {
    for (const view of VIEWS) {
      for (const mode of MODES) {
        const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height }, hasTouch: view.coarse, isMobile: view.coarse && ENGINE !== "firefox", colorScheme: mode === "ink" ? "dark" : "light", reducedMotion: "reduce" });
        await ctx.addInitScript("globalThis.__PILL_TEST__ = true;");
        for (const [name, place, ready, act, on] of states) {
          if (on && !on(view)) continue;
          const where = `${ENGINE} ${view.id} ${mode} ${name}`;
          const page = await ctx.newPage();
          try {
            await page.goto(`http://127.0.0.1:${demo.port}/?mode=${mode}`);
            await page.waitForFunction("typeof __pill !== 'undefined' && !!document.querySelector('.app.r27')", null, { timeout: 60_000 });
            await page.evaluate(`(document.documentElement.dataset.mode = ${J(mode)}, document.querySelector('.scr.app').dataset.mode = ${J(mode)}, __pill.go(${J(place)}), true)`);
            await page.waitForFunction(ready, null, { timeout: 25_000 });
            await sleep(900);
            const why = act ? await act(page) : null;
            if (typeof why === "string") report.skipped.push(`${where}: ${why}`);
            await sleep(350);
            await page.evaluate(TOOLS);
            await page.evaluate("__parity.use(false)");
            // The styles, all of them, on the one DOM: new, base, new.
            // What differs is read again a moment later: a demo that changes just then (a row of Home gaining its line)
            // looks like a style once, never each time.
            let r;
            for (let go = 0; go < 3; go++) {
              if (go) report.retaken++, await sleep(1500);
              r = await page.evaluate("(async () => { const P = __parity; const a = P.read(); await P.use(true); const b = P.read(); await P.use(false); const a2 = P.read(); return P.diff(a, b, a2); })()");
              if (!r.n) break;
            }
            report.states++, (report.compared += r.compared), (report.moving += r.moving), (report.held += r.held), (report.told += r.told);
            if (r.n) report.failed.push({ where, n: r.n, diffs: r.diffs }), console.log(`${where} DIFFERS ${J(r.diffs).slice(0, 700)}`);
            // The words selected (Find's marks stay under them), and the screen's pixels.
            const shot = async () => `data:image/png;base64,${(await page.screenshot({ animations: "disabled", caret: "hide" })).toString("base64")}`;
            const shots = async (tag) => {
              // WebKit now and then draws one picture with nothing selected, on either build: a difference is taken
              // again, the words selected afresh, and only one that is there every time is the styles'.
              let a, b, px;
              for (let go = 0; go < 3; go++) {
                if (go) {
                  report.retaken++;
                  if (tag === "selected") await page.evaluate("__parity.selectAll()");
                  await sleep(300);
                }
                a = await shot();
                await page.evaluate("__parity.use(true)");
                b = await shot();
                await page.evaluate("__parity.use(false)");
                px = await page.evaluate(([x, y, z]) => __parity.pixels([x, y, z]), [a, b, await shot()]);
                if (!px.differ) break;
              }
              report.faint += px.faint;
              if (px.differ) report.failed.push({ where: `${where} ${tag}`, pixels: px });
              if (SHOTS && (px.differ || /steps$|find|chat|keys|edited$/.test(name))) for (const [w, u] of [["new", a], ["base", b]]) writeFileSync(join(SHOTS, `${where} ${tag} ${w}.png`.replace(/[^\w.-]+/g, "_")), Buffer.from(u.split(",")[1], "base64"));
              return px;
            };
            const drawn = await shots("drawn");
            const words = await page.evaluate("__parity.selectAll()");
            const picked = await shots("selected");
            process.stdout.write(`${where}: ${r.compared} elements, ${r.n} differ, ${r.moving} moving; ${words} characters; pixels drawn ${drawn.differ}/${drawn.moving}, selected ${picked.differ}/${picked.moving}\n`);
          } catch (e) {
            report.failed.push({ where, error: String(e?.message ?? e).slice(0, 300) });
            console.log(`${where}: ${String(e?.message ?? e).slice(0, 200)}`);
          } finally {
            await page.close().catch(() => {});
          }
        }
        await ctx.close();
        writeFileSync(OUT, J(report, null, 1));
      }
    }
  } finally {
    await browser.close();
    demo.demo.kill("SIGTERM");
  }
  writeFileSync(OUT, J(report, null, 1));
  console.log(`PARITY ${ENGINE}: ${report.states} screens, ${report.compared} elements, ${report.failed.length} failed; ${report.moving} left out as the page moving; ${report.held} the composer's room no longer said on the pane; ${report.told} told their marks don't turn; ${report.faint} pixels a shade apart; ${report.retaken} readings taken again; ${report.skipped.length} states not reached`);
  for (const s of report.skipped) console.log("NOT REACHED", s);
  for (const f of report.failed.slice(0, 40)) console.log("DIFF", J(f).slice(0, 1500));
  process.exit(report.failed.length || !report.states ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
