// Pictures of the ask before a View opens a web page (Kit 3 W6, `view_open_links`): `Open github.com?` over the View in
// the running app, on a desktop (1440 by 900, a mouse), a tablet (834 by 1194, a finger) and a phone (390 by 844, a
// finger), in Dark and in Light; and with the longest address there may be. Not a test.
//
//   CHROME=… node test/view-links-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";
import { linksHtml, openLinks, pressLink } from "./view-links-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "view-links-shots");
mkdirSync(out, { recursive: true });
const DEVICES = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 834, height: 1194, touch: true },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];

process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: "view_open_links" });
const app = await openApp({ width: 1440, height: 900 });
const facts = [];
try {
  const project = rows(app.hub, "project").find((p) => p.name === "Cobalt")?.id ?? rows(app.hub, "project")[0].id;
  cmd(app.hub, "sidebar_page.upsert", { project, slug: "pulls", title: "Pull requests", icon: "git-pull-request", layout: "full", html: linksHtml({ word: "Open now" }) });
  for (const d of DEVICES)
    for (const theme of ["dark", "light"]) {
      await app.send("Emulation.setDeviceMetricsOverride", { width: d.width, height: d.height, deviceScaleFactor: 0, mobile: !!d.mobile });
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: !!d.touch, maxTouchPoints: d.touch ? 5 : 1 });
      await app.run(`(localStorage.setItem("pill.theme", ${J(theme)}), true)`);
      await app.send("Page.reload", {});
      await sleep(600);
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      for (const [what, id] of [["ask", "go"], ["long", "long"]]) {
        await openLinks(app, project, "pulls");
        await pressLink(app, id, d.touch ? "tap" : "mouse");
        await app.until("!!document.querySelector('.vw-ov-link .vw-url') && ![...document.querySelectorAll('.vw-ov-link .u-sheet-f .u-btn')].some((b) => b.hasAttribute('aria-disabled'))", 10_000);
        await sleep(500);
        const name = `${what}-${d.name}-${theme}`;
        await app.shot(join(out, `${name}.png`));
        facts.push({ name, ...(await app.run(`(() => { const e = document.querySelector('.vw-ov-link'); const r = e.getBoundingClientRect(); return { sheet: [r.x, r.y, r.width, r.height].map(Math.round), buttons: [...e.querySelectorAll('.u-btn')].map((b) => { const x = b.getBoundingClientRect(); return [b.textContent.trim(), Math.round(x.width), Math.round(x.height), getComputedStyle(b).borderRadius]; }), mode: document.documentElement.dataset.mode ?? null }; })()`)) });
        await app.run("(document.querySelector('.vw-ov-link .u-sheet-x').click(), true)");
        await sleep(400);
      }
    }
} finally {
  writeFileSync(join(out, "facts.json"), JSON.stringify(facts, null, 1));
  console.log(JSON.stringify(facts));
  await app.close();
}
