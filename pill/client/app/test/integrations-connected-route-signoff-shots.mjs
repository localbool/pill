// Pictures for the owner's sign-off on the setup sheets whose redirect address goes by how the screen is connected, beside
// integrations-connected-route-shots.mjs (which has WHOOP, Xero and Slack on each route): the moments that one never
// comes to, in the built app on a real hub told to offer `oauth_loopback_capture`, dark and light:
//
//   whoop-signed-out, whoop-again   desktop and phone: a WHOOP profile signed in before, its sign-in ended, on its page; then
//                                   its sheet, with the address to add to the app made already
//   bamboohr-app, asana-app         phone: their steps, at https://app.pill.link
//   whoop-moved, slack-moved        phone, in the iOS app (its bridge stood in for): the vendor's page could not be opened by
//                                   the app, so the address is this device's now; Slack's row is there too
//   whoop-end, xero-end             phone: scrolled to the end, the last row clear of the foot
//
// What each says is read off the page. Not a test: it exits 1 when one is not as asked.
//
//   CHROME=… node test/integrations-connected-route-signoff-shots.mjs [folder]

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { APP, appOrigin, routeScript } from "./connected-route.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";
import { DEVICE } from "./oauth-capture-device.mjs";

process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: "oauth_loopback_capture" });
const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "/tmp/connected-route-signoff-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const DIRECT = "https://studio.fox-bear.ts.net";
const ADD = "Add it to your app if it is not listed there.";
const missed = [];
const taken = [];

/** The iOS app that takes the page's link itself, and cannot open the vendor's page: its bridge, over DEVICE's own. */
const UNOPENED = `${DEVICE};(() => {
  const plugin = window.Capacitor.registerPlugin();
  plugin.oauthLinkReady = async () => ({ ready: true });
  plugin.oauthAuthSessionStart = async () => { await new Promise((r) => setTimeout(r, 300)); return { status: 'error' }; };
  globalThis.__oac.mode = 'bounce';
  // WHOOP's program is added first, on a stand-in machine that adds none: said to be added.
  globalThis.__oac.install = { push: (done) => setTimeout(done, 100) };
})();`;
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

const cmd = (app, name, args, ...as) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), ...as, "--data", app.hub], { stdio: ["ignore", "pipe", "pipe"] }).toString());
  } catch (e) {
    return { ok: false, error: String(e.stderr || e.stdout || e.message).slice(0, 300) };
  }
};
const idOf = (o) => o?.result?.output?.row?.id ?? o?.output?.row?.id ?? o?.result?.row?.id ?? "";
const rows = (app, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", app.hub]).toString()).result.map((r) => r.row);

/** The page's own words, the sheet's, its copy rows, and whether the sheet's end is clear of its foot. */
const READ = `(() => {
  const s = document.querySelector('.u-sheet');
  const foot = s?.querySelector('.u-sheet-f')?.getBoundingClientRect();
  const shown = [...(s?.querySelectorAll('.um-int-setup *') ?? [])].filter((e) => !e.children.length && e.textContent.trim() && e.getBoundingClientRect().height > 0);
  const last = shown.length ? Math.max(...shown.map((e) => e.getBoundingClientRect().bottom)) : 0;
  return {
    text: (s ?? document.querySelector('.us-page') ?? document.body).innerText,
    rows: [...(s?.querySelectorAll('.um-int-copy-row') ?? [])].map((r) => ({ value: r.querySelector('code').textContent, held: r.hasAttribute('data-held'), lines: [...new Set([...r.querySelector('code').getClientRects(), ...r.querySelectorAll('.um-int-addr-p')].flat().map((x) => Math.round((x.getBoundingClientRect?.() ?? x).top)))].length })),
    clear: !!foot && last <= foot.top + 0.5,
    sideways: document.documentElement.scrollWidth - innerWidth,
  };
})()`;

async function shot(app, name, { rows: want = [], says = [], never = [], clear } = {}) {
  await wait(450);
  const g = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(out, `${name}.png`), Buffer.from(g.data, "base64"));
  taken.push(name);
  const m = await app.run(READ);
  const bad = [];
  if (J(m.rows.map((r) => r.value)) !== J(want)) bad.push(`copies ${J(m.rows)}, not ${J(want)}`);
  for (const w of says) if (!m.text.includes(w)) bad.push(`never says ${J(w)}`);
  for (const w of [...never, "undefined", "{redirect", "%7B"]) if (m.text.includes(w)) bad.push(`says ${J(w)}`);
  if (clear && !m.clear) bad.push("its last row is under the foot");
  if (m.sideways > 0) bad.push(`sideways ${m.sideways}px`);
  if (bad.length) missed.push(`${name}: ${bad.join("; ")} (${m.text.replace(/\s+/g, " ").slice(0, 400)})`);
}

/** The app opened anew at `base`, with `source` in it before it loads, for as long as `then` runs. */
async function inApp(app, mode, base, source, then) {
  const { identifier } = await app.send("Page.addScriptToEvaluateOnNewDocument", { source });
  try {
    await app.send("Page.navigate", { url: "about:blank" });
    await wait(300);
    await app.send("Page.navigate", { url: `${base}/${mode === "paper" ? "?mode=paper" : ""}#/` });
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 40_000);
    await wait(500);
    await then();
  } finally {
    await app.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
}

const page = async (app, id) => {
  await app.run(`(() => { for (const b of document.querySelectorAll('.u-sheet .u-sheet-x')) b.click(); return true; })()`);
  await app.until(`!document.querySelector('.u-sheet')`, 5000).catch(() => {});
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path: [id] })} }), true)`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 20_000);
  await wait(300);
};
const sheet = async (app, id, more = {}) => {
  await page(app, id);
  await app.run(`__pill.integrations.openSetup(${J({ integration: id, ...more })})`);
  await app.until(`!!document.querySelector('.u-sheet .u-sheet-f .u-btn')`, 15_000);
  await wait(400);
};
/** Every profile and connection of `id` taken off, whichever try made them. */
const without = async (app, id) => {
  for (let i = 0; i < 25; i++) {
    const [profiles, connections] = ["integration_profile", "integration_connection"].map((kind) => rows(app, kind).filter((r) => r.integration_id === id));
    if (!profiles.length && !connections.length) return;
    for (const p of profiles) cmd(app, "integration.profile_remove", { profile: p.id });
    for (const c of connections) cmd(app, "integration.disconnect", { connection: c.id });
    await wait(200);
  }
  throw new Error(`${id} could not be taken off`);
};

/** A WHOOP profile signed in before Pill's hub kept its sign-in: signed out now, on its page, then its sheet. */
async function signedInBefore(app, tag, mode) {
  await inApp(app, mode, `http://127.0.0.1:${app.port}`, routeScript(DIRECT), async () => {
    const node = rows(app, "node").filter((n) => !n.revoked && !n.sandbox).sort((a, b) => /studio/i.test(String(b.name)) - /studio/i.test(String(a.name)))[0];
    cmd(app, "integration.connect", { integration_id: "whoop", default_node: node.id });
    const profile = idOf(cmd(app, "integration.profile_add", { integration_id: "whoop", name: "Personal", capability_tier: "read_only", fields: { client_id: "7d1f0c52-whoop-client" } }));
    if (!signInSeeded(HUB, app.hub, (p) => p.id === profile).signed.includes(profile)) missed.push(`whoop-signed-out-${tag}: never signed in`);
    const ended = cmd(app, "hub.integration_profile_checked", { profile, auth_state: "expired", reason: "Sign-in ended, sign in again" }, "--as-hub");
    if (ended?.ok === false) missed.push(`whoop-signed-out-${tag}: ${J(ended)}`);
    await page(app, "whoop");
    await app.until(`(document.querySelector('.us-page')?.innerText ?? '').includes('Sign in again')`, 20_000).catch(() => {});
    await shot(app, `whoop-signed-out-${tag}`, { says: ["Personal", "Sign in again"] });
    await sheet(app, "whoop", { again: profile });
    await app.run(`(document.querySelector('.u-sheet .um-int-copy-row')?.scrollIntoView({ block: 'nearest' }), true)`);
    await shot(app, `whoop-again-${tag}`, { rows: [`${DIRECT}/oauth/remote-mcp/callback`], says: ["Redirect URI", ADD], never: ["Create App"] });
    await page(app, "whoop");
  });
  await without(app, "whoop");
}

/** The first setup of two whose steps changed, and two sheets at their end. */
async function steps(app, tag, mode) {
  await inApp(app, mode, APP, routeScript("https://hub.tail"), async () => {
    for (const [id, name] of [["bamboohr", "BambooHR"], ["asana", "Asana"]]) {
      await sheet(app, id);
      await shot(app, `${id}-app-${tag}`, { rows: [`${APP}/oauth/callback`], says: [`Connect ${name}`], never: ["Press Connect", "into Pill"] });
    }
    await sheet(app, "xero");
    await toEnd(app);
    await shot(app, `xero-end-${tag}`, { rows: [`${APP}/oauth/callback`], clear: true });
  });
  await inApp(app, mode, `http://127.0.0.1:${app.port}`, routeScript(DIRECT), async () => {
    await sheet(app, "whoop");
    await toEnd(app);
    await shot(app, `whoop-end-${tag}`, { rows: [`${DIRECT}/oauth/remote-mcp/callback`], says: ["Runs on"], clear: true });
  });
}
const toEnd = (app) => app.run(`(() => { for (const e of document.querySelectorAll('.u-sheet, .u-sheet *')) if (e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY)) e.scrollTop = e.scrollHeight; return true; })()`);

/** The vendor's page could not be opened by the phone's app: the address changed, and the sheet says so. */
async function moved(app, tag, mode) {
  await app.send("Emulation.setUserAgentOverride", { userAgent: IPHONE });
  await inApp(app, mode, `http://127.0.0.1:${app.port}`, UNOPENED, async () => {
    for (const [id, name, client, uri] of [["whoop", "WHOOP", "7d1f0c52-whoop-client", "http://localhost:3000/callback"], ["slack", "Slack", "123456789012.1234567890123", "http://localhost:51125/callback"]]) {
      await sheet(app, id);
      for (const [found, v] of [
        ["[...document.querySelectorAll('.u-sheet label')].filter((l) => l.textContent.trim().startsWith('Client ID')).map((l) => l.control ?? l.parentElement.querySelector('input'))[0]", client],
        ["document.querySelector('.u-sheet [data-k=client_secret] :is(.um-secret-in, input, textarea)')", "secret-1"],
      ]) {
        if (!(await app.run(`(() => { const i = ${found}; i?.scrollIntoView({ block: 'center' }); i?.focus(); return !!i; })()`))) throw new Error(`${id}: no field for ${v}`);
        await app.send("Input.insertText", { text: v });
        await wait(150);
      }
      await app.run(`([...document.querySelectorAll('.u-sheet .u-sheet-f .u-btn')].find((b) => /^Connect ${name}$/.test(b.textContent.trim())).click(), true)`);
      await app.until(`document.querySelector('.u-sheet')?.innerText.includes('could not be opened here')`, 30_000).catch(() => {});
      await app.run(`(document.activeElement?.blur?.(), true)`);
      const says = [`${name}'s page could not be opened here. Add the redirect URI below to your app, then try again.`, "Try again"];
      await shot(app, `${id}-moved-${tag}`, { rows: [uri], says });
      const seen = await app.run(`(() => { const r = document.querySelector('.u-sheet .um-int-copy-row')?.getBoundingClientRect(); const f = document.querySelector('.u-sheet .u-sheet-f').getBoundingClientRect(); return !!r && r.bottom <= f.top; })()`);
      if (!seen) {
        await app.run(`(document.querySelector('.u-sheet .um-int-copy-row')?.scrollIntoView({ block: 'center' }), true)`);
        await shot(app, `${id}-moved-row-${tag}`, { rows: [uri] });
      }
      await page(app, id);
      await without(app, id);
    }
  });
}

for (const [view, width, height, finger, walks] of [["desktop", 1440, 900, false, [signedInBefore]], ["phone", 390, 844, true, [signedInBefore, steps, moved]]]) {
  // The phone's app last, for the browser says it is one from then on: each theme in an app of its own.
  for (const mode of ["ink", "paper"]) {
    let app;
    const origin = await appOrigin(() => app.port);
    const tag = `${view}-${mode === "ink" ? "dark" : "light"}`;
    try {
      app = await openApp({ width, height, hover: !finger, plugins: true, chrome: origin.flags });
      await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
      if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      for (const walk of walks) await walk(app, tag, mode).catch((e) => missed.push(`${walk.name}-${tag}: ${String(e.message ?? e).slice(0, 300)}`));
    } catch (e) {
      missed.push(`${tag}: ${String(e.message ?? e).slice(0, 300)}`);
    } finally {
      await app?.close();
      await origin.close();
    }
  }
}
console.log(missed.length ? `not as asked:\n  ${missed.join("\n  ")}` : "every picture as asked");
console.log(`shots: ${taken.length} taken in ${out}`);
process.exitCode = missed.length ? 1 : 0;
