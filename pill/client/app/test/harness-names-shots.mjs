// Pictures of the harnesses by their names (Claude, ChatGPT, Muse) for the visual audit, each checked as it is taken: no
// screen says Claude Code, Codex or Muse Code (Codex Security keeps its name), and none overflows sideways.
//   - Settings > Models, its harnesses each with its mark; ChatGPT's own page, on an API provider and on its account; Muse's.
//   - The model picker on a new thread, all of it, then ChatGPT's own view of it.
//   - The setup guide: Connect your harnesses, Hand it to your agent.
//   - Where a harness was once shown by its id (claude-code, codex): the @ menu of a new thread, a task's Holder list, a
//     board agent's card. None says one now.
//   - The guide a hub without `onboarding_flow` still draws: its tour's @ menu and Runs on, and its harnesses.
// Desktop 1440x900 with a mouse, tablet 834x1194 and phone 390x844 with a finger, Ink and Paper.
//
// CHROME=… node test/harness-names-shots.mjs <folder>
// Writes <folder>/*.png and manifest.md; exits 1 when a check failed.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cmd, openApp, rows } from "./browser.mjs";
import { withHubEnv } from "./integrations-live-node.mjs";
import { MP, openPicker, showView } from "./model-picker-ui.mjs";

const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const VIEWPORTS = [
  { name: "desktop-1440x900", width: 1440, height: 900, finger: false },
  { name: "tablet-834x1194", width: 834, height: 1194, finger: true },
  { name: "phone-390x844", width: 390, height: 844, finger: true },
];
const MODES = [["dark", "ink"], ["light", "paper"]];
const title = `document.querySelector('.us-page #us-t')?.textContent.trim()`;
const chip = `document.querySelector('.comp .u-mp-chip')`;
/** The words a person sees and a screen reader is told, whole. */
const SAID = `[document.body.innerText, ...[...document.querySelectorAll('[aria-label], [title]')].filter((e) => e.getClientRects().length).flatMap((e) => [e.getAttribute('aria-label') ?? '', e.getAttribute('title') ?? ''])].join('\\n')`;
const FORMER = /Claude Code|\bCodex\b(?! Security)|Muse Code/;
/** A harness's id where its name belongs. */
const ID = /claude-code|\bcodex\b/;
/** Whether what a view is taken for stands whole in the picture, with nothing over its middle. */
const inView = (sel) => `(() => { const e = document.querySelector(${J(sel)}), r = e?.getBoundingClientRect(); return !!r && r.width > 0 && r.height > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth && e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })()`;
/** What the page is on, said when a view never comes. */
const STANDS = `(() => { const m = document.querySelector('.comp #msg'), c = document.querySelector('[data-slot=trigger-menu-content]'); return { hash: location.hash, value: m?.value, focused: !!m && document.activeElement === m, list: c ? [...c.querySelectorAll('[role=option]:not([hidden])')].slice(0, 12).map((o) => o.textContent.trim()) : null }; })()`;

const manifest = [];
let failed = 0;

/** Every viewport and mode of `app`, `scenes` given how to open an address there and how to take its picture. */
async function walk(app, scenes) {
  for (const vp of VIEWPORTS) {
    for (const [theme, mode] of MODES) {
      const tag = `${vp.name}-${theme}`;
      const fresh = async (hash, ready) => {
        await app.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: 2, mobile: vp.width <= 600 });
        await app.send("Emulation.setTouchEmulationEnabled", vp.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        const pointer = vp.finger ? ["none", "coarse"] : ["hover", "fine"];
        await app.send("Emulation.setEmulatedMedia", { features: [["hover", 0], ["any-hover", 0], ["pointer", 1], ["any-pointer", 1]].map(([name, i]) => ({ name, value: pointer[i] })) });
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main')`, 30_000);
        await app.run(`(location.hash = ${J(hash)}, true)`);
        await app.until(ready, 20_000);
        await wait(900);
      };
      const shoot = async (name, wants, { ids = false, sees = null } = {}) => {
        const file = `${name}-${tag}.png`;
        await app.shot(join(out, file));
        const said = await app.run(SAID);
        const bad = [];
        if (FORMER.test(said)) bad.push(`says "${said.match(FORMER)[0]}": ${J(said.split("\n").find((l) => FORMER.test(l)))}`);
        if (ids && ID.test(said)) bad.push(`says the id "${said.match(ID)[0]}": ${J(said.split("\n").find((l) => ID.test(l)))}`);
        for (const w of wants) if (!said.includes(w)) bad.push(`never says ${w}`);
        if (sees && !(await app.run(inView(sees)))) bad.push(`${sees} is not whole in the picture`);
        if (await app.run(`document.documentElement.scrollWidth > innerWidth + 1`)) bad.push("overflows sideways");
        failed += bad.length;
        manifest.push(`| ${file} | ${bad.join("; ") || "ok"} |`);
        console.log(`${bad.length ? "FAIL" : "ok  "} ${file}${bad.length ? `: ${bad.join("; ")}` : ""}`);
      };
      /** One view's steps: a view that never comes is pictured as it stands and counted, and the rest are still taken. */
      const view = async (name, steps) => {
        try {
          await steps();
        } catch (e) {
          failed++;
          const file = `stuck-${name}-${tag}.png`;
          await app.shot(join(out, file)).catch(() => {});
          manifest.push(`| ${file} | never came: ${e.message} |`);
          console.log(`FAIL ${file}: ${e.message}: ${J(await app.run(STANDS).catch((x) => x.message))}`);
        }
      };
      await scenes({ fresh, shoot, view, tag, vp });
    }
  }
}

let app = await openApp({ width: 1440, height: 900, hover: true });
try {
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .main')`, 30_000);
  // OpenRouter on, so ChatGPT has models of its own in the picker; Muse added, so it has a page.
  for (const [name, args] of [["account.turn_on", { account: "OpenRouter" }], ["harness.add", { name: "muse", version: "1" }]]) {
    const said = cmd(app.hub, name, args);
    if (said?.ok === false) console.log(`refused: ${name}: ${J(said)}`);
  }
  for (let i = 0; i < 100 && !rows(app.hub, "harness").some((h) => h.name === "muse" && h.state !== "available"); i++) await wait(100);

  await walk(app, async ({ fresh, shoot, view, tag, vp }) => {
    await fresh("/settings/models", `${title} === 'Models' && document.querySelectorAll('.us-page ul[aria-label=Harnesses] li').length > 5`);
    await shoot("settings-models", ["Claude", "ChatGPT", "Codex Security", "Muse"]);
    await fresh("/settings/models/codex", `${title} === 'ChatGPT' && !!document.querySelector('.us-page .hx-page')`);
    await shoot("settings-models-chatgpt", ["ChatGPT"]);
    // On its account, then back on OpenRouter, whose models the picker and the @ menu show.
    const sent = (args) => { const said = cmd(app.hub, "harness.set_auth", { harness: "codex", ...args }); if (said?.ok === false) (failed++, console.log(`FAIL refused: harness.set_auth: ${J(said)}`)); };
    await view("settings-models-chatgpt-account", async () => {
      sent({ mode: "account" });
      await app.until(`!!document.querySelector('.us-page .hx-src') && !document.querySelector('.us-page .hx-src').innerText.includes('OpenRouter')`, 10_000);
      await wait(400);
      await shoot("settings-models-chatgpt-account", ["ChatGPT", "Account"], { ids: true });
    });
    sent({ mode: "api", provider: "OpenRouter" });
    await fresh("/settings/models/muse", `${title} === 'Muse'`);
    await shoot("settings-models-muse", ["Muse"]);

    await fresh("/", `!!document.querySelector('.col, .main')`);
    await app.run(`(__pill.go({ project: null, screen: { kind: "new" } }), true)`);
    await app.until(`!!${chip}?.querySelector('.u-mp-mk')`, 20_000);
    await openPicker(app, chip);
    await wait(500);
    await shoot("model-picker", ["Claude", "ChatGPT"]);
    await showView(app, "ChatGPT");
    await wait(400);
    const marks = await app.run(`[...document.querySelectorAll('${MP} .u-mp-view')].map((v) => [v.getAttribute('aria-label'), !!v.querySelector('use[href="#i-server"]')])`);
    const plain = marks.filter(([n, server]) => server && ["Claude", "ChatGPT", "Muse"].includes(n));
    if (plain.length) (failed++, console.log(`FAIL model-picker-${tag}: no mark of its own: ${J(plain)}`));
    await shoot("model-picker-chatgpt", ["ChatGPT"]);

    await fresh("/", `!!document.querySelector('.col, .main')`);
    await app.run(`(__pill.go({ project: null, screen: { kind: "new" } }), true)`);
    const hints = `[...document.querySelectorAll('[data-slot=trigger-menu-content] [role=option]:not([hidden]) .pka')]`;
    await view("mention-menu", async () => {
      // Home has a composer too: the @ goes in once the new thread's own has taken its place, and again if it was lost.
      for (let tries = 1; ; tries++) {
        await app.until(`!!document.querySelector('.comp #msg')`, 20_000);
        await wait(600);
        await app.run(`(() => { const t = document.querySelector('.comp #msg'); t.focus(); t.value = ''; t.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' })); return true; })()`);
        await app.send("Input.insertText", { text: "@" });
        const came = await app.until(`${hints}.some((h) => h.textContent === 'ChatGPT')`, 8_000).then(() => true, (e) => { if (tries >= 3) throw e; });
        if (came) break;
      }
      // Where Claude's models end and ChatGPT's begin.
      await app.run(`(${hints}.find((h) => h.textContent === 'ChatGPT').closest('[role=option]').scrollIntoView({ block: 'center' }), true)`);
      await wait(400);
      await shoot("mention-menu", ["Claude", "ChatGPT"], { ids: true, sees: "[data-slot=trigger-menu-content]" });
    });

    const project = app.world.projects[0];
    await view("task-holder", async () => {
      const outcome = rows(app.hub, "outcome").find((o) => o.title === "Companion app v1");
      const task = rows(app.hub, "item").find((i) => i.title === "Restart the dashboard proxy on dev");
      await fresh("/", `!!document.querySelector('.col, .main')`);
      await app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "outcome", id: ${J(outcome.id)}, item: ${J(task.id)} } }), true)`);
      await app.until(`!!document.querySelector('.itm .chip')`, 20_000);
      await app.run(`(document.querySelector('.itm .chip').click(), true)`);
      await app.until(`document.querySelectorAll('.hdp [role=option] .pka').length > 1`, 10_000);
      await wait(500);
      await shoot("task-holder", ["Claude", "ChatGPT"], { ids: true, sees: ".hdp" });
    });

    await view("board-agent-card", async () => {
      await fresh("/", `!!document.querySelector('.col, .main')`);
      await app.run(`(__pill.go({ project: ${J(project)}, screen: { kind: "board" } }), true)`);
      await app.until(`document.querySelectorAll('.s10m .ab-log a.ab-who').length > 3`, 20_000);
      // A card whose agent is on ChatGPT, else on Claude.
      const cardOn = `[...document.querySelectorAll('.ab-card[data-open] .ab-kv dt')].find((d) => d.textContent === 'Harness')?.nextElementSibling.textContent`;
      const handles = await app.run(`[...new Set([...document.querySelectorAll('.s10m .ab-log a.ab-who')].map((a) => a.textContent))]`);
      const open = async (handle) => {
        // The name brought into view before it is pressed: the card opens against it, and the log stands at its end.
        const who = `[...document.querySelectorAll('.s10m .ab-log a.ab-who')].findLast((a) => a.textContent === ${J(handle)})`;
        await app.run(`(${who}.scrollIntoView({ block: 'center' }), true)`);
        await wait(300);
        await app.run(`(${who}.click(), true)`);
        await app.until(`document.querySelector('.ab-card[data-open] .ab-chd')?.textContent === ${J(handle)}`, 10_000);
        return app.run(cardOn);
      };
      let on = null;
      for (const handle of handles) if ((on = await open(handle)) === "ChatGPT") break;
      if (on !== "ChatGPT") on = await open(handles[0]);
      await wait(900);
      await shoot("board-agent-card", ["Harness", on ?? "Claude"], { ids: true, sees: ".ab-card[data-open]" });
    });

    await fresh("/onboarding/harnesses", `document.querySelectorAll('.onb-hr').length > 1`);
    await shoot("setup-harnesses", ["Claude", "ChatGPT"]);
    await fresh("/onboarding/agent", `!!document.querySelector('.onb-prompt')`);
    // A phone is not the computer Pill runs on, so there it is named.
    await shoot("setup-agent", [vp.name.startsWith("phone") ? "Paste this into any coding agent on " : "Paste this into any coding agent on this computer."]);
  });
} finally {
  await app.close();
}

const heading = `document.querySelector('.onb #onb-h')?.textContent.trim()`;
const show = (sel) => `(document.querySelector(${J(sel)}).scrollIntoView({ block: 'center' }), true)`;
app = await withHubEnv({ PILL_HUB_FEATURES: "-onboarding_flow" }, () => openApp({ width: 1440, height: 900, hover: true }));
try {
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col, .main')`, 30_000);
  await walk(app, async ({ fresh, shoot, vp }) => {
    await fresh("/onboarding/how/3", `${heading} === 'Home and projects'`);
    await app.run(`(document.querySelector('.onb .onb-mini [aria-label="Pick who answers"]').click(), true)`);
    await app.until(`document.querySelectorAll('.onb .onb-menu button').length === 3`, 5_000);
    await app.run(show(".onb .onb-menu"));
    await wait(400);
    await shoot("setup-tour-models", ["Anthropic", "OpenAI"]);
    await fresh("/onboarding/how/4", `${heading} === 'Roles for strengths, not job titles'`);
    await shoot("setup-tour-runs-on", ["Hive runs on", "Claude", "ChatGPT"]);
    await fresh("/onboarding/harnesses", `${heading} === 'Connect your harnesses' && document.querySelectorAll('.onb .onb-mini [data-model]').length > 1`);
    if (vp.name.startsWith("phone")) await shoot("setup-guide-harnesses-top", ["like Claude or ChatGPT"]);
    await app.run(show(".onb .onb-mini"));
    await wait(400);
    await shoot("setup-guide-harnesses", ["like Claude or ChatGPT", "ChatGPT: "]);
  });
} finally {
  await app.close();
}
writeFileSync(join(out, "manifest.md"), `| Picture | Checks |\n| --- | --- |\n${manifest.join("\n")}\n`);
console.log(`${manifest.length} pictures, ${failed} failed checks`);
process.exitCode = failed ? 1 : 0;
