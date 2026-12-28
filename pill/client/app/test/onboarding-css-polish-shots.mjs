// Pictures of the guide's CSS polish follow-ups (itm_01MAEY570BRQFDEKNJY8QDXKA2), each checked as it is taken, and
// each measured twice on the same page: as the app draws it, then with this change's rules taken back out of the
// page's own stylesheets (`REVERT`), so every number has its before beside it.
//   1. pill-router's connect form (the Harnesses step's Router row, and Codex's own way in on the Agent step): Connect
//      on its fields' start edge, its row as high as Connect (44 under a finger), its status inside the panel.
//   2. The Agent step's Copy prompt refused: the refusal wraps inside the prompt's card on a phone, and beside the
//      button it sits on the button's centre line.
//   3. Add a provider in a harness panel (Agent and Harnesses steps): "API providers" 12 under the way-in control, its
//      name 10 over its hairline, rows and Cancel a finger's 44.
//   4. A harness with one way in (a member's own on an API provider alone, no way-in control): its panel's first part
//      as far under the row as a harness with a way-in control has its control (10, never 22).
// Desktop 1440x900 with a mouse, tablet 834x1194 and phone 390x844 with a finger, Ink and Paper. A bare demo hub of
// its own (demo/run.mjs): Codex alone first (so the Agent step opens Codex's panel), then a harness of the member's own.
//
// CHROME=… node test/onboarding-css-polish-shots.mjs <folder>
// Writes <folder>/*.png, manifest.json and manifest.md; exits 1 when a check failed.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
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
const ADDED = [
  ".onb .onb-prompt .row .onb-status",
  ".onb .onb-real>.acx-add",
  ".onb .onb-real>:is(.onb-pra,.onb-prst,.onb-prf,.acx-add):first-child",
  ".onb .onb-real .u-set-col.acx-add",
  // Folded since into every Settings column's phone rule (itm_01MAFJ87PXK6DDREM0GPKZRFYZ): taking that out is the same before here.
  'html[data-u-at="phone"] .u-set-col>.u-set-sec',
  ".onb .onb-real .u-set-col.acx-add>.u-set-sec>h2",
].map(norm);
/** Rules this change widens: their selector as it was. */
const SWAPPED = [[".onb .onb-ck .sub.onb-hx>.onb-real>:is(.onb-pra,.onb-prst,.onb-prst+.stk,.onb-seg+.stk,.onb-prf,.acx-add)", ".onb .onb-ck .sub.onb-hx>.onb-real>:is(.onb-pra,.onb-prst,.onb-prst+.stk,.onb-seg+.stk,.onb-prf)"]].map(([a, b]) => [norm(a), b]);
/** Rules this change adds declarations to: those declarations taken out. */
const EDITED = [
  [".onb .onb-prf .row", ["height", "padding-top", "padding-right", "padding-bottom", "padding-left", "white-space", "background"]],
  [".onb .onb-prompt .row", ["white-space", "background"]],
].map(([s, p]) => [norm(s), p]);
const REVERT = `(() => {
  const norm = ${norm.toString()};
  const split = (sel) => { const out = []; let d = 0, cur = ''; for (const ch of sel) { if (ch === '(') d++; if (ch === ')') d--; if (ch === ',' && !d) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out.map((s) => s.trim()); };
  const ADDED = new Set(${J(ADDED)});
  const SWAPPED = new Map(${J(SWAPPED)});
  const EDITED = new Map(${J(EDITED)});
  const done = { removed: [], swapped: [], edited: [], shared: [] };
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
      for (const p of parts) {
        const props = EDITED.get(norm(p));
        if (!props) continue;
        // Its declarations shared with another selector: they can't be taken out for this one alone, so the before pass
        // would not be the before. Said, and counted as a failure.
        if (parts.length > 1) { done.shared.push(norm(p)); continue; }
        for (const prop of props) r.style.removeProperty(prop);
        done.edited.push(norm(p));
      }
    }
  };
  for (const sheet of [...document.styleSheets]) { try { walk(sheet); } catch {} }
  document.body.offsetHeight;
  return { removed: [...new Set(done.removed)].length, swapped: [...new Set(done.swapped)].length, edited: [...new Set(done.edited)].length, shared: [...new Set(done.shared)].length };
})()`;
const REVERT_WANT = { removed: ADDED.length, swapped: SWAPPED.length, edited: EDITED.length, shared: 0 };

// ---------------------------------------------------------------- measures

const PX = `const px = (n) => Math.round(n * 10) / 10; const box = (el) => el?.getBoundingClientRect() ?? null; const text = (el) => { if (!el) return null; const r = document.createRange(); r.selectNodeContents(el); return r; };`;
const OVERFLOW = `(document.documentElement.scrollWidth > innerWidth + 1 || [...document.querySelectorAll('.onb *')].some((e) => { const s = getComputedStyle(e).overflowX; return (s === 'auto' || s === 'scroll') && e.scrollWidth > e.clientWidth + 1 && e.tagName !== 'PRE'; }))`;
/** pill-router's connect form: Connect's start against its fields', its row's height against Connect's, the status. */
const FORM = `((form) => {
  ${PX}
  const row = form?.querySelector(':scope > .row');
  const input = form?.querySelector('input.onb-in');
  const btn = row?.querySelector('button[type=submit]');
  const prs = row?.querySelector('.onb-prs');
  const r = box(row), i = box(input), b = box(btn), f = box(form);
  const t = prs && prs.textContent.trim() ? text(prs).getBoundingClientRect() : null;
  return {
    connectStart: b && i ? px(b.left - i.left) : null,
    rowH: r ? px(r.height) : null,
    connectH: b ? px(b.height) : null,
    clip: r && b ? px(Math.max(0, b.bottom - r.bottom, r.top - b.top)) : null,
    status: prs?.textContent.trim() ?? '',
    statusPast: t && f ? px(Math.max(0, t.right - f.right)) : null,
    statusLines: prs && prs.textContent.trim() ? new Set([...text(prs).getClientRects()].map((x) => Math.round(x.top))).size : 0,
    overflow: ${OVERFLOW},
  };
})`;
/** Copy prompt's row with the refusal said: where its words sit against the button, and against the card's edge. */
const COPY = `(() => {
  ${PX}
  const card = document.querySelector('.onb .onb-prompt');
  const row = card?.querySelector(':scope > .row');
  const btn = row?.querySelector('.onb-copy');
  const st = row?.querySelector('.onb-status');
  const t = st && st.textContent.trim() ? text(st).getBoundingClientRect() : null;
  const b = box(btn), c = box(card);
  const inner = c ? c.right - parseFloat(getComputedStyle(card).paddingRight) : 0;
  const sameLine = !!t && !!b && t.top < b.bottom && t.bottom > b.top;
  return {
    status: st?.textContent.trim() ?? '',
    sameLine,
    midOff: sameLine ? px((t.top + t.bottom) / 2 - (b.top + b.bottom) / 2) : null,
    underBtn: !sameLine && t && b ? px(t.top - b.bottom) : null,
    lines: t ? new Set([...text(st).getClientRects()].map((x) => Math.round(x.top))).size : 0,
    past: t && c ? px(Math.max(0, t.right - inner)) : null,
    overflow: ${OVERFLOW},
  };
})()`;
/** Add a provider in a harness panel: the way-in control to "API providers", its name to its hairline, its targets. */
const ADD = `((real) => {
  ${PX}
  const add = real?.querySelector(':scope > .acx-add');
  const h2 = add?.querySelector('.u-set-sec > h2');
  const seg = box(real?.querySelector(':scope > .onb-seg'));
  const t = h2 ? text(h2).getBoundingClientRect() : null;
  const hb = box(h2);
  const rowsH = [...(add?.querySelectorAll('.acx-rows > li .u-row') ?? [])].map((r) => r.getBoundingClientRect().height);
  const cancel = box([...(add?.querySelectorAll('button') ?? [])].find((b) => b.textContent.trim() === 'Cancel'));
  const list = box(add?.querySelector('.u-set-sec > .acx-rows'));
  return {
    segToName: seg && t ? px(t.top - seg.bottom) : null,
    segToBox: seg && add ? px(add.getBoundingClientRect().top - seg.bottom) : null,
    nameToRule: hb && t ? px(hb.bottom - parseFloat(getComputedStyle(h2).borderBottomWidth) - t.bottom) : null,
    rule: h2 ? getComputedStyle(h2).borderBottomWidth : '',
    headToList: hb && list ? px(list.top - hb.bottom) : null,
    listToCancel: list && cancel ? px(cancel.top - list.bottom) : null,
    minRow: rowsH.length ? px(Math.min(...rowsH)) : null,
    cancelH: cancel ? px(cancel.height) : null,
    cancelToEnd: cancel && add ? px(add.getBoundingClientRect().bottom - cancel.bottom) : null,
    overflow: ${OVERFLOW},
  };
})`;
/** A Harnesses-step row opened: how far under the row's own line its panel's first part starts. */
const FIRST = `((row) => {
  ${PX}
  const real = row?.querySelector('.onb-hx > .onb-real');
  const first = real?.firstElementChild;
  const head = Math.max(...[...(row?.children ?? [])].filter((c) => !c.classList.contains('onb-hx')).map((c) => c.getBoundingClientRect().bottom));
  return { first: first ? first.className : '', gap: first ? px(first.getBoundingClientRect().top - head) : null, segs: real?.querySelectorAll(':scope > .onb-seg').length ?? 0, overflow: ${OVERFLOW} };
})`;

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
  // Codex alone, on OpenRouter switched off (as harness-model-toggles-r2-shots.mjs has the Agent step).
  for (const h of added()) if (h !== "codex") setup.push(["harness.remove", h, cmd(app.hub, "harness.remove", { harness: h })]);
  if (!added().includes("codex")) setup.push(["harness.add", "codex", cmd(app.hub, "harness.add", { name: "codex", version: "1" })]);
  setup.push(["api_provider.add", "OpenRouter", cmd(app.hub, "api_provider.add", { name: "OpenRouter", preset: "openrouter", wire: "openai_compatible", models: { "GPT-6 Sol": "openai/gpt-6-sol" }, harnesses: ["codex"], verify: false, key: "demo-openrouter" })]);
  setup.push(["harness.set_auth", "codex", cmd(app.hub, "harness.set_auth", { harness: "codex", mode: "api", provider: "OpenRouter" })]);
  setup.push(["account.turn_off", "OpenRouter", cmd(app.hub, "account.turn_off", { account: "OpenRouter" })]);
  const off = (name) => rows(app.hub, "account").find((a) => a.name === name)?.state === "off";
  const modeOf = (h) => rows(app.hub, "workspace")[0]?.routing?.harnesses?.[h]?.mode ?? null;
  check(`ChatGPT's hub never settled: ${J({ added: added(), off: off("OpenRouter"), codex: modeOf("codex") })}`, await settle(() => added().join() === "codex" && off("OpenRouter") && modeOf("codex") === "api"));

  /** One state: its picture, its numbers now and before, its checks on the numbers now. */
  const record = async (route, state, tag, vp, mode, measure, checks, scrollTo) => {
    if (scrollTo) await app.run(`(() => { const e = ${scrollTo}; e?.scrollIntoView({ block: 'center' }); return true; })()`);
    await wait(350);
    const file = `onb-polish-${state}-${tag}.png`;
    await app.shot(join(out, file));
    const after = await app.run(measure);
    const words = await app.run(`document.querySelector('.onb')?.innerText ?? ''`);
    const reverted = await app.run(REVERT);
    const before = await app.run(measure);
    const failed = [];
    for (const [what, ok] of checks(after, before)) if (!ok) failed.push(what);
    if (after?.overflow) failed.push("the guide overflows sideways");
    if (BAD.test(words)) failed.push("a mid-dot or dash in the guide");
    const revertOk = Object.entries(REVERT_WANT).every(([k, v]) => reverted[k] === v);
    if (!revertOk) failed.push(`the before pass found ${J(reverted)} of ${J(REVERT_WANT)} rules`);
    manifest.push({ route, state, viewport: vp.name, theme: mode, files: [file], before, after, failed });
    for (const w of failed) failures.push(`${route} / ${state} [${tag}]: ${w}`);
    console.log(`${failed.length ? "FAIL" : "ok  "} ${route} / ${state} [${tag}] before ${J(before)} after ${J(after)}${failed.length ? `: ${failed.join("; ")}` : ""}`);
  };
  // A new query each time, so it is a load of its own: a navigation that changes only the hash keeps the page, and with
  // it the stylesheets the last before pass took rules out of.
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
  const click = (sel, words) => app.run(`(() => { const b = [...document.querySelectorAll(${J(sel)})].find((e) => e.textContent.trim() === ${J(words)}); b?.click(); return !!b; })()`);
  const fill = (sel, value) => app.run(`(() => { const i = document.querySelector(${J(sel)}); if (!i) return false; i.focus(); i.value = ${J(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  /** The connect form's address at a port nothing answers, then Test connection: its status said. */
  const tested = async (form) => {
    await fill(`${form} input.onb-in`, "http://127.0.0.1:9");
    await wait(300);
    await click(`${form} button`, "Test connection");
    await app.until(`(() => { const s = document.querySelector(${J(`${form} .onb-prs`)})?.textContent.trim(); return !!s && s !== 'Testing'; })()`, 20_000).catch(() => null);
  };
  const near = (n, want, slack = 1) => typeof n === "number" && Math.abs(n - want) <= slack;
  const formChecks = (vp) => (a, b) => [
    [`Connect on its fields' start edge (${a?.connectStart}, was ${b?.connectStart})`, near(a?.connectStart, 0)],
    [`Connect's row as high as Connect, none of it clipped (${a?.rowH} / ${a?.connectH}, clip ${a?.clip}; was ${b?.rowH} / ${b?.connectH}, clip ${b?.clip})`, a?.clip === 0],
    ...(vp.finger ? [[`Connect a finger's 44 (${a?.connectH})`, typeof a?.connectH === "number" && a.connectH >= 44]] : []),
    [`the status said (${J(a?.status)})`, !!a?.status],
    [`the status inside the panel (${a?.statusPast} past, was ${b?.statusPast})`, a?.statusPast === 0],
  ];

  // ---------------- the Agent step: Codex's panel
  const real = `document.querySelector('.onb .onb-ck [data-check=harness] .sub.onb-hx > .onb-real')`;
  for (const vp of VIEWPORTS) {
    for (const mode of MODES) {
      const tag = `${vp.name}-${mode}`;
      const route = "Setup guide > Hand it to your agent";
      await fresh(vp, mode, "agent", `document.querySelector('#onb-h')?.textContent.trim() === 'Hand it to your agent' && !!${real}?.querySelector(':scope > .onb-seg')`);

      // 2. Copy prompt refused: no clipboard to write to, and no copying by selection.
      await app.run(`(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('refused')) } }); document.execCommand = () => false; document.querySelector('.onb .onb-copy').click(); return true; })()`);
      await app.until(`/Copying is not allowed here/.test(document.querySelector('.onb .onb-prompt .onb-status')?.textContent ?? '')`, 5_000).catch(() => null);
      await record(route, "agent-copy-refused", tag, vp, mode, COPY, (a, b) => [
        [`the refusal said (${J(a?.status)})`, /^Copying is not allowed here\. The prompt is selected\.$/.test(a?.status ?? "")],
        [`its words inside the card (${a?.past} past, was ${b?.past})`, a?.past === 0],
        a?.sameLine
          ? [`beside Copy prompt, on its centre line (${a?.midOff}, was ${b?.midOff})`, near(a?.midOff, 0)]
          : [`under Copy prompt, the row's 12 under it and its words' leading (${a?.underBtn}, was ${b?.underBtn})`, typeof a?.underBtn === "number" && a.underBtn >= 10 && a.underBtn <= 16],
      ], `document.querySelector('.onb .onb-prompt .row')`);
      // A load of its own (a new query, as `fresh` makes it): the before pass took this change's rules out of this one.
      await fresh(vp, mode, "agent", `!!${real}?.querySelector(':scope > .onb-seg')`);

      // 1. pill-router's form, from Codex's way-in control.
      await click(`.onb .onb-ck [data-check=harness] .onb-real > .onb-seg [data-slot="segmented-control-item"]`, "pill-router");
      await app.until(`!!${real}?.querySelector(':scope > .onb-prf')`, 10_000);
      await tested(`.onb .onb-ck [data-check=harness] .onb-real > .onb-prf`);
      await record(route, "agent-router-form", tag, vp, mode, `${FORM}(${real}?.querySelector(':scope > .onb-prf'))`, formChecks(vp), `${real}?.querySelector(':scope > .onb-prf')`);
      // A load of its own (a new query, as `fresh` makes it): the before pass took this change's rules out of this one.
      await fresh(vp, mode, "agent", `!!${real}?.querySelector(':scope > .onb-seg')`);

      // 3. Add a provider, from Codex's picker.
      await click(`.onb .onb-ck [data-check=harness] .onb-real button`, "Add a provider");
      await app.until(`!!${real}?.querySelector(':scope > .acx-add h2')`, 10_000);
      await record(route, "agent-add-provider", tag, vp, mode, `${ADD}(${real})`, (a, b) => [
        [`Add a provider 12 under the way-in control (${a?.segToBox}, was ${b?.segToBox})`, near(a?.segToBox, 12)],
        [`"API providers" on its top, its words' own leading alone over them (${a?.segToName}, was ${b?.segToName})`, typeof a?.segToName === "number" && a.segToName >= 12 && a.segToName <= 16],
        [`its name 8 to 14 over its hairline (${a?.nameToRule}, was ${b?.nameToRule})`, typeof a?.nameToRule === "number" && a.nameToRule >= 8 && a.nameToRule <= 14],
        [`its first row right on the hairline (${a?.headToList}, was ${b?.headToList})`, near(a?.headToList, 0)],
        [`Cancel 12 under the last row (${a?.listToCancel}, was ${b?.listToCancel})`, near(a?.listToCancel, 12)],
        [`the hairline kept (${a?.rule})`, a?.rule === "1px"],
        ...(vp.finger ? [[`rows and Cancel a finger's 44 (${a?.minRow} / ${a?.cancelH})`, a?.minRow >= 44 && a?.cancelH >= 44]] : []),
        [`no page's foot under Cancel (${a?.cancelToEnd}, was ${b?.cancelToEnd})`, near(a?.cancelToEnd, 0)],
      ], `${real}?.querySelector(':scope > .acx-add')`);
    }
  }

  // ---------------- the Harnesses step: a harness of the member's own on an API provider alone, switched off too
  setup.push(["harness.add", "my-agent", cmd(app.hub, "harness.add", { name: "my-agent", version: "1", settings: { "env.MODELS_AT": "{address}", "env.MODEL_KEY": "{token}" } })]);
  setup.push(["api_provider.add", "Acme", cmd(app.hub, "api_provider.add", { name: "Acme", preset: "openrouter", wire: "openai_compatible", models: { "GPT-6 Sol": "openai/gpt-6-sol" }, harnesses: ["my-agent"], verify: false, key: "demo-acme" })]);
  setup.push(["harness.set_auth", "my-agent", cmd(app.hub, "harness.set_auth", { harness: "my-agent", mode: "api", provider: "Acme" })]);
  setup.push(["account.turn_off", "Acme", cmd(app.hub, "account.turn_off", { account: "Acme" })]);
  check(`my-agent's hub never settled: ${J({ added: added(), off: off("Acme"), mine: modeOf("my-agent") })}`, await settle(() => added().includes("my-agent") && off("Acme") && modeOf("my-agent") === "api"));

  const hrow = (h) => `document.querySelector('.onb .onb-hr[data-harness=${J(h)}]')`;
  const openRow = async (h) => {
    await app.run(`(() => { const r = ${hrow(h)}; if (!r.classList.contains('open')) r.querySelector('.onb-hb').click(); return true; })()`);
    await app.until(`!!${hrow(h)}?.querySelector('.onb-real')`, 10_000);
    await wait(500);
  };
  for (const vp of VIEWPORTS) {
    for (const mode of MODES) {
      const tag = `${vp.name}-${mode}`;
      const route = "Setup guide > Harnesses";
      const ready = `document.querySelector('.onb .onb-stage')?.dataset.step === 'harnesses' && !!${hrow("codex")} && !!${hrow("my-agent")}`;
      await fresh(vp, mode, "harnesses", ready);

      // 4. One way in: my-agent's panel opens on its off cue, as far under its row as Codex's way-in control.
      // The rows open one at a time: Codex's way-in control measured first, then my-agent opened in its place.
      await openRow("codex");
      const codex = await app.run(`${FIRST}(${hrow("codex")})`);
      await openRow("my-agent");
      const both = `(() => ({ codex: ${J(codex)}, mine: ${FIRST}(${hrow("my-agent")}), overflow: ${OVERFLOW} }))()`;
      await record(route, "harnesses-single-way", tag, vp, mode, both, (a, b) => [
        [`ChatGPT opens on its way-in control (${a?.codex?.first})`, a?.codex?.segs === 1],
        [`my-agent has no way-in control, its off cue first (${a?.mine?.first})`, a?.mine?.segs === 0 && /onb-prst/.test(a?.mine?.first ?? "")],
        [`my-agent's first part as far under its row as ChatGPT's control (${a?.mine?.gap} / ${a?.codex?.gap}; was ${b?.mine?.gap} / ${b?.codex?.gap})`, typeof a?.mine?.gap === "number" && near(a.mine.gap, a.codex.gap, 1)],
      ], `${hrow("my-agent")}`);

      // 3. Add a provider, from Codex's picker (a fresh page: the before pass took this change's rules out of the last).
      await fresh(vp, mode, "harnesses", ready);
      await openRow("codex");
      await click(`.onb .onb-hr[data-harness=codex] .onb-real button`, "Add a provider");
      await app.until(`!!${hrow("codex")}?.querySelector('.onb-real > .acx-add h2')`, 10_000);
      await record(route, "harnesses-add-provider", tag, vp, mode, `${ADD}(${hrow("codex")}?.querySelector('.onb-real'))`, (a, b) => [
        [`Add a provider 12 under the way-in control (${a?.segToBox}, was ${b?.segToBox})`, near(a?.segToBox, 12)],
        [`"API providers" on its top, its words' own leading alone over them (${a?.segToName}, was ${b?.segToName})`, typeof a?.segToName === "number" && a.segToName >= 12 && a.segToName <= 16],
        [`its name 8 to 14 over its hairline (${a?.nameToRule}, was ${b?.nameToRule})`, typeof a?.nameToRule === "number" && a.nameToRule >= 8 && a.nameToRule <= 14],
        [`its first row right on the hairline (${a?.headToList}, was ${b?.headToList})`, near(a?.headToList, 0)],
        [`Cancel 12 under the last row (${a?.listToCancel}, was ${b?.listToCancel})`, near(a?.listToCancel, 12)],
        [`the hairline kept (${a?.rule})`, a?.rule === "1px"],
        ...(vp.finger ? [[`rows and Cancel a finger's 44 (${a?.minRow} / ${a?.cancelH})`, a?.minRow >= 44 && a?.cancelH >= 44]] : []),
        [`no page's foot under Cancel (${a?.cancelToEnd}, was ${b?.cancelToEnd})`, near(a?.cancelToEnd, 0)],
      ], `${hrow("codex")}?.querySelector('.onb-real > .acx-add')`);

      // 1. pill-router's form, from the Router row's Connect.
      await fresh(vp, mode, "harnesses", ready);
      await app.run(`document.querySelector('.onb .onb-prg button[aria-label="Connect pill-router"]')?.click(); true`);
      await app.until(`!!document.querySelector('.onb .onb-prg .onb-hx > .onb-prf')`, 10_000);
      await tested(`.onb .onb-prg .onb-prf`);
      await record(route, "harnesses-router-form", tag, vp, mode, `${FORM}(document.querySelector('.onb .onb-prg .onb-prf'))`, formChecks(vp), `document.querySelector('.onb .onb-prg .onb-prf')`);
    }
  }
} catch (e) {
  failures.push(`setup: ${e.message}`);
  console.log(`FAIL ${e.stack ?? e.message}`);
} finally {
  await app.close();
}

writeFileSync(join(out, "manifest.json"), J({ states: manifest, failures }, null, 2));
const md = [
  "# Onboarding CSS polish follow-ups: screenshots and before/after numbers",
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
