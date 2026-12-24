// Pictures of built-in Flighty's one-click sign-in (waves/active #26461 §4) for the UI quality gate's Layer 3
// (engineering/ui-quality-gate) and the owner's visual sign-off, at desktop (1440x900, a mouse), tablet portrait
// (834x1194, a finger), tablet landscape (1194x834, a finger) and phone (390x844, a finger), in Ink (dark) and Paper
// (light), against the branch's own hub and stand-in node:
//
//   a-consent            a Mac: the one-click consent (Source, Stored, Access), "Connect from Flighty app"
//   b-importing          pressed: the machine reading the Flighty app
//   b-verifying          read: its account synced once, read-only
//   c-connected          "Connected as Jane Flyer", the profile's name, Done
//   d-fail-access        macOS refused Full Disk Access: said as the machine says it, "Use Account token" beside it
//   d-fail-signed-out    Flighty installed but not signed in
//   e-linux-token        a Linux machine: the sheet starts on Account token
//   e-linux-needs-mac    the Mac app's way named on Linux: "Needs a Mac", its press disabled, the pasted way offered
//   f-refresh            the profile signed in again: "Refresh from Flighty app", the account it signed in as
//   g-profile            the profile's page: its account, way and Sign in again
//
// What a Mac answers itself (`integration.install`, `profile_secret_import`, `profile_test`) is stood in for in the
// page (integrations-stand-in.mjs), and the demo's Linux machines read as a Mac or as Linux (`OS_AS`); the record's
// own commands go to the real hub. Not a test: it says what it could not reach and goes on.
//
//   CHROME=… node test/integrations-flighty-signin-shots.mjs [folder]   (default $SHOTS_DIR or /tmp/flighty-shots)
//   SHOTS_VIEWS=desktop,tablet,tablet-wide,phone  SHOTS_MODES=ink,paper  SHOTS_DIST=<built app>

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { OS_AS, STUB as MACHINE } from "./integrations-stand-in.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? process.env.SHOTS_DIR ?? "/tmp/flighty-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ID = "flighty";
const taken = [];
const missed = [];
const notes = [];
const REFUSED = {
  access: "macOS blocked Pill from reading Flighty's app data. Allow Full Disk Access for Pill in System Settings → Privacy & Security, then try again.",
  signedOut: "Flighty is installed on this Mac, but you aren't signed in yet. Open Flighty and sign in, then try again.",
};

const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  } catch (e) {
    try {
      return JSON.parse(String(e.stdout || "{}") || "{}");
    } catch {
      return { ok: false, error: String(e.stderr || e.message).slice(0, 300) };
    }
  }
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const text = (scope) => `(document.querySelector(${J(scope)})?.innerText ?? '')`;
const SHEET = `!!document.querySelector('.u-sheet')`;
/** Presses the sheet foot's button whose words match. */
const pressFoot = (app, re) =>
  app.run(`(() => { const re = new RegExp(${J(re.source)}); const b = [...document.querySelectorAll('.u-sheet .u-sheet-f button')].filter((b) => b.getClientRects().length && !b.disabled && re.test((b.textContent || '').trim())).at(-1); if (!b) return false; b.click(); return true; })()`);

async function open(app, mode, os) {
  await app.send("Page.navigate", { url: "about:blank" });
  await wait(300);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
  await app.run(`(localStorage.setItem("stand-in-os", ${J(os)}), true)`);
  await app.send("Page.reload", {});
  await wait(300);
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)} && Array.isArray(globalThis.__wbSent)`, 30_000);
  await wait(400);
}

/**
 * One picture, as PNG; with what the page must say, and must never. Each is also measured: nothing wider than the
 * screen, no text cut off in the sheet, and every control a finger presses at least 44px on a coarse pointer.
 */
async function shot(app, name, tag, { ready, scope = ".u-sheet", must = [], never = [], finger = false }) {
  const file = `${name}-${tag}.png`;
  try {
    const late = ready ? await app.until(ready, 15_000).then(() => "", () => "not ready in 15s") : "";
    await wait(450);
    const words = String(await app.run(text(scope)));
    const sideways = await app.run(`document.documentElement.scrollWidth - innerWidth`);
    // Text clipped away for a screen reader (a live region's announcement, a sealed field's spoken label: a 1px box,
    // `clip-path: inset(50%)` or `clip`, on it or a parent) is never on screen, so never cut off; as layout-lint reads it.
    const cut = await app.run(`(() => {
      const hidden = (e) => {
        for (let n = e; n && n !== document.body; n = n.parentElement) {
          const cs = getComputedStyle(n);
          const r = n.getBoundingClientRect();
          if (r.width <= 2 || r.height <= 2 || (cs.clipPath && cs.clipPath !== 'none') || (cs.clip && cs.clip !== 'auto') || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return true;
        }
        return false;
      };
      return [...document.querySelectorAll(${J(`${scope} :is(p, dt, dd, button, label, span, strong, h1, h2, h3)`)})].filter((e) => e.getClientRects().length && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible' && !e.closest('select') && !hidden(e)).map((e) => (e.textContent || '').trim().slice(0, 40));
    })()`);
    const small = finger ? await app.run(`[...document.querySelectorAll(${J(`${scope} :is(button, [role=switch], select, input, a[href])`)})].filter((e) => e.getClientRects().length && !e.closest('.u-facts')).map((e) => { const r = e.getBoundingClientRect(); return { t: (e.textContent || e.getAttribute('aria-label') || e.tagName).trim().slice(0, 30), h: Math.round(r.height), w: Math.round(r.width) }; }).filter((r) => r.h < 44 && r.w < 44)`) : [];
    const g = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
    taken.push(file);
    const bad = [
      ...(late ? [late] : []),
      ...must.filter((m) => !words.includes(m)).map((m) => `missing "${m}"`),
      ...never.filter((n) => words.includes(n)).map((n) => `says "${n}"`),
      ...(sideways > 0 ? [`sideways ${sideways}px`] : []),
      ...(cut.length ? [`cut off: ${J(cut)}`] : []),
      ...(small.length ? [`under 44px for a finger: ${J(small)}`] : []),
    ];
    notes.push(`${file}: ${bad.length ? `FAIL ${bad.join("; ")}` : "ok"}`);
    if (bad.length) {
      notes.push(`  it said: ${words.replace(/\s+/g, " ").slice(0, 900)}`);
      missed.push(`${file}: ${bad.join("; ")}`);
    }
  } catch (e) {
    missed.push(`${file}: ${String(e.message ?? e).slice(0, 200)}`);
  }
}

const closeSheets = async (app) => {
  await app.run(`(() => { for (const b of document.querySelectorAll('.u-sheet .u-sheet-x')) b.click(); return true; })()`);
  await app.until(`!document.querySelector('.u-sheet')`, 5000).catch(() => {});
  await wait(300);
};
const toPage = async (app, path) => {
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path })} }), true)`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 20_000).catch(() => {});
  await wait(400);
};
const openSheet = async (app, more = {}) => {
  await toPage(app, [ID]);
  await app.run(`__pill.integrations.openSetup(${J({ integration: ID, ...more })})`);
  await app.until(SHEET, 10_000).catch(() => {});
  await wait(500);
};
const setPage = (app, js) => app.run(`(${js}, true)`);

function unseed(app) {
  for (const p of rows(app.hub, "integration_profile").filter((p) => p.integration_id === ID)) cmd(app.hub, "integration.profile_remove", { profile: p.id });
  const c = rows(app.hub, "integration_connection").find((c) => c.integration_id === ID);
  if (c) cmd(app.hub, "integration.disconnect", { connection: c.id });
}

async function walk(app, tag, mode, finger) {
  const o = { finger };
  const CONSENT = ["Source", "Flighty app on", "Stored", "Sealed on", "Access", "Read-only"];
  unseed(app);

  // a, b, c: a Mac, the one-click consent, the wait, and the account it answered as.
  await open(app, mode, "macOS");
  await openSheet(app);
  await shot(app, "a-consent", tag, { ...o, ready: `${text(".u-sheet")}.includes('Connect from Flighty app')`, must: [...CONSENT, "Connect from Flighty app"], never: ["Flighty account token", "eyJ"] });
  await setPage(app, `globalThis.__wbHold = { "integration.profile_secret_import": 60000 }`);
  await pressFoot(app, /^Connect from Flighty app$/);
  await shot(app, "b-importing", tag, { ...o, ready: `${text(".u-sheet")}.includes('Reading your sign-in from Flighty')`, must: ["Reading your sign-in from Flighty"] });
  await closeSheets(app);
  unseed(app);
  await open(app, mode, "macOS");
  await setPage(app, `globalThis.__wbHold = { "integration.profile_test": 60000 }`);
  await openSheet(app);
  await pressFoot(app, /^Connect from Flighty app$/);
  await shot(app, "b-verifying", tag, { ...o, ready: `${text(".u-sheet")}.includes('Syncing your Flighty account')`, must: ["Syncing your Flighty account, read-only"] });
  await closeSheets(app);
  unseed(app);
  await open(app, mode, "macOS");
  await openSheet(app);
  await pressFoot(app, /^Connect from Flighty app$/);
  await shot(app, "c-connected", tag, { ...o, ready: `${text(".u-sheet")}.includes('Connected as')`, must: ["Connected as Jane Flyer", "Profile name", "Done"] });
  await pressFoot(app, /^Done$/);
  await app.until(`!document.querySelector('.u-sheet')`, 5000).catch(() => {});
  const made = rows(app.hub, "integration_profile").find((p) => p.integration_id === ID);
  notes.push(`${tag}: made ${made ? `${made.slug} as ${J(made.account_label)} via ${made.provider}` : "none"}`);

  // f, g: signed in again, and the profile's page.
  if (made) {
    await openSheet(app, { again: made.id });
    await shot(app, "f-refresh", tag, { ...o, ready: `${text(".u-sheet")}.includes('Refresh from Flighty app')`, must: ["Refresh from Flighty app", "Account", "Jane Flyer"] });
    await closeSheets(app);
    await toPage(app, [ID, made.slug]);
    await shot(app, "g-profile", tag, { ...o, scope: ".us-page", ready: `${text(".us-page")}.includes('Jane Flyer')`, must: ["Jane Flyer"] });
  } else missed.push(`f/g-${tag}: no profile was made`);

  // d: refused on the Mac, each said as the machine says it.
  unseed(app);
  for (const [name, why] of [["d-fail-access", REFUSED.access], ["d-fail-signed-out", REFUSED.signedOut]]) {
    await open(app, mode, "macOS");
    await setPage(app, `globalThis.__wbFail["integration.profile_secret_import"] = ${J(why)}`);
    await openSheet(app);
    await pressFoot(app, /^Connect from Flighty app$/);
    await shot(app, name, tag, { ...o, ready: `${text(".u-sheet")}.includes(${J(why.slice(0, 40))})`, must: [why.replace(/\.$/, ""), "Use Account token", "Connect from Flighty app"] });
    await closeSheets(app);
    unseed(app);
  }

  // e: Linux, the pasted token first; the Mac app's way named there.
  await open(app, mode, "Linux");
  await openSheet(app);
  await shot(app, "e-linux-token", tag, { ...o, ready: `${text(".u-sheet")}.includes('Flighty account token')`, must: ["Flighty account token"], never: ["Connect from Flighty app"] });
  await closeSheets(app);
  await openSheet(app, { provider: "macos_app" });
  await shot(app, "e-linux-needs-mac", tag, { ...o, ready: `${text(".u-sheet")}.includes('Needs a Mac')`, must: ["Needs a Mac", "Use Account token", "Connect from Flighty app"] });
  await closeSheets(app);
  unseed(app);
  await app.run(`(localStorage.removeItem("stand-in-os"), true)`);
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["tablet-wide", 1194, 834, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));
const MODES = ["ink", "paper"].filter((m) => !process.env.SHOTS_MODES || process.env.SHOTS_MODES.split(",").includes(m));

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, plugins: true, ...(process.env.SHOTS_DIST ? { dist: process.env.SHOTS_DIST } : {}) });
  try {
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: MACHINE() });
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: OS_AS });
    if (finger) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmitTouchEventsForMouse", { enabled: true, configuration: "mobile" }).catch(() => {});
    }
    for (const mode of MODES) await walk(app, `${view}-${mode === "ink" ? "dark" : "light"}`, mode, finger).catch((e) => missed.push(`${view}-${mode}: ${String(e.message ?? e).slice(0, 300)}`));
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.txt"), `${notes.join("\n")}\n${missed.length ? `\nnot as asked:\n  ${missed.join("\n  ")}\n` : "\nevery picture as asked\n"}`);
console.log(notes.join("\n"));
console.log(`shots: ${taken.length} taken in ${out}`);
console.log(missed.length ? `shots: not as asked:\n  ${missed.join("\n  ")}` : "shots: every picture as asked");
