// Pictures of the guide's polish follow-ups (itm_01MAFJ86T9K0STDED48476T26Z), each checked as it is taken, and each
// measured twice on the same page: as the app draws it, then with this change's rules taken back out of the page's own
// stylesheets (`REVERT`), so every number has its before beside it.
//   1. pill-router's row on the Harnesses step, not connected: its name and status centred on its icon and Connect
//      under a finger too (a finger's 44 on a plain block left its two lines at the box's top).
//   2. The API provider picker in a harness panel, on both steps: the cue (or the way-in control) 12 over the picker,
//      the picker as far over Add a provider as on the Agent step, the Harnesses step as the Agent step.
//   3. A provider is named one way everywhere: the harness's row, its off cue and its picker, `OpenRouter (Acme)` where
//      two share a label, in the guide and in Settings (Models, the harness's page, pill-router's connect and own page).
// Desktop 1440x900 with a mouse, tablet 834x1194 and phone 390x844 with a finger, Ink and Paper. A bare demo hub of
// its own (demo/run.mjs), Codex alone, taken through six states: no provider at all; on Acme (labelled OpenRouter,
// beside OpenRouter itself) switched off; on its own account, not signed in, API provider pressed; on Acme, on and
// checked (a stand-in provider answers), its Connection row under the picker; pill-router connected beside it; and on a provider with a long name of its own,
// off, its row on Settings' Models said whole (measured with that rule taken out too: cut on a phone).
//
// CHROME=… node test/onboarding-polish-followups-shots.mjs <folder>
// Writes <folder>/*.png, manifest.json and manifest.md; exits 1 when a check failed.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const J = JSON.stringify;
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const settle = async (ok, tries = 100) => {
  for (let i = 0; i < tries && !ok(); i++) await wait(100);
  return ok();
};
const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub], { stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 }).toString());
  } catch (e) {
    return { ok: false, error: `${e.stdout ?? ""}${e.stderr ?? ""}`.trim() };
  }
};

/** `cmd`, leaving this process free to answer the hub: a check calls the stand-ins below. */
const cmdWhile = (hub, name, args) =>
  new Promise((done) => execFile(HUB, ["cmd", name, J(args), "--data", hub], { timeout: 60_000 }, (e, stdout, stderr) => done(e ? { ok: false, error: `${stdout}${stderr}`.trim() } : JSON.parse(stdout))));
/** Stand-ins: an API provider listing its one model, and pill-router's `/v1/capabilities` (pill-router.test.mjs). */
const standIn = (answer) =>
  new Promise((done) => {
    const server = createServer((req, res) => {
      const body = answer(req.url ?? "");
      res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
      res.end(J(body ?? {}));
    });
    server.listen(0, "127.0.0.1", () => done({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
  });
const provider = await standIn((url) => (/\/models(\?|$)/.test(url) ? { object: "list", data: [{ id: "openai/gpt-6-sol" }] } : null));
const router = await standIn((url) =>
  url === "/v1/capabilities"
    ? { service: "pill-router", version: "0.2.0", auth: { data_plane_protected: false }, grant_brokers: { antigravity: { available: false } }, models: [{ id: "gpt-6-sol", wires: ["openai_responses", "openai_chat"], recommended_harnesses: ["codex"] }] }
    : null,
);

const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });

const VIEWPORTS = [
  { name: "1440x900", width: 1440, height: 900, finger: false },
  { name: "834x1194-coarse", width: 834, height: 1194, finger: true },
  { name: "390x844-coarse", width: 390, height: 844, finger: true },
];
const MODES = ["ink", "paper"];
const emulate = async (app, vp) => {
  await app.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: 2, mobile: vp.width <= 600 });
  await app.send("Emulation.setTouchEmulationEnabled", vp.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
};
const media = (app, vp) =>
  app.send("Emulation.setEmulatedMedia", {
    features: vp.finger
      ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }]
      : [{ name: "hover", value: "hover" }, { name: "pointer", value: "fine" }],
  });

// ---------------------------------------------------------------- before: this change's rules out of the page again

const norm = (s) => s.replace(/\s*([>+~,()])\s*/g, "$1").replace(/\s+/g, " ").trim();
/** Rules this change adds: taken out. */
const ADDED = [".onb .onb-pr>.onb-hb", ".onb .onb-real>.onb-seg+.stk:has(>.hx-api)"].map(norm);
/** Rules this change widens: their selector as it was. */
const SWAPPED = [
  [".onb .onb-real .hx-api>.acx-rows>li:first-child>.u-row", ".onb .onb-ck .hx-api>.acx-rows>li:first-child>.u-row"],
  [".onb .onb-real .hx-api>.acx-rows>li:last-child>.u-row", ".onb .onb-ck .hx-api>.acx-rows>li:last-child>.u-row"],
  [".onb .onb-real .hx-api>.u-set-none", ".onb .onb-ck .hx-api>.u-set-none"],
  [".onb .onb-ck .sub.onb-hx>.onb-real>:is(.onb-pra,.onb-prst,.onb-prst+.stk,.onb-seg+.stk,.onb-prf,.acx-add)", ".onb .onb-ck .sub.onb-hx>.onb-real>:is(.onb-pra,.onb-prst,.onb-prst+.stk,.onb-prf,.acx-add)"],
].map(([a, b]) => [norm(a), b]);
const REVERT = `(() => {
  const norm = ${norm.toString()};
  const split = (sel) => { const out = []; let d = 0, cur = ''; for (const ch of sel) { if (ch === '(') d++; if (ch === ')') d--; if (ch === ',' && !d) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out.map((s) => s.trim()); };
  const ADDED = new Set(${J(ADDED)});
  const SWAPPED = new Map(${J(SWAPPED)});
  const done = { removed: [], swapped: [] };
  const walk = (list) => {
    for (let i = list.cssRules.length - 1; i >= 0; i--) {
      const r = list.cssRules[i];
      if (r.cssRules && !(r instanceof CSSStyleRule)) { walk(r); continue; }
      if (!(r instanceof CSSStyleRule)) continue;
      const parts = split(r.selectorText);
      const keep = [];
      for (const p of parts) {
        const n = norm(p);
        if (ADDED.has(n)) done.removed.push(n);
        else if (SWAPPED.has(n)) { done.swapped.push(n); keep.push(SWAPPED.get(n)); }
        else keep.push(p);
      }
      if (!keep.length) { list.deleteRule(i); continue; }
      if (keep.length !== parts.length || keep.some((k, j) => k !== parts[j])) r.selectorText = keep.join(', ');
    }
  };
  for (const sheet of [...document.styleSheets]) { try { walk(sheet); } catch {} }
  document.body.offsetHeight;
  return { removed: [...new Set(done.removed)].length, swapped: [...new Set(done.swapped)].length };
})()`;
const REVERT_WANT = { removed: ADDED.length, swapped: SWAPPED.length };

// ---------------------------------------------------------------- measures

const PX = `const px = (n) => Math.round(n * 10) / 10; const box = (el) => el?.getBoundingClientRect() ?? null;`;
const OVERFLOW = `(document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('.onb *')].some((e) => { const s = getComputedStyle(e).overflowX; return (s === 'auto' || s === 'scroll') && e.scrollWidth > e.clientWidth + 1 && e.tagName !== 'PRE'; }))`;
/** pill-router's row: the middle of its two lines against its icon's and Connect's. */
const ROUTER = `(() => {
  ${PX}
  const row = document.querySelector('.onb .onb-pr');
  const ic = box(row?.querySelector(':scope > .pg'));
  const hb = box(row?.querySelector(':scope > .onb-hb'));
  const nm = box(row?.querySelector('.onb-hb .nm'));
  const st = box(row?.querySelector('.onb-hb .st2'));
  const btn = box(row?.querySelector(':scope > button'));
  const mid = (b) => (b.top + b.bottom) / 2;
  const words = nm && st ? (nm.top + st.bottom) / 2 : null;
  return {
    status: row?.querySelector('.onb-hb .st2')?.textContent.trim() ?? '',
    hbH: hb ? px(hb.height) : null,
    wordsToIcon: words !== null && ic ? px(words - mid(ic)) : null,
    wordsToConnect: words !== null && btn ? px(words - mid(btn)) : null,
    connectH: btn ? px(btn.height) : null,
    rowH: row ? px(row.getBoundingClientRect().height) : null,
    overflow: ${OVERFLOW},
  };
})()`;
/** A harness panel's provider picker: the way-in control, the off cue, the select and Add a provider, and their words. */
const PICK = `((real) => {
  ${PX}
  const seg = box(real?.querySelector(':scope > .onb-seg'));
  const cueEl = real?.querySelector(':scope > .onb-prst');
  const cue = box(cueEl);
  const selEl = real?.querySelector('.hx-api select');
  const sel = box(selEl);
  const add = box([...(real?.querySelectorAll('.hx-api .u-set-foot button') ?? [])].find((b) => b.textContent.trim() === 'Add a provider'));
  const none = box(real?.querySelector('.hx-api > .u-set-none'));
  // The Connection row: the last row, trimmed at its foot alone; the picker's row the first, trimmed at its top alone.
  const lis = [...(real?.querySelectorAll('.hx-api > .acx-rows > li') ?? [])];
  const conn = lis.find((l) => l.querySelector('.u-row-n')?.textContent.trim() === 'Connection');
  const cr = box(conn?.querySelector('.u-row')), cv = conn?.querySelector('.u-set-v') ?? null, cb = box(cv);
  return {
    ...(none ? { none: real.querySelector('.hx-api > .u-set-none').textContent.trim(), segToNone: seg ? px(none.top - seg.bottom) : null, noneToAdd: add ? px(add.top - none.bottom) : null } : {}),
    ...(conn ? { conn: cv?.textContent.trim() ?? '', connLast: lis.at(-1) === conn, connRowH: px(cr.height), selToConn: sel ? px(cr.top - sel.bottom) : null, connToAdd: add ? px(add.top - cr.bottom) : null, connWordsIn: !!cb && cb.top >= cr.top && cb.bottom <= cr.bottom } : {}),
    segToCue: seg && cue ? px(cue.top - seg.bottom) : null,
    cueToSel: cue && sel ? px(sel.top - cue.bottom) : null,
    segToSel: !cue && seg && sel ? px(sel.top - seg.bottom) : null,
    selToAdd: sel && add ? px(add.top - sel.bottom) : null,
    selH: sel ? px(sel.height) : null,
    addH: add ? px(add.height) : null,
    row: real?.closest('.onb-hr')?.querySelector('.onb-hb .st2')?.textContent.trim() ?? null,
    cue: cueEl?.textContent.trim() ?? '',
    picked: selEl?.selectedOptions?.[0]?.textContent.trim() ?? '',
    overflow: ${OVERFLOW},
  };
})`;

/** Settings: what a harness's row (or its page's cue and picker) says, whole on its line and inside the page. */
const SAYS = `((harness) => {
  const page = document.querySelector('.us-page');
  const li = [...(page?.querySelectorAll('li[data-harness]') ?? [])].find((l) => l.dataset.harness.toLowerCase() === harness);
  const el = li?.querySelector('.u-set-v, .u-row-s') ?? null;
  const cue = page?.querySelector('.hx-off') ?? null;
  const select = page?.querySelector('.hx-api select') ?? null;
  const r = (el ?? cue)?.getBoundingClientRect();
  const name = li?.querySelector('.u-row-n')?.getBoundingClientRect();
  // Every line of what the row says, clear of its chevron and inside its hairlines (the list's row, rule to rule).
  const range = document.createRange();
  if (el) range.selectNodeContents(el);
  const lines = el ? [...range.getClientRects()].filter((q) => q.width > 0) : [];
  const edge = li?.getBoundingClientRect(), chev = li?.querySelector('.u-row-c')?.getBoundingClientRect() ?? null;
  const px = (n) => Math.round(n * 10) / 10;
  const over = (a, b) => !!a && !!b && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
  return {
    row: el?.textContent.trim() ?? null,
    cue: cue?.textContent.trim() ?? null,
    picked: select?.selectedOptions?.[0]?.textContent.trim() ?? null,
    cut: !!el && el.scrollWidth > el.clientWidth + 1,
    inside: !!r && r.left >= 0 && r.right <= innerWidth + 1,
    overName: over(name, el?.getBoundingClientRect()),
    lines: new Set(lines.map((q) => Math.round(q.top))).size,
    toChevron: chev && lines.length ? px(chev.left - Math.max(...lines.map((q) => q.right))) : null,
    toRules: edge && lines.length ? [px(Math.min(...lines.map((q) => q.top)) - edge.top), px(edge.bottom - Math.max(...lines.map((q) => q.bottom)))] : null,
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
  };
})('codex')`;

/** One selector of the page's stylesheets taken out, its rule's others kept: how many it was found in. */
const without = (selector) => `(() => {
  let n = 0;
  const walk = (list) => {
    for (const r of [...list.cssRules]) {
      if (r.cssRules && !(r instanceof CSSStyleRule)) { walk(r); continue; }
      if (!(r instanceof CSSStyleRule)) continue;
      const parts = r.selectorText.split(/,\\s*/);
      if (!parts.includes(${J(selector)}) || parts.length < 2) continue;
      n++;
      r.selectorText = parts.filter((p) => p !== ${J(selector)}).join(', ');
    }
  };
  for (const sheet of [...document.styleSheets]) { try { walk(sheet); } catch {} }
  document.body.offsetHeight;
  return n;
})()`;

const manifest = [];
const failures = [];
const BAD = /[·—–]/;

const app = await openApp({ bare: true, width: 1440, height: 900, hover: true });
try {
  await app.until(`typeof __pill !== 'undefined'`, 30_000);
  const added = () => rows(app.hub, "harness").filter((h) => h.state !== "available").map((h) => h.name);
  const setup = [];
  const check = (what, ok) => {
    if (ok) return;
    for (const [name, on, answer] of setup.filter((x) => x[2]?.ok === false)) console.log(`refused: ${name} ${on}: ${answer.error ?? J(answer)}`);
    throw new Error(what);
  };
  // Codex alone, on its own account, not signed in, and no API provider anywhere.
  for (const h of added()) if (h !== "codex") setup.push(["harness.remove", h, cmd(app.hub, "harness.remove", { harness: h })]);
  if (!added().includes("codex")) setup.push(["harness.add", "codex", cmd(app.hub, "harness.add", { name: "codex", version: "1" })]);
  const acct = (name) => rows(app.hub, "account").find((a) => a.name === name);
  const routeOf = (h) => rows(app.hub, "workspace")[0]?.routing?.harnesses?.[h] ?? null;
  const apis = () => rows(app.hub, "account").filter((a) => a.api).map((a) => a.name);
  check(`the bare hub never settled: ${J({ added: added(), apis: apis() })}`, await settle(() => added().join() === "codex" && !apis().length));
  // Codex on Acme, off, beside OpenRouter, on: both labelled OpenRouter. Acme at a stand-in, so its check can answer.
  const toOff = async () => {
    const both = { wire: "openai_compatible", models: { "GPT-6 Sol": "openai/gpt-6-sol" }, harnesses: ["codex"], verify: false };
    setup.push(["api_provider.add", "OpenRouter", cmd(app.hub, "api_provider.add", { ...both, name: "OpenRouter", preset: "openrouter", key: "demo-openrouter" })]);
    setup.push(["api_provider.add", "Acme", cmd(app.hub, "api_provider.add", { ...both, name: "Acme", preset: "custom", label: "OpenRouter", base_url: provider.url, key: "demo-acme" })]);
    setup.push(["harness.set_auth", "codex", cmd(app.hub, "harness.set_auth", { harness: "codex", mode: "api", provider: "Acme" })]);
    setup.push(["account.turn_off", "Acme", cmd(app.hub, "account.turn_off", { account: "Acme" })]);
    check(`ChatGPT never settled on Acme, off: ${J({ acme: acct("Acme")?.state, codex: routeOf("codex") })}`, await settle(() => acct("Acme")?.state === "off" && routeOf("codex")?.provider === "Acme"));
  };
  // The Agent step draws the panel only while a harness waits, so not with Acme on again: on its own account, not
  // signed in, it still waits, and API provider pressed shows the picker with nothing between.
  const toAccount = async () => {
    setup.push(["harness.set_auth", "codex", cmd(app.hub, "harness.set_auth", { harness: "codex", mode: "account" })]);
    check(`ChatGPT never went back to its account: ${J(routeOf("codex"))}`, await settle(() => routeOf("codex")?.mode === "account"));
  };
  const toOn = async () => {
    setup.push(["account.turn_on", "Acme", cmd(app.hub, "account.turn_on", { account: "Acme" })]);
    setup.push(["harness.set_auth", "codex", cmd(app.hub, "harness.set_auth", { harness: "codex", mode: "api", provider: "Acme" })]);
    setup.push(["api_provider.test", "Acme", await cmdWhile(app.hub, "api_provider.test", { name: "Acme" })]);
    check(`Acme never came on, checked: ${J({ state: acct("Acme")?.state, tested: acct("Acme")?.api?.tested, codex: routeOf("codex") })}`, await settle(() => acct("Acme")?.state !== "off" && acct("Acme")?.api?.tested?.ok === true && routeOf("codex")?.provider === "Acme", 300));
  };
  const toRouter = async () => {
    setup.push(["pill_router.connect", "pill-router", await cmdWhile(app.hub, "pill_router.connect", { url: router.url })]);
    const pr = () => rows(app.hub, "workspace")[0]?.pill_router ?? null;
    check(`pill-router never connected: ${J(pr())}`, await settle(() => Object.keys(pr()?.models ?? {}).length === 1, 300));
  };
  // A second OpenRouter as the Add form leads to one: its name prefilled, a word added. Long beside its label.
  const toLong = async () => {
    setup.push(["api_provider.add", "OpenRouter work", cmd(app.hub, "api_provider.add", { name: "OpenRouter work", preset: "openrouter", wire: "openai_compatible", models: { "GPT-6 Sol": "openai/gpt-6-sol" }, harnesses: ["codex"], verify: false, key: "demo-openrouter-work" })]);
    setup.push(["harness.set_auth", "codex", cmd(app.hub, "harness.set_auth", { harness: "codex", mode: "api", provider: "OpenRouter work" })]);
    setup.push(["account.turn_off", "OpenRouter work", cmd(app.hub, "account.turn_off", { account: "OpenRouter work" })]);
    check(`ChatGPT never settled on OpenRouter work, off: ${J({ state: acct("OpenRouter work")?.state, codex: routeOf("codex") })}`, await settle(() => acct("OpenRouter work")?.state === "off" && routeOf("codex")?.provider === "OpenRouter work"));
  };

  /** One state: its picture, its numbers now and before, its checks on the numbers now. */
  const record = async (route, state, tag, vp, mode, measure, checks, scrollTo) => {
    if (scrollTo) await app.run(`(() => { const e = ${scrollTo}; e?.scrollIntoView({ block: 'center' }); return true; })()`);
    await wait(350);
    const file = `onb-followups-${state}-${tag}.png`;
    await app.shot(join(out, file));
    const after = await app.run(measure);
    const words = await app.run(`document.querySelector('.onb')?.innerText ?? ''`);
    const reverted = await app.run(REVERT);
    const before = await app.run(measure);
    const failed = [];
    for (const [what, ok] of checks(after, before)) if (!ok) failed.push(what);
    if (after?.overflow) failed.push("the guide overflows sideways");
    if (BAD.test(words)) failed.push("a mid-dot or dash in the guide");
    if (!Object.entries(REVERT_WANT).every(([k, v]) => reverted[k] === v)) failed.push(`the before pass found ${J(reverted)} of ${J(REVERT_WANT)} rules`);
    manifest.push({ route, state, viewport: vp.name, theme: mode, files: [file], before, after, failed });
    for (const w of failed) failures.push(`${route} / ${state} [${tag}]: ${w}`);
    console.log(`${failed.length ? "FAIL" : "ok  "} ${route} / ${state} [${tag}] before ${J(before)} after ${J(after)}${failed.length ? `: ${failed.join("; ")}` : ""}`);
    return after;
  };
  // A new query each time, so it is a load of its own: the before pass took this change's rules out of the last.
  let loads = 0;
  const fresh = async (vp, mode, step, ready) => {
    await emulate(app, vp);
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}&load=${++loads}#/` });
    await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}'`, 30_000);
    await media(app, vp);
    await app.run(`window.__pill.onboarding.open(${J(step)})`);
    await app.until(ready, 20_000);
    await wait(900);
  };
  /** A page of Settings, the guide closed: its picture and what it says; with `rule`, said again with that rule taken out. */
  const settings = async (vp, mode, tag, hash, state, ready, checks, rule = null) => {
    await emulate(app, vp);
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}&load=${++loads}#/` });
    await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}'`, 30_000);
    await media(app, vp);
    await app.run(`window.__pill.onboarding.close(); true`);
    await app.until(`!document.querySelector('.onb')`, 10_000);
    await app.run(`location.hash = ${J(hash)}; true`);
    await app.until(ready, 20_000);
    await wait(900);
    const says = `document.querySelector('.us-page li[data-harness] :is(.u-set-v, .u-row-s), .us-page .hx-off')`;
    await app.run(`${says}?.scrollIntoView({ block: 'center' }); true`);
    await wait(350);
    const file = `onb-followups-${state}-${tag}.png`;
    await app.shot(join(out, file));
    const after = await app.run(SAYS);
    const words = await app.run(`document.querySelector('.us-page')?.innerText ?? ''`);
    const found = rule ? await app.run(without(rule)) : null;
    const before = rule ? await app.run(SAYS) : null;
    const failed = [];
    if (rule && found !== 1) failed.push(`${rule} found in ${found} rules, not 1`);
    for (const [what, ok] of checks(after, before)) if (!ok) failed.push(what);
    if (after?.cut || !after?.inside || after?.overName || after?.overflow) failed.push(`the longer name does not fit: ${J(after)}`);
    if (BAD.test(words)) failed.push("a mid-dot or dash on the page");
    const route = `Settings ${hash.replace("#", "")}`;
    manifest.push({ route, state, viewport: vp.name, theme: mode, files: [file], before, after, failed });
    for (const w of failed) failures.push(`${route} / ${state} [${tag}]: ${w}`);
    console.log(`${failed.length ? "FAIL" : "ok  "} ${route} / ${state} [${tag}] ${before ? `before ${J(before)} after ` : ""}${J(after)}${failed.length ? `: ${failed.join("; ")}` : ""}`);
  };
  const title = `document.querySelector('.us-page #us-t')?.textContent.trim()`;
  const near = (n, want, slack = 1) => typeof n === "number" && Math.abs(n - want) <= slack;

  const agentReal = `document.querySelector('.onb .onb-ck [data-check=harness] .sub.onb-hx > .onb-real')`;
  const agentReady = `document.querySelector('#onb-h')?.textContent.trim() === 'Hand it to your agent' && !!${agentReal}?.querySelector(':scope > .onb-seg')`;
  const hrow = (h) => `document.querySelector('.onb .onb-hr[data-harness=${J(h)}]')`;
  const hReal = `${hrow("codex")}?.querySelector('.onb-hx > .onb-real')`;
  const hReady = `document.querySelector('.onb .onb-stage')?.dataset.step === 'harnesses' && !!${hrow("codex")} && !!document.querySelector('.onb .onb-pr')`;
  const openCodex = async () => {
    await app.run(`(() => { const r = ${hrow("codex")}; if (!r.classList.contains('open')) r.querySelector('.onb-hb').click(); return true; })()`);
    await app.until(`!!${hReal}?.querySelector(':scope > .onb-seg')`, 10_000);
    await wait(500);
  };
  /** The picker shown: there already while Codex is on an API provider, else by pressing API provider. */
  const picker = async (real) => {
    await app.run(`(() => { const r = ${real}; if (!r.querySelector('.hx-api')) [...r.querySelectorAll(':scope > .onb-seg [data-slot="segmented-control-item"]')].find((b) => b.textContent.trim() === 'API provider')?.click(); return true; })()`);
    await app.until(`!!${real}?.querySelector('.hx-api')`, 10_000);
    await wait(300);
  };
  const NAMED = "OpenRouter (Acme)";
  const each = async (fn) => {
    for (const vp of VIEWPORTS) for (const mode of MODES) await fn(vp, mode, `${vp.name}-${mode}`);
  };
  const gap = (m) => m?.cueToSel ?? m?.segToSel ?? m?.segToNone;
  const addGap = (m) => m?.noneToAdd ?? m?.selToAdd;
  const targets = (vp, a) => (vp.finger ? [[`every control a finger's 44 (${a?.selH} / ${a?.addH})`, (a?.selH == null || a.selH >= 44) && a?.addH >= 44]] : []);
  const asAgent = (a, agent) => [[`as on the Agent step (${gap(a)} / ${gap(agent)}; ${addGap(a)} / ${addGap(agent)})`, near(gap(a), gap(agent)) && near(addGap(a), addGap(agent))]];
  /** Codex's panel on both steps, the Harnesses step's held to the Agent step's numbers. */
  const bothSteps = (name, checks) =>
    each(async (vp, mode, tag) => {
      await fresh(vp, mode, "agent", agentReady);
      await picker(agentReal);
      const agent = await record("Setup guide > Hand it to your agent", `agent-picker-${name}`, tag, vp, mode, `${PICK}(${agentReal})`, (a, b) => [...checks(a, b), ...targets(vp, a)], `${agentReal}?.querySelector('.hx-api')`);
      await fresh(vp, mode, "harnesses", hReady);
      await openCodex();
      await picker(hReal);
      await record("Setup guide > Harnesses", `harnesses-picker-${name}`, tag, vp, mode, `${PICK}(${hReal})`, (a, b) => [...checks(a, b), ...targets(vp, a), ...asAgent(a, agent)], `${hReal}?.querySelector('.hx-api')`);
    });

  // No API provider at all: what a new member sees first.
  await bothSteps("none", (a, b) => [
    [`"No API provider yet" (${J(a?.none)})`, a?.none === "No API provider yet"],
    [`it 12 under the way-in control (${a?.segToNone}, was ${b?.segToNone})`, near(a?.segToNone, 12)],
    [`Add a provider 12 under it (${a?.noneToAdd}, was ${b?.noneToAdd})`, near(a?.noneToAdd, 12)],
  ]);

  // Acme switched off: the row, the cue and the picker, one name.
  await toOff();
  await bothSteps("off", (a, b) => [
    [`the cue 12 over the picker (${a?.cueToSel}, was ${b?.cueToSel})`, near(a?.cueToSel, 12)],
    [`Add a provider 12 under the picker (${a?.selToAdd}, was ${b?.selToAdd})`, near(a?.selToAdd, 12)],
    [`the picker names it ${NAMED} (${J(a?.picked)})`, a?.picked === NAMED],
    [`the cue names it so (${J(a?.cue)})`, a?.cue === `${NAMED} is off, so ChatGPT can't run. Turn it on, or choose another provider or switch to Account.`],
    [`the harness's row names it so (${J(a?.row)}; the Agent step has none)`, a?.row === null || a?.row === `${NAMED}: Off`],
  ]);
  await each(async (vp, mode, tag) => {
    await fresh(vp, mode, "harnesses", hReady);
    await record("Setup guide > Harnesses", "harnesses-router-row", tag, vp, mode, ROUTER, (a, b) => [
      [`not connected (${J(a?.status)})`, a?.status === "Not connected"],
      [`its lines centred on its icon (${a?.wordsToIcon}, was ${b?.wordsToIcon})`, near(a?.wordsToIcon, 0)],
      [`its lines centred on Connect (${a?.wordsToConnect}, was ${b?.wordsToConnect})`, near(a?.wordsToConnect, 0)],
      ...(vp.finger ? [[`Connect a finger's 44 (${a?.connectH})`, a?.connectH >= 44]] : []),
    ], `document.querySelector('.onb .onb-pr')`);
    await settings(vp, mode, tag, "#/settings/models", "settings-models-off", `${title} === 'Models' && /: Off$/.test(${SAYS}.row ?? '')`, (a) => [[`ChatGPT's row names it (${J(a?.row)})`, a?.row === `${NAMED}: Off`]]);
    await settings(vp, mode, tag, "#/settings/models/codex", "settings-codex-off", `${title} === 'ChatGPT' && !!document.querySelector('.us-page .hx-off') && !!document.querySelector('.us-page .hx-api select')`, (a) => [
      [`its cue names it (${J(a?.cue)})`, (a?.cue ?? "").startsWith(`${NAMED} is off, so ChatGPT can't run.`)],
      [`its picker names it (${J(a?.picked)})`, a?.picked === NAMED],
    ]);
    await settings(vp, mode, tag, "#/settings/models/provider/add/router", "settings-router-connect-off", `!!document.querySelector('.us-page .pr-connect') && !!${SAYS}.row`, (a) => [[`ChatGPT's row names it (${J(a?.row)})`, a?.row === `${NAMED}: Off`]]);
  });

  // On its own account, not signed in: the picker with no cue over it.
  await toAccount();
  await bothSteps("no-cue", (a, b) => [
    [`no cue over it (${J(a?.cue)})`, a?.cue === ""],
    [`the picker 12 under the way-in control (${a?.segToSel}, was ${b?.segToSel})`, near(a?.segToSel, 12)],
    [`Add a provider 12 under the picker (${a?.selToAdd}, was ${b?.selToAdd})`, near(a?.selToAdd, 12)],
  ]);

  // Acme on and checked: a Connection row under the picker's, so the first row and the last are two rows.
  await toOn();
  await each(async (vp, mode, tag) => {
    await fresh(vp, mode, "harnesses", hReady);
    await openCodex();
    await picker(hReal);
    await record("Setup guide > Harnesses", "harnesses-picker-connection", tag, vp, mode, `${PICK}(${hReal})`, (a, b) => [
      [`its check said (${J(a?.conn)})`, /^Works\b/.test(a?.conn ?? "")],
      ["Connection the last row", a?.connLast === true],
      [`the picker 12 under the way-in control (${a?.segToSel}, was ${b?.segToSel})`, near(a?.segToSel, 12)],
      [`Add a provider 12 under the Connection row (${a?.connToAdd}, was ${b?.connToAdd})`, near(a?.connToAdd, 12)],
      [`the Connection row's words inside it (${a?.connRowH} high)`, a?.connWordsIn === true],
      ...targets(vp, a),
    ], `${hReal}?.querySelector('.hx-api')`);
    await settings(vp, mode, tag, "#/settings/models", "settings-models-on", `${title} === 'Models' && /^API: /.test(${SAYS}.row ?? '')`, (a) => [[`ChatGPT's row names it (${J(a?.row)})`, a?.row === `API: ${NAMED}`]]);
  });

  // pill-router connected: its own page says how each harness not on it runs.
  await toRouter();
  await each((vp, mode, tag) => settings(vp, mode, tag, "#/settings/models/provider/router", "settings-router-on", `!!document.querySelector('.us-page .pr-harnesses') && !!${SAYS}.row`, (a) => [[`ChatGPT's row names it (${J(a?.row)})`, a?.row === `API: ${NAMED}`]]));

  // A longer name, off: said whole on Models, where a phone's row end would cut its "Off"; pill-router's page says Off too.
  await toLong();
  const LONG = "OpenRouter (OpenRouter work): Off";
  await each(async (vp, mode, tag) => {
    await settings(vp, mode, tag, "#/settings/models", "settings-models-long", `${title} === 'Models' && /: Off$/.test(${SAYS}.row ?? '')`, (a, b) => [
      [`ChatGPT's row says it whole (${J(a?.row)}, ${a?.lines} lines)`, a?.row === LONG && a?.cut === false],
      [`clear of its chevron (${a?.toChevron})`, a?.toChevron >= 4],
      [`clear of both hairlines (${J(a?.toRules)})`, a?.toRules?.every((n) => n >= 4) === true],
      [`cut without its rule on a phone alone (${b?.cut})`, b?.cut === (vp.width < 600)],
      ...(b?.cut === false ? [[`the same without its rule where it fits (${J(b)})`, J(a) === J(b)]] : []),
    ], ".u-set-models li[data-harness] .u-set-v");
    await settings(vp, mode, tag, "#/settings/models/provider/router", "settings-router-off", `!!document.querySelector('.us-page .pr-harnesses') && /: Off$/.test(${SAYS}.row ?? '')`, (a) => [
      [`ChatGPT's row says it whole (${J(a?.row)})`, a?.row === LONG && a?.cut === false],
      [`clear of both hairlines (${J(a?.toRules)})`, a?.toRules?.every((n) => n >= 4) === true],
    ]);
  });
} catch (e) {
  failures.push(`setup: ${e.message}`);
  console.log(`FAIL ${e.stack ?? e.message}`);
} finally {
  await app.close();
  provider.close();
  router.close();
}

writeFileSync(join(out, "manifest.json"), J({ states: manifest, failures }, null, 2));
const md = [
  "# Onboarding polish follow-ups: screenshots and before/after numbers",
  "",
  "| Route | State | Viewport | Theme | File | Before | After | Result |",
  "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ...manifest.map((m) => `| ${m.route} | ${m.state} | ${m.viewport} | ${m.theme} | ${m.files.join(", ")} | \`${J(m.before)}\` | \`${J(m.after)}\` | ${m.failed.length ? `FAIL: ${m.failed.join("; ")}` : "ok"} |`),
  "",
  failures.length ? `**${failures.length} check(s) failed.**` : "**Every check passed.**",
];
writeFileSync(join(out, "manifest.md"), md.join("\n") + "\n");
console.log(failures.length ? `\n${failures.length} check(s) failed` : `\nall ${manifest.length} states ok`);
process.exit(failures.length ? 1 : 0);
