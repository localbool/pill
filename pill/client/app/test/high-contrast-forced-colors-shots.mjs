// Pictures of Windows' High Contrast (`forced-colors: active`) in the running app, for the UI quality gate's look by eye
// (engineering/ui-quality-gate): a harness's page (the reported screen: its Source choice, Settings' list, its buttons),
// a setup sheet (a choice, a primary and a second button side by side), a composer's chips and a View on the kit, at the
// desktop (1440x900, a mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger), in the dark and the light
// High Contrast; all but the View also as they were (`-before`: this change's own rules taken out of the page), and the desktop with no forced
// colors as the control. What it shares with high-contrast-forced-colors.test.mjs is exported. Not a test of the suite.
//
//   CHROME=… node test/high-contrast-forced-colors-shots.mjs <folder>

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";

const J = JSON.stringify;
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const VIEWS = [
  { view: "desktop", width: 1440, height: 900, finger: false },
  { view: "tablet", width: 834, height: 1194, finger: true },
  { view: "phone", width: 390, height: 844, finger: true },
];
export const MODES = ["ink", "paper"];

/** The media a page is drawn for: the pointer's, the system's scheme (High Contrast's palette follows it; the app's mode unless said), forced colors. */
export const media = ({ finger, mode, forced, scheme = mode }) => [
  ...["hover", "any-hover"].map((name) => ({ name, value: finger ? "none" : "hover" })),
  ...["pointer", "any-pointer"].map((name) => ({ name, value: finger ? "coarse" : "fine" })),
  { name: "prefers-color-scheme", value: scheme === "ink" ? "dark" : "light" },
  { name: "forced-colors", value: forced ? "active" : "none" },
];

/** The app at `hash`, in one mode, with forced colors or without, waited on until `ready`. */
export async function at(app, { width, height, finger, mode, scheme, forced, hash, ready }) {
  await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await app.send("Emulation.setEmulatedMedia", { features: media({ finger, mode, scheme, forced }) });
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
  // From a blank page: a move to another `#` alone keeps the document, and the stylesheets BEFORE took rules out of.
  await app.send("Page.navigate", { url: "about:blank" });
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}${hash}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await app.until(`matchMedia('(forced-colors: active)').matches === ${!!forced}`, 5_000);
  await app.until(ready, 30_000);
  await app.run(`document.fonts.ready.then(() => true)`);
  await wait(600);
}

const PAGE = `!!document.querySelector('.us-page #us-t')?.textContent`;
export const HARNESS = { name: "harness", hash: "#/settings/models/claude-code", ready: `${PAGE} && !!document.querySelector('.us-page .hx-seg') && !!document.querySelector('.us-page .u-btn')` };
/** WhatsApp's setup sheet: "Can do" is a choice, its foot a primary button beside a second one. */
export const SETUP = { name: "setup", hash: "#/settings/integrations/wacli", ready: `${PAGE} && !!document.querySelector('.us-page .u-btn.pri')` };
export async function openSetup(app) {
  await app.run(`(document.querySelector('.us-page .u-btn.pri').click(), true)`);
  await app.until(`!!document.querySelector('.u-sheet .u-seg') && !!document.querySelector('.u-sheet .u-sheet-f .u-btn')`, 15_000);
  await wait(500);
}

/** A new Home discussion: the model's and the place's chips, buttons of the kit's own, in the composer's bar. */
export const COMPOSER = { name: "composer", hash: "", ready: `!!document.querySelector('.col, .main')` };
export async function openComposer(app) {
  await app.run(`(__pill.go({ project: null, screen: { kind: "new" } }), true)`);
  await app.until(`!!document.querySelector('.comp .u-mp-chip')`, 15_000);
  await wait(500);
}

const SLUG = "high-contrast";
const HTML = `<main class="u-page"><section class="u-sec"><h2 class="u-h2">Open issues</h2>
<div class="u-seg" aria-label="Show"><button type="button" aria-pressed="true">Open</button><button type="button" aria-pressed="false">Waiting</button><button type="button" aria-pressed="false" disabled>Closed</button></div>
<div class="u-seg" role="tablist" aria-label="Group by"><span role="tab" tabindex="0" aria-selected="true">Owner</span><span role="tab" tabindex="-1" aria-selected="false">Priority</span></div>
<div class="u-seg" role="radiogroup" aria-label="Density"><button type="button" role="radio" aria-checked="true">Compact</button><button type="button" role="radio" aria-checked="false">Roomy</button></div>
<div class="u-seg" aria-label="Sort"><button type="button" data-on="true">Newest</button><button type="button">Oldest</button></div>
<div class="acts"><button type="button" class="u-btn pri">Save</button><button type="button" class="u-btn">Refresh</button><button type="button" class="u-btn quiet">Cancel</button><button type="button" class="u-btn danger">Remove</button><button type="button" class="u-btn soft">Archive</button><button type="button" class="u-btn line">Details</button><button type="button" class="u-btn" disabled>Export</button><button type="button" class="u-btn pri" disabled>Send</button></div>
</section></main><style>.u-sec{display:grid;gap:12px;justify-items:start}.acts{display:flex;flex-wrap:wrap;gap:8px}</style><script>pill.ready();</script>`;
/** A View on the kit alone, on Home: every way a choice says it is made, every button. */
export function seedView(app) {
  if (!rows(app.hub, "sidebar_page").some((r) => r.slug === SLUG && !r.project)) cmd(app.hub, "sidebar_page.upsert", { home: true, slug: SLUG, title: "High contrast", icon: "check-square", html: HTML });
}
export const VIEW = { name: "view", hash: "", ready: `!!document.querySelector('.col, .main')` };
/**
 * Opens the View and attaches to its own frame (a process of its own, told the same media): `run` an expression there,
 * `hold` the nth element of a selector in states such as `hover` as the inspector does (none lets it go), its fade over.
 */
export async function openView(app, features) {
  await app.run(`(__pill.go({ project: null, screen: { kind: "view", slug: ${J(SLUG)} } }), true)`);
  await app.until(`(() => { const e = document.querySelector('.vw-screen iframe'); return !!e && e.getBoundingClientRect().height > 0; })()`, 30_000);
  let target;
  for (let tries = 0; tries < 200 && !target; tries++) {
    target = (await app.cdp("Target.getTargets", {})).targetInfos.find((x) => x.type === "iframe" && x.url.includes("/sandbox/frame"));
    if (!target) await wait(50);
  }
  if (!target) throw new Error("no View frame of its own");
  const { sessionId } = await app.cdp("Target.attachToTarget", { targetId: target.targetId, flatten: true });
  await app.cdp("Emulation.setEmulatedMedia", { features }, sessionId);
  const run = async (expression) => {
    const { result, exceptionDetails } = await app.cdp("Runtime.evaluate", { expression, returnByValue: true }, sessionId);
    if (exceptionDetails) throw new Error(`in the View: ${J(exceptionDetails).slice(0, 600)}`);
    return result.value;
  };
  let drawn = false;
  for (let tries = 0; tries < 100 && !drawn; tries++) {
    drawn = await run(`document.querySelectorAll('.acts > .u-btn').length === 8 && !!document.documentElement.dataset.pointer`);
    if (!drawn) await wait(100);
  }
  if (!drawn) throw new Error("the View drew nothing");
  /** The kit fades a control's colours (0.12s), from a frame's normal ones to High Contrast's too: read once none does. */
  const settled = async () => {
    for (let tries = 0; tries < 100; tries++) {
      if (await run(`(document.body.offsetHeight, document.getAnimations().length === 0)`)) return;
      await wait(50);
    }
    throw new Error("the View never settled");
  };
  await settled();
  await app.cdp("DOM.enable", {}, sessionId);
  await app.cdp("CSS.enable", {}, sessionId);
  const { root } = await app.cdp("DOM.getDocument", { depth: 0 }, sessionId);
  const hold = async (selector, states) => {
    const { nodeId } = await app.cdp("DOM.querySelector", { nodeId: root.nodeId, selector }, sessionId);
    if (!nodeId) throw new Error(`in the View: no ${selector}`);
    await app.cdp("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: states }, sessionId);
    await settled();
  };
  // Left attached: its media are its session's, and go with it.
  return { run, hold };
}

/** The page as it was: this change's forced-colors rules taken out of its stylesheets; how many went. */
export const BEFORE = `(() => {
  let gone = 0;
  const own = /\\.u-btn|\\.u-seg|\\.us-side-row|\\.ppi\\[aria-current/;
  const walk = (sheet) => { for (let i = sheet.cssRules.length - 1; i >= 0; i--) { const r = sheet.cssRules[i]; if (r instanceof CSSMediaRule && /forced-colors/.test(r.conditionText) && own.test(r.cssText)) { sheet.deleteRule(i); gone++; } } };
  for (const s of document.styleSheets) walk(s);
  return gone;
})()`;

async function main() {
  const out = resolve(process.argv[2] ?? "high-contrast-shots");
  mkdirSync(out, { recursive: true });
  const missed = [];
  let taken = 0;
  for (const v of VIEWS) {
    const app = await openApp({ width: v.width, height: v.height, plugins: true, hover: !v.finger });
    try {
      seedView(app);
      for (const mode of MODES)
        for (const forced of v.finger ? [true] : [true, false])
          for (const scene of [HARNESS, SETUP, COMPOSER, VIEW]) {
            const name = `${scene.name}-${v.view}-${forced ? "hc" : "normal"}-${mode === "ink" ? "dark" : "light"}`;
            const shoot = async (file) => (await wait(450), await app.shot(join(out, `${file}.png`)), taken++, console.log(`shot ${file}.png`));
            try {
              await at(app, { ...v, mode, forced, ...scene });
              if (scene === SETUP) await openSetup(app);
              if (scene === COMPOSER) await openComposer(app);
              if (scene === VIEW) await openView(app, media({ ...v, mode, forced }));
              await shoot(name);
              if (forced && scene !== VIEW) {
                if (!(await app.run(BEFORE))) throw new Error("no rule of this change in the page");
                await shoot(`${name}-before`);
              }
            } catch (e) {
              missed.push(`${name}: ${String(e.message).slice(0, 300)}`);
            }
          }
    } finally {
      await app.close();
    }
  }
  console.log(`high contrast shots: ${taken} in ${out}, ${missed.length} missed`);
  for (const m of missed) console.log(`MISS ${m}`);
  process.exit(missed.length ? 1 : 0);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
