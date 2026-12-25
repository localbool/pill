// Pictures of a hosted MCP server at the member's own address (Splunk, `allow_custom_host`), for the UI quality gate's
// Layer 3 (engineering/ui-quality-gate), at desktop (1440x900, a mouse), tablet (834x1194, a finger) and phone (390x844,
// a finger), in Ink (dark) and Paper (light), against the branch's own hub and stand-in node:
//
//   a-splunk-page        Splunk's page before it is connected: What runs says "Your server" once, with no operator, never
//                        a vendor host, a brace or an empty <code>
//   b-splunk-setup       Connect Splunk: the MCP server URL (typed bare, finished to https:// as the hub reads it), the
//                        encrypted token's sealed field, the level, and its sign-in kept on the hub
//   c-splunk-connected   Splunk's page once connected, a Read-only profile seeded on the hub as a member makes it
//   d-splunk-profile     that profile's page: its MCP server URL as kept, its level and its sign-in
//
// Nothing is stood in: every call goes to the real hub. Not a test: it says what it could not reach and goes on.
//
//   CHROME=… node test/integrations-splunk-shots.mjs [folder]   (default $SHOTS_DIR or /tmp/splunk-shots)
//   SHOTS_VIEWS=desktop,tablet,phone  SHOTS_MODES=ink,paper  SHOTS_DIST=<built app>
//   SHOTS_PRINT=0 (no base64 copies)  SHOTS_PRINT_ONLY=a-,b-  SHOTS_PRINT_SCALE=0.5  SHOTS_PRINT_QUALITY=40
//
// Needs the release `pill-hub` and stand-in node (`npm -C ../sync run stand-in`) and the built app (`npm run build`).
// Each picture is a PNG in the folder; those SHOTS_PRINT_ONLY names (all where unset) are also printed last as a smaller
// WebP in base64 between `===SHOT_BEGIN:<file>===` and `===SHOT_END:<file>===` lines, for a sandbox whose files do not
// come back. `notes.txt` beside them says what each picture said and anything not as asked.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? process.env.SHOTS_DIR ?? "/tmp/splunk-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PRINT = process.env.SHOTS_PRINT !== "0";
const PRINT_ONLY = (process.env.SHOTS_PRINT_ONLY ?? "").split(",").filter(Boolean);
const PRINT_SCALE = Number(process.env.SHOTS_PRINT_SCALE ?? 0.5);
const PRINT_QUALITY = Number(process.env.SHOTS_PRINT_QUALITY ?? 40);
const printed = [];
const taken = [];
const missed = [];
const notes = [];
/** Typed bare, as a member may: the sheet finishes it to the https:// address the hub keeps. */
const TYPED = "acme.splunkcloud.com:8089/services/mcp";
const KEPT = "https://acme.splunkcloud.com:8089/services/mcp";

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
const idOf = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? "";

const text = (scope) => `(document.querySelector(${J(scope)})?.innerText ?? '')`;
const SHEET = `!!document.querySelector('.u-sheet')`;
/** No `<code>` the page draws is empty, and none holds a brace. */
const CODES = (scope) => `[...document.querySelectorAll(${J(`${scope} code`)})].filter((c) => c.getClientRects().length).map((c) => c.textContent.trim())`;

async function open(app, mode) {
  await app.send("Page.navigate", { url: "about:blank" });
  await wait(300);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await wait(400);
}

/** One picture, as PNG; with what the page must say, and must never. */
async function shot(app, name, tag, { ready, scope = ".u-sheet", must = [], never = [] }) {
  const file = `${name}-${tag}.png`;
  try {
    const late = ready ? await app.until(ready, 20_000).then(() => "", () => "not ready in 20s") : "";
    await wait(450);
    const words = String(await app.run(text(scope)));
    const codes = (await app.run(CODES(scope))) ?? [];
    const sideways = await app.run(`document.documentElement.scrollWidth - innerWidth`);
    const g = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
    taken.push(file);
    if (PRINT && (!PRINT_ONLY.length || PRINT_ONLY.some((p) => file.startsWith(p)))) {
      const size = await app.run(`[innerWidth, innerHeight]`);
      const small = await app.send("Page.captureScreenshot", { format: "webp", quality: PRINT_QUALITY, clip: { x: 0, y: 0, width: size[0], height: size[1], scale: PRINT_SCALE } });
      printed.push(`===SHOT_BEGIN:${file.replace(/\.png$/, ".webp")}===\n${small.data}\n===SHOT_END:${file.replace(/\.png$/, ".webp")}===`);
    }
    const bad = [
      ...(late ? [late] : []),
      // Section labels may be drawn in capitals (`text-transform`): read without case.
      ...must.filter((m) => !words.toLowerCase().includes(m.toLowerCase())).map((m) => `missing "${m}"`),
      ...never.filter((n) => words.includes(n)).map((n) => `says "${n}"`),
      ...codes.filter((c) => !c || /[{}]|%7b|%7d/i.test(c)).map((c) => `a <code> that is empty or holds a brace: "${c}"`),
      ...(sideways > 0 ? [`sideways ${sideways}px`] : []),
    ];
    notes.push(`${file}: ${bad.length ? `FAIL ${bad.join("; ")}` : "ok"}`);
    notes.push(`  it said: ${words.replace(/\s+/g, " ").slice(0, 900)}`);
    if (bad.length) missed.push(`${file}: ${bad.join("; ")}`);
  } catch (e) {
    missed.push(`${file}: ${String(e.message ?? e).slice(0, 200)}`);
  }
}

const closeSheets = async (app) => {
  await app.run(`(() => { for (const b of document.querySelectorAll('.u-sheet .u-sheet-x')) b.click(); return true; })()`);
  await app.until(`!document.querySelector('.u-sheet')`, 5000).catch(() => {});
  await wait(300);
};
const page = async (app, path) => {
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path })} }), true)`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 20_000).catch(() => {});
  await wait(400);
};
const openSheet = async (app, integration) => {
  await page(app, [integration]);
  await app.run(`__pill.integrations.openSetup(${J({ integration })})`);
  await app.until(SHEET, 10_000).catch(() => {});
  await wait(400);
};
/** Types the address into the sheet's MCP server URL as a person does, then leaves the field (it is finished on blur). */
const typeUrl = (app, value) =>
  app.run(`(() => {
    const f = [...document.querySelectorAll('.u-sheet input')].find((i) => i.getClientRects().length && (i.getAttribute('inputmode') === 'url' || /splunk/i.test(i.placeholder || '')));
    if (!f) return false;
    f.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(f, ${J(value)});
    f.dispatchEvent(new InputEvent('input', { bubbles: true, data: ${J(value)}, inputType: 'insertText' }));
    f.blur();
    return true;
  })()`);
const urlNow = (app) => app.run(`[...document.querySelectorAll('.u-sheet input')].find((i) => i.getClientRects().length && (i.getAttribute('inputmode') === 'url' || /splunk/i.test(i.placeholder || '')))?.value ?? ''`);

/** A Read-only Splunk profile at the member's own server, seeded on the hub as a member makes it. */
function seed(app) {
  const c = cmd(app.hub, "integration.connect", { integration_id: "splunk" });
  const p = cmd(app.hub, "integration.profile_add", { integration_id: "splunk", name: "Security", slug: "security", capability_tier: "read_only", fields: { endpoint: KEPT } });
  notes.push(`seed: connect splunk ${c?.ok === false ? J(c).slice(0, 200) : "ok"}; profile ${idOf(p) || J(p).slice(0, 300)}`);
  // The hub refuses a private address at once: one refused here is said, never kept.
  const refused = cmd(app.hub, "integration.profile_add", { integration_id: "splunk", name: "Lab", slug: "lab", fields: { endpoint: "https://10.0.0.5:8089/services/mcp" } });
  notes.push(`seed: a private address ${idOf(refused) ? "WAS KEPT (not as asked)" : `refused: ${J(refused).slice(0, 300)}`}`);
  if (idOf(refused)) missed.push("seed: the hub kept a profile at a private address");
  // Security signed in, as a member's passing check leaves it.
  notes.push(`seed: signed in ${J(signInSeeded(HUB, app.hub))}`);
}

async function before(app, tag, mode) {
  await open(app, mode);
  await page(app, ["splunk"]);
  await shot(app, "a-splunk-page", tag, { scope: ".us-page", ready: `${text(".us-page")}.toLowerCase().includes('what runs')`, must: ["Splunk", "What runs", "Your server"], never: ["undefined", "{endpoint", "splunk.com", "on its own servers", "Run by"] });

  await openSheet(app, "splunk");
  await typeUrl(app, TYPED);
  // Leaving the field finishes it, as the sheet does on blur and on Test and connect.
  await app.run(`(() => { const f = [...document.querySelectorAll('.u-sheet input')].find((i) => i.getClientRects().length && (i.getAttribute('inputmode') === 'url' || /splunk/i.test(i.placeholder || ''))); f?.dispatchEvent(new FocusEvent('blur')); f?.blur?.(); })()`);
  await wait(300);
  const typed = await urlNow(app);
  notes.push(`b-${tag}: typed ${J(TYPED)}, the field reads ${J(typed)}`);
  if (typed !== KEPT) missed.push(`b-${tag}: the address was not finished to ${KEPT} (${J(typed)})`);
  await shot(app, "b-splunk-setup", tag, { ready: `${text(".u-sheet")}.includes('MCP server URL')`, must: ["MCP server URL", "Encrypted token", "Sign-in kept on"], never: ["undefined", "{endpoint", "Studio server"] });
  await closeSheets(app);
}

async function after(app, tag, mode) {
  await open(app, mode);
  await page(app, ["splunk"]);
  await shot(app, "c-splunk-connected", tag, { scope: ".us-page", ready: `${text(".us-page")}.includes('Security')`, must: ["Splunk", "Security", "Your server", "Sign-in kept on"], never: ["undefined", "{endpoint", "on its own servers", "runs on your own server", "Runs on", "RUNS ON"] });
  await page(app, ["splunk", "security"]);
  await shot(app, "d-splunk-profile", tag, { scope: ".us-page", ready: `${text(".us-page")}.includes('MCP server URL')`, must: ["Security", "MCP server URL", KEPT, "Read-only"], never: ["undefined", "{endpoint"] });
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));
const MODES = ["ink", "paper"].filter((m) => !process.env.SHOTS_MODES || process.env.SHOTS_MODES.split(",").includes(m));
const tagOf = (view, mode) => `${view}-${mode === "ink" ? "dark" : "light"}`;

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, plugins: true, ...(process.env.SHOTS_DIST ? { dist: process.env.SHOTS_DIST } : {}) });
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    // Each view's hub is its own: the page before it is connected in both modes, then connected in both.
    for (const mode of MODES) await before(app, tagOf(view, mode), mode).catch((e) => missed.push(`${view}-${mode} before: ${String(e.message ?? e).slice(0, 300)}`));
    seed(app);
    for (const mode of MODES) await after(app, tagOf(view, mode), mode).catch((e) => missed.push(`${view}-${mode} after: ${String(e.message ?? e).slice(0, 300)}`));
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

// The pictures last, so a job's newest output holds them whole; then the notes once more.
for (const p of printed) console.log(p);
writeFileSync(join(out, "notes.txt"), `${notes.join("\n")}\n${missed.length ? `\nnot as asked:\n  ${missed.join("\n  ")}\n` : "\nevery picture as asked\n"}`);
console.log(notes.join("\n"));
console.log(`shots: ${taken.length} taken in ${out}`);
console.log(missed.length ? `shots: not as asked:\n  ${missed.join("\n  ")}` : "shots: every picture as asked");
