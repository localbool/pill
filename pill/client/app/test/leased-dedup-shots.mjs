// Pictures of Settings > Models with Antigravity's leased account and the workspace's pill-router, for looking at by
// eye (the Step 3 visual audit and the owner's visual sign-off), each checked as it is taken:
//
// - dedup: pill-router connected (a stand-in answering `/v1/capabilities` with its grant broker leasing Antigravity's
//   account), Antigravity put on it, and a leased row still stood in on the page: Providers lists pill-router once and
//   no leased row beside it (the hub retires that row too; the page hides it either way).
// - legacy: no pill-router, Antigravity on the account leased from the grant broker the environment names: Providers
//   lists it as "Antigravity broker", saying "Via pill-router", and its own page is titled "Antigravity broker".
//
// Desktop 1440x900 with a mouse, tablet 834x1194 and phone 390x844 with a finger, Ink and Paper.
//
// CHROME=… node test/leased-dedup-shots.mjs <folder>
// Writes <folder>/*.png, manifest.json and manifest.md; exits 1 when a check failed.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { openApp } from "./browser.mjs";
import { LAYER, leasedAntigravity } from "./account-layer.mjs";

const out = resolve(process.argv[2] ?? "shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const BAD = /[·—–]/;
const LEASED = "pill-router-antigravity";

const VIEWPORTS = [
  { name: "1440x900", width: 1440, height: 900, finger: false },
  { name: "834x1194-coarse", width: 834, height: 1194, finger: true },
  { name: "390x844-coarse", width: 390, height: 844, finger: true },
];
const MODES = ["ink", "paper"];
const title = `document.querySelector('.us-page #us-t')?.textContent.trim()`;
const FACTS = `(() => {
  const root = document.querySelector('.us-page');
  const provs = [...document.querySelectorAll('.us-page ul[aria-label=Providers] > li')].map((li) => [li.querySelector('.u-row-n')?.textContent.trim() ?? '', li.querySelector('.u-set-v')?.textContent.trim() ?? '', li.dataset.provider ?? '']);
  return {
    text: root?.innerText ?? '',
    title: ${title} ?? '',
    providers: provs,
    hash: location.hash,
    status: document.querySelector('.us-page .acx-acct .acx-state .u-set-v')?.textContent.trim() ?? '',
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
  };
})()`;

const manifest = [];
const failures = [];

/** A stand-in pill-router whose grant broker leases Antigravity's account (`/v1/capabilities`), any other path 404. */
const router = await new Promise((done) => {
  const caps = {
    service: "pill-router",
    version: "0.2.0",
    auth: { data_plane_protected: false },
    wires: ["openai_chat", "antigravity_grant"],
    grant_brokers: { antigravity: { available: true, active_accounts: 1, models: ["gemini-4-neon"] } },
    models: [{ id: "gemini-4-neon", wires: ["antigravity_grant"], recommended_harnesses: ["agy"] }],
  };
  const server = createServer((req, res) => {
    const caps_ = req.url === "/v1/capabilities";
    res.writeHead(caps_ ? 200 : 404, { "content-type": "application/json" });
    res.end(caps_ ? J(caps) : "{}");
  });
  server.listen(0, "127.0.0.1", () => done({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
});
const app = await openApp({ width: 1440, height: 900, hover: true });
try {
  for (const vp of VIEWPORTS) {
    for (const mode of MODES) {
      const tag = `${vp.name}-${mode}`;
      const fresh = async (hash) => {
        await app.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: 2, mobile: vp.width <= 600 });
        await app.send("Emulation.setTouchEmulationEnabled", vp.finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}#/` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main')`, 30_000);
        await app.send("Emulation.setEmulatedMedia", { features: vp.finger ? [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-hover", value: "none" }, { name: "any-pointer", value: "coarse" }] : [{ name: "hover", value: "hover" }, { name: "pointer", value: "fine" }] });
        await app.run(LAYER);
        await app.run(`location.hash = ${J(hash)}`);
        await wait(900);
      };
      const go = async (hash, ready) => {
        await app.run(`location.hash = ${J(hash)}`);
        await app.until(ready, 15_000);
        await wait(450);
      };
      /** The page with Providers in view first, then on down a screen at a time (three at most). */
      const shoot = async (name) => {
        const files = [];
        await app.run(`(() => { window.__scroller = (() => { const at = document.querySelector('.us-page .u-set-col'); let s = at?.parentElement; while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight + 1)) s = s.parentElement; return s ?? document.scrollingElement; })(); const p = document.querySelector('.us-page ul[aria-label=Providers]')?.closest('section, .u-set-sec'); if (p) { const s = window.__scroller; s.scrollTop = Math.max(0, p.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop - 24); } else window.__scroller.scrollTop = 0; return true; })()`);
        for (let i = 1; i <= 3; i++) {
          await wait(i === 1 ? 350 : 250);
          const file = `${name}-${tag}-${i}.png`;
          await app.shot(join(out, file));
          files.push(file);
          const more = await app.run(`(() => { const s = window.__scroller; const before = s.scrollTop; s.scrollTop = before + s.clientHeight - 96; return s.scrollTop > before + 4; })()`);
          if (!more) break;
        }
        return files;
      };
      const state = async (route, name, checks) => {
        const files = await shoot(name);
        const f = await app.run(FACTS);
        const failed = [];
        for (const [what, ok] of checks(f)) if (!ok) failed.push(what);
        if (BAD.test(f.text)) failed.push("a mid-dot or dash on the page");
        if (f.overflow) failed.push("the page overflows sideways");
        manifest.push({ route, state: name, viewport: vp.name, theme: mode, files, facts: { title: f.title, providers: f.providers, status: f.status }, failed });
        for (const w of failed) failures.push(`${route} / ${name} [${tag}]: ${w}`);
        console.log(`${failed.length ? "FAIL" : "ok  "} ${route} / ${name} [${tag}]${failed.length ? `: ${failed.join("; ")}` : ""}`);
      };
      const modelsReady = `!!document.querySelector('.us-page ul[aria-label=Providers]')`;

      // ------------------------------------------------ legacy: the environment's broker, no pill-router
      await fresh("/settings/models");
      await app.run(`__pill.the().send("pill_router.disconnect", {}).answer.then(() => true)`);
      await app.run(`(window.__shot.account(${J(LEASED)}, ${J(leasedAntigravity)}), window.__shot.auth.antigravity = { mode: "account", account: ${J(LEASED)} }, window.__shot.tell())`);
      await go("/settings/models", `${modelsReady} && !!document.querySelector('.us-page ul[aria-label=Providers] > li[data-provider=${J(LEASED)}]')`);
      await state("Settings > Models", "legacy-env-broker", (f) => {
        const row = f.providers.find(([, , p]) => p === LEASED);
        return [
          [`listed as Antigravity broker (said: ${J(row)})`, row?.[0] === "Antigravity broker"],
          [`says Via pill-router (said: ${J(row?.[1])})`, row?.[1] === "Via pill-router"],
          ["never its row's name", !f.providers.some(([n]) => n === LEASED)],
          ["pill-router not connected", f.providers.some(([n, w]) => n === "pill-router" && w === "Not connected")],
        ];
      });
      await go(`/settings/models/provider/${LEASED}`, `${title} === "Antigravity broker"`);
      await state("Settings > Models > Antigravity broker", "legacy-env-broker-page", (f) => [
        [`titled Antigravity broker (said: ${J(f.title)})`, f.title === "Antigravity broker"],
        [`Via pill-router (said: ${J(f.status)})`, !f.status || f.status === "Via pill-router"],
      ]);

      // ------------------------------------------------ dedup: pill-router leases Antigravity's account itself
      await app.run(`__pill.the().send("pill_router.connect", { url: ${J(router.url)} }).answer.then((a) => a.ok !== false)`);
      await app.until(`__pill.the().row("workspace", "workspace")?.pill_router?.status?.antigravity_broker === true`, 20_000).catch(() => failures.push(`pill-router never said it leases Antigravity's account [${tag}]`));
      await app.run(`__pill.the().send("harness.set_auth", { harness: "antigravity", mode: "pill_router" }).answer.then(() => true)`);
      // The leased row stays stood in, as a hub that has not retired it yet would show it: the page hides it.
      await app.run(`(delete window.__shot.auth.antigravity, window.__shot.tell())`);
      await go("/settings/models", `${modelsReady} && !document.querySelector('.us-page ul[aria-label=Providers] > li[data-provider=${J(LEASED)}]')`);
      await state("Settings > Models", "dedup-pill-router", (f) => [
        [`pill-router listed once (providers: ${J(f.providers.map(([n]) => n))})`, f.providers.filter(([n]) => n === "pill-router").length === 1],
        ["no leased row beside it", !f.providers.some(([n, , p]) => p === LEASED || n === "Antigravity broker" || n === LEASED)],
        ["pill-router connected", f.providers.some(([n, w]) => n === "pill-router" && w !== "Not connected")],
      ]);
      await app.run(`__pill.the().send("harness.set_auth", { harness: "antigravity", mode: "account" }).answer.then(() => true)`);
      await app.run(`__pill.the().send("pill_router.disconnect", {}).answer.then(() => true)`);
      await app.run(`(window.__shot.account(${J(LEASED)}, null), window.__shot.tell())`);
    }
  }
} finally {
  await app.close();
  router.close();
}

writeFileSync(join(out, "manifest.json"), JSON.stringify({ taken: new Date().toISOString(), viewports: VIEWPORTS, modes: MODES, states: manifest, failures }, null, 2));
const md = [
  "# One Antigravity provider: Settings > Models screenshots",
  "",
  `Viewports: ${VIEWPORTS.map((v) => v.name).join(", ")}. Themes: Ink, Paper. ${manifest.length} states, ${manifest.reduce((n, s) => n + s.files.length, 0)} pictures, ${failures.length} failed checks.`,
  "",
  "| Route | State | Viewport | Theme | Pictures | Checks |",
  "|---|---|---|---|---|---|",
  ...manifest.map((s) => `| ${s.route} | ${s.state} | ${s.viewport} | ${s.theme} | ${s.files.join(", ")} | ${s.failed.length ? `FAIL: ${s.failed.join("; ")}` : "ok"} |`),
  "",
  ...(failures.length ? ["## Failed checks", "", ...failures.map((f) => `- ${f}`), ""] : []),
];
writeFileSync(join(out, "manifest.md"), md.join("\n"));
console.log(`${manifest.length} states, ${failures.length} failed checks; shots in ${out}`);
process.exit(failures.length ? 1 : 0);
