// Pictures of the setup sheets whose redirect address goes by how the screen is connected, for the UI quality gate's
// Layer 3: desktop 1440x900 (a mouse), tablet 834x1194 and phone 390x844 (a finger), dark and light, in the built app on
// a real hub told to offer `oauth_loopback_capture`:
//
//   hub        a line straight to a hub on a tailnet's public name (https://studio.fox-bear.ts.net): its own callback
//   app        a tab at https://app.pill.link on a hub no vendor takes the name of (https://hub.tail): the app's own page
//   loopback   a tab at that hub's own name: each app's loopback address, caught on the member's machine
//
// WHOOP, Front, Xero and Slack (whose address is in the link that makes the app) in each. The address is read off the
// sheet, and off Slack's link; its copy row and links are measured. Not a test: it exits 1 when one is not as asked.
//
//   CHROME=… node test/integrations-connected-route-shots.mjs [folder]
//   SHOTS_VIEWS=desktop,tablet,phone  SHOTS_MODES=ink,paper  SHOTS_DIST=<built app>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { APP, appOrigin, routeScript } from "./connected-route.mjs";

process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: "oauth_loopback_capture" });
const out = resolve(process.argv[2] ?? "/tmp/connected-route-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const OWN = "/oauth/remote-mcp/callback";
const LOOPBACK = { whoop: "http://localhost:3000/callback", front: "http://localhost:51134/callback", xero: "http://localhost:51122/", slack: "http://localhost:51125/callback" };
const ROUTES = [
  ["hub", "https://studio.fox-bear.ts.net", false, () => `https://studio.fox-bear.ts.net${OWN}`],
  ["app", "https://hub.tail", true, () => `${APP}/oauth/callback`],
  ["loopback", "https://hub.tail", false, (id) => LOOPBACK[id]],
];
const missed = [];
const taken = [];

const READ = `(() => {
  const s = document.querySelector('.u-sheet');
  if (!s) return null;
  const box = (e) => { const r = e.getBoundingClientRect(); return { w: r.width, h: r.height, right: r.right }; };
  return {
    text: s.innerText, sideways: document.documentElement.scrollWidth - innerWidth,
    rows: [...s.querySelectorAll('.um-int-copy-row')].map((r) => ({ value: r.querySelector('code').textContent, over: box(r).right > s.getBoundingClientRect().right, copy: box(r.querySelector('button')) })),
    links: [...s.querySelectorAll('a.um-int-link')].map((a) => a.href),
  };
})()`;

async function walk(app, tag, mode, finger, [route, hub, atApp, uri]) {
  const base = atApp ? APP : `http://127.0.0.1:${app.port}`;
  const { identifier } = await app.send("Page.addScriptToEvaluateOnNewDocument", { source: routeScript(hub) });
  try {
    await app.send("Page.navigate", { url: "about:blank" });
    await wait(300);
    await app.send("Page.navigate", { url: `${base}/${mode === "paper" ? "?mode=paper" : ""}#/` });
    await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 40_000);
    await wait(500);
    for (const id of Object.keys(LOOPBACK)) {
      const name = `${id}-${route}-${tag}`;
      const bad = [];
      await app.run(`(() => { for (const b of document.querySelectorAll('.u-sheet .u-sheet-x')) b.click(); return true; })()`);
      await app.until(`!document.querySelector('.u-sheet')`, 5000).catch(() => {});
      await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path: [id] })} }), true)`);
      await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 20_000);
      await wait(300);
      await app.run(`__pill.integrations.openSetup(${J({ integration: id })})`);
      await app.until(`!!document.querySelector('.u-sheet .um-int-guide')`, 15_000);
      await wait(500);
      const g = await app.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(out, `${name}.png`), Buffer.from(g.data, "base64"));
      taken.push(name);
      const m = await app.run(READ);
      const want = uri(id);
      if (id === "slack") {
        const made = m.links.find((l) => l.includes("new_app=1"));
        const urls = made && JSON.parse(new URL(made).searchParams.get("manifest_json")).oauth_config.redirect_urls;
        if (J(urls) !== J([want])) bad.push(`its app is made with ${J(urls)}`);
        if (m.rows.length) bad.push("an address to copy too");
      } else if (J(m.rows.map((r) => r.value)) !== J([want])) bad.push(`copies ${J(m.rows.map((r) => r.value))}, not ${want}`);
      for (const r of m.rows) if (r.over || r.copy.h < (finger ? 44 : 32)) bad.push(`its copy row ${J(r)}`);
      if (/redirect_uri|undefined|\{|%7B/.test(m.text)) bad.push("a placeholder in sight");
      if (m.sideways > 0) bad.push(`sideways ${m.sideways}px`);
      if (bad.length) missed.push(`${name}: ${bad.join("; ")}`);
    }
  } finally {
    await app.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  }
}

const pick = (all, asked) => all.filter(([k]) => !asked || asked.split(",").includes(k));
for (const [view, width, height, finger] of pick([["desktop", 1440, 900, false], ["tablet", 834, 1194, true], ["phone", 390, 844, true]], process.env.SHOTS_VIEWS)) {
  let app;
  const origin = await appOrigin(() => app.port);
  try {
    app = await openApp({ width, height, hover: !finger, plugins: true, chrome: origin.flags, ...(process.env.SHOTS_DIST ? { dist: process.env.SHOTS_DIST } : {}) });
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: finger });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const [mode] of pick([["ink"], ["paper"]], process.env.SHOTS_MODES)) for (const route of ROUTES) await walk(app, `${view}-${mode === "ink" ? "dark" : "light"}`, mode, finger, route).catch((e) => missed.push(`${view}-${mode}-${route[0]}: ${String(e.message ?? e).slice(0, 300)}`));
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app?.close();
    await origin.close();
  }
}
console.log(missed.length ? `not as asked:\n  ${missed.join("\n  ")}` : "every picture as asked");
console.log(`shots: ${taken.length} taken in ${out}`);
process.exitCode = missed.length ? 1 : 0;
