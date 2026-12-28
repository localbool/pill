#!/usr/bin/env node
// A project's Cards on the real app (AVW-2 follow-up; UI Quality Gate, layer 3): a real hub whose vault keeps two cards,
// both with "Available to projects" off, one always allowed on the project; the app's own Settings > Projects, at Desktop
// (1440x900, mouse), Tablet (834x1194, finger) and Phone (390x844, finger, and a mouse), Dark (ink) and Light (paper):
// as it opens, with no limit, with words typed for one, set back to Ask each time (its row kept), opened again (no row, no
// heading), and with a Vault password on.
// What the page says is held against what the hub keeps. Findings go to `audit.json` beside the shots; any fails the run.
//
//   CHROME=… node test/vault-project-cards-shots.mjs --out /tmp/vpc [--frames desk,tablet,phone,phone-mouse] [--modes ink,paper]
//
// Needs target/release/pill-hub, the stand-in node and a vite build, as every test that opens the app does.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOVER_FLAGS } from "./browser.mjs";
import { J, PASSWORD, cmd, goTo, press, rows, setPassword, keySaved, sleep, stock, vaultApp } from "./vault-password-world.mjs";

const argv = process.argv.slice(2);
const flag = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const OUT = flag("out", "/tmp/vpc");
const FRAMES = [
  { name: "desk", width: 1440, height: 900, finger: false },
  { name: "phone-mouse", width: 390, height: 844, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((f) => flag("frames", "desk,tablet,phone,phone-mouse").split(",").includes(f.name));
const MODES = flag("modes", "ink,paper").split(",");
const FINGER = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"];
mkdirSync(OUT, { recursive: true });

const CARD = '.vt-pj [data-secret="TRAVEL_CARD"]';
const CAP = "#vt-pj-TRAVEL_CARD-cap";
/** Words typed for the limit with the browser's own keys, and the field left: each its own event, as a person's are, so the field has read the words before it is left. */
const typed = async (app, words) => {
  await app.run(`(() => { const e = document.querySelector('${CAP}'); e.focus(); e.select(); return true; })()`);
  if (words) await app.send("Input.insertText", { text: words });
  else for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
  await app.until(`document.querySelector('${CAP}').value === ${J(words)}`);
  await app.run(`(document.querySelector('${CAP}').blur(), true)`);
};
const MEASURE = `(() => {
  const out = [];
  if (document.documentElement.scrollWidth > innerWidth + 1) out.push("sideways scroll: " + document.documentElement.scrollWidth);
  const pj = document.querySelector(".vt-pj");
  if (!pj) return out;
  const r = pj.getBoundingClientRect();
  if (r.left < 8 || innerWidth - r.right < 8) out.push("edge: " + Math.round(r.left) + "/" + Math.round(innerWidth - r.right));
  if (pj.textContent.includes("\\u00b7")) out.push("mid-dot");
  const painted = (e) => { const b = e.getBoundingClientRect(); const s = getComputedStyle(e); const [t, u] = s.backgroundClip === "border-box" ? [0, 0] : [parseFloat(s.borderTopWidth), parseFloat(s.borderBottomWidth)]; return [b.height, b.top + t, b.height - t - u].map(Math.round).join("/"); };
  for (const cap of pj.querySelectorAll(".vt-cap-in")) {
    const seg = cap.closest("li").previousElementSibling.querySelector(".u-seg");
    const [a, c] = [painted(cap), painted(seg)].map((s) => s.split("/")[2]);
    if (a !== c) out.push("limit " + a + " under a choice " + c);
    const [p, s] = [cap, seg].map((e) => e.getBoundingClientRect());
    if (Math.abs(p.left - s.left) > 0.5 || Math.abs(p.right - s.right) > 0.5) out.push("limit off its choice's edges");
    const amt = cap.querySelector("input");
    if (amt.scrollWidth > amt.clientWidth) out.push("amount cut short: " + amt.value);
  }
  // Each choice itself is measured, not the radio the kit hides beside it for a form.
  if (matchMedia("(pointer: coarse)").matches) for (const c of pj.querySelectorAll(".u-seg, .u-seg > button, input:not([type=radio]), select")) if (c.getBoundingClientRect().height < 43.5) out.push("under 44px: " + (c.getAttribute("aria-label") || c.textContent.trim() || c.id) + " " + Math.round(c.getBoundingClientRect().height));
  return out;
})()`;

const audit = [];
let n = 0;
for (const finger of [false, true]) {
  const frames = FRAMES.filter((f) => f.finger === finger);
  if (!frames.length) continue;
  const app = await vaultApp({ width: frames[0].width, height: frames[0].height, webgl: true, chrome: finger ? FINGER : HOVER_FLAGS });
  try {
    await app.listen();
    const { project } = stock(app);
    cmd(app.hub, "secret.save", { name: "OPS_AMEX", kind: "card", label: "Ops card", value: J({ cardholder: "A Member", number: "3782 822463 10005", exp_month: 9, exp_year: 2029, cvv: "9876" }) });
    cmd(app.hub, "secret.set_policy", { secret: "OPS_AMEX", assistant: { mode: "ask_each_time" }, projects: {}, allow_projects_list: false });
    const allow = () => cmd(app.hub, "secret.set_policy", { secret: "TRAVEL_CARD", assistant: { mode: "ask_each_time" }, projects: { [project]: { mode: "blanket", max_amount_minor: 20000, currency: "EUR" } }, allow_projects_list: false });
    const kept = () => rows(app.hub, "workspace")[0].vault_policies.find((p) => p.secret === "TRAVEL_CARD");
    const settings = { project: null, screen: { kind: "settings-page", area: "projects", path: [project] } };
    const elsewhere = { project: null, screen: { kind: "settings-page", area: "general" } };
    const save = async (name, f, mode, more = []) => {
      await app.run(`(document.querySelector(".vt-pj")?.scrollIntoView({ block: "center" }), document.fonts.ready.then(() => true))`);
      await sleep(450);
      const found = [...(await app.run(MEASURE)), ...more];
      const said = app.said.splice(0).filter((s) => s.level === "error").map((s) => s.text.slice(0, 300)).filter((e) => !/favicon|ResizeObserver|net::ERR/.test(e));
      const file = join(OUT, `${String(++n).padStart(2, "0")}-${name}-${f.name}-${mode === "ink" ? "dark" : "light"}.png`);
      const shot = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
      writeFileSync(file, Buffer.from(shot.data, "base64"));
      audit.push({ file, shot: name, frame: f.name, mode, findings: found, errors: said });
      console.log(`shot: ${file}${found.length ? `  FINDINGS: ${found.join("; ")}` : ""}${said.length ? `  ERRORS: ${said.join("; ")}` : ""}`);
    };
    const load = async (f, mode) => {
      await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.finger });
      if (f.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: mode === "paper" ? "light" : "dark" }] });
      await app.send("Page.navigate", { url: "about:blank" });
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
    };
    const openCards = async () => {
      await goTo(app, settings);
      await app.until(`!!document.querySelector('${CARD}')`, 20_000);
    };

    for (const f of frames) for (const mode of MODES) {
      if (rows(app.hub, "workspace")[0].vault_lock?.enabled) cmd(app.hub, "vault.password_disable", { password: PASSWORD });
      allow();
      await load(f, mode);
      await openCards();
      await app.until(`document.querySelector('${CARD} [aria-checked=true]')?.textContent.trim() === "Always allow"`, 20_000);
      await save("always-allowed", f, mode, (await app.run(`!!document.querySelector('.vt-pj [data-secret="OPS_AMEX"]')`)) ? ["a card that asks is listed with the switch off"] : []);

      // Its limit taken away, then words typed for one: said under it, and never sent.
      await typed(app, "");
      await app.until(`document.querySelector('${CAP}').value === "" && !document.querySelector('.vt-pj .vt-cap-h')`);
      await sleep(600);
      const open = kept().projects[project];
      await save("no-limit", f, mode, open?.mode === "blanket" && !open.max_amount_minor ? [] : [`the hub keeps ${J(open)}`]);
      await typed(app, "abc");
      await app.until("document.querySelector('.vt-pj .vt-cap-h')?.textContent.trim() === 'Not an amount'");
      await sleep(600);
      const same = kept().projects[project];
      await save("not-an-amount", f, mode, J(same) === J(open) ? [] : [`the hub keeps ${J(same)}`]);

      // Put right as a person would: the amount typed, in the currency that stood through both.
      await typed(app, "200");
      await app.until(`document.querySelector('${CAP}').value === "200" && !document.querySelector('.vt-pj .vt-cap-h')`);
      await sleep(600);
      await app.run(press(CARD, "Ask each time"));
      await app.until(`document.querySelector('${CARD} [aria-checked=true]')?.textContent.trim() === "Ask each time" && !document.querySelector('.vt-pj .vt-cap-in')`);
      await sleep(600);
      const asks = kept();
      const grant = asks.projects[project];
      await save("kept-row", f, mode, grant?.mode === "ask_each_time" && grant.max_amount_minor === 20000 && grant.currency === "EUR" && asks.allow_projects_list === false ? [] : [`the hub keeps ${J(asks)}`]);

      await goTo(app, elsewhere);
      await app.until("!document.querySelector('.vt-pj')");
      await goTo(app, settings);
      await app.until("!!document.querySelector('.pjp .pjs2')", 20_000);
      await sleep(600);
      // Where Cards stood: the section before Places.
      await app.run(`([...document.querySelectorAll('.pjp h2')].find((h) => h.textContent.trim().startsWith("Places"))?.scrollIntoView({ block: "center" }), true)`);
      await save("reopened-none", f, mode, (await app.run("!!document.querySelector('.vt-pj, #pj-vc')")) ? ["Cards stands over nothing"] : []);

      allow();
      await setPassword(app);
      await keySaved(app);
      await openCards();
      await app.until("!!document.querySelector('.vt-pj [data-vault=paused]')", 20_000);
      await save("paused", f, mode);
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(OUT, "audit.json"), JSON.stringify(audit, null, 1));
const bad = audit.filter((a) => a.findings.length || a.errors.length);
console.log(`${audit.length} shots, ${bad.length} with findings`);
if (bad.length || !audit.length) process.exitCode = 1;
