// Pictures of the per-harness model switches' R2 residuals, for the Step 3 visual audit, each checked as it is taken:
//   - Codex on the demo's OpenRouter, which the seed turns off (#28877): Codex runs none of the models a turned-off
//     provider lists, so its page draws no Models section, never "0 of 0 on"; under its off cue, Open provider settings
//     (no Connection row from the provider's last check, which OpenRouter is given first so the check is real, #35823
//     n1, m-b, M1), which opens OpenRouter's own page; and the guide's Harnesses step with Codex opened: "OpenRouter:
//     Off" on its row, the off cue over its picker, no Connection row (#35823 P2-1).
//   - Claude Code on pill-router with every model turned off on pill-router's own page, and no word of its own
//     (#29238 m1): its pill-router panel says Models "0 on", never "None for Claude Code yet".
//   - pill-router's own page with each model off ("0 of 2 on"), as the member left it.
//   - The guide's Agent step (Hand it to your agent) with Codex on OpenRouter switched off waiting on its way in: the
//     way-in control, the off cue and the picker 12 apart, never 24 (the checklist's grid gap plus the Harnesses
//     step's own margins, #49126 m1); and the Harnesses step's panel 12 apart too. On a bare hub of its own where Codex
//     is the only harness added, so no other harness's sign-in or setup is the one the checklist opens.
// Desktop 1440x900 with a mouse, tablet 834x1194 and phone 390x844 with a finger, Ink and Paper.
//
// A real hub (demo/run.mjs) and a stand-in pill-router on this machine, as pill-router.test.mjs has it.
//
// CHROME=… node test/harness-model-toggles-r2-shots.mjs <folder>
// Writes <folder>/*.png, manifest.json and manifest.md; exits 1 when a check failed.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const settle = async (ok, tries = 300) => {
  for (let i = 0; i < tries && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
  return ok();
};

const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const BAD = /[·—–]/;
/** The way-in control, the off cue and the picker in a harness's panel (`.onb-real`): the gaps between them, in px. */
const GAPS = `((real) => {
  const box = (sel) => real?.querySelector(sel)?.getBoundingClientRect() ?? null;
  const seg = box(':scope > .onb-seg');
  const cue = box(':scope > .onb-prst');
  const picker = box(':scope > .onb-prst + .stk');
  const px = (n) => Math.round(n * 10) / 10;
  return { cue: seg && cue ? px(cue.top - seg.bottom) : null, picker: cue && picker ? px(picker.top - cue.bottom) : null };
})`;
/** 12 between them (10 to 14 for rounding), never the 24 of a margin added to a grid gap. */
const near12 = (n) => typeof n === "number" && n >= 10 && n <= 14;
const gapChecks = (g) => [
  [`the off cue 12 under the way-in control (${g?.cue ?? "none"})`, near12(g?.cue)],
  [`the picker 12 under the off cue (${g?.picker ?? "none"})`, near12(g?.picker)],
];
/**
 * The Agent step's harness panel as the polish round left it: the way-in control hugging its parts; the provider
 * picker, Add a provider and Continue on one tone, the ground's step, never the ground itself; Add a provider close
 * under the picker; Copy prompt flush with the prompt and clear of its card's foot.
 */
const POLISH = `((real) => {
  const px = (n) => Math.round(n * 10) / 10;
  const box = (el) => el?.getBoundingClientRect() ?? null;
  const clear = (c) => !c || c === 'transparent' || /rgba\\([^)]*,\\s*0\\)$/.test(c);
  // The colour an element is painted in: its own, or the nearest box under it that paints one.
  const paint = (el) => { for (let e = el; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (!clear(c)) return c; } return ''; };
  // The box that paints a control: itself, or the first part of it that paints (a select inside its wrapper).
  const painted = (el) => { if (!el) return null; if (!clear(getComputedStyle(el).backgroundColor)) return el; return [...el.querySelectorAll('*')].find((c) => !clear(getComputedStyle(c).backgroundColor)) ?? el; };
  const seg = box(real?.querySelector(':scope > .onb-seg'));
  const sel = painted(real?.querySelector('.hx-api .hx-sel'));
  const add = [...(real?.querySelectorAll('.hx-api .u-set-foot button') ?? [])].find((b) => b.textContent.trim() === 'Add a provider');
  const cont = [...document.querySelectorAll('.onb button')].find((b) => b.textContent.trim() === 'Continue');
  const card = box(document.querySelector('.onb .onb-prompt'));
  const pre = box(document.querySelector('.onb .onb-prompt pre'));
  const copy = box(document.querySelector('.onb .onb-copy'));
  const selBox = box(sel), addBox = box(add);
  return {
    segSlack: seg && real ? px(real.getBoundingClientRect().width - seg.width) : null,
    selBg: sel ? getComputedStyle(sel).backgroundColor : '',
    addBg: add ? getComputedStyle(add).backgroundColor : '',
    contBg: cont ? getComputedStyle(cont).backgroundColor : '',
    ground: paint(real?.closest('.onb-ck')),
    selToAdd: selBox && addBox ? px(addBox.top - selBox.bottom) : null,
    copyFoot: copy && card ? px(card.bottom - copy.bottom) : null,
    copyStart: copy && pre ? px(copy.left - pre.left) : null,
  };
})`;
const polishChecks = (p, vp) => [
  ...(vp.width >= 390 ? [[`the way-in control hugs its parts, narrower than its panel by over 40 (${p?.segSlack ?? "none"})`, typeof p?.segSlack === "number" && p.segSlack > 40]] : []),
  [`the picker, Add a provider and Continue on one tone (${p?.selBg} / ${p?.addBg} / ${p?.contBg})`, !!p?.selBg && p.selBg === p.addBg && p.addBg === p.contBg],
  [`that tone a step off the ground (${p?.ground})`, !!p?.ground && p.selBg !== p.ground],
  [`Add a provider 10 to 18 under the picker (${p?.selToAdd ?? "none"})`, typeof p?.selToAdd === "number" && p.selToAdd >= 10 && p.selToAdd <= 18],
  [`Copy prompt at least 12 over its card's foot (${p?.copyFoot ?? "none"})`, typeof p?.copyFoot === "number" && p.copyFoot >= 12],
  [`Copy prompt flush with the prompt's start (${p?.copyStart ?? "none"})`, typeof p?.copyStart === "number" && Math.abs(p.copyStart) <= 1],
];
/** A command through the hub's own CLI: its answer, or how it was refused. */
const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub], { stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 }).toString());
  } catch (e) {
    return { ok: false, error: `${e.stdout ?? ""}${e.stderr ?? ""}`.trim() };
  }
};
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

const VIEWPORTS = [
  { name: "1440x900", width: 1440, height: 900, finger: false },
  { name: "834x1194-coarse", width: 834, height: 1194, finger: true },
  { name: "390x844-coarse", width: 390, height: 844, finger: true },
];
const MODES = ["ink", "paper"];
const title = `document.querySelector('.us-page #us-t')?.textContent.trim()`;
const harnessPage = (label) => `${title} === ${J(label)} && !!document.querySelector('.us-page .hx-page')`;
const prRow = `document.querySelector('.us-page ul[aria-label=Providers] > li:first-child .u-row')`;
const FACTS = `(() => {
  const col = document.querySelector('.us-page .u-set-col');
  const text = document.querySelector('.us-page')?.innerText ?? '';
  const fact = (root, name) => [...(root?.querySelectorAll('.acx-rows > li') ?? [])].find((r) => r.querySelector('.u-row-n')?.textContent.trim() === name);
  const panel = document.querySelector('.us-page .hx-pr');
  const picker = document.querySelector('.us-page .hx-api');
  const prModels = document.querySelector('.us-page .pr-models');
  return {
    text,
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
    // The page's Models headings: the harness's own section, where it draws one.
    sections: [...(col?.querySelectorAll('h2, h3') ?? [])].filter((h) => h.textContent.trim() === 'Models').length,
    zeroOfZero: /\\b0 of 0 on\\b/.test(text),
    noneOn: /No model is on/.test(text),
    off: document.querySelector('.us-page .hx-off')?.textContent.trim() ?? '',
    openProvider: document.querySelector('.us-page .hx-off-act > .u-btn')?.textContent.trim() ?? '',
    connection: !!fact(picker, 'Connection'),
    panel: !!panel,
    panelModels: fact(panel, 'Models')?.querySelector('.u-set-v')?.textContent.trim() ?? '',
    prNote: prModels?.querySelector('.u-set-note')?.textContent.trim() ?? '',
    prSwitches: [...(prModels?.querySelectorAll('.acx-ml > li [role=switch]') ?? [])].map((s) => s.getAttribute('aria-checked')),
  };
})()`;

const manifest = [];
const failures = [];

/** A stand-in pill-router: `/v1/capabilities` as pill-router 0.2 answers it, any other path 404 (pill-router.test.mjs). */
const router = await new Promise((done) => {
  const caps = {
    service: "pill-router",
    version: "0.2.0",
    auth: { data_plane_protected: false },
    grant_brokers: { antigravity: { available: false } },
    models: [
      { id: "gpt-6-sol", wires: ["openai_responses", "openai_chat"], recommended_harnesses: ["codex", "opencode"] },
      { id: "claude-opus-5-5", wires: ["anthropic"], recommended_harnesses: ["claude-code"] },
    ],
  };
  const server = createServer((req, res) => {
    res.writeHead(req.url === "/v1/capabilities" ? 200 : 404, { "content-type": "application/json" });
    res.end(req.url === "/v1/capabilities" ? J(caps) : "{}");
  });
  server.listen(0, "127.0.0.1", () => done({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
});

const app = await openApp({ width: 1440, height: 900, hover: true });
try {
  const send = (name, args) => app.run(`__pill.the().send(${J(name)}, ${J(args)}).answer.then(() => true)`);
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .main')`, 30_000);
  // pill-router connected, both its models synced, each turned off on its own page; Claude Code put on it, with no
  // word of its own on any model.
  await send("pill_router.connect", { url: router.url });
  const pr = () => rows(app.hub, "workspace")[0]?.pill_router ?? null;
  if (!(await settle(() => Object.keys(pr()?.models ?? {}).length === 2))) throw new Error(`pill-router never synced its 2 models: ${J(pr())}`);
  for (const model of ["gpt-6-sol", "claude-opus-5-5"]) await send("pill_router.set_model", { model, enabled: false });
  await send("harness.set_auth", { harness: "claude-code", mode: "pill_router" });
  const ready = () => Object.values(pr()?.models ?? {}).every((m) => m.enabled === false) && rows(app.hub, "workspace")[0]?.routing?.harnesses?.["claude-code"]?.mode === "pill_router";
  if (!(await settle(ready))) throw new Error(`setup never settled: ${J({ pr: pr(), routing: rows(app.hub, "workspace")[0]?.routing })}`);
  // No harness's own word on any pill-router model: every switch off is pill-router's own (#29238 m1).
  const own = rows(app.hub, "workspace")[0]?.routing?.harness_models?.["claude-code"]?.pill_router ?? {};
  if (Object.keys(own).length) throw new Error(`Claude Code has its own word on pill-router models: ${J(own)}`);
  // OpenRouter with a check of its own on record (#35823 M1): the hidden Connection row is then a real check, failing
  // if the picker ever drew the last check of a provider switched off again. The demo reaches no provider, so the try
  // is refused or fails; either way the hub keeps how it fared (`api.tested`), off or on.
  await send("api_provider.test", { name: "OpenRouter" });
  const openRouter = () => rows(app.hub, "account").find((a) => a.name === "OpenRouter");
  if (!(await settle(() => !!openRouter()?.api?.tested, 900))) throw new Error(`OpenRouter's check never landed: ${J(openRouter()?.api ?? null)}`);
  if (openRouter()?.state !== "off") throw new Error(`OpenRouter is not off: ${J(openRouter()?.state)}`);

  for (const vp of VIEWPORTS) {
    for (const mode of MODES) {
      const tag = `${vp.name}-${mode}`;
      const fresh = async (hash, ready) => {
        await emulate(app, vp);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main')`, 30_000);
        await media(app, vp);
        await app.run(`location.hash = ${J(hash)}`);
        await app.until(ready, 20_000);
        await wait(900);
      };
      /** The page at rest, top to bottom: its scroller stepped a screen at a time (three at most). */
      const shoot = async (name) => {
        const files = [];
        await app.run(`window.__scroller = (() => { const at = document.querySelector('.us-page .u-set-col'); let s = at?.parentElement; while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight + 1)) s = s.parentElement; return s ?? document.scrollingElement; })(); window.__scroller.scrollTop = 0; true`);
        for (let i = 1; i <= 3; i++) {
          await wait(i === 1 ? 350 : 250);
          const file = `${name}-${tag}-${i}.png`;
          await app.shot(join(out, file));
          files.push(file);
          const more = await app.run(`(() => { const s = window.__scroller; const before = s.scrollTop; s.scrollTop = before + s.clientHeight - 96; return s.scrollTop > before + 4; })()`);
          if (!more) break;
        }
        return files;
      };
      const state = async (route, name, checks) => {
        const files = await shoot(name);
        const f = await app.run(FACTS);
        const failed = [];
        for (const [what, ok] of checks(f)) if (!ok) failed.push(what);
        if (BAD.test(f.text)) failed.push("a mid-dot or dash on the page");
        if (f.overflow) failed.push("the page overflows sideways");
        if (f.zeroOfZero) failed.push('"0 of 0 on" on the page');
        manifest.push({ route, state: name, viewport: vp.name, theme: mode, files, facts: { sections: f.sections, off: f.off, panelModels: f.panelModels, prNote: f.prNote, prSwitches: f.prSwitches }, failed });
        for (const w of failed) failures.push(`${route} / ${name} [${tag}]: ${w}`);
        console.log(`${failed.length ? "FAIL" : "ok  "} ${route} / ${name} [${tag}]${failed.length ? `: ${failed.join("; ")}` : ""}`);
      };

      // Codex on the seed's OpenRouter, turned off: no Models section at all.
      await fresh("/settings/models/codex", harnessPage("Codex"));
      await state("Settings > Models > Codex", "codex-provider-off", (f) => [
        ["no Models section for a source that is off", f.sections === 0],
        ['never "No model is on"', !f.noneOn],
        ["says its provider is off", /is off/.test(f.off)],
        ["Open provider settings under the cue", f.openProvider === "Open provider settings"],
        ["no Connection row while the provider is off", !f.connection],
      ]);
      // The button opens the provider's own page, where it is turned on again.
      {
        const opened = (await app.run(`(() => { const b = document.querySelector('.us-page .hx-off-act > .u-btn'); b?.click(); return !!b; })()`)) && (await app.until(`${title} === 'OpenRouter'`, 10_000).then(() => true, () => false));
        if (!opened) failures.push(`Settings > Models > Codex / codex-provider-off [${tag}]: Open provider settings never opened OpenRouter's page`);
        console.log(`${opened ? "ok  " : "FAIL"} Settings > Models > Codex / open provider settings [${tag}]`);
      }

      // The guide's Harnesses step, Codex opened: its row says "OpenRouter: Off" in the fault colour, its panel the off
      // cue over the picker, and no Connection row from OpenRouter's last check (#35823 P2-1).
      {
        const row = `document.querySelector('.onb .onb-hr[data-harness=codex]')`;
        await app.run(`window.__pill.onboarding.open('harnesses')`);
        await app.until(`document.querySelector('.onb .onb-stage')?.dataset.step === 'harnesses' && !!${row}`, 15_000);
        await app.run(`(() => { const r = ${row}; if (!r.classList.contains('open')) r.querySelector('.onb-hb').click(); return true; })()`);
        await app.until(`!!${row}?.querySelector('.onb-real')`, 10_000);
        await wait(600);
        await app.run(`${row}.scrollIntoView({ block: 'start' }); true`);
        await wait(350);
        const file = `onboarding-codex-provider-off-${tag}-1.png`;
        await app.shot(join(out, file));
        const f = await app.run(`(() => {
          const r = ${row};
          const sub = r?.querySelector('.onb-hb .st2');
          const cue = r?.querySelector('.onb-real > .onb-prst.onb-fault');
          const facts = [...(r?.querySelectorAll('.onb-real .acx-rows > li') ?? [])].map((li) => li.querySelector('.u-row-n')?.textContent.trim());
          // Drawn in the fault colour, not only named so: the same colour as the cue's, never the row's own grey.
          const subFault = !!sub && !!cue && sub.classList.contains('onb-fault') && getComputedStyle(sub).color === getComputedStyle(cue).color;
          return { sub: sub?.textContent.trim() ?? '', subFault, cue: cue?.textContent.trim() ?? '', facts, gaps: ${GAPS}(r?.querySelector('.onb-real')), text: document.querySelector('.onb')?.innerText ?? '', overflow: document.documentElement.scrollWidth > innerWidth + 1 };
        })()`);
        const failed = [];
        for (const [what, ok] of [
          ['its row says "OpenRouter: Off"', f.sub === "OpenRouter: Off"],
          ["in the fault colour", f.subFault],
          ["its panel says OpenRouter is off", /^OpenRouter is off, so Codex can't run\./.test(f.cue)],
          ["the picker is there", f.facts.includes("Provider")],
          ["no Connection row while the provider is off", !f.facts.includes("Connection")],
          ...gapChecks(f.gaps),
        ]) if (!ok) failed.push(what);
        if (BAD.test(f.text)) failed.push("a mid-dot or dash in the guide");
        if (f.overflow) failed.push("the page overflows sideways");
        manifest.push({ route: "Setup guide > Harnesses > Codex", state: "onboarding-codex-provider-off", viewport: vp.name, theme: mode, files: [file], facts: { sub: f.sub, cue: f.cue, rows: f.facts, gaps: f.gaps }, failed });
        for (const w of failed) failures.push(`Setup guide > Harnesses > Codex / onboarding-codex-provider-off [${tag}]: ${w}`);
        console.log(`${failed.length ? "FAIL" : "ok  "} Setup guide > Harnesses > Codex / onboarding-codex-provider-off [${tag}] gaps ${J(f.gaps)}${failed.length ? `: ${failed.join("; ")}` : ""}`);
        await app.run(`(() => { window.__pill.onboarding.close(); localStorage.removeItem('pill.welcome-seen'); window.__pill.onboarding.reset(); return true; })()`);
        await app.until(`!document.querySelector('.onb')`, 5_000).catch(() => null);
      }

      // Claude Code on pill-router, each model off on pill-router's page: Models "0 on".
      await fresh("/settings/models/claude-code", `${harnessPage("Claude Code")} && !!document.querySelector('.us-page .hx-pr')`);
      await state("Settings > Models > Claude Code", "claude-code-pill-router-all-off", (f) => [
        ["the pill-router panel drawn", f.panel],
        ['Models says "0 on"', f.panelModels === "0 on"],
        ['never "None for Claude Code yet"', !/None for Claude Code yet/.test(f.text)],
      ]);

      // pill-router's own page: both models synced, each off.
      await fresh("/settings/models", `${title} === 'Models' && !!${prRow}`);
      await app.run(`${prRow}.click()`);
      await app.until(`${title} === 'pill-router' && !!document.querySelector('.us-page .pr-models')`, 15_000);
      await wait(500);
      await state("Settings > Models > pill-router", "pill-router-all-off", (f) => [
        ['"0 of 2 on"', f.prNote === "0 of 2 on"],
        ["each switch off", f.prSwitches.length === 2 && f.prSwitches.every((c) => c === "false")],
      ]);
    }
  }
} finally {
  await app.close();
  router.close();
}

// The guide's Agent step, Codex waiting on its way in on OpenRouter switched off. Its own bare hub: the seeded one adds
// Claude Code first (on pill-router, so the checklist's harness line is done; or not set up, so it is the one opened),
// and roles name it, so it stays. Here Codex is the only harness added: no sign-in waits and no other harness is
// unready, so the checklist opens Codex's panel (`AgentStep`'s `waitingHarness`).
{
  const agent = await openApp({ bare: true, width: 1440, height: 900, hover: true });
  const tag0 = "Setup guide > Hand it to your agent > Codex";
  try {
    await agent.until(`typeof __pill !== 'undefined'`, 30_000);
    const added = () => rows(agent.hub, "harness").filter((h) => h.state !== "available").map((h) => h.name);
    const setup = [];
    for (const h of added()) if (h !== "codex") setup.push(["harness.remove", h, cmd(agent.hub, "harness.remove", { harness: h })]);
    if (!added().includes("codex")) setup.push(["harness.add", "codex", cmd(agent.hub, "harness.add", { name: "codex", version: "1" })]);
    setup.push(["api_provider.add", "OpenRouter", cmd(agent.hub, "api_provider.add", { name: "OpenRouter", preset: "openrouter", wire: "openai_compatible", models: { "GPT-6 Sol": "openai/gpt-6-sol", "GPT-6 Terra": "openai/gpt-6-terra" }, harnesses: ["codex"], verify: false, key: "demo-openrouter" })]);
    setup.push(["harness.set_auth", "codex", cmd(agent.hub, "harness.set_auth", { harness: "codex", mode: "api", provider: "OpenRouter" })]);
    setup.push(["account.turn_off", "OpenRouter", cmd(agent.hub, "account.turn_off", { account: "OpenRouter" })]);
    const openRouter = () => rows(agent.hub, "account").find((a) => a.name === "OpenRouter");
    const codexMode = () => rows(agent.hub, "workspace")[0]?.routing?.harnesses?.codex?.mode ?? null;
    const settled = await settle(() => added().join() === "codex" && openRouter()?.state === "off" && codexMode() === "api", 100);
    if (!settled) {
      const refused = setup.filter((x) => x[2]?.ok === false);
      for (const [name, on, answer] of refused) console.log(`refused: ${name} ${on}: ${answer.error ?? J(answer)}`);
      throw new Error(`the Agent step's hub never settled: ${J({ added: added(), openRouter: openRouter()?.state ?? null, codex: codexMode(), refused: refused.length })}`);
    }

    for (const vp of VIEWPORTS) {
      for (const mode of MODES) {
        const tag = `${vp.name}-${mode}`;
        await emulate(agent, vp);
        await agent.send("Page.navigate", { url: `http://127.0.0.1:${agent.port}/?mode=${mode}#/` });
        await agent.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}'`, 30_000);
        await media(agent, vp);
        const real = `document.querySelector('.onb .onb-ck [data-check=harness] .sub.onb-hx > .onb-real')`;
        await agent.run(`window.__pill.onboarding.open('agent')`);
        await agent.until(`document.querySelector('#onb-h')?.textContent.trim() === 'Hand it to your agent' && !!${real}?.querySelector(':scope > .onb-prst.onb-fault')`, 20_000);
        await wait(900);
        await agent.run(`document.querySelector('.onb [data-check=harness]').scrollIntoView({ block: 'center' }); true`);
        await wait(350);
        const file = `onboarding-agent-codex-provider-off-${tag}-1.png`;
        await agent.shot(join(out, file));
        const f = await agent.run(`(() => {
          const r = ${real};
          const facts = [...(r?.querySelectorAll('.acx-rows > li') ?? [])].map((li) => li.querySelector('.u-row-n')?.textContent.trim());
          return {
            line: document.querySelector('.onb [data-check=harness] small')?.textContent.trim() ?? '',
            cue: r?.querySelector(':scope > .onb-prst.onb-fault')?.textContent.trim() ?? '',
            facts,
            gaps: ${GAPS}(r),
            polish: ${POLISH}(r),
            text: document.querySelector('.onb')?.innerText ?? '',
            overflow: document.documentElement.scrollWidth > innerWidth + 1,
          };
        })()`);
        const failed = [];
        for (const [what, ok] of [
          ['its line says "Added, set up to use it"', f.line === "Added, set up to use it"],
          ["Codex's panel says OpenRouter is off", /^OpenRouter is off, so Codex can't run\./.test(f.cue)],
          ["the picker is there", f.facts.includes("Provider")],
          ["no Connection row while the provider is off", !f.facts.includes("Connection")],
          ...gapChecks(f.gaps),
          ...polishChecks(f.polish, vp),
        ]) if (!ok) failed.push(what);
        if (BAD.test(f.text)) failed.push("a mid-dot or dash in the guide");
        if (f.overflow) failed.push("the page overflows sideways");
        manifest.push({ route: tag0, state: "onboarding-agent-codex-provider-off", viewport: vp.name, theme: mode, files: [file], facts: { line: f.line, cue: f.cue, rows: f.facts, gaps: f.gaps, polish: f.polish }, failed });
        for (const w of failed) failures.push(`${tag0} / onboarding-agent-codex-provider-off [${tag}]: ${w}`);
        console.log(`${failed.length ? "FAIL" : "ok  "} ${tag0} / onboarding-agent-codex-provider-off [${tag}] gaps ${J(f.gaps)} polish ${J(f.polish)}${failed.length ? `: ${failed.join("; ")}` : ""}`);
      }
    }
  } catch (e) {
    failures.push(`${tag0}: ${e.message}`);
    console.log(`FAIL ${tag0}: ${e.message}`);
  } finally {
    await agent.close();
  }
}

writeFileSync(join(out, "manifest.json"), J({ states: manifest, failures }, null, 2));
const md = [
  "# Per-harness model toggles R2 residuals: screenshots",
  "",
  "| Route | State | Viewport | Theme | Files | Result |",
  "| --- | --- | --- | --- | --- | --- |",
  ...manifest.map((m) => `| ${m.route} | ${m.state} | ${m.viewport} | ${m.theme} | ${m.files.join(", ")} | ${m.failed.length ? `FAIL: ${m.failed.join("; ")}` : "ok"} |`),
  "",
  failures.length ? `**${failures.length} check(s) failed.**` : "**Every check passed.**",
];
writeFileSync(join(out, "manifest.md"), md.join("\n") + "\n");
console.log(failures.length ? `\n${failures.length} check(s) failed` : `\nall ${manifest.length} states ok`);
process.exit(failures.length ? 1 : 0);
