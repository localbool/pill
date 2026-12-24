// Pictures of remote commands (RC-2, UI Quality Gate L2) against a real hub seeded with them (`openApp({ remoteCommands:
// true })`): Places (Screen and files), the Remote commands list, a machine's page, a machine's Remote commands on with
// approvals while offline (Home server), off (Studio server) and on with an approval and the New approval row (Studio
// server, turned on here through the hub), the Inbox with the remote command's ask and the machine's ask, each ask's
// own page, the machine's ask as its thread's card, a remote job's sheet (from the thread's activity, and on the phone
// from the Lineage screen), and Find with a standing approval worded as an Always makes it. Desktop 1440x900 with a
// mouse, iPad 834x1194 and 1194x834 by touch, phone 390x844 by touch; Ink (dark) and Paper (light). Each picture is the
// whole window, a PNG at 1x (SHOT_SCALE=2 for 2x); what each measured (the smallest tap target on show under a finger,
// sideways overflow, raw ids on show) is written to notes.txt. Not a test.
// CHROME=… [SHOT_MODES=ink|paper] [SHOT_SCALE=2] node test/rc2-remote-commands-shots.mjs <folder> [desktop-1440 ipad-834 ipad-1194 phone-390 ...]

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(here, "../../../target/release/pill-hub");
const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "test/artifacts/rc2-shots");
const only = process.argv.slice(3);
mkdirSync(out, { recursive: true });
const notes = [];
let failed = 0;
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const cmd = (hub, name, args) => {
  try {
    return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
  } catch (e) {
    return JSON.parse(String(e.stdout || "{}") || "{}");
  }
};
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);

const measure = `(() => {
  const seen = (e) => e.getClientRects().length && getComputedStyle(e).visibility === 'visible' && (() => { const b = e.getBoundingClientRect(); return b.bottom > 0 && b.top < innerHeight && b.width > 0; })();
  const scope = document.querySelector('.u-sheet.job-sheet, .job-sheet') ?? document.querySelector('.us-page') ?? document.querySelector('main, .main') ?? document.body;
  const taps = [...scope.querySelectorAll('button, [role=switch], [role=combobox], a[href], select')].filter(seen).map((e) => { const b = e.getBoundingClientRect(); return { h: Math.round(b.height), w: Math.round(b.width), t: (e.getAttribute('aria-label') || e.textContent || e.className).trim().slice(0, 40) }; });
  const small = taps.filter((t) => t.h < 44).slice(0, 6);
  const text = (document.querySelector('main, .main') ?? document.body).innerText + ' ' + (document.querySelector('.srw')?.innerText ?? '');
  return { vw: innerWidth, vh: innerHeight, overflowX: document.documentElement.scrollWidth - innerWidth, taps: taps.length, small, ids: (text.match(/\\b(nod|prj|rul|thr|ask)_[0-9A-HJKMNP-TV-Z]{6,}|job\\.remote:/g) ?? []).slice(0, 3) };
})()`;

const settings = (app, path) => app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "places"${path.length ? `, path: ${J(path)}` : ""} } })`);
const titled = (app, name) => app.until(`(document.querySelector('.us-page #us-t')?.textContent ?? '') === ${J(name)}`, 15_000);
const section = (name) => `document.querySelector(${J(`.us-page section[data-sec-name="${name}"]`)})`;
const toSection = (app, name) => app.run(`(${section(name)}?.scrollIntoView({ block: 'center' }), true)`);

/** Each picture: how to get there. `s` is the seeded remote commands (`world.remote`). */
const STEPS = {
  "places-root": async (app) => {
    await settings(app, []);
    await titled(app, "Places");
    await app.until(`!!${section("Screen and files")}`, 15_000);
    await toSection(app, "Screen and files");
  },
  "remote-list": async (app) => {
    await settings(app, ["remote-commands"]);
    await titled(app, "Remote commands");
  },
  "machine-page": async (app, s) => {
    await settings(app, [s.home]);
    await titled(app, "Home server");
    await app.until(`!!${section("Screen and files")}`, 15_000);
    await toSection(app, "Screen and files");
  },
  "machine-on-offline": async (app, s) => {
    await settings(app, [s.home, "remote-commands"]);
    await titled(app, "Remote commands");
    await app.until(`!!${section("Standing approvals")}`, 15_000);
  },
  "machine-off": async (app, s) => {
    await settings(app, [s.studio, "remote-commands"]);
    await titled(app, "Remote commands");
    await app.until(`!!document.querySelector('.us-page [role=switch]')`, 15_000);
  },
  "machine-on-online": async (app, s) => {
    cmd(app.hub, "node.remote_commands_configure", { node: s.studio, enabled: true });
    const gate = `job.remote:${s.studio}:${s.cobalt}`;
    if (!rows(app.hub, "rule").some((r) => r.state === "active" && r.kind?.standing?.gate === gate))
      cmd(app.hub, "rule.add", { scope: { kind: "project", project: s.cobalt }, text: "Run remote commands on Studio server without asking", kind: { kind: "standing", standing: { gate } } });
    await settings(app, [s.studio, "remote-commands"]);
    await titled(app, "Remote commands");
    await app.until(`!!${section("Standing approvals")} && !!document.querySelector('.us-page .prc-add')`, 15_000);
  },
  inbox: async (app) => {
    await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
    await app.until(`[...document.querySelectorAll('.ask-alw')].some((p) => p.textContent.startsWith("Always approves remote commands"))`, 20_000).catch(() => {});
    await app.run(`([...document.querySelectorAll('.ask-alw')].find((p) => p.textContent.startsWith("Always approves remote commands"))?.scrollIntoView({ block: 'center' }), true)`);
  },
  "ask-remote-job": async (app, s) => {
    await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(s.asks.job)} } })`);
    await app.until(`[...document.querySelectorAll('.ask-alw')].some((p) => p.getClientRects().length)`, 20_000);
  },
  "ask-configure": async (app, s) => {
    await app.run(`__pill.go({ project: null, screen: { kind: "needs", ask: ${J(s.asks.configure)} } })`);
    await app.until(`[...document.querySelectorAll('button')].some((b) => b.getClientRects().length && b.textContent.trim() === "Allow")`, 20_000);
  },
  "ask-configure-card": async (app, s) => {
    const ask = rows(app.hub, "ask").find((a) => a.id === s.asks.configure);
    const project = rows(app.hub, "thread").find((t) => t.id === ask.thread)?.project ?? null;
    await app.run(`__pill.go({ project: ${J(project)}, screen: { kind: "thread", id: ${J(ask.thread)} } })`);
    const allow = `[...document.querySelectorAll('.acts > button')].find((b) => b.getClientRects().length && b.textContent.trim() === "Allow")`;
    await app.until(`!!${allow}`, 20_000);
    await app.run(`(${allow}.scrollIntoView({ block: 'center' }), true)`);
  },
  "job-sheet": async (app, s) => {
    const job = rows(app.hub, "job").find((j) => j.node === s.home && j.folder);
    await app.run(`__pill.go({ project: ${J(job.project ?? s.cobalt)}, screen: { kind: "thread", id: ${J(job.thread)} } })`);
    await app.until(`!!document.querySelector('button.lnc')`, 20_000);
    await app.run(`(document.querySelector('button.lnc').getAttribute('aria-pressed') === 'true' || document.querySelector('button.lnc').click(), true)`);
    await app.until(`(() => { const b = document.querySelector('li.lnr[data-key="job:${job.id}"] .lnr-b'); if (!b) return false; b.click(); return true; })()`, 20_000);
    await app.until(`!!document.querySelector('.job-sheet .js-kv')`, 15_000);
  },
  // The phone's way in (P1-1): Lineage pushed as a screen, its row stepping back and opening the sheet, which stays.
  "lineage-job-sheet": async (app, s) => {
    const checks = rows(app.hub, "thread").find((t) => t.title === "Home server checks");
    const job = rows(app.hub, "job").find((j) => j.thread === checks?.id && j.command === "git status --short");
    await app.run(`__pill.go({ project: ${J(s.cobalt)}, screen: { kind: "thread", id: ${J(checks.id)} } })`);
    await app.until(`!!document.querySelector('button.lnc')`, 20_000);
    await app.run(`(document.querySelector('.lns') || document.querySelector('button.lnc').getAttribute('aria-pressed') === 'true' || document.querySelector('button.lnc').click(), true)`);
    await app.until(`(() => { const b = document.querySelector('li.lnr[data-key="job:${job.id}"] .lnr-b'); if (!b) return false; b.click(); return true; })()`, 20_000);
    await app.until(`!document.querySelector('.lns') && !!document.querySelector('.job-sheet .js-kv')`, 15_000);
    await wait(1200);
    await app.until(`!!document.querySelector('.job-sheet .js-kv')`, 1_000);
  },
  // Find (P2-1): the standing approval an Always made (its words name its key, as the record writes them) said by
  // machine and project; typed as "remote", then "Home server".
  "search-remote": async (app, s) => search(app, s, "remote"),
  "search-home-server": async (app, s) => search(app, s, "Home server"),
};

/**
 * The standing approval an Always makes, as RC-1's record writes it (its words are its key), added once without
 * answering the ask (an answer to it is used at once and stays), then Find opened and `q` typed.
 */
async function search(app, s, q) {
  const gate = `job.remote:${s.home}:${s.harbor}`;
  if (!rows(app.hub, "rule").some((r) => r.state === "active" && r.kind?.standing?.gate === gate))
    cmd(app.hub, "rule.add", { scope: { kind: "project", project: s.harbor }, text: gate, kind: { kind: "standing", standing: { gate } } });
  await app.run(`__pill.go({ project: null, screen: { kind: "needs" } })`);
  await app.run(`document.querySelector('.srw .pal, .srw .srp') || window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))`);
  await app.until(`!!document.querySelector('.srw input[aria-label=Search]')`, 10_000);
  await app.run(`(() => { const i = document.querySelector('.srw input[aria-label=Search]'); i.focus(); i.select(); return true; })()`);
  await app.send("Input.insertText", { text: q });
  await app.until(`[...document.querySelectorAll('.srw [role=option]')].some((o) => o.textContent.trim().startsWith("Remote commands on Home server"))`, 15_000);
}
const ORDER = ["places-root", "remote-list", "machine-page", "machine-on-offline", "machine-off", "inbox", "ask-remote-job", "ask-configure", "ask-configure-card", "job-sheet", "lineage-job-sheet", "machine-on-online"];
// Find's pictures last, in both modes: the approval they add covers the remote command's ask, which the hub then
// answers, so the ask's own pictures come first.
const FIND = ["search-remote", "search-home-server"];
const SCALE = Number(process.env.SHOT_SCALE ?? 1);
const MODES = (process.env.SHOT_MODES ?? "ink,paper").split(",");
const PASSES = [...MODES.map((m) => [m, ORDER]), ...MODES.map((m) => [m, FIND])];

for (const [device, width, height, touch] of [
  ["desktop", 1440, 900, false],
  ["ipad", 834, 1194, true],
  ["ipad", 1194, 834, true],
  ["phone", 390, 844, true],
]) {
  if (only.length && !only.includes(`${device}-${width}`)) continue;
  const app = await openApp({ width, height, hover: !touch, scale: SCALE, remoteCommands: true });
  try {
    const s = app.world.remote;
    // What the seed made on the hub: the remote jobs (state, folder) and each approval's use.
    notes.push(`seed ${device}-${width}: ${J({ jobs: rows(app.hub, "job").filter((j) => j.node === s.home).map((j) => ({ state: j.state, command: j.command, folder: j.folder ?? null, end: j.ended_reason ?? j.reason ?? null })), rules: rows(app.hub, "rule").filter((r) => String(r.kind?.standing?.gate ?? "").startsWith("job.remote:")).map((r) => ({ gate: r.kind.standing.gate.split(":").pop(), state: r.state, uses: r.uses ?? 0 })), asks: s.asks })}`);
    await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const [mode, shots] of PASSES) {
      // Each mode starts with the Studio server off, as seeded (the last picture turns it on).
      cmd(app.hub, "node.remote_commands_configure", { node: s.studio, enabled: false });
      for (const r of rows(app.hub, "rule")) if (r.state === "active" && String(r.kind?.standing?.gate ?? "").startsWith(`job.remote:${s.studio}:`)) cmd(app.hub, "rule.remove", { rule: r.id });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      for (const shot of shots) {
        const name = `${device}-${width}x${height}${touch ? "-coarse" : "-mouse"}-${shot}-${mode === "ink" ? "dark" : "light"}.png`;
        try {
          await STEPS[shot](app, s);
          await wait(700);
          const m = await app.run(measure);
          const g = await app.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: m.vw, height: m.vh, scale: 1 } });
          writeFileSync(join(out, name), Buffer.from(g.data, "base64"));
          const bad = m.overflowX > 0 || m.ids.length || (touch && m.small.length);
          if (bad) failed++;
          notes.push(`${bad ? "CHECK" : "ok"} ${name}: taps=${m.taps} under44=${J(m.small)} overflowX=${m.overflowX} ids=${J(m.ids)}`);
        } catch (e) {
          failed++;
          notes.push(`FAIL ${name}: ${String(e.message ?? e).slice(0, 300)}`);
        }
        await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`).catch(() => {});
      }
    }
  } catch (e) {
    failed++;
    notes.push(`FAIL ${device} ${width}x${height}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
console.log(`rc2 shots: ${notes.length} lines, ${failed} to check`);
