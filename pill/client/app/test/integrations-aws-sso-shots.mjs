// Pictures of AWS's two ways to connect (IAM Identity Center and an access key) for the UI quality gate's Layer 3
// (engineering/ui-quality-gate), at desktop (1440x900, a mouse), tablet (834x1194, a finger) and phone (390x844, a
// finger), in Ink (dark) and Paper (light), against the branch's own hub and stand-in node:
//
//   a-setup-ways         AWS's setup sheet for a first profile: its two ways to connect, IAM Identity Center first
//   a-setup-sso          the same sheet, IAM Identity Center picked: its five fields
//   a-setup-access-key   the same sheet, Access key picked: its key ID, secret and session token
//   c-legacy-access-key  a profile kept from before the two ways: its page reads as the access key it signs in with
//   c-sso-signed-out     an IAM Identity Center profile whose sign-in has ended: Signed out, "Sign in again"
//   b-sso-device-code    "Sign in again" pressed: the live sign-in's code and page, "Open AWS"
//   b-sso-portal-code    the same, where AWS gives its access portal's own code page: the address is said with its route
//
// The machine's calls (`integration.install`, `profile_test`, the live sign-in's `owner_step_start` / `_poll` /
// `_cancel`) are answered in the page, on its line to the sync worker (integrations-stand-in.mjs answers the first
// ones, this file the live sign-in's), so nothing reaches AWS and no tab opens. The record's own commands (connect,
// profile add and update) go to the real hub, which checks the profiles' fields against the manifest as it would any
// member's. The Identity Center profile's ended sign-in is stood in on its row (`auth_state: expired`), as the hub
// marks one after a failed check. Not a test: it says what it could not reach and goes on.
//
//   CHROME=… node test/integrations-aws-sso-shots.mjs [folder]   (default $SHOTS_DIR or /tmp/aws-sso-shots)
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
const out = resolve(process.argv[2] ?? process.env.SHOTS_DIR ?? "/tmp/aws-sso-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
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
const idOf = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? "";

const CODE = "ABCD-EFGH";
const PAGE = `https://device.sso.eu-central-1.amazonaws.com/?user_code=${CODE}`;
const PAGE_SAID = "device.sso.eu-central-1.amazonaws.com";
const PORTAL = `https://d-1234567890.awsapps.com/start/#/device?user_code=${CODE}`;
const PORTAL_SAID = "d-1234567890.awsapps.com/start/#/device";
const SSO_FIELDS = { sso_start_url: "https://d-1234567890.awsapps.com/start", sso_region: "eu-central-1", sso_account_id: "123456789012", sso_role_name: "ReadOnlyAccess", region: "eu-west-1" };

/**
 * The live sign-in's three calls, answered in the page (wrapping the machine stand-in's Worker): the start gives a
 * session, each poll the code and page as the machine says them (held a moment, as a machine's poll waits), a cancel
 * is done. While `__awsSignedOut` is set (from localStorage, at load), the Identity Center profile's row reads as the
 * hub marks an ended sign-in.
 */
const LIVE = `(() => {
  window.open = () => null;
  // Kept across a reload: the profile rows come with the page's first load.
  globalThis.__awsSignedOut = localStorage.getItem("aws-shots-signed-out") === "1";
  const sent = (globalThis.__awsSent = []);
  const answer = (name, args) => {
    const page = globalThis.__awsPage || "${PAGE}";
    switch (name) {
      case "integration.owner_step_start":
        return { output: { kind: "integration_owner_step_started", session_id: "ostep_shots" } };
      case "integration.owner_step_poll": {
        const after = Number(args.after_seq || 0);
        if (after >= 1) return { output: { kind: "integration_owner_step_events", session_id: "ostep_shots", state: "running", seq: 1, chunks: [] }, delay: 1500 };
        return { output: { kind: "integration_owner_step_events", session_id: "ostep_shots", state: "running", seq: 1, chunks: [{ seq: 1, stream: "stdout", text: "Open " + page + " and confirm the code ${CODE}.\\n" }], parsed: { device_code: "${CODE}", verification_uri: page, expires_in_secs: 600 } } };
      }
      case "integration.owner_step_cancel":
        return { output: { kind: "integration_owner_step_cancelled", session_id: "ostep_shots", cancelled: true } };
    }
    return null;
  };
  const mark = (v, depth = 0) => {
    if (!globalThis.__awsSignedOut || !v || typeof v !== "object" || depth > 10) return;
    if (Array.isArray(v)) return void v.forEach((x) => mark(x, depth + 1));
    // A profile row (it has a level), whether or not the hub has said how its sign-in stands yet.
    if (v.integration_id === "aws" && v.slug === "work" && "capability_tier" in v) v.auth_state = "expired";
    for (const k in v) if (v[k] && typeof v[k] === "object") mark(v[k], depth + 1);
  };
  const wrap = (fn, self) => (ev) => {
    try {
      mark(ev.data);
    } catch {}
    return fn.call(self, ev);
  };
  const Real = globalThis.Worker;
  globalThis.Worker = class extends Real {
    addEventListener(type, fn, ...rest) {
      return super.addEventListener(type, type === "message" && typeof fn === "function" ? wrap(fn, this) : fn, ...rest);
    }
    set onmessage(fn) {
      super.onmessage = typeof fn === "function" ? wrap(fn, this) : fn;
    }
    get onmessage() {
      return super.onmessage;
    }
    postMessage(m, ...rest) {
      try {
        if (m && m.op === "cmd" && typeof m.name === "string") {
          const a = answer(m.name, m.args || {});
          if (a) {
            sent.push(m.name);
            const data = { op: "answer", answer: { id: m.id, ok: true, rev: 0, output: a.output } };
            setTimeout(() => this.dispatchEvent(new MessageEvent("message", { data })), a.delay ?? 40);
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
/** Clicks the last visible, enabled button in `scope` whose words match. */
const click = (app, scope, re) =>
  app.run(`(() => { const re = new RegExp(${J(re.source)}, ${J(re.flags)}); const b = [...document.querySelectorAll(${J(`${scope} button`)})].filter((b) => b.getClientRects().length && !b.disabled && re.test((b.textContent || '').trim())).at(-1); if (!b) return false; b.scrollIntoView({ block: 'center' }); b.click(); return true; })()`);
/** Presses the row of the sheet's list of ways to connect for way `id`, as a person does. */
const pickWay = (app, id) =>
  app.run(`(() => { const row = document.querySelector('.u-sheet button[data-detail-key=${J(`via-${id}`).slice(1, -1)}]'); if (!row) return false; row.scrollIntoView({ block: 'center' }); row.click(); return true; })()`);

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
    const late = ready ? await app.until(ready, 15_000).then(() => "", () => "not ready in 15s") : "";
    await wait(450);
    const words = String(await app.run(text(scope)));
    const sideways = await app.run(`document.documentElement.scrollWidth - innerWidth`);
    const g = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
    taken.push(file);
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
const toPage = async (app, path) => {
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path })} }), true)`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 20_000).catch(() => {});
  await wait(400);
};
const openSheet = async (app, more = {}) => {
  // The sheet is drawn by the Integrations area's host: open AWS's page first, then its sheet.
  await toPage(app, ["aws"]);
  await app.run(`__pill.integrations.openSetup(${J({ integration: "aws", ...more })})`);
  await app.until(SHEET, 10_000).catch(() => {});
  await wait(400);
};

/** AWS on the demo's machine, with a profile from before the two ways (its access key) and an Identity Center one. */
function seed(app) {
  const hub = app.hub;
  const node = rows(hub, "node").find((n) => !n.revoked)?.id;
  const c = cmd(hub, "integration.connect", { integration_id: "aws", ...(node ? { default_node: node } : {}) });
  const legacy = cmd(hub, "integration.profile_add", { integration_id: "aws", name: "Ops key", slug: "ops-key", account_label: "", capability_tier: "read_only", fields: { access_key_id: "AKIAEXAMPLE0000001" } });
  const sso = cmd(hub, "integration.profile_add", { integration_id: "aws", name: "Work", slug: "work", account_label: "", capability_tier: "read_only", provider: "sso", fields: SSO_FIELDS });
  notes.push(`seed: machine ${node ?? "none"}; connect ${c?.ok === false ? J(c).slice(0, 200) : "ok"}; legacy ${idOf(legacy) || J(legacy).slice(0, 300)}; sso ${idOf(sso) || J(sso).slice(0, 300)}`);
  // Both signed in; the Work profile's ended sign-in is still stood in on its row in the page.
  notes.push(`seed: signed in ${J(signInSeeded(HUB, hub))}`);
}

function unseed(app) {
  for (const p of rows(app.hub, "integration_profile").filter((p) => p.integration_id === "aws")) cmd(app.hub, "integration.profile_remove", { profile: p.id });
  const aws = rows(app.hub, "integration_connection").find((c) => c.integration_id === "aws");
  if (aws) cmd(app.hub, "integration.disconnect", { connection: aws.id });
}

async function walk(app, tag, mode) {
  // a: the first profile's sheet, both ways. Identity Center comes first, as AWS's note leads with it.
  unseed(app);
  await open(app, mode);
  await app.run(`(localStorage.removeItem("aws-shots-signed-out"), true)`);
  await open(app, mode);
  await openSheet(app);
  await shot(app, "a-setup-ways", tag, { ready: `!!document.querySelector('.u-sheet button[data-detail-key=via-sso]')`, must: ["IAM Identity Center", "Sign in through your AWS access portal", "Access key", "A key you create for an IAM user"] });
  const first = await app.run(`document.querySelector('.u-sheet button[data-detail-key^=via-]')?.dataset.detailKey ?? ''`);
  if (first !== "via-sso") missed.push(`a-${tag}: the first way is ${J(first)}, not IAM Identity Center`);
  if (!(await pickWay(app, "sso"))) missed.push(`a-${tag}: no IAM Identity Center row`);
  await shot(app, "a-setup-sso", tag, { ready: `${text(".u-sheet")}.includes('AWS access portal URL')`, must: ["How to connect", "IAM Identity Center", "AWS access portal URL", "Identity Center region", "Account ID", "Permission set", "Default region"], never: ["Secret access key"] });
  await closeSheets(app);
  await openSheet(app);
  if (!(await pickWay(app, "access_key"))) missed.push(`a-${tag}: no Access key row`);
  await shot(app, "a-setup-access-key", tag, { ready: `${text(".u-sheet")}.includes('Access key ID')`, must: ["How to connect", "Access key ID", "Secret access key"], never: ["AWS access portal URL"] });
  await closeSheets(app);

  // c: a profile from before the two ways reads as its access key; an Identity Center one signed out.
  seed(app);
  await open(app, mode);
  await toPage(app, ["aws", "ops-key"]);
  await shot(app, "c-legacy-access-key", tag, { ready: `${text(".us-page")}.includes('Ops key')`, scope: ".us-page", must: ["Ops key", "Access key"], never: ["IAM Identity Center"] });
  await app.run(`(localStorage.setItem("aws-shots-signed-out", "1"), true)`);
  await open(app, mode);
  await toPage(app, ["aws", "work"]);
  await app.run(`(() => { document.getElementById('int-sign-in')?.scrollIntoView({ block: 'start' }); return true; })()`);
  await shot(app, "c-sso-signed-out", tag, { ready: `${text(".us-page")}.includes('Sign in again')`, scope: ".us-page", must: ["Work", "IAM Identity Center", "Signed out", "Sign in again"] });

  // b: "Sign in again": the live sign-in's code and page, and the page one press away.
  if (!(await click(app, ".us-page", /^Sign in again$/))) missed.push(`b-${tag}: no Sign in again`);
  await app.until(SHEET, 10_000).catch(() => {});
  await wait(400);
  if (!(await click(app, ".u-sheet", /^Get a code$/))) notes.push(`b-${tag}: no "Get a code" (it said: ${String(await app.run(text(".u-sheet"))).replace(/\s+/g, " ").slice(0, 400)})`);
  await shot(app, "b-sso-device-code", tag, { ready: `${text(".u-sheet")}.includes(${J(CODE)})`, must: [CODE, PAGE_SAID, "Copy code", "Open AWS", "Stop waiting"], never: ["Secret access key"] });
  await click(app, ".u-sheet", /^Stop waiting$/);
  await wait(400);
  await closeSheets(app);

  // b, again: AWS may hand over its access portal's page instead, whose code page is a route after the `#`.
  await app.run(`(globalThis.__awsPage = ${J(PORTAL)}, true)`);
  if (!(await click(app, ".us-page", /^Sign in again$/))) missed.push(`b-portal-${tag}: no Sign in again`);
  await app.until(SHEET, 10_000).catch(() => {});
  await wait(400);
  if (!(await click(app, ".u-sheet", /^Get a code$/))) notes.push(`b-portal-${tag}: no "Get a code"`);
  await shot(app, "b-sso-portal-code", tag, { ready: `${text(".u-sheet")}.includes(${J(CODE)})`, must: [CODE, PORTAL_SAID, "Copy code", "Open AWS", "Stop waiting"], never: ["user_code", "Secret access key"] });
  await click(app, ".u-sheet", /^Stop waiting$/);
  await wait(400);
  await closeSheets(app);
  notes.push(`${tag}: live calls ${J(await app.run(`globalThis.__awsSent ?? []`))}`);
  await app.run(`(localStorage.removeItem("aws-shots-signed-out"), true)`);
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
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: LIVE });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of MODES) await walk(app, `${view}-${mode === "ink" ? "dark" : "light"}`, mode).catch((e) => missed.push(`${view}-${mode}: ${String(e.message ?? e).slice(0, 300)}`));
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
