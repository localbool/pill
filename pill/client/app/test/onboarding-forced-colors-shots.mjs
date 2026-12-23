// Pictures of the setup guide in Windows' High Contrast (`forced-colors: active`), in the running app, for the UI quality
// gate's look by eye (engineering/ui-quality-gate): the welcome, the tour's choices, chips and draft, Harnesses with a
// way in open (its account, pill-router's form, a provider's), Devices with a pairing link, the Agent step, and a phone's
// Menu. Desktop 1440x900 with a mouse, tablet 834x1194 and phone 390x844 with a finger, Dark and Light; each also as it
// was (`-before`: onboarding.css's own forced-colors rules taken out of the page) and with no forced colors, the control.
// The scenes are shared with onboarding-forced-colors.test.mjs. Not a test of the suite.
//
//   CHROME=… node test/onboarding-forced-colors-shots.mjs <folder>

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";
import { MODES, VIEWS, at, wait } from "./high-contrast-forced-colors-shots.mjs";

const J = JSON.stringify;
const on = (step, h = "") => `document.querySelector('.onb .onb-stage')?.dataset.step === ${J(step)} && ${h ? `document.querySelector('.onb #onb-h')?.textContent.trim() === ${J(h)}` : `!!document.querySelector('.onb #onb-h')`}`;
const CODEX = `document.querySelector('.onb .onb-hr[data-harness=codex]')`;
/** The button, choice or row in `within` that says `words`. */
const named = (within, words) => `[...(${within})?.querySelectorAll('button, a, summary, .u-row') ?? []].find((b) => b.textContent.trim() === ${J(words)} || (b.matches('.u-row') && b.querySelector('.u-row-n')?.textContent.trim() === ${J(words)}))`;
const press = async (app, within, words, ready) => {
  await app.until(`!!${named(within, words)}`, 15_000);
  await app.run(`(${named(within, words)}.click(), true)`);
  await app.until(ready, 20_000);
};
const openCodex = async (app) => {
  await app.run(`(${CODEX}.classList.contains('open') || ${CODEX}.querySelector('.onb-hb').click(), true)`);
  await app.until(`!!${CODEX}.querySelector('.onb-seg')`, 15_000);
};

/**
 * Each: the guide's step (and idea) it opens, what says it is drawn, what opens the rest of it (`act`), and the part the picture is centred on
 * (`look`, else the page's top). `phone`: on a phone alone.
 */
export const SCENES = [
  { name: "welcome", open: ["welcome"], ready: on("welcome") },
  {
    name: "tour-facts", open: ["how", 1], ready: on("how", "One hive mind"),
    act: async (app) => {
      await app.run(`(document.querySelector('.onb .onb-body .onb-chip:not([aria-disabled=true])')?.click(), true)`);
      await app.until(`!!document.querySelector('.onb .onb-who .trk i.k')`, 10_000);
    },
  },
  {
    name: "tour-inbox", open: ["how", 2], ready: on("how", "Two calm places"),
    act: async (app) => {
      if (!(await app.run(`!!document.querySelector('.onb .onb-opts')`))) await press(app, `document.querySelector('.onb .onb-body')`, "Inbox", `!!document.querySelector('.onb .onb-opts')`);
    },
  },
  {
    name: "tour-draft", open: ["how", 5], ready: on("how", "Plug in anything"),
    act: async (app) => {
      await app.run(`(document.querySelector('.onb .onb-body .onb-chip[aria-pressed=false]')?.click(), true)`);
      await app.until(`!!document.querySelector('.onb .onb-body .onb-chip[aria-pressed=true]') && !!document.querySelector('.onb button.onb-snd:not([aria-disabled=true])')`, 10_000);
    },
  },
  { name: "harness-account", open: ["harnesses"], ready: `${on("harnesses")} && !!${CODEX}`, look: CODEX, act: openCodex },
  {
    name: "harness-router", open: ["harnesses"], ready: `${on("harnesses")} && !!document.querySelector('.onb .onb-adv button')`, look: `document.querySelector('.onb .onb-pr')`,
    act: async (app) => {
      await app.run(`(document.querySelector('.onb .onb-pr')?.checkVisibility() || document.querySelector('.onb .onb-adv button').click(), true)`);
      await app.until(`document.querySelector('.onb .onb-pr')?.checkVisibility()`, 10_000);
      await app.run(`(document.querySelector('.onb .onb-pr [aria-label="Connect pill-router"]').click(), true)`);
      await app.until(`document.querySelectorAll('.onb .onb-pr .onb-in').length === 2`, 10_000);
    },
  },
  {
    name: "harness-provider", open: ["harnesses"], ready: `${on("harnesses")} && !!${CODEX}`, look: `${CODEX}.querySelector('.acx-capsx')`,
    act: async (app) => {
      await openCodex(app);
      await press(app, CODEX, "API provider", `!!${CODEX}.querySelector('.hx-api')`);
      await press(app, CODEX, "Add a provider", `!!${CODEX}.querySelector('.acx-add .acx-preset')`);
      await press(app, CODEX, "Custom", `!!${CODEX}.querySelector('.acx-add form.stf select') && !!${CODEX}.querySelector('.pks .chip')`);
      await app.run(`(${CODEX}.querySelector('.pks .chip[aria-pressed=false]')?.click(), true)`);
      await app.until(`!!${CODEX}.querySelector('.pks .chip[aria-pressed=true]')`, 5_000);
    },
  },
  {
    name: "devices", open: ["devices"], ready: `${on("devices")} && !!document.querySelector('.onb .onb-relay [role=switch]')`,
    act: async (app) => {
      if (!(await app.run(`!!document.querySelector('.onb .onb-opts.two')?.checkVisibility()`))) await press(app, `document.querySelector('.onb .onb-body')`, "Other ways to connect", `!!document.querySelector('.onb .onb-opts.two')?.checkVisibility()`);
      await app.run(`([...document.querySelectorAll('.onb .onb-opts.two > button')].find((b) => b.textContent.includes('Local')).click(), true)`);
      await app.until(`!!document.querySelector('.onb .onb-pairw .pqr svg')`, 20_000);
    },
  },
  { name: "agent", open: ["agent"], ready: `${on("agent")} && !!document.querySelector('.onb .onb-prompt pre')?.textContent` },
  {
    name: "menu", open: ["devices"], ready: `${on("devices")} && !!document.querySelector('.onb .onb-menu-b')`, phone: true,
    act: async (app) => {
      await app.run(`(document.querySelector('.onb .onb-menu-b').click(), true)`);
      await app.until(`!!document.querySelector('.onb .onb-sheet-in .onb-st')`, 10_000);
    },
  },
];

/** A fresh workspace with Codex and Claude Code added and none signed in. */
export async function openGuide(v) {
  const app = await openApp({ bare: true, width: v.width, height: v.height, hover: !v.finger });
  try {
    for (const name of ["codex", "claude-code"]) if (!rows(app.hub, "harness").some((h) => h.name === name && h.state !== "available")) cmd(app.hub, "harness.add", { name, version: "1" });
    // The demo adds Antigravity and its account itself, once it is up: waited for, so no scene gains a row.
    for (let tries = 0; !(rows(app.hub, "harness").some((h) => h.name === "antigravity") && rows(app.hub, "account").some((a) => a.provider === "google-antigravity")); tries++) {
      if (tries > 150) throw new Error("the demo never added Antigravity");
      await wait(200);
    }
    return app;
  } catch (e) {
    await app.close();
    throw e;
  }
}

/** The look for harnesses on each machine, answered on the page: late, it would draw the harnesses' rows anew mid-scene. */
const LOOKED = `(() => { __pill.onboarding.close(); const p = __pill.the(), read = p.read.bind(p); p.read = (name, args) => (name === 'memory.detect' ? Promise.resolve({ machines: [{ node: 'n', name: 'This Mac', connected: true, harnesses: [] }] }) : read(name, args)); return true; })()`;

/** One scene from the guide's start (its tour and progress are kept on the device), opened and still, its part in view. */
export async function openScene(app, scene, o) {
  await at(app, { ...o, hash: "#/", ready: `!!__pill.the()` });
  await app.run(LOOKED);
  await app.until(`!document.querySelector('.onb')`, 10_000);
  await app.run(`(__pill.onboarding.reset(), __pill.onboarding.open(...${J(scene.open)}), true)`);
  await app.until(scene.ready, 20_000);
  await wait(900);
  await scene.act?.(app);
  await app.run(`(document.activeElement?.blur?.(), ${scene.look ? `(${scene.look}).scrollIntoView({ block: 'center' })` : `(document.querySelector('.onbw').scrollTop = 0)`}, true)`);
  await wait(900);
}

/** The page as it was: onboarding.css's forced-colors rules taken out of its stylesheets; how many went. */
export const BEFORE = `(() => {
  let gone = 0;
  for (const sheet of document.styleSheets) for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
    const r = sheet.cssRules[i];
    if (r instanceof CSSMediaRule && /forced-colors/.test(r.conditionText) && /\\.onb\\b/.test(r.cssText)) { sheet.deleteRule(i); gone++; }
  }
  return gone;
})()`;

async function main() {
  const out = resolve(process.argv[2] ?? "onboarding-forced-colors-shots");
  mkdirSync(out, { recursive: true });
  const missed = [];
  let taken = 0;
  for (const v of VIEWS) {
    const app = await openGuide(v);
    try {
      for (const mode of MODES)
        for (const forced of [true, false])
          for (const scene of SCENES.filter((s) => !s.phone || v.view === "phone")) {
            const name = `${scene.name}-${v.view}-${mode === "ink" ? "dark" : "light"}`;
            const shoot = async (kind) => (await app.shot(join(out, `${name}-${kind}.png`)), taken++, console.log(`shot ${name}-${kind}.png`));
            try {
              await openScene(app, scene, { ...v, mode, forced });
              await shoot(forced ? "hc" : "normal");
              if (!forced) continue;
              if (!(await app.run(BEFORE))) throw new Error("no rule of this change in the page");
              await wait(450);
              await shoot("hc-before");
            } catch (e) {
              missed.push(`${name} ${forced ? "hc" : "normal"}: ${String(e.message).slice(0, 300)}`);
            }
          }
    } finally {
      await app.close();
    }
  }
  console.log(`onboarding high contrast shots: ${taken} in ${out}, ${missed.length} missed`);
  for (const m of missed) console.log(`MISS ${m}`);
  process.exit(missed.length ? 1 : 0);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
