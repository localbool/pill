// Pictures of integrations that run on their vendor's own hosted server and sign in with OAuth, for the UI quality gate's
// Layer 3 (engineering/ui-quality-gate): each one's page and its Connect sheet, at desktop (1440x900, a mouse), tablet
// (834x1194, a finger) and phone (390x844, a finger), in Ink (dark) and Paper (light), in the real app on its own demo
// hub. A sheet with a select (a region, a site) is taken with another option chosen too, which must change the server it
// says it signs in to. Nothing reaches a vendor: no sign-in is started.
//
//   CHROME=… node test/integrations-hosted-sheets-shots.mjs <folder> <id,id,…>
//   SHOTS_VIEWS=desktop,tablet,phone  SHOTS_MODES=ink,paper  SHOTS_DIST=<built app>
//
// Each is checked too, against its manifest: one press signs in ("Continue to …"), nothing is asked to be typed, no
// placeholder is said, and nothing runs sideways. It exits 1 if any picture is not as asked.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const ids = (process.argv[3] ?? "").split(",").filter(Boolean);
if (!process.argv[2] || !ids.length) {
  console.error("usage: node test/integrations-hosted-sheets-shots.mjs <folder> <id,id,…>");
  process.exit(2);
}
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const taken = [];
const missed = [];
const notes = [];

const MANIFESTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../../plugins/integrations");
/** The server a manifest's address names once `picked` (a select's option) fills it. */
const hostOf = (m, field, picked) => new URL(m.runtime.remote_mcp_url.replace(/\{(\w+)\.(\w+)\}/g, (all, name, part) => (name === field?.name ? (picked?.vars?.[part] ?? all) : all)).replace(/[{}]/g, "")).hostname;
const HOSTED = ids.map((id) => {
  const m = JSON.parse(readFileSync(join(MANIFESTS, id, "pill-plugin.json"), "utf8"));
  if (m.runtime.mode !== "remote_mcp" || m.auth.flow !== "remote_mcp_oauth") throw new Error(`${id} is no hosted server signed in to with OAuth`);
  const select = (m.auth.fields ?? []).find((f) => f.type === "select");
  const first = select?.options.find((o) => o.value === select.default) ?? select?.options[0];
  return { id, name: m.display_name ?? m.name, select, first, other: select?.options.findLast((o) => o !== first), manifest: m };
});

async function open(app, mode) {
  await app.send("Page.navigate", { url: "about:blank" });
  await wait(300);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await wait(400);
}

/** One picture; `scope` is what must say `must` and never `never`, `plain` that it asks for no typed input. */
async function shot(app, name, tag, { scope, must = [], never = [], plain = false }) {
  const file = `${name}-${tag}.png`;
  try {
    await app.until(`!/Update ready/.test(document.body.innerText)`, 15_000).catch(() => notes.push(`${file}: the update notice was still up`));
    await wait(450);
    const m = await app.run(`(() => { const s = document.querySelector(${J(scope)}); return { words: s?.innerText ?? '', typed: s ? [...s.querySelectorAll('input:not([type=hidden]):not([type=radio]):not([type=checkbox]), textarea')].filter((e) => e.getClientRects().length).length : -1, sideways: document.documentElement.scrollWidth - innerWidth }; })()`);
    const g = await app.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, file), Buffer.from(g.data, "base64"));
    taken.push(file);
    const bad = [
      ...(m.typed < 0 ? [`no ${scope}`] : []),
      ...must.filter((w) => !m.words.includes(w)).map((w) => `missing "${w}"`),
      ...[...never, "{", "undefined"].filter((w) => m.words.includes(w)).map((w) => `says "${w}"`),
      ...(plain && m.typed > 0 ? [`${m.typed} inputs to type in, want none`] : []),
      ...(m.sideways > 0 ? [`sideways ${m.sideways}px`] : []),
    ];
    notes.push(`${file}: ${bad.length ? `FAIL ${bad.join("; ")}` : "ok"}`);
    if (bad.length) {
      notes.push(`  it said: ${m.words.replace(/\s+/g, " ").slice(0, 900)}`);
      missed.push(`${file}: ${bad.join("; ")}`);
    }
  } catch (e) {
    missed.push(`${file}: ${String(e.message ?? e).slice(0, 200)}`);
  }
}

async function walk(app, tag, mode) {
  await open(app, mode);
  for (const { id, name, select, first, other, manifest } of HOSTED) {
    await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path: [id] })} }), true)`);
    await app.until(`(document.querySelector('.us-page #us-t')?.textContent ?? '').includes(${J(name)})`, 20_000).catch(() => {});
    await shot(app, `${id}-page`, tag, { scope: ".us-page", must: [name] });
    await app.run(`__pill.integrations.openSetup(${J({ integration: id })})`);
    await app.until(`(document.querySelector('.u-sheet')?.innerText ?? '').includes('Continue to')`, 15_000).catch(() => {});
    await shot(app, `${id}-sheet`, tag, { scope: ".u-sheet", must: [`Continue to ${name}`, hostOf(manifest, select, first)], plain: true });
    if (select && other) {
      const at = `.u-sheet .um-int-f[data-k=${J(select.name)}] select`;
      const names = await app.run(`[...document.querySelectorAll(${J(at)} + ' option')].map((o) => o.textContent.trim())`);
      notes.push(`${id}-${tag}: options ${J(names)}`);
      const lost = select.options.filter((o) => !names.includes(o.label)).map((o) => o.label);
      if (lost.length) missed.push(`${id}-${tag}: not offered: ${lost.join(", ")}`);
      await app.run(`(() => { const s = document.querySelector(${J(at)}); s.value = ${J(other.value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      await shot(app, `${id}-sheet-other`, tag, { scope: ".u-sheet", must: [other.label, hostOf(manifest, select, other)], never: [hostOf(manifest, select, first)], plain: true });
    }
    await app.run(`(() => { for (const b of document.querySelectorAll('.u-sheet .u-sheet-x')) b.click(); return true; })()`);
    await app.until(`!document.querySelector('.u-sheet')`, 5000).catch(() => {});
    await wait(300);
  }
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
if (missed.length) process.exitCode = 1;
