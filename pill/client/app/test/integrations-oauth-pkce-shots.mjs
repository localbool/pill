// Pictures of a program's own OAuth sign-in run by the hub (`oauth_pkce` with a `token_env`) for the UI quality
// gate's Layer 3 (engineering/ui-quality-gate), at desktop (1440x900, a mouse), tablet (834x1194, a finger) and phone
// (390x844, a finger), in Ink (dark) and Paper (light), against the branch's own hub and stand-in node:
//
//   a-email-google    Email's sheet, Google chosen: the address, the member's own OAuth client and its secret, each
//                     with the link to make it, and the redirect URIs to allow
//   b-email-outlook   Email's sheet, Outlook chosen: Microsoft's app registration, its secret optional
//   c-zoho-idle       Zoho Cliq's sheet: the nine-data-center picker, the level (Read-only, Standard), the client
//   d-zoho-waiting    the wait once Continue is pressed: the program added, the profile made, Zoho's page open,
//                     "Paste address instead" pressed
//   e-zoho-detail     Zoho Cliq's page: Read-only and Standard, the 30-second "New message" trigger
//   f-zendesk-card    the catalog, Zendesk's card in view
//   g-zendesk-detail  Zendesk's page
//   h-zendesk-idle    Zendesk's sheet, nothing typed: the subdomain, the member's own public client (no secret)
//   i-zendesk-acme    the same with "acme" typed: the link to that Zendesk's own OAuth clients page, its end cut
//                     with an ellipsis where the line is too narrow
//
// The four `integration.remote_mcp_oauth_*` calls and the machine's install are answered in the page, on its line to
// the sync worker: the start says `hub` (Zoho Cliq's is refused, as the hub refuses it, without its client secret), a
// poll says `pending`, a cancel is done, the install is had. Nothing reaches a vendor, and no tab opens (`window.open`
// stood in). The record's own commands (connect, the profile) go to the real hub.
// Not a test: it says what it could not reach and goes on.
//
//   CHROME=… node test/integrations-oauth-pkce-shots.mjs [folder]   (default $SHOTS_DIR or /tmp/oauth-pkce-shots)
//   SHOTS_VIEWS=desktop,tablet,phone  SHOTS_MODES=ink,paper  SHOTS_DIST=<built app>
//   SHOTS_WALK=zendesk   (that program's pictures alone: `zendesk`, or `others`)
//   SHOTS_PRINT_ONLY=a-email-google,c-zoho-idle  SHOTS_PRINT_Q=40  SHOTS_PRINT_SCALE=0.6   (print those, small, as WebP)

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const out = resolve(process.argv[2] ?? process.env.SHOTS_DIR ?? "/tmp/oauth-pkce-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Pictures whose name begins with one of these are printed too, between `===SHOT_BEGIN:<file>===` and
 * `===SHOT_END:<file>===` lines, as WebP at SHOTS_PRINT_Q (default 40) scaled by SHOTS_PRINT_SCALE (default 0.6): for a
 * sandbox whose files do not come back. Every PNG is still written whole. */
const PRINT_ONLY = (process.env.SHOTS_PRINT_ONLY ?? "").split(",").filter(Boolean);
const PRINT_Q = Number(process.env.SHOTS_PRINT_Q ?? 40);
const PRINT_SCALE = Number(process.env.SHOTS_PRINT_SCALE ?? 0.6);
const printed = [];
const taken = [];
const missed = [];
const notes = [];

/** The page's stand-in for the hub's sign-in calls and the machine's install (see the top). */
const STUB = `(() => {
  window.open = () => null;
  const answer = (name, args) => {
    const flow = "opk_shots";
    switch (name) {
      case "integration.install":
        return { ok: true, output: { kind: "integration_installed", ok: true, installed: true } };
      case "integration.remote_mcp_oauth_start": {
        // Zoho Cliq's sheet types a client secret before Continue: a start without it is refused, as the hub does.
        if (args.integration_id === "dev.pill.zoho-cliq" && !args.secrets?.client_secret) return { ok: false, reason: "enter the OAuth client secret" };
        const redirect = (args.callback_origin || location.origin) + "/oauth/remote-mcp/callback";
        return { ok: true, output: { kind: "integration_remote_mcp_oauth_started", flow_id: flow, authorize_url: "https://accounts.zoho.eu/oauth/v2/auth?client_id=1000.SHOTS&state=shots", redirect_uri: redirect, callback_mode: "hub", expires_in_secs: 600 } };
      }
      case "integration.remote_mcp_oauth_poll":
      case "integration.remote_mcp_oauth_finish":
        return { ok: true, output: { kind: "integration_remote_mcp_oauth", flow_id: flow, state: "pending" } };
      case "integration.remote_mcp_oauth_cancel":
        return { ok: true, output: { kind: "integration_remote_mcp_oauth_cancelled", flow_id: flow, cancelled: true } };
    }
    return null;
  };
  const Real = globalThis.Worker;
  globalThis.Worker = class extends Real {
    postMessage(m, ...rest) {
      try {
        if (m && m.op === "cmd" && typeof m.name === "string") {
          const a = answer(m.name, m.args || {});
          if (a) {
            const data = { op: "answer", answer: a.ok ? { id: m.id, ok: true, rev: 0, output: a.output } : { id: m.id, ok: false, reason: a.reason } };
            setTimeout(() => this.dispatchEvent(new MessageEvent("message", { data })), 40);
            return;
          }
        }
      } catch {}
      return super.postMessage(m, ...rest);
    }
  };
})();`;

const text = (scope) => `(document.querySelector(${J(scope)})?.innerText ?? '')`;
const SHEET = `!!document.querySelector('.u-sheet')`;
const click = (app, scope, re) =>
  app.run(`(() => { const re = new RegExp(${J(re.source)}, ${J(re.flags)}); const b = [...document.querySelectorAll(${J(`${scope} button`)})].filter((b) => b.getClientRects().length && !b.disabled && re.test((b.textContent || '').trim())).at(-1); if (!b) return false; b.scrollIntoView({ block: 'center' }); b.click(); return true; })()`);
/**
 * Types into the sheet's input for `name`, as a person does: focused, then typed. A secret's sealed field is found by
 * its own `data-k`; any other field by its label (`label`), the kit's Field having no `data-k` of its own.
 */
const type = async (app, name, value, label) => {
  const found = await app.run(`(() => {
    const box = document.querySelector('.u-sheet [data-k=${name}]');
    let i = box && box.querySelector('.um-secret-in, input, textarea');
    if (!i && ${J(label ?? "")}) {
      const l = [...document.querySelectorAll('.u-sheet label')].find((l) => (l.textContent || '').trim().startsWith(${J(label ?? "")}));
      i = l && (l.control || (l.htmlFor && document.getElementById(l.htmlFor)) || l.querySelector('input, textarea') || l.parentElement?.querySelector('input, textarea'));
    }
    if (!i) return false;
    i.scrollIntoView({ block: 'center' });
    i.focus();
    return true;
  })()`);
  if (found) await app.send("Input.insertText", { text: value });
  await wait(200);
  return found;
};

async function open(app, mode) {
  await app.send("Page.navigate", { url: "about:blank" });
  await wait(300);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await wait(400);
}

async function shot(app, name, tag, { ready, scope = ".u-sheet", must = [], never = [] }) {
  const file = `${name}-${tag}.png`;
  try {
    const late = ready ? await app.until(ready, 15_000).then(() => "", () => "not ready in 15s") : "";
    await wait(450);
    const words = String(await app.run(text(scope)));
    const sideways = await app.run(`document.documentElement.scrollWidth - innerWidth`);
    const g = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
    taken.push(file);
    if (PRINT_ONLY.some((p) => file.startsWith(p))) {
      const size = await app.run(`({ w: innerWidth, h: innerHeight })`);
      const small = await app.send("Page.captureScreenshot", { format: "webp", quality: PRINT_Q, clip: { x: 0, y: 0, width: size.w, height: size.h, scale: PRINT_SCALE } });
      const named = file.replace(/\.png$/, ".webp");
      printed.push(`===SHOT_BEGIN:${named}===\n${small.data}\n===SHOT_END:${named}===`);
    }
    const bad = [...(late ? [late] : []), ...must.filter((m) => !words.includes(m)).map((m) => `missing "${m}"`), ...never.filter((n) => words.includes(n)).map((n) => `says "${n}"`), ...(sideways > 0 ? [`sideways ${sideways}px`] : [])];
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
const page = async (app, ...path) => {
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path })} }), true)`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 20_000).catch(() => {});
  await wait(300);
};
const openSheet = async (app, integration, more = {}) => {
  await page(app, integration);
  await app.run(`__pill.integrations.openSetup(${J({ integration, ...more })})`);
  await app.until(SHEET, 10_000).catch(() => {});
  await wait(400);
};

/** Zendesk: its card, its page, its sheet before and after a subdomain is typed. */
async function walkZendesk(app, tag, mode) {
  await open(app, mode);
  await page(app);
  // Its shelf first: the page opens on what is connected.
  const tab = `document.querySelector('#um-int-tab-business_finance')`;
  await app.until(`!!${tab}`, 15_000).catch(() => missed.push(`f-${tag}: no Business, Finance & Sales tab`));
  await app.run(`(${tab}?.scrollIntoView({ inline: 'center', block: 'nearest' }), ${tab}?.click(), true)`);
  const card = `[...document.querySelectorAll('#um-int-shelf button.us-row')].find((e) => /^Zendesk/.test((e.innerText || '').trim()))`;
  await app.until(`!!(${card})`, 15_000).catch(() => missed.push(`f-${tag}: no Zendesk card`));
  await app.run(`(${card})?.scrollIntoView({ block: 'center' })`);
  await shot(app, "f-zendesk-card", tag, { scope: "#um-int-shelf", must: ["Zendesk", "Support tickets, customers and organizations"] });
  await page(app, "zendesk");
  await shot(app, "g-zendesk-detail", tag, { scope: ".us-page", ready: `${text(".us-page")}.includes('Finds tickets')`, must: ["Finds tickets, looks up customers, and sends replies or updates after you approve."] });
  // How many lines the about line takes, for the notes.
  const lines = await app.run(`(() => { const w = document.createTreeWalker(document.querySelector('.us-page'), NodeFilter.SHOW_TEXT); while (w.nextNode()) { if (!w.currentNode.data.includes('Finds tickets, looks up')) continue; const r = document.createRange(); r.selectNodeContents(w.currentNode); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; } return 0; })()`);
  notes.push(`g-zendesk-detail-${tag}: about on ${lines} line(s)`);
  await openSheet(app, "zendesk");
  await shot(app, "h-zendesk-idle", tag, {
    ready: `${text(".u-sheet")}.includes('Subdomain')`,
    must: ["Subdomain", "Client identifier", "An admin does this once for the team.", "Read-only", "Standard", "Redirect URI", "Continue to Zendesk"],
    never: ["OAuth client identifier", "Client secret", "{subdomain}", "{client_id}"],
  });
  if (!(await type(app, "subdomain", "acme", "Subdomain"))) missed.push(`i-${tag}: no Subdomain field`);
  const link = `document.querySelector('.u-sheet .um-int-where a.um-int-link')`;
  await app.until(`!!${link}`, 10_000).catch(() => missed.push(`i-${tag}: no link`));
  await app.run(`${link}?.scrollIntoView({ block: 'center' })`);
  await shot(app, "i-zendesk-acme", tag, { must: ["acme.zendesk.com", "Client identifier"] });
  const facts = await app.run(`(() => { const a = ${link}; if (!a) return null; const box = a.closest('.u-sheet').getBoundingClientRect(); const cut = [...a.querySelectorAll('*')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible' && !e.classList.contains('u-sr')).map((e) => ({ cls: e.className, ends: getComputedStyle(e).textOverflow })); const r = a.getBoundingClientRect(); return { href: a.href, inside: r.left >= box.left && r.right <= box.right + 0.5, cut }; })()`);
  notes.push(`i-zendesk-acme-${tag}: link ${J(facts)}`);
  if (facts?.href !== "https://acme.zendesk.com/admin/apps-integrations/apis/oauth-clients") missed.push(`i-${tag}: link is ${facts?.href}`);
  if (!facts?.inside || facts.cut.some((c) => c.ends !== "ellipsis")) missed.push(`i-${tag}: link cut without an ellipsis, or past the sheet`);
  await closeSheets(app);
}

async function walk(app, tag, mode) {
  await open(app, mode);
  // a: Email, Google: the member's own client, its links, and the addresses to allow.
  await openSheet(app, "emails", { provider: "google_oauth" });
  await shot(app, "a-email-google", tag, {
    ready: `${text(".u-sheet")}.includes('OAuth client ID')`,
    must: ["Google account email", "OAuth client ID", "OAuth client secret", "Redirect URI", "http://127.0.0.1:51180/", "Continue to Google"],
    never: ["so Pill cannot inspect its code", "App password", "{client_id}", "/oauth/remote-mcp/callback", "Redirect URIs"],
  });
  // b: Email, Outlook: Microsoft's app registration, its secret optional.
  await closeSheets(app);
  await openSheet(app, "emails", { provider: "outlook_oauth" });
  await shot(app, "b-email-outlook", tag, {
    ready: `${text(".u-sheet")}.includes('Application (client) ID')`,
    must: ["Microsoft account email", "Application (client) ID", "Client secret", "Redirect URI", "Continue to Outlook"],
    never: ["so Pill cannot inspect its code", "App password"],
  });
  // c: Zoho Cliq: nine data centers, its two levels, the member's own client.
  await closeSheets(app);
  await openSheet(app, "zoho-cliq");
  await shot(app, "c-zoho-idle", tag, {
    ready: `${text(".u-sheet")}.includes('Data center')`,
    must: ["Data center", "Client ID", "Client secret", "Read-only", "Standard", "this redirect URI:", "Continue to Zoho Cliq"],
    never: ["so Pill cannot inspect its code", "zohomcp"],
  });
  // d: the wait: the program added, the profile made, Zoho's page open; pasting one press away.
  if (!(await type(app, "client_id", "1000.SHOTSCLIENT0123456789ABCD", "Client ID"))) missed.push(`d-${tag}: no Client ID field`);
  if (!(await type(app, "client_secret", "shots-secret-0123456789"))) missed.push(`d-${tag}: no Client secret field`);
  if (!(await click(app, ".u-sheet", /^Continue to /))) missed.push(`d-${tag}: no Continue`);
  await app.until(`${text(".u-sheet")}.includes('Waiting for you to approve')`, 20_000).catch(() => {});
  await app.until(`${text(".u-sheet")}.includes('Paste address instead')`, 15_000).catch(() => {});
  await click(app, ".u-sheet", /^Paste address instead$/);
  await shot(app, "d-zoho-waiting", tag, {
    ready: `!!document.querySelector('.u-sheet input[type=url]')`,
    must: ["Waiting for you to approve in Zoho Cliq.", "Address you were sent to", "Finish", "Stop waiting", "Open the page again"],
    never: ["shots-secret"],
  });
  await click(app, ".u-sheet", /^Stop waiting$/);
  await wait(300);
  await closeSheets(app);
  // e: Zoho Cliq's own page: its levels and its 30-second trigger.
  await page(app, "zoho-cliq");
  await shot(app, "e-zoho-detail", tag, { scope: ".us-page", ready: `${text(".us-page")}.includes('Zoho Cliq')`, must: ["Zoho Cliq", "New message"], never: ["zohomcp", "Pill cannot inspect it"] });
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));
const WALKS = [["others", walk], ["zendesk", walkZendesk]].filter(([name]) => !process.env.SHOTS_WALK || process.env.SHOTS_WALK === name).map(([, go]) => go);
const MODES = ["ink", "paper"].filter((m) => !process.env.SHOTS_MODES || process.env.SHOTS_MODES.split(",").includes(m));

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, hover: !finger, plugins: true, ...(process.env.SHOTS_DIST ? { dist: process.env.SHOTS_DIST } : {}) });
  try {
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: STUB });
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of MODES) for (const go of WALKS) await go(app, `${view}-${mode === "ink" ? "dark" : "light"}`, mode).catch((e) => missed.push(`${view}-${mode}: ${String(e.message ?? e).slice(0, 300)}`));
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.txt"), `${notes.join("\n")}\n${missed.length ? `\nnot as asked:\n  ${missed.join("\n  ")}\n` : "\nevery picture as asked\n"}`);
for (const p of printed) console.log(p);
console.log(notes.join("\n"));
console.log(`shots: ${taken.length} taken in ${out}`);
console.log(missed.length ? `shots: not as asked:\n  ${missed.join("\n  ")}` : "shots: every picture as asked");
