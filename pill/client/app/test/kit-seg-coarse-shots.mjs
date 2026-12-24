// Pictures and measures of the kit's segmented control (`Seg`, kit/Field.tsx; `.u-seg`, design/unified.css) under a
// finger and a mouse, for the UI quality gate's look by eye (engineering/ui-quality-gate, Layer 2) and the item's own
// check (itm_01MAC5AZN1PEMEMVENXJ2CZBG5): under a finger every choice's own box is at least 44px high (WCAG 2.5.5; the
// Step 3b QA of #40497 measured Read-only and Standard at 40px); to a mouse the control keeps its 28px choice on a
// 32px track. Where the QA met it (WhatsApp's setup sheet, an integration's profile) and one more of its pages (Usage's
// range, group and measure), at the desktop (1440x900, a mouse), a tablet upright and on its side (834x1194,
// 1194x834, a finger) and a phone (390x844, a finger), in Ink (Dark) and Paper (Light). Every measure is said
// (`facts.json`); one that misses is said again at the end and the run exits 1. Not a test of the suite.
//
//   CHROME=… node test/kit-seg-coarse-shots.mjs <folder>

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "kit-seg-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  } catch (e) {
    return { ok: false, error: String(e.stderr || e.message).slice(0, 300) };
  }
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet-p", 834, 1194, true],
  ["tablet-l", 1194, 834, true],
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

/** Every segmented control drawn in `scope`: each choice's box and its track's, rounded to a tenth of a pixel. */
const MEASURE = (scope) => `(() => {
  const t = (n) => Math.round(n * 10) / 10;
  return [...document.querySelectorAll(${J(`${scope} .u-seg`)})].filter((s) => s.getClientRects().length).map((s) => ({
    label: s.getAttribute('aria-label') ?? '',
    track: t(s.getBoundingClientRect().height),
    items: [...s.querySelectorAll(':scope > button')].filter((b) => b.getClientRects().length).map((b) => ({ name: b.textContent.trim(), h: t(b.getBoundingClientRect().height), w: t(b.getBoundingClientRect().width) })),
  }));
})()`;
const SIDEWAYS = `Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - document.documentElement.clientWidth`;

async function check(app, at, scope, finger) {
  const segs = await app.run(MEASURE(scope));
  hold(at, "a segmented control is drawn", segs.length > 0 && segs.every((s) => s.items.length > 1), segs);
  for (const s of segs) {
    const hs = s.items.map((i) => i.h);
    if (finger) {
      hold(at, `"${s.label}": every choice at least 44px high under a finger`, hs.every((h) => h >= 44), hs);
      hold(at, `"${s.label}": the track holds its choices (48px)`, s.track >= 48 && s.track <= 48.5, s.track);
    } else {
      hold(at, `"${s.label}": every choice 28px to a mouse (unchanged)`, hs.every((h) => h === 28), hs);
      hold(at, `"${s.label}": the track 32px to a mouse (unchanged)`, s.track === 32, s.track);
    }
  }
  hold(at, "no sideways overflow", (await app.run(SIDEWAYS)) <= 0, await app.run(SIDEWAYS));
}
async function shoot(app, name) {
  await wait(450);
  const file = join(out, `${name}.png`);
  await app.shot(file);
  shots.push(`${name}.png`);
  console.log(`shot ${name}.png`);
}
async function attempt(name, fn) {
  try {
    await fn();
  } catch (e) {
    misses.push(`${name}: did not draw (${String(e.message).slice(0, 300)})`);
    console.log(`MISS ${name}: did not draw: ${String(e.message).slice(0, 300)}`);
  }
}
const go = (app, place) => app.run(`__pill.go(${J(place)})`);
const settings = (area, ...path) => ({ project: null, screen: { kind: "settings-page", area, ...(path.length ? { path } : {}) } });
const PAGE = `!!document.querySelector('.us-page #us-t')?.textContent`;
const center = (app, scope) => app.run(`(() => { const s = document.querySelector(${J(`${scope} .u-seg`)}); s?.scrollIntoView({ block: 'center' }); return !!s; })()`);

async function prepare(app, width, height, finger) {
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
  if (finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] });
  }
}
async function load(app, mode) {
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
  await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
  await wait(600);
}
/** GitHub with a profile (Work), as a member makes it: its page ends its rows in segmented choices. */
function seed(app) {
  const own = rows(app.hub, "node").filter((n) => !n.revoked && !n.sandbox);
  const studio = own.find((n) => /studio/i.test(String(n.name))) ?? own[0];
  console.log(`seed: connect github: ${J(cmd(app.hub, "integration.connect", { integration_id: "github", default_node: studio?.id })).slice(0, 200)}`);
  console.log(`seed: github Work: ${J(cmd(app.hub, "integration.profile_add", { integration_id: "github", name: "Work", account_label: "octo-work", capability_tier: "standard", git: { forge: "github", clone_mode: "ssh", ssh_key_summary: "ED25519 SHA256:9x4…Qk", prs_enabled: true } })).slice(0, 200)}`);
  console.log(`seed: signed in: ${J(signInSeeded(HUB, app.hub))}`);
}

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, plugins: true, hover: !finger });
  try {
    await prepare(app, width, height, finger);
    seed(app);
    hold(`${view}`, "the frame and pointer", true, await app.run(`({ at: document.documentElement.dataset.uAt ?? null, coarse: matchMedia('(pointer: coarse)').matches, tap: getComputedStyle(document.documentElement).getPropertyValue('--u-tap').trim() })`));
    for (const mode of ["ink", "paper"]) {
      const tag = (s) => `${s}-${view}-${mode === "ink" ? "dark" : "light"}`;
      await load(app, mode);

      // Where the QA met it: WhatsApp's setup sheet, its "Can do" (Read-only, Standard).
      await attempt(tag("setup-whatsapp"), async () => {
        const at = tag("setup-whatsapp");
        await go(app, settings("integrations", "wacli"));
        await app.until(PAGE, 15_000);
        await wait(400);
        await app.run(`(() => { const b = document.querySelector('.us-page .u-btn.pri, .us-page button.pri'); b?.click(); return !!b; })()`);
        await app.until(`!!document.querySelector('.u-sheet .u-seg')`, 15_000);
        await center(app, ".u-sheet");
        await wait(300);
        await check(app, at, ".u-sheet", finger);
        await shoot(app, at);
        await app.run(`(() => { for (const b of document.querySelectorAll('.u-sheet .u-sheet-x')) b.click(); return true; })()`);
        await app.until(`!document.querySelector('.u-sheet')`, 5000).catch(() => {});
      });

      // An integration's profile: rows that end in a segmented choice (Profile.tsx `SegRow`).
      await attempt(tag("profile-github"), async () => {
        const at = tag("profile-github");
        await go(app, settings("integrations", "github", "work"));
        await app.until(`${PAGE} && !!document.querySelector('.us-page .u-seg')`, 15_000);
        await center(app, ".us-page");
        await wait(300);
        await check(app, at, ".us-page", finger);
        await shoot(app, at);
      });

      await attempt(tag("usage"), async () => {
        const at = tag("usage");
        await go(app, { project: null, screen: { kind: "usage" } });
        await app.until(`!!document.querySelector('.main .u-seg')`, 15_000);
        await wait(800);
        await check(app, at, ".main", finger);
        await shoot(app, at);
      });
    }
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "facts.json"), J({ facts, misses, shots }, null, 2));
console.log(`\nkit-seg shots: ${shots.length} in ${out}; measures: ${facts.length}; misses: ${misses.length}`);
for (const m of misses) console.log(`MISS ${m}`);
process.exit(misses.length ? 1 : 0);
