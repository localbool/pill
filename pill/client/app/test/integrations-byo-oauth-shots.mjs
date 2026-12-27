// Pictures of the sign-in sheets where the member makes the OAuth client (waves/active #57526) for the UI quality gate's
// Layer 3 (engineering/ui-quality-gate), at desktop (1440x900, a mouse), tablet (834x1194, a finger) and phone (390x844,
// a finger), in Ink (dark) and Paper (light), in the real app against the branch's own hub and stand-in node:
//
//   1-xero  2-hubspot  3-front  4-pagerduty (and -eu, its region changed)  5-personio  6-whoop  7-zoho-cliq (and -eu)
//   8-better-stack   the control: the hub registers itself, so no steps and no redirect address
//   9-*              the sheets the same drawing reaches: Google Workspace and Slack (their page makes the app ready-made:
//                    no redirect address), ShipHero, Email's two (no steps: the address stays under the fields)
//   11-zoom          its scopes for the level picked, under its one field (and -read-only, the level changed; -again)
//   10-*-again       Xero, Slack and Zoho Cliq, signed in before: no steps and no page to make a second app, and the
//                    address, which goes by how the screen is connected, to add to the app made already
//
// Drawn with no line straight to the hub, as through a relay: each app's loopback address. Its other addresses:
// integrations-connected-route-shots.mjs.
//   10-xero-never-signed-in   a profile added and never signed in: set up as a new one is
//
// A sheet taller than its screen is taken twice: its top, and `-end`, scrolled to its last line. Beside each picture
// it measures what a picture cannot hold still: nothing runs sideways, every copy row is flat and round with a full
// capsule Copy (44px to a finger), Copy puts the address on the clipboard and says so, every page and address of a sheet
// with steps is in the step that asks for it, a link is 44px to a finger and never over a Copy, and the fields are of one
// height and one distance from their names.
// Nothing reaches a vendor: no sign-in is started. Not a test: it says what is not as asked, goes on, and exits 1.
//
//   CHROME=… node test/integrations-byo-oauth-shots.mjs [folder]   (default $SHOTS_DIR or /tmp/byo-oauth-shots)
//   SHOTS_VIEWS=desktop,tablet,phone  SHOTS_MODES=ink,paper  SHOTS_DIST=<built app>

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { routeScript } from "./connected-route.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");

const out = resolve(process.argv[2] ?? process.env.SHOTS_DIR ?? "/tmp/byo-oauth-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const taken = [];
const missed = [];
const notes = [];

const TEXT = `(document.querySelector('.u-sheet')?.innerText ?? '')`;
/** What scrolls in the sheet: its body, or the sheet itself. */
const BODY = `[document.querySelector('.u-sheet'), ...document.querySelectorAll('.u-sheet *')].find((e) => e && /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1)`;

async function open(app, mode) {
  await app.send("Page.navigate", { url: "about:blank" });
  await wait(300);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await wait(400);
}
const closeSheets = async (app) => {
  await app.run(`(() => { for (const b of document.querySelectorAll('.u-sheet .u-sheet-x')) b.click(); return true; })()`);
  await app.until(`!document.querySelector('.u-sheet')`, 5000).catch(() => {});
  await wait(250);
};
const openSheet = async (app, integration, more = {}) => {
  await closeSheets(app);
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path: [integration] })} }), true)`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 20_000).catch(() => {});
  await wait(250);
  await app.run(`__pill.integrations.openSetup(${J({ integration, ...more })})`);
  await app.until(`!!document.querySelector('.u-sheet .u-sheet-f')`, 10_000).catch(() => {});
  await wait(450);
};
const png = async (app, file) => {
  const g = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
  taken.push(file);
};

/** What the sheet measures: its steps, its copy rows and their buttons, its links, and anything wider than its room. */
const MEASURE = `(() => {
  const sheet = document.querySelector('.u-sheet');
  if (!sheet) return null;
  const css = (e) => getComputedStyle(e);
  const flat = (e) => ['Top', 'Right', 'Bottom', 'Left'].every((s) => parseFloat(css(e)['border' + s + 'Width']) === 0) && css(e).boxShadow === 'none';
  const wide = [...sheet.querySelectorAll('.um-int-setup, .um-int-setup *')].filter((e) => e.getClientRects().length && !e.closest('.u-sr') && !/^(INPUT|TEXTAREA|SELECT|svg|path)$/i.test(e.tagName) && css(e).textOverflow !== 'ellipsis' && e.scrollWidth > e.clientWidth + 1 && css(e).display !== 'inline').map((e) => e.className || e.tagName);
  return {
    page: document.documentElement.scrollWidth - innerWidth,
    wide,
    steps: [...sheet.querySelectorAll('.um-int-guide > li')].map((l) => l.querySelector('span')?.textContent ?? ''),
    rows: [...sheet.querySelectorAll('.um-int-copy-row')].map((r) => {
      const b = r.querySelector('button');
      const at = b.getBoundingClientRect();
      const room = r.getBoundingClientRect();
      return { value: r.querySelector('code').textContent, dir: r.querySelector('code').dir, name: b.getAttribute('aria-label'), w: at.width, h: at.height, round: parseFloat(css(b).borderTopLeftRadius), radius: parseFloat(css(r).borderTopLeftRadius), flat: flat(r) && flat(b), inside: at.right <= room.right + 0.5 && at.bottom <= room.bottom + 0.5 };
    }),
    // Numbered lists in sight: the guide alone, or the fields' own where there is no guide; never two counts from 1.
    counts: [...sheet.querySelectorAll('.um-int-steps')].filter((l) => l.getClientRects().length && getComputedStyle(l.querySelector('li'), '::before').content !== 'none').length,
    links: [...sheet.querySelectorAll('a.um-int-link')].map((a) => a.href),
    // What a sheet with steps draws outside them: a page, or an address to copy.
    stray: sheet.querySelector('.um-int-guide') ? [...sheet.querySelectorAll('a.um-int-link, .um-int-copy-row')].filter((e) => !e.closest('.um-int-guide')).map((e) => e.textContent) : [],
    taps: [...sheet.querySelectorAll('a.um-int-link')].map((a) => {
      const r = a.getBoundingClientRect();
      const over = [...sheet.querySelectorAll('.um-int-copy-row')].some((c) => { const q = c.getBoundingClientRect(); return r.top < q.bottom - 0.5 && r.bottom > q.top + 0.5; });
      // Its mark stands on the line its last letter is on.
      const end = a.querySelector('.um-int-link-end');
      const last = end && document.createRange();
      if (last) last.selectNodeContents(end.firstChild);
      const [m, l] = [a.querySelector('.u-ic').getBoundingClientRect(), last?.getBoundingClientRect()];
      return { h: r.height, over, alone: !!l && (m.top > l.bottom || m.left < l.right) };
    }),
    // One-line fields: their height, and how far each stands under its name.
    fields: [...sheet.querySelectorAll('.um-int-inputs input.u-input, .um-int-inputs .um-secret-box')].map((e) => {
      const name = e.closest('.u-field, .um-int-f').querySelector('label, .um-int-k');
      return { h: Math.round(e.getBoundingClientRect().height), gap: Math.round(e.getBoundingClientRect().top - name.getBoundingClientRect().bottom) };
    }),
  };
})()`;

/** One sheet, whole: its pictures, and what is not as asked of it. */
async function sheet(app, name, tag, finger, { rows = [], steps, links = [], must = [], never = [] }) {
  const bad = [];
  try {
    await png(app, `${name}-${tag}.png`);
    const m = await app.run(MEASURE);
    const words = String(await app.run(TEXT));
    if (!m) throw new Error("no sheet");
    if (m.page > 0) bad.push(`the page runs ${m.page}px sideways`);
    if (m.wide.length) bad.push(`wider than its room: ${[...new Set(m.wide)].join(", ")}`);
    if (J(m.rows.map((r) => r.value)) !== J(rows)) bad.push(`copies ${J(m.rows.map((r) => r.value))}, not ${J(rows)}`);
    if (steps !== undefined && m.steps.length !== steps) bad.push(`${m.steps.length} steps, not ${steps}`);
    if (new Set(m.links).size < m.links.length) bad.push(`links one page twice: ${m.links.join(", ")}`);
    if (m.counts > 1) bad.push(`${m.counts} numbered lists`);
    for (const l of links) if (!m.links.some((h) => h === l || h.startsWith(`${l}?`))) bad.push(`no link to ${l} (${m.links.join(", ")})`);
    if (m.stray.length) bad.push(`outside its steps: ${m.stray.join(", ")}`);
    for (const t of m.taps) if (t.over || t.alone || (finger && t.h < 44)) bad.push(`a link ${t.over ? "over a value to copy" : t.alone ? "with its mark on a line of its own" : `${t.h}px tall`}`);
    for (const k of ["h", "gap"]) if (new Set(m.fields.map((f) => f[k])).size > 1) bad.push(`its fields differ (${k}): ${m.fields.map((f) => f[k]).join(", ")}`);
    const least = finger ? 44 : 32;
    for (const r of m.rows) if (!(r.w >= least && r.h >= least && r.round >= r.h / 2 && r.radius >= 12 && r.flat && r.inside && r.dir === "ltr")) bad.push(`its copy row: ${J(r)}`);
    for (const w of must) if (!words.includes(w)) bad.push(`missing "${w}"`);
    for (const w of never) if (words.includes(w)) bad.push(`says "${w}"`);
    // Taller than its screen: its end too.
    if (await app.run(`(() => { const b = ${BODY}; if (!b) return false; b.scrollTop = b.scrollHeight; return true; })()`)) {
      await wait(200);
      await png(app, `${name}-${tag}-end.png`);
      await app.run(`(() => { const b = ${BODY}; if (b) b.scrollTop = 0; return true; })()`);
    }
  } catch (e) {
    bad.push(String(e.message ?? e).slice(0, 200));
  }
  notes.push(`${name}-${tag}: ${bad.length ? `FAIL ${bad.join("; ")}` : "ok"}`);
  if (bad.length) missed.push(`${name}-${tag}: ${bad.join("; ")}`);
}

/** The hub's own command, as the member. */
const cmd = (app, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", app.hub], { stdio: ["ignore", "pipe", "pipe"] }).toString());
  } catch (e) {
    return { ok: false, error: String(e.stderr || e.stdout || e.message).slice(0, 300) };
  }
};
const idOf = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? "";

/**
 * A profile's own sheet, opened by its "Sign in", then the profile taken away for the next pass. `signedIn`: a check has
 * found it good, as the hub marks one (integrations-signed-in.mjs); else it was added and never signed in.
 */
async function again(app, integration, name, tag, finger, { signedIn, fields }, asked) {
  await closeSheets(app);
  const nodes = JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind: "node" }), "--data", app.hub]).toString()).result.map((r) => r.row).filter((n) => !n.revoked && !n.sandbox);
  const connection = idOf(cmd(app, "integration.connect", { integration_id: integration, default_node: (nodes.find((n) => /studio/i.test(String(n.name))) ?? nodes[0])?.id }));
  const made = cmd(app, "integration.profile_add", { integration_id: integration, name: "Work", capability_tier: "read_only", fields });
  const profile = idOf(made);
  if (!profile) return void missed.push(`${name}-${tag}: no profile (${J(made).slice(0, 200)})`);
  if (signedIn) {
    const marked = signInSeeded(HUB, app.hub, (p) => p.id === profile);
    if (!marked.signed.includes(profile)) missed.push(`${name}-${tag}: not signed in (${J(marked).slice(0, 200)})`);
  }
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path: [integration] })} }), true)`);
  // The sheet reads its profile once, as it opens: the page has to have it, and its check, first.
  const page = `(document.querySelector('.us-page')?.innerText ?? '')`;
  await app.until(`${page}.includes('Work') && ${signedIn ? "!" : ""}${page}.includes('Unchecked')`, 20_000).catch(() => missed.push(`${name}-${tag}: its page never said it is ${signedIn ? "signed in" : "unchecked"}`));
  await openSheet(app, integration, { again: profile });
  await sheet(app, name, tag, finger, { ...asked, never: ["undefined", ...(asked.never ?? [])] });
  await closeSheets(app);
  cmd(app, "integration.profile_remove", { profile });
  if (connection) cmd(app, "integration.disconnect", { connection });
}

/** Copy pressed: the address on the clipboard, and its button says it is done. */
async function copies(app, tag, want) {
  await app.run(`(() => { globalThis.__copied = null; navigator.clipboard.writeText = async (t) => void (globalThis.__copied = t); document.querySelector('.u-sheet .um-int-copy-row button').click(); return true; })()`);
  await wait(150);
  const got = await app.run(`({ text: globalThis.__copied, done: document.querySelector('.u-sheet .um-int-copy-row button').hasAttribute('data-done') })`);
  const ok = got.text === want && got.done;
  notes.push(`copy-${tag}: ${ok ? "ok" : `FAIL ${J(got)}`}`);
  if (!ok) missed.push(`copy-${tag}: ${J(got)}, not ${want}`);
}
/** The region changed: PagerDuty's select (or segmented control), Zoho's select. */
const region = async (app, value, label) => {
  await app.run(`(() => {
    const box = document.querySelector('.u-sheet [data-k=region]');
    const s = box.querySelector('select');
    if (s) { s.value = ${J(value)}; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); return true; }
    [...box.querySelectorAll('button, [role=radio]')].find((b) => b.textContent.trim() === ${J(label)}).click();
    return true;
  })()`);
  await wait(300);
};

/** The level picked in "Give it these permissions". */
const level = async (app, label) => {
  await app.run(`(() => { [...document.querySelectorAll('.u-sheet [data-k=can] button, .u-sheet [data-k=can] [role=radio]')].find((b) => b.textContent.trim() === ${J(label)}).click(); return true; })()`);
  await wait(300);
};
const ZOOM_READS = ["meeting:read:search", "meeting:read:assets", "cloud_recording:read:list_user_recordings", "cloud_recording:read:content"];
const ZOOM_WRITES = ["meeting:write:meeting", "meeting:update:meeting", "meeting:delete:meeting", "meeting:update:in_meeting_controls"];

const PASTED = "http://127.0.0.1:51180/";

async function walk(app, tag, mode, finger) {
  await open(app, mode);
  const at = (name, more) => sheet(app, name, tag, finger, { never: ["{region", "undefined", "press Connect"], ...more });
  await openSheet(app, "xero");
  await at("1-xero", { rows: ["http://localhost:51122/"], steps: 3, links: ["https://developer.xero.com/app/manage"], must: ["Client ID", "with this redirect URI:", "Continue to Xero"], never: ["Create an app in Xero", "then copy the Client ID."] });
  await openSheet(app, "hubspot");
  await at("2-hubspot", { rows: ["http://localhost:51129/callback"], steps: 3, links: ["https://app.hubspot.com/l/mcp-auth-apps/"], must: ["Client ID", "Client secret", "Continue to HubSpot"] });
  await copies(app, tag, "http://localhost:51129/callback");
  await openSheet(app, "front");
  await at("3-front", { rows: ["http://localhost:51134/callback"], steps: 4, links: ["https://app.frontapp.com/settings/developers"], must: ["Client ID", "Client secret", "Continue to Front"] });
  await openSheet(app, "pagerduty");
  await at("4-pagerduty", { rows: ["http://localhost:51130/callback"], steps: 4, links: ["https://app.pagerduty.com/"], must: ["Service region", "mcp.pagerduty.com", "Continue to PagerDuty"] });
  await region(app, "eu", "Europe");
  await at("4-pagerduty-eu", { rows: ["http://localhost:51130/callback"], steps: 4, links: ["https://app.eu.pagerduty.com/"], must: ["mcp.eu.pagerduty.com"] });
  await openSheet(app, "personio");
  await at("5-personio", { rows: [], steps: 3, links: ["https://www.personio.com/login/"], must: ["OAuth client ID", "Continue to Personio"], never: ["Redirect URI", "AirPlay"] });
  await openSheet(app, "whoop");
  await at("6-whoop", { rows: ["http://localhost:3000/callback"], steps: 3, links: ["https://developer-dashboard.whoop.com/"], must: ["Client ID", "Client secret", "Continue to WHOOP"] });
  // Zoho's own address is worked out from the hub's: on this machine's loopback, the hub's callback.
  const mine = await app.run(`(() => { const r = document.querySelector('.u-sheet .um-int-copy-row code'); return r ? r.textContent : ''; })()`);
  await openSheet(app, "zoho-cliq");
  const zoho = await app.run(`document.querySelector('.u-sheet .um-int-copy-row code')?.textContent ?? ''`);
  if (zoho === mine || !(zoho === PASTED || /^http:\/\/127\.0\.0\.1:\d+\/oauth\/remote-mcp\/callback$/.test(zoho))) missed.push(`7-zoho-cliq-${tag}: its address is "${zoho}"`);
  await at("7-zoho-cliq", { rows: [zoho], steps: 3, links: ["https://api-console.zoho.com/"], must: ["Data center", "Client secret", "Continue to Zoho Cliq"], never: ["multi-DC"] });
  await region(app, "eu", "Europe (zoho.eu)");
  await at("7-zoho-cliq-eu", { rows: [zoho], steps: 3, links: ["https://api-console.zoho.eu/"] });
  await openSheet(app, "better-stack");
  await at("8-better-stack", { rows: [], steps: 0, must: ["Continue to Better Stack"], never: ["Redirect URI"] });
  // The same drawing, on the sheets this wave does not rewrite.
  await openSheet(app, "google-workspace");
  await at("9-google-workspace", { rows: [], steps: 3, links: ["https://console.cloud.google.com/auth/overview/personal", "https://developers.google.com/workspace/guides/configure-mcp-servers"], must: ["Continue to Google Workspace", "Audience Internal"], never: ["undefined", "Redirect URI", "Press Connect"] });
  await openSheet(app, "slack");
  await at("9-slack", { rows: [], steps: 3, links: ["https://api.slack.com/apps"], must: ["Continue to Slack"], never: ["undefined", "Redirect URI", "press Connect", "HTTPS callback"] });
  await openSheet(app, "shiphero");
  await at("9-shiphero", { rows: [], steps: 3, must: ["Continue to ShipHero"], never: ["undefined", "Redirect URI", "Press Connect"] });
  await openSheet(app, "emails", { provider: "google_oauth" });
  await at("9-email-google", { rows: [PASTED], steps: 0, must: ["Redirect URI", "Continue to Google"] });
  await openSheet(app, "emails", { provider: "outlook_oauth" });
  await at("9-email-outlook", { rows: [zoho], steps: 0, must: ["Redirect URI", "Continue to Outlook"] });
  await openSheet(app, "zoom");
  const zoom = { rows: ["http://127.0.0.1:51138/callback"], steps: 4, links: ["https://marketplace.zoom.us/develop/create"], never: ["undefined", "{redirect", "press Connect", "Create a General App in Zoom", "Can do"] };
  await level(app, "Standard");
  await at("11-zoom", { ...zoom, must: ["PKCE OAuth Redirect URL:", "Public client ID", "Give it these permissions", ...ZOOM_READS, ...ZOOM_WRITES, "Continue to Zoom"] });
  await level(app, "Read-only");
  await at("11-zoom-read-only", { ...zoom, must: ["Give it these permissions", ...ZOOM_READS], never: [...zoom.never, ...ZOOM_WRITES] });
  // Added, and never signed in: set up as a new one is.
  const xero = { client_id: "91E5715B1199038080D6D0296EBC1648" };
  await again(app, "xero", "10-xero-never-signed-in", tag, finger, { signedIn: false, fields: xero }, { rows: ["http://localhost:51122/"], steps: 3, links: ["https://developer.xero.com/app/manage"], must: ["with this redirect URI:", "for this profile alone"], never: ["Your app in"] });
  // Signed in before: its app is made.
  const back = (row) => ({ rows: [row], steps: 0, never: ["Create"] });
  const ADD = "Add it to your app if it is not listed there.";
  await again(app, "xero", "10-xero-again", tag, finger, { signedIn: true, fields: xero }, { ...back("http://localhost:51122/"), must: ["Sign in to Xero again", "Your app in Xero", "Client ID", ADD], links: ["https://developer.xero.com/app/manage"] });
  await again(app, "slack", "10-slack-again", tag, finger, { signedIn: true, fields: { client_id: "123456789012.1234567890123" } }, { ...back("http://localhost:51125/callback"), must: ["Client ID", "Your app in Slack", "Client secret", ADD], never: ["Create", "Paste it here"], links: ["https://api.slack.com/apps"] });
  await again(app, "zoom", "11-zoom-again", tag, finger, { signedIn: true, fields: { client_id: "SHOTSCLIENT0123456789" } }, { ...back("http://127.0.0.1:51138/callback"), must: ["Public client ID", "Give it these permissions", ADD, ...ZOOM_READS], never: ["Your app in", "develop/create", "PKCE OAuth Redirect URL", ...ZOOM_WRITES] });
  // Its address follows the screen: shown each time.
  await again(app, "zoho-cliq", "10-zoho-cliq-again", tag, finger, { signedIn: true, fields: { region: "eu", client_id: "1000.SHOTSCLIENT0123456789ABCD" } }, { rows: [zoho], steps: 0, must: ["Your app in Zoho Cliq", "Redirect URI", "Add it to your app if it is not listed there.", "Client secret"], links: ["https://api-console.zoho.eu/"], never: ["Create a Zoho OAuth client"] });
  await closeSheets(app);
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));
const MODES = ["ink", "paper"].filter((m) => !process.env.SHOTS_MODES || process.env.SHOTS_MODES.split(",").includes(m));

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, plugins: true, ...(process.env.SHOTS_DIST ? { dist: process.env.SHOTS_DIST } : {}) });
  try {
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: routeScript(null) });
    for (const mode of MODES) await walk(app, `${view}-${mode === "ink" ? "dark" : "light"}`, mode, finger).catch((e) => missed.push(`${view}-${mode}: ${String(e.message ?? e).slice(0, 300)}`));
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

const said = `${notes.join("\n")}\n${missed.length ? `\nnot as asked:\n  ${missed.join("\n  ")}\n` : "\nevery picture as asked\n"}`;
writeFileSync(join(out, `notes-${VIEWS.map(([v]) => v).join("-")}.txt`), said);
console.log(said);
console.log(`shots: ${taken.length} taken in ${out}`);
process.exitCode = missed.length ? 1 : 0;
