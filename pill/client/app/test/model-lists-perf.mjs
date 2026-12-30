// Settings' long lists of models in a browser: 460 on a provider's page and on pill-router's, 200 on a harness's (the most
// one provider serves), 150 on one on several sources. Only the rows near the screen are on the page, no frame of a scroll shows a bare spacer, the row
// being read stays put as rows are met from below, an open editor and the keyboard's place outlive a scroll away, a
// switch redraws its own row alone; and how long each thing takes. On a real hub (demo/run.mjs) with stand-in providers.
//
//   CHROME=… node test/model-lists-perf.mjs <folder> [--dist <built app>] [--measure] [--against <facts.json>] [--slow 4] [--only desktop]
//
// --measure: times and facts alone, nothing held to (an app built before the lists were windowed). --against: the rows on
// screen stand where that run's facts.json has them. --only: one size. Writes <folder>/*.png and facts.json; exits 1 when a check failed.

import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { openApp } from "./browser.mjs";
import { long, routerStandIn, standIns } from "./provider-stand-in.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const arg = (name) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : "");
const out = resolve(process.argv[2] ?? "shots/model-lists");
const MEASURE = process.argv.includes("--measure");
const SLOW = Number(arg("slow")) || 1;
const against = arg("against") ? JSON.parse(readFileSync(arg("against"), "utf8")) : null;
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MOST = 45;
const N = 460;
const DESK = { name: "desktop", width: 1440, height: 900 };
const TABLET = { name: "tablet", width: 834, height: 1194, finger: true };
const PHONE = { name: "phone", width: 390, height: 844, finger: true };
const KEYS = { name: "phone-keyboard", width: 390, height: 460, finger: true };
const failures = [];
const times = {};
const facts = {};
const ok = (what, yes) => {
  console.log(`${yes ? "ok  " : MEASURE ? "--  " : "FAIL"} ${what}`);
  if (!yes && !MEASURE) failures.push(what);
};

/** What the page is asked, put there once a page load. */
const KIT = `(() => {
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const two = async () => { await frame(); await frame(); };
  const rows = () => [...document.querySelectorAll('.us-page li[data-model]')];
  const pane = () => { for (let e = document.querySelector('.us-page li[data-model]')?.parentElement; e; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1) return e; return document.scrollingElement; };
  /** How much of the screen is a bare spacer (px). */
  const bare = () => { const p = pane().getBoundingClientRect(); return Math.max(0, ...[...document.querySelectorAll('.us-page .acx-vpad')].map((e) => { const b = e.getBoundingClientRect(); return Math.min(b.bottom, p.bottom, innerHeight) - Math.max(b.top, p.top, 0); })); };
  const place = (key) => document.querySelector('.us-page li[data-model="' + CSS.escape(key) + '"]')?.getBoundingClientRect().top;
  const shown = () => rows().filter((e) => { const b = e.getBoundingClientRect(); return b.bottom > 60 && b.top < innerHeight; }).map((e) => { const b = e.getBoundingClientRect(); const s = e.querySelector('[role=switch]').getBoundingClientRect(); return [e.dataset.model, b.top, b.left, b.width, b.height, s.right, s.top].map((v) => typeof v === 'number' ? Math.round(v * 10) / 10 : v); });
  /** Scrolled \`by\` a frame until \`to\`: the most rows on the page, the barest frame, the frames' times, the biggest jump of a row beyond the scroll. */
  const scroll = async (by, to, most = 4000) => {
    const p = pane(); let [max, blank, jump] = [0, 0, 0]; const took = []; let t = performance.now();
    for (let i = 0; i < most; i++) {
      if (by > 0 ? p.scrollTop >= to - 1 : p.scrollTop <= to + 1) break;
      const was = p.scrollTop;
      const at = new Map(rows().map((e) => [e.dataset.model, e.getBoundingClientRect().top]));
      p.scrollTop = by > 0 ? Math.min(was + by, to) : Math.max(was + by, to);
      const moved = p.scrollTop - was;
      if (!moved) break;
      await two();
      const now = performance.now(); took.push((now - t) / 2); t = now;
      for (const e of rows()) { const b = e.getBoundingClientRect(); if (at.has(e.dataset.model) && b.bottom > 0 && b.top < innerHeight) jump = Math.max(jump, Math.abs(at.get(e.dataset.model) - moved - b.top)); }
      max = Math.max(max, rows().length); blank = Math.max(blank, bare());
    }
    took.sort((a, b) => a - b);
    return { max, blank, jump, frames: took.length, median: took[took.length >> 1], p95: took[Math.floor(took.length * 0.95)], slowest: took.at(-1), end: p.scrollTop };
  };
  window.__k = { frame, two, rows, pane, bare, place, shown, scroll };
  return true;
})()`;

async function world(features, run) {
  const stand = await standIns();
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: features, PILL_MODELS_DEV_URL: stand.dev });
  const app = await openApp({ bare: true, width: 1440, height: 900, hover: true, scale: 2, webgl: true, quiet: true, listen: true, stallMs: 120_000, dist: arg("dist") });
  const hub = async (name, args) => {
    const { stdout } = await promisify(execFile)(HUB, ["cmd", name, J(args), "--data", app.hub], { timeout: 120_000 }).catch((e) => ({ stdout: J({ ok: false, why: `${e.stderr || e.stdout || e.message}` }) }));
    const got = JSON.parse(stdout);
    if (got.ok === false) throw new Error(`${name}: ${J(got).slice(0, 500)}`);
  };
  const rows = (kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", app.hub], { maxBuffer: 1 << 28 }).toString()).result.map((r) => r.row);
  const w = {
    app, hub, rows, stand,
    settle: async (what, yes) => {
      for (let i = 0; i < 150; i++) {
        if (yes()) return;
        await wait(200);
      }
      throw new Error(`never settled: ${what}`);
    },
    d: DESK, theme: "dark",
    async frame(d, theme = w.theme) {
      Object.assign(w, { d, theme });
      await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 2, mobile: d.width <= 600 });
      await app.send("Emulation.setTouchEmulationEnabled", d.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
      const m = (name, value) => ({ name, value });
      await app.send("Emulation.setEmulatedMedia", { features: [...(d.finger ? [m("hover", "none"), m("pointer", "coarse"), m("any-hover", "none"), m("any-pointer", "coarse")] : [m("hover", "hover"), m("pointer", "fine")]), m("prefers-reduced-motion", "reduce")] });
    },
    async open(hash, ready) {
      await app.send("Page.navigate", { url: "about:blank" });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${w.theme === "light" ? "paper" : "ink"}${hash}` });
      await app.until(`typeof __pill !== 'undefined' && !!(${ready})`, 60_000);
      await app.run(`document.fonts.ready.then(() => true)`);
      await app.run(KIT);
      await wait(700);
    },
    async shot(name) {
      await wait(350);
      writeFileSync(join(out, `${name}-${w.d.name}-${w.theme}.png`), Buffer.from((await app.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
    },
    time(what, ms) {
      (times[`${what}, ${w.d.name}`] ??= []).push(Math.round(ms * 10) / 10);
    },
    /** The rows on screen, against the other run's. */
    async same(what) {
      const key = `${what} ${w.d.name} ${w.theme}`;
      facts[key] = await app.run(`__k.shown()`);
      if (!against) return;
      // "Checked just now" and "1 min ago" may wrap apart over the list and move all of it: said, and the rows on both
      // screens held to where they stand to each other.
      const both = (a, b) => a.filter(([k]) => b.some(([o]) => o === k));
      const from = (l) => l.map(([k, top, left, width, height, right, sw]) => [k, Math.round((top - l[0][1]) * 10) / 10, left, width, height, right, Math.round((sw - top) * 10) / 10]);
      const [was, now] = [both(against[key] ?? [], facts[key]), both(facts[key], against[key] ?? [])];
      const by = was.length ? Math.round((now[0][1] - was[0][1]) * 10) / 10 : 0;
      const as = was.length >= facts[key].length - 1 && J(from(was)) === J(from(now));
      ok(`${key}: ${now.length} of the ${facts[key].length} rows on screen stand as before${by ? ` (the whole list ${by} px from there)` : ""}`, as);
      if (!as) console.log(`     was ${J(against[key])?.slice(0, 500)}\n     now ${J(facts[key]).slice(0, 500)}`);
    },
  };
  try {
    await run(w);
    const errors = (app.said ?? []).filter((s) => s.level === "error" || /ResizeObserver/.test(s.text ?? "")).map((s) => s.text);
    ok(`the page said no error (${errors.slice(0, 3).join(" | ")})`, !errors.length);
  } catch (e) {
    writeFileSync(join(out, `failed-${w.d.name}-${w.theme}.png`), Buffer.from((await app.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
    failures.push(`${w.d.name} ${w.theme}: ${e.stack}`);
    console.log(`FAIL ${w.d.name} ${w.theme}: ${e.stack}`);
  } finally {
    await app.close();
    stand.close();
  }
}

const PROVIDER = "#/settings/models/provider/OpenRouter";
const some = `document.querySelector('.us-page li[data-model]')`;
const run = (w, f, ...a) => w.app.run(`(${f})(${a.map((x) => J(x)).join(", ")})`);

/** A provider's page of 460: the whole of it. */
async function provider(w) {
  const { app } = w;
  const say = `${w.d.name} ${w.theme}`;
  await w.open("#/settings/models", `document.querySelector('[data-provider="OpenRouter"]')`);
  if (SLOW > 1) await app.send("Emulation.setCPUThrottlingRate", { rate: SLOW });
  const opened = await run(w, async (hash) => { const t = performance.now(); location.hash = hash; while (!document.querySelector(".us-page li[data-model]")) await __k.frame(); await __k.two(); return performance.now() - t; }, PROVIDER);
  w.time("open the page", opened);
  await wait(900);
  const first = await run(w, () => ({ rows: __k.rows().length, bare: __k.bare(), said: document.querySelector(".us-page .u-set-note")?.textContent, set: __k.rows()[0].getAttribute("aria-setsize") }));
  ok(`${say}: ${first.rows} rows on the page as it opens`, first.rows <= MOST && first.rows >= 8 && first.bare <= 0);
  ok(`${say}: it says how many there are (${first.said}; ${first.set})`, / of 460 on/.test(first.said) && first.set === "460");
  await w.same("top");
  await w.shot("provider-top");

  // Down to the end, a flick's pace; then the end itself.
  const down = await run(w, () => __k.scroll(160, 1e9));
  w.time("a frame of a scroll (p95)", down.p95);
  w.time("a frame of a scroll (slowest)", down.slowest);
  ok(`${say}: scrolled to the end, ${down.max} rows at most, nothing bare, nothing jumped (${J(down)})`, down.max <= MOST && down.blank <= 0 && down.jump < 1.5);
  await wait(500);
  const end = await run(w, () => { const last = __k.rows().at(-1), add = document.querySelector(".us-page .acx-addrow"); const a = add.getBoundingClientRect(); return { gap: a.top - last.getBoundingClientRect().bottom, line: getComputedStyle(add).borderTopWidth, seen: a.top < innerHeight && a.bottom > 0, field: !!add.querySelector("input") }; });
  ok(`${say}: Add a model is right under the last row (${J(end)})`, Math.abs(end.gap) < 1 && end.field);
  await run(w, () => void document.querySelector(".us-page .acx-addrow").scrollIntoView({ block: "center" }));
  await wait(500);
  ok(`${say}: and in sight`, await run(w, () => { const b = document.querySelector(".us-page .acx-addrow").getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; }));
  await w.same("end");
  await w.shot("provider-end");

  // Fresh, jumped to the middle: no row over it was ever measured, and it is read upwards from there.
  await w.open(PROVIDER, some);
  const middle = await run(w, async () => { const p = __k.pane(), to = Math.round(p.scrollHeight * 0.6); p.scrollTop = to; await __k.two(); const [key, at] = __k.shown()[2]; let moved = 0; for (let i = 0; i < 60; i++) { await __k.frame(); moved = Math.max(moved, Math.abs(__k.place(key) - at)); } return { rows: __k.rows().length, bare: __k.bare(), moved, off: Math.abs(p.scrollTop - to) / p.scrollHeight }; });
  // The rows stay put; how far down the page that is comes out as they are measured, not as guessed.
  ok(`${say}: jumped to the middle, the rows there stay, nothing bare (${J(middle)})`, middle.rows <= MOST && middle.bare <= 0 && middle.moved < 1.5 && middle.off < 0.1);
  await w.shot("provider-middle");
  const up = await run(w, async () => { const p = __k.pane(); return __k.scroll(-90, p.scrollTop - 5000); });
  ok(`${say}: read upwards over rows never drawn before, none jumped (${J(up)})`, up.jump < 1.5 && up.blank <= 0 && up.max <= MOST);
  const still = await run(w, async () => { const row = __k.shown()[2][0]; const at = __k.place(row); let off = 0; const t = performance.now(); while (performance.now() - t < 900) { await __k.frame(); off = Math.max(off, Math.abs(__k.place(row) - at)); } return off; });
  ok(`${say}: and at rest nothing moves (${still})`, still < 1.5);
  const top = await run(w, async () => { const r = await __k.scroll(-240, 0); await __k.two(); return { ...r, over: document.querySelector(".us-page .acx-ml").firstElementChild.dataset.model ?? "" }; });
  ok(`${say}: back at the top the first row is first (${J(top)})`, !!top.over && top.blank <= 0);

  // A switch in the middle of it: itself alone.
  await run(w, async () => { const p = __k.pane(); p.scrollTop = 6000; await __k.two(); });
  await wait(500);
  const pressed = await run(w, async () => {
    const row = __k.rows().find((e) => e.getBoundingClientRect().top > innerHeight / 3);
    const s = row.querySelector("[role=switch]"), was = s.getAttribute("aria-checked"), at = row.getBoundingClientRect().top;
    const others = new Set(), what = {};
    const o = new MutationObserver((l) => l.forEach((m) => { const li = (m.target.closest ? m.target : m.target.parentElement)?.closest("li[data-model]"); if (!li || li === row) return; others.add(li.dataset.model); const k = `${m.type} ${m.attributeName ?? ""} ${m.target.nodeName}.${m.target.className ?? ""}`; what[k] = (what[k] ?? 0) + 1; }));
    o.observe(document.querySelector(".us-page .acx-ml"), { subtree: true, childList: true, attributes: true, characterData: true });
    const t = performance.now(); s.click(); await __k.frame(); const flipped = s.getAttribute("aria-checked") !== was; await __k.frame(); const ms = performance.now() - t;
    let moved = 0; for (let i = 0; i < 60; i++) { await __k.frame(); moved = Math.max(moved, Math.abs(row.getBoundingClientRect().top - at)); }
    o.disconnect();
    return { key: row.dataset.model, ms, flipped, moved, others: others.size, what, on: was !== "true" };
  });
  w.time("press a switch", pressed.ms);
  ok(`${say}: a switch pressed moves at once, in place, no other row touched (${J(pressed)})`, pressed.flipped && pressed.moved < 1.5 && !pressed.others);
  await w.settle("the switch at the hub", () => !!w.rows("account").find((a) => a.name === "OpenRouter").catalog.models[pressed.key].enabled === pressed.on);

  // Its editor, open and typed in, outlives a scroll away and back.
  const editing = await run(w, async (key) => {
    const row = () => document.querySelector(`.us-page li[data-model="${CSS.escape(key)}"]`);
    row().querySelector("button[aria-expanded]").click();
    await __k.two();
    const field = row().querySelector(".acx-edit input:not([type=checkbox])");
    field.focus();
    field.value = "123456";
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await __k.two();
    return { open: !!field, ring: row().querySelector("button[aria-expanded]").getAttribute("aria-expanded") };
  }, pressed.key);
  ok(`${say}: an editor opens in the middle of the list (${J(editing)})`, editing.open && editing.ring === "true");
  await w.shot("provider-editor");
  const kept = await run(w, async (key) => {
    const p = __k.pane(), from = p.scrollTop, field = document.querySelector(".us-page .acx-edit input:not([type=checkbox])");
    p.scrollTop = from + 9000; for (let i = 0; i < 6; i++) await __k.frame();
    const away = { rows: __k.rows().length, bare: __k.bare(), focus: document.activeElement === field };
    p.scrollTop = from; for (let i = 0; i < 6; i++) await __k.frame();
    const now = document.querySelector(".us-page .acx-edit input:not([type=checkbox])");
    const after = { same: now === field, value: now?.value, focus: document.activeElement === field };
    document.querySelector(`.us-page li[data-model="${CSS.escape(key)}"] button[aria-expanded]`).click();
    return { away, after };
  }, pressed.key);
  ok(`${say}: scrolled away and back it is as it was left (${J(kept)})`, kept.after.same && kept.after.value === "123456" && kept.away.focus && kept.after.focus && kept.away.rows <= MOST && kept.away.bare <= 0);

  // The search, a letter each 40 ms, on a phone with its keyboard up.
  if (w.d === PHONE) await w.frame(KEYS);
  await run(w, async () => { __k.pane().scrollTop = 0; await __k.two(); document.querySelector(".us-page input[type=search]").focus(); });
  await run(w, () => { window.__f = { worst: 0, on: true }; let t = performance.now(); const tick = () => { const n = performance.now(); __f.worst = Math.max(__f.worst, n - t); t = n; if (__f.on) requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
  let echo = true;
  for (const [i, c] of [..."juniper-3"].entries()) {
    await app.send("Input.insertText", { text: c });
    echo &&= (await app.run(`document.querySelector('.us-page input[type=search]').value`)) === "juniper-3".slice(0, i + 1);
    await wait(40);
  }
  const want = long().filter((m) => m.includes("juniper-3")).length;
  await app.until(`__k.rows().length === ${want}`, 5000).catch(() => {});
  const typed = await run(w, () => ((__f.on = false), { worst: __f.worst, rows: __k.rows().length, pads: document.querySelectorAll(".us-page .acx-vpad").length }));
  w.time("the slowest frame as nine letters are typed", typed.worst);
  ok(`${say}: searched, ${typed.rows} of ${want} found, each letter shown as typed`, typed.rows === want && !typed.pads && echo);
  await w.same("found");
  await w.shot("provider-search");
  const cleared = await run(w, async () => { const f = document.querySelector(".us-page input[type=search]"); const t = performance.now(); f.value = ""; f.dispatchEvent(new InputEvent("input", { bubbles: true })); await __k.two(); return { ms: performance.now() - t, rows: __k.rows().length, bare: __k.bare() }; });
  w.time("clear the search", cleared.ms);
  ok(`${say}: cleared, the list is back at once (${J(cleared)})`, cleared.rows >= 8 && cleared.rows <= MOST && cleared.bare <= 0);
  await run(w, () => { const f = document.querySelector(".us-page input[type=search]"); f.value = "no such model"; f.dispatchEvent(new InputEvent("input", { bubbles: true })); });
  await wait(300);
  ok(`${say}: nothing found is said so`, await run(w, () => !__k.rows().length && /No model called/.test(document.querySelector(".us-page").innerText)));
  if (w.d === KEYS) await w.frame(PHONE);
  if (SLOW > 1) await app.send("Emulation.setCPUThrottlingRate", { rate: 1 });
}

/** Another of the lists: as it opens, and through to its end. */
async function other(w, name, hash, n) {
  await w.open(hash, `document.querySelectorAll('.us-page li[data-model]').length > 8`);
  await run(w, () => void __k.rows()[0].scrollIntoView({ block: "center" }));
  await wait(500);
  await w.same(name);
  await w.shot(name);
  const down = await run(w, () => __k.scroll(160, 1e9));
  const n0 = await run(w, () => __k.rows().at(-1).getAttribute("aria-setsize"));
  ok(`${name} ${w.d.name} ${w.theme}: long enough to be windowed (${n0})`, Number(n0) === n);
  ok(`${name} ${w.d.name} ${w.theme}, ${n} models: ${down.max} rows at most, nothing bare, nothing jumped (${J(down)})`, down.max <= MOST && down.blank <= 0 && down.jump < 1.5);
  if (MEASURE) return;
  // At its very end, the window made another size and back: each row wraps anew, and the end of the scroll moves by itself.
  const d = w.d;
  for (const to of [d === PHONE ? TABLET : PHONE, d]) {
    await w.frame(to);
    await wait(900);
    const at = await run(w, async () => {
      __k.pane().scrollTop = 1e9;
      for (let i = 0; i < 60; i++) await __k.frame();
      let redrawn = 0;
      const o = new MutationObserver((l) => (redrawn += l.length));
      o.observe(__k.rows()[0].parentElement, { subtree: true, childList: true, attributes: true });
      for (let i = 0; i < 30; i++) await __k.frame();
      o.disconnect();
      const last = __k.rows().at(-1);
      return { rows: __k.rows().length, bare: __k.bare(), redrawn, last: last.getAttribute("aria-posinset"), seen: last.getBoundingClientRect().top < innerHeight };
    });
    ok(`${name} ${d.name} ${w.theme}: at its end and made ${to.name} size, it comes to rest there (${J(at)})`, at.rows <= MOST && at.bare <= 0 && !at.redrawn && at.last === `${n}` && at.seen);
  }
}

const provided = (w, name, on, harnesses) => w.hub("api_provider.add", { name, label: name, preset: "custom", base_url: w.stand.url("long"), wire: "openai_compatible", models: Object.fromEntries(long().slice(0, on).map((m) => [m, ""])), harnesses, verify: true, key: "demo-key" });
const listedAll = (w, name) => () => Object.keys(w.rows("account").find((a) => a.name === name)?.catalog?.models ?? {}).length === N;
const EACH = [DESK, TABLET, PHONE].filter((d) => !arg("only") || d.name === arg("only")).flatMap((d) => ["dark", "light"].map((theme) => [d, theme]));

await world("provider_model_picker", async (w) => {
  const router = await routerStandIn(long());
  try {
    await w.hub("harness.add", { name: "pi", version: "latest" });
    await provided(w, "OpenRouter", 12, ["pi"]);
    await w.settle("460 listed", listedAll(w, "OpenRouter"));
    // Rows of three heights: some with what the model can do on a line of its own.
    for (const m of long().filter((_, i) => i % 23 === 5)) await w.hub("account.set_model", { account: "OpenRouter", model: m, caps: { supports_tools: true, supports_reasoning: true, supports_vision: true, context_window: 200000 } });
    await w.hub("harness.set_auth", { harness: "pi", mode: "api", provider: "OpenRouter" });
    for (const [d, theme] of EACH) {
      await w.frame(d, theme);
      await provider(w);
    }
    await w.hub("pill_router.connect", { url: router.url });
    await w.settle("pill-router synced", () => Object.keys(w.rows("workspace")[0]?.pill_router?.models ?? {}).length === N);
    for (const [d, theme] of EACH) {
      await w.frame(d, theme);
      await other(w, "router", "#/settings/models/provider/router", N);
    }
  } finally {
    router.close();
  }
});
// A harness's page lists those turned on, which a provider serves at most 200 of.
for (const [name, features, on] of [["harness", "provider_model_picker", 200], ["sources", "provider_model_picker,multi_source_harnesses", 150]])
  await world(features, async (w) => {
    await w.hub("harness.add", { name: "pi", version: "latest" });
    await provided(w, "OpenRouter", on, ["pi"]);
    await w.settle("460 listed", listedAll(w, "OpenRouter"));
    await w.hub("harness.set_auth", { harness: "pi", mode: "api", provider: "OpenRouter" });
    for (const [d, theme] of EACH) {
      await w.frame(d, theme);
      await other(w, name, "#/settings/models/pi", on);
    }
  });

writeFileSync(join(out, "facts.json"), J(facts, null, 1));
writeFileSync(join(out, "times.json"), J(times, null, 1));
console.log(`times in ms (Dark, Light)${SLOW > 1 ? `, the processor ${SLOW} times slower` : ""}:`);
for (const [what, ms] of Object.entries(times)) console.log(`  ${what}: ${ms.join(", ")}`);
console.log(failures.length ? `${failures.length} failed` : "all held");
process.exit(failures.length ? 1 : 0);
