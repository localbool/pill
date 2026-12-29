#!/usr/bin/env node
// A synced login the hub cannot read the sync of (`provenance_unread`, SEC-7A), on the real app and a real hub: logins its own
// 1Password adapter synced (vault-agent-world.mjs), then their provenance made unreadable in the demo's own `keys.db`, as
// the hub's tests do (`vault_sync/tests.rs`). In the table, on its own page with its source known and not, and as it is
// deleted, at Desktop (1440x900, mouse), Tablet (834x1194, finger) and Phone (390x844, finger), Dark (ink) and Light
// (paper). What each page says and offers is checked against what the hub takes; any that is wrong fails the run.
//
//   CHROME=… node test/vault-unread-shots.mjs --out /tmp/vault-unread [--tag before-] [--no-check]
//   (needs target/release/pill-hub, stand_in_node and a vite build)

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HOVER_FLAGS } from "./browser.mjs";
import { J, cmd, openVault, sleep } from "./vault-password-world.mjs";
import { agentVaultApp, stockAgents } from "./vault-agent-world.mjs";

const argv = process.argv.slice(2);
const flag = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const OUT = flag("out", "/tmp/vault-unread");
const TAG = flag("tag", "");
const CHECK = !argv.includes("--no-check");
const FRAMES = [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const FINGER = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"];
mkdirSync(OUT, { recursive: true });

/** Makes both logins' provenance unreadable, one's source with it; their names. */
function unread({ hub }) {
  const db = new DatabaseSync(join(hub, "keys.db"));
  try {
    db.exec("PRAGMA busy_timeout = 10000");
    const [known, lost] = db.prepare("SELECT name FROM secret_meta WHERE source_id IS NOT NULL ORDER BY name").all().map((r) => r.name);
    db.prepare("UPDATE secret_meta SET read_only = ? WHERE name = ?").run(new Uint8Array(40).fill(255), known);
    db.prepare("UPDATE secret_meta SET source_id = ? WHERE name = ?").run(new Uint8Array([255]), lost);
    return { known, lost };
  } finally {
    db.close();
  }
}

const failed = [];
let taken = 0;
for (const finger of [false, true]) {
  const frames = FRAMES.filter((f) => f.finger === finger);
  const app = await agentVaultApp({ width: frames[0].width, height: frames[0].height, webgl: true, chrome: finger ? FINGER : HOVER_FLAGS });
  try {
    await app.listen();
    await stockAgents(app);
    const { known, lost } = unread(app);
    // What the hub itself does with an edit of either, so no Edit is what its page should say.
    for (const name of [known, lost]) {
      let took = true;
      try {
        cmd(app.hub, "secret.save", { name, kind: "password", replace: true, value: J({ username: "x", password: "made-up", urls: [] }) });
      } catch {
        took = false;
      }
      if (took) failed.push(`the hub took an edit of ${name}`);
    }
    for (const f of frames) for (const mode of ["ink", "paper"]) {
      const at = `${f.name} ${mode === "ink" ? "dark" : "light"}`;
      const is = async (what, expr) => {
        if (CHECK && !(await app.run(`!!(${expr})`))) failed.push(`${at}: ${what}`);
      };
      const snap = async (name) => {
        await app.run("document.fonts.ready.then(() => true)");
        await sleep(450);
        await app.run("Promise.race([Promise.allSettled(document.getAnimations().map((a) => a.finished)), new Promise((r) => setTimeout(r, 1500))]).then(() => true)");
        await is(`${name}: scrolls sideways`, "document.documentElement.scrollWidth <= innerWidth + 1");
        const file = `${TAG}${name}-${f.name}-${mode === "ink" ? "dark" : "light"}.png`;
        writeFileSync(join(OUT, file), Buffer.from((await app.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
        taken++;
      };
      await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.finger });
      if (f.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: mode === "paper" ? "light" : "dark" }] });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);

      await openVault(app);
      await app.until("document.querySelectorAll('.vt-r').length >= 10", 20_000);
      for (const name of [known, lost]) await is(`${name}'s row says its status`, `document.querySelector('.vt-r[data-secret=${J(name)}] .vt-r-st.fault')?.textContent === "Can't be read"`);
      await app.run(`(document.querySelector('.vt-r[data-secret=${J(lost)}]').scrollIntoView({ block: "center" }), true)`);
      await snap("table");
      for (const [as, name] of [["source-known", known], ["source-unknown", lost]]) {
        await openVault(app, name);
        await app.until(`document.querySelector('.vt-area .vt-nm')?.textContent === ${J(name)}`, 20_000);
        await app.run(`(() => { for (let s = document.querySelector(".vt-area"); s; s = s.parentElement) s.scrollTop = 0; return true; })()`);
        await is(`${as}: its sync is not known`, `document.querySelector('[data-vault=provenance] .fault')?.textContent === "Can't be read"`);
        await is(`${as}: never Synced`, `!document.querySelector('.vt-detail').innerText.includes("Synced")`);
        await is(`${as}: the name agents ask for breaks at a slash alone`, `(() => { const c = document.querySelector('.vt-area .vt-nm'), one = parseFloat(getComputedStyle(c).lineHeight); return c.children.length > 1 && [...c.children].every((p) => p.offsetHeight < one * 1.5); })()`);
        await is(`${as}: no Edit`, "!document.querySelector('.vt-edit-b')");
        await is(`${as}: its name whole in the table`, `(() => { const n = document.querySelector('.vt-r[data-secret=${J(name)}] .vt-name-n'); return !n?.clientWidth || n.scrollWidth <= n.clientWidth + 1; })()`);
        await snap(as);
        await app.run("(document.querySelector('.vt-more-b')?.click(), true)");
        await sleep(400);
        await is(`${as}: Delete ${as === "source-known" ? "not offered" : "offered"}`, `[...document.querySelectorAll('.u-menu-i')].some((x) => x.textContent.trim() === "Delete login") === ${as === "source-unknown"}`);
        await snap(`${as}-menu`);
        if (as === "source-unknown") {
          await app.run(`([...document.querySelectorAll('.u-menu-i')].find((x) => x.textContent.trim() === "Delete login").click(), true)`);
          await app.until("!!document.querySelector('.u-confirm')", 5_000);
          await snap("source-unknown-delete");
        }
        for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await app.until("!document.querySelector('.u-confirm, .u-menu-i')", 5_000);
      }
      // Deleted with one of the owner's own: which of the two may come back.
      await openVault(app);
      await app.until(`!!document.querySelector('.vt-r[data-secret=${J(lost)}]')`, 20_000);
      if (f.name === "phone") {
        await app.run("(document.querySelector('.vt-view').click(), true)");
        await app.until("!!document.querySelector('.u-menu')", 5_000);
        await app.run(`([...document.querySelectorAll('.u-menu button, .u-menu-i')].find((x) => x.textContent.trim() === "Select items").click(), true)`);
        await app.until("!!document.querySelector('.vt-led[data-pick]')", 5_000);
      }
      for (const name of [lost, "GITHUB_LOGIN"]) await app.run(`(document.querySelector('.vt-r[data-secret=${J(name)}] .vt-ck input').click(), true)`);
      await app.until("document.querySelectorAll('.vt-r[data-on]').length === 2", 5_000);
      await app.run(`([...document.querySelectorAll('.vt-bulk button')].find((x) => x.textContent.trim() === "Delete").click(), true)`);
      await app.until("!!document.querySelector('.u-confirm')", 5_000);
      await is("bulk delete: says which may come back", `document.querySelector('.u-confirm').textContent.includes("may add back those that can't be read")`);
      await snap("bulk-delete");
    }
    // The way out it offers is one the hub takes.
    cmd(app.hub, "secret.delete", { name: lost });
    let kept = false;
    try {
      cmd(app.hub, "secret.delete", { name: known });
    } catch {
      kept = true;
    }
    if (!kept) failed.push("the hub deleted one whose source it knows");
  } finally {
    await app.close();
  }
}
console.log(`${taken} shots in ${OUT}, ${failed.length} faults`);
for (const f of failed) console.log(`FAULT ${f}`);
if (failed.length) process.exitCode = 1;
