// Pictures of Calendar & Contacts set up in one press from another integration's connected profile, and of its Google
// steps (waves/active #61199), for the UI quality gate's Layer 3 (engineering/ui-quality-gate) and the owner's visual
// sign-off: desktop (1440x900, a mouse), tablet (834x1194, a finger) and phone (390x844, a finger), in Ink (dark) and
// Paper (light), against the branch's own hub and stand-in nodes:
//
//   a-catalog            Settings, Integrations: Calendar & Contacts in the catalog
//   a-page               its page, not connected
//   b-providers          Connect: the five ways in
//   c-icloud             iCloud: Email's connected account over the form
//   c-icloud-copying     pressed: the password being copied
//   c-connected          connected, and as whom; the profile's name, Done
//   d-fastmail-refused   Fastmail refused Email's password: why, and the form with the address in it
//   e-google             Google: the connected clients, then the client and its two APIs' steps
//   e-google-waiting     pressed, away from the machine: which one it waits on
//   e-google-failed      the program ended with its exit code alone: what to check, the rest under Details
//   f-page               its page, connected
//   g-connected-list     Settings, Integrations, Connected: listed there, never as Unlisted
//
// What a machine answers itself (`integration.install`, `profile_import`, `profile_test`, the sign-in) is stood in for
// in the page (integrations-stand-in.mjs); the record's own commands go to the real hub. Not a test: it says what it
// could not reach and goes on.
//
//   CHROME=… node test/integrations-import-shots.mjs [folder]   (default $SHOTS_DIR or /tmp/import-shots)
//   SHOTS_VIEWS=desktop,tablet,phone  SHOTS_MODES=ink,paper  SHOTS_DIST=<built app>

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";
import { STUB as MACHINE } from "./integrations-stand-in.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? process.env.SHOTS_DIR ?? "/tmp/import-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
// Both parts are on Redpill alone until they have been lived with: said here by name.
process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "integration_profile_import,integration_vdirsyncer", ...JSON.parse(process.env.PILL_DEMO_HUB_ENV || "{}") });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ID = "vdirsyncer";
const CLIENT = "1234567890-abc123.apps.googleusercontent.com";
const taken = [];
const missed = [];
const notes = [];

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

async function open(app, mode) {
  await app.send("Page.navigate", { url: "about:blank" });
  await wait(300);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 30_000);
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)} && Array.isArray(globalThis.__wbSent)`, 30_000);
  await wait(400);
}

/**
 * One picture, as PNG; with what the page must say, and must never. Each is also measured: nothing wider than the
 * screen, no text cut off in the sheet, no sentence that ends on one word alone or splits one, a mark on its first line, and every
 * control a finger presses at least 44px on a coarse pointer.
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
    // A connected account's row: its words on the label's edge, its press on the fields' own end edge.
    const off = await app.run(`(() => { const box = document.querySelector('.u-sheet .um-int-from'); if (!box) return []; const b = box.getBoundingClientRect(); return [...box.querySelectorAll('.us-row')].flatMap((r) => { const lead = r.querySelector('.us-row-l')?.getBoundingClientRect(); const end = [...r.querySelectorAll('button')].at(-1)?.getBoundingClientRect(); return [...(lead && Math.abs(lead.left - b.left) > 1 ? ['start ' + Math.round(lead.left - b.left) + 'px'] : []), ...(end && Math.abs(b.right - end.right) > 1 ? ['end ' + Math.round(b.right - end.right) + 'px'] : [])]; }); })()`);
    // A sentence whose last line is one word alone, or a word of it over two lines (at its hyphen); and a wait's or a
    // note's mark off the middle of its first line.
    const loose = await app.run(`(() => {
      const root = [...document.querySelectorAll(${J(scope)})].at(-1);
      if (!root) return [];
      const seen = (e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
      const said = [...root.querySelectorAll('.um-int-say, .um-int-lead, .um-int-wait > span:last-child, .u-note > span, .um-int-fault-b > span, .um-int-guide > li > div > span')].filter((e) => seen(e) && !e.closest('.u-sr'));
      const alone = said.flatMap((e) => {
        const words = [];
        const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
        for (let n = w.nextNode(); n; n = w.nextNode()) for (const m of n.data.matchAll(/\\S+/g)) { const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length); const at = [...r.getClientRects()]; words.push({ t: m[0], y: Math.round(at.at(-1)?.bottom ?? 0), split: at.length > 1 && at.at(-1).top > at[0].top + 4 }); }
        const [before, last] = words.slice(-2);
        return [...words.filter((w) => w.split).map((w) => 'split: ' + w.t), ...(last && last.y > before.y + 4 ? ['alone: ' + last.t] : [])];
      });
      const marks = [...root.querySelectorAll('.um-int-wait, .u-note')].filter(seen).flatMap((e) => {
        const mark = e.querySelector(':scope > :is(.u-spin, .u-ic)');
        const words = e.querySelector(':scope > span:last-child, :scope > .um-int-fault-b > span');
        if (!mark || !words) return [];
        const m = mark.getBoundingClientRect();
        const line = parseFloat(getComputedStyle(words).lineHeight);
        const off = m.top + m.height / 2 - (words.getBoundingClientRect().top + line / 2);
        return Math.abs(off) > 1 ? ['mark ' + off.toFixed(1) + 'px off its first line'] : [];
      });
      return [...alone, ...marks];
    })()`);
    const g = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
    taken.push(file);
    const bad = [
      ...(late ? [late] : []),
      ...must.filter((m) => !words.includes(m)).map((m) => `missing "${m}"`),
      ...never.filter((n) => words.includes(n)).map((n) => `says "${n}"`),
      ...(sideways > 0 ? [`sideways ${sideways}px`] : []),
      ...(cut.length ? [`cut off: ${J(cut)}`] : []),
      ...(off.length ? [`account rows off the edge: ${J(off)}`] : []),
      ...(loose.length ? [`loose: ${J(loose)}`] : []),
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

/** Presses "Use" beside the account named. */
const pressUse = (app, account) =>
  app.run(`(() => { const b = [...document.querySelectorAll('.u-sheet .um-int-from button')].find((b) => (b.getAttribute('aria-label') || '').includes(${J(account)})); if (!b) return false; b.click(); return true; })()`);

function unseed(app) {
  for (const p of rows(app.hub, "integration_profile").filter((p) => p.integration_id === ID)) cmd(app.hub, "integration.profile_remove", { profile: p.id });
  const c = rows(app.hub, "integration_connection").find((c) => c.integration_id === ID);
  if (c) cmd(app.hub, "integration.disconnect", { connection: c.id });
}

/** Email with iCloud, Fastmail and Google, and Google Workspace: each connected and signed in, on a machine that is up. */
function seed(app) {
  const up = rows(app.hub, "node").filter((n) => !n.revoked && !n.sandbox)[0]?.id;
  for (const id of ["emails", "google-workspace"]) {
    const had = rows(app.hub, "integration_connection").find((c) => c.integration_id === id);
    if (had) cmd(app.hub, "integration.disconnect", { connection: had.id });
    const made = cmd(app.hub, "integration.connect", { integration_id: id, default_node: up });
    if (made.ok === false) missed.push(`seed ${id}: ${J(made).slice(0, 200)}`);
  }
  for (const [integration_id, name, provider, account_label, fields] of [
    ["emails", "Personal", "icloud", "jane@icloud.com", { email: "jane@icloud.com" }],
    ["emails", "Fastmail", "fastmail", "jane@fastmail.com", { email: "jane@fastmail.com" }],
    ["emails", "Gmail", "google_oauth", "jane@gmail.com", { email: "jane@gmail.com", client_id: CLIENT }],
    ["google-workspace", "Work", "", "jane@northfield.example", { client_id: CLIENT }],
  ]) {
    const made = cmd(app.hub, "integration.profile_add", { integration_id, name, slug: name.toLowerCase(), account_label, ...(provider ? { provider } : {}), fields });
    if (made.ok === false) missed.push(`seed ${integration_id} ${name}: ${J(made).slice(0, 200)}`);
  }
  missed.push(...signInSeeded(HUB, app.hub, (p) => ["emails", "google-workspace"].includes(p.integration_id)).refused.map((why) => `seed: ${why}`));
}

/** A live sign-in stood in for: its page, then how it ends (none: it goes on waiting). */
const liveSignIn = (end) => `(globalThis.__wbLogin = ${J({ page: `https://accounts.google.com/o/oauth2/v2/auth?client_id=${CLIENT}&redirect_uri=${encodeURIComponent("http://127.0.0.1:43817")}`, end })})`;

async function walk(app, tag, mode, finger) {
  const o = { finger };
  const sheetSays = (words) => `${text(".u-sheet")}.includes(${J(words)})`;
  unseed(app);
  await open(app, mode);
  await toPage(app, []);
  await app.run(`(document.getElementById('um-int-tab-everyday_personal')?.click(), true)`);
  await app.until(`${text(".us-page")}.includes('Calendar & Contacts')`, 10_000).catch(() => {});
  await app.run(`(() => { const r = [...document.querySelectorAll('.us-page li, .us-page button')].find((e) => /^Calendar & Contacts/.test((e.textContent || '').trim())); r?.scrollIntoView({ block: 'center' }); return !!r; })()`);
  await shot(app, "a-catalog", tag, { ...o, finger: false, scope: ".us-page", ready: `${text(".us-page")}.includes('Calendar & Contacts')`, must: ["Calendar & Contacts"] });
  await toPage(app, [ID]);
  await shot(app, "a-page", tag, { ...o, finger: false, scope: ".us-page", ready: `${text(".us-page")}.includes('Connect')`, must: ["Calendar & Contacts"] });
  await openSheet(app);
  await shot(app, "b-providers", tag, { ...o, must: ["Connect Calendar & Contacts", "iCloud", "Google", "Fastmail", "Nextcloud", "Another server"] });
  await closeSheets(app);

  await openSheet(app, { provider: "icloud" });
  await shot(app, "c-icloud", tag, { ...o, ready: sheetSays("Use a connected account"), must: ["Use a connected account", "jane@icloud.com", "Email", "Test and connect"], never: ["jane@fastmail.com", "jane@gmail.com"] });
  await setPage(app, `globalThis.__wbHold = { "integration.profile_import": 60000 }`);
  await pressUse(app, "jane@icloud.com");
  await shot(app, "c-icloud-copying", tag, { ...o, ready: sheetSays("Copying the password"), must: ["Copying the password from Email."], never: ["Paste it here"] });
  await closeSheets(app);
  unseed(app);
  await open(app, mode);
  await openSheet(app, { provider: "icloud" });
  await app.until(sheetSays("Use a connected account"), 10_000).catch(() => {});
  await pressUse(app, "jane@icloud.com");
  // The page answered the test itself (its stand-in), so the hub is told what it found, as the machine's answer would.
  await app.until(sheetSays("Profile name"), 15_000).catch(() => {});
  missed.push(...signInSeeded(HUB, app.hub, (p) => p.integration_id === ID).refused.map((why) => `signed in: ${why}`));
  // Its icon is seen to lock in (kit/lockIn.ts): the picture is of where it comes to rest.
  await wait(1600);
  await shot(app, "c-connected", tag, { ...o, ready: sheetSays("Profile name"), must: ["Connected", "jane@icloud.com", "Profile name", "Done"] });
  await pressFoot(app, /^Done$/);
  await app.until(`!document.querySelector('.u-sheet')`, 5000).catch(() => {});
  await toPage(app, [ID]);
  await shot(app, "f-page", tag, { ...o, finger: false, scope: ".us-page", ready: `${text(".us-page")}.includes('jane@icloud.com') && !${text(".us-page")}.includes('Unchecked')`, must: ["jane@icloud.com"], never: ["Unchecked"] });
  // In the catalog, so listed as any other: "Unlisted" is said of a connection to one held back.
  await toPage(app, []);
  await app.run(`(document.getElementById('um-int-tab-connected')?.click(), true)`);
  await shot(app, "g-connected-list", tag, { ...o, finger: false, scope: ".us-page", ready: `document.querySelector('#um-int-shelf')?.dataset.tab === 'connected' && ${text(".us-page")}.includes('Calendar & Contacts')`, must: ["Calendar & Contacts"], never: ["Unlisted"] });
  unseed(app);

  await open(app, mode);
  await setPage(app, `globalThis.__wbFail["integration.profile_test"] = "the site refused the user name or password: not signed in (HTTP 401)"`);
  await openSheet(app, { provider: "fastmail" });
  await app.until(sheetSays("Use a connected account"), 10_000).catch(() => {});
  await pressUse(app, "jane@fastmail.com");
  await shot(app, "d-fastmail-refused", tag, { ...o, ready: sheetSays("Fastmail refused Email"), must: ["it may allow mail alone", "Test and connect"], never: ["Use a connected account"] });
  await closeSheets(app);
  unseed(app);

  await open(app, mode);
  await openSheet(app, { provider: "google" });
  await shot(app, "e-google", tag, { ...o, ready: sheetSays("Use a connected account"), must: ["jane@northfield.example", "Google Workspace", "jane@gmail.com", "Pick your Google account and a project", "make a Desktop OAuth client", "Turn on the CalDAV API", "Turn on the Google Contacts CardDAV API", "Continue in browser"] });
  await app.run(`(() => { document.querySelector('.u-sheet .um-int-steps > li:last-child')?.scrollIntoView({ block: 'end' }); return true; })()`);
  await shot(app, "e-google-steps", tag, { ...o, must: ["Approve Calendar, then Contacts, with the same Google account."] });
  await setPage(app, liveSignIn(null));
  await pressUse(app, "jane@northfield.example");
  await shot(app, "e-google-waiting", tag, { ...o, ready: sheetSays("Waiting for you to approve at accounts.google.com"), must: ["Waiting for you to approve at accounts.google.com on ", "Approve Calendar, then Contacts, with the Google account that made this client."], never: ["OAuth client secret"] });
  await closeSheets(app);
  unseed(app);
  await open(app, mode);
  await setPage(app, liveSignIn({ state: "failed", exit_code: 1, error: "vdirsyncer ended with exit code 1" }));
  await openSheet(app, { provider: "google" });
  await app.until(sheetSays("Use a connected account"), 10_000).catch(() => {});
  await pressUse(app, "jane@northfield.example");
  await app.until(sheetSays("did not finish"), 15_000).catch(() => {});
  await shot(app, "e-google-failed", tag, { ...o, ready: sheetSays("did not finish"), must: ["Google did not finish the sign-in. Check each step below, then try again.", "Turn on the CalDAV API"] });
  await closeSheets(app);
  unseed(app);
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));
const MODES = ["ink", "paper"].filter((m) => !process.env.SHOTS_MODES || process.env.SHOTS_MODES.split(",").includes(m));

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, plugins: true, ...(process.env.SHOTS_DIST ? { dist: process.env.SHOTS_DIST } : {}) });
  try {
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: MACHINE() });
    seed(app);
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
