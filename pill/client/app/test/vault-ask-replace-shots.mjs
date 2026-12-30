#!/usr/bin/env node
// A login the Vault password locks, replaced from its ask, on the real app (UI Quality Gate, layer 2): a real hub that
// takes the password there, its question over the ask's own page and over its card in a thread, as it opens, typed in,
// refused (Wrong password), and with the recovery key; then answered; and over a login of a long name. Desktop
// (1440x900, mouse), Tablet (834x1194, finger) and Phone (390x844, finger), Dark (ink) and Light (paper), in English
// and both Chinese. Each frame is measured: no sideways scroll or overflow, every control of the question at least 44px
// under a finger, and no English left in a Chinese one. Findings go to `audit.json` beside the shots, and fail the run.
//
//   CHROME=… node test/vault-ask-replace-shots.mjs --out /tmp/vault-replace [--frames desk,tablet,phone] [--modes ink,paper] [--langs en,zh-CN,zh-TW]
//   (a release pill-hub and a vite build; a Chinese font for the Chinese ones)

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOVER_FLAGS } from "./browser.mjs";
import { DROP, HOLD, J, LONG, PASSWORD, askLogin, cmd, goTo, keepLong, openAsk, partOf, replaceLogin, sleep, stock, type, vaultApp } from "./vault-password-world.mjs";
import { madeId } from "./asks-interactive-world.mjs";

const argv = process.argv.slice(2);
const flag = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const OUT = flag("out", "/tmp/vault-replace");
const FRAMES = [
  { name: "desk", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((f) => flag("frames", "desk,tablet,phone").split(",").includes(f.name));
const MODES = flag("modes", "ink,paper").split(",");
const LANGS = flag("langs", "en,zh-CN,zh-TW").split(",");
const HTML = { en: "en", "zh-CN": "zh-Hans", "zh-TW": "zh-Hant" };
const FINGER = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"];
const LOGIN = { username: "billing@example.com", password: "a-new-login-0123" };
const RS = ".um-secret-rs";
mkdirSync(OUT, { recursive: true });

const MEASURE = `(() => {
  const out = [];
  if (document.documentElement.scrollWidth > innerWidth + 1) out.push("sideways scroll: " + document.documentElement.scrollWidth);
  const sheet = document.querySelector(${J(RS)});
  if (!sheet) return out;
  if (sheet.scrollWidth > sheet.clientWidth + 1) out.push("overflow in the question");
  const lead = sheet.querySelector(".u-sheet-b > p"), field = sheet.querySelector(".u-sheet-b > .vpf");
  if (lead && field && field.getBoundingClientRect().top - lead.getBoundingClientRect().bottom < 12) out.push("the password stands on the words over it");
  const h = sheet.querySelector(".u-sheet-h > h2");
  if (h && getComputedStyle(h).display !== "block") out.push("the title takes a card's heading");
  if (h && h.scrollWidth > h.clientWidth + 1) out.push("the title runs past its box");
  for (const c of sheet.querySelectorAll(".u-sheet-f .u-btn, .vpf-in, .vpf-alt")) {
    const r = c.getBoundingClientRect();
    const said = c.textContent.trim() || c.className;
    if (r.width && r.bottom > innerHeight + 1) out.push("past the window's foot: " + said);
    if (c.scrollWidth > c.clientWidth + 1 && !c.matches("input")) out.push("cut: " + said);
    if (matchMedia("(pointer: coarse)").matches && r.width && r.height < 43.5) out.push("under 44px: " + said + " " + Math.round(r.height));
    // Under a finger a foot's button paints a 36px pill in the 44 that takes the tap (settings2.css): its radius across is measured against what it paints.
    const cs = getComputedStyle(c);
    const painted = r.height - (cs.backgroundClip === "padding-box" ? parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth) : 0);
    if (c.matches(".u-btn") && parseFloat(cs.borderTopLeftRadius) < painted / 2 - 1) out.push("not a pill: " + said);
  }
  if (document.documentElement.lang.startsWith("zh"))
    for (const e of sheet.querySelectorAll("p, label, button, h2")) {
      const said = [...e.childNodes].map((n) => (n.nodeType === 3 || !n.matches?.("code, label, button, p") ? n.textContent : "")).join("").trim();
      if (e.getClientRects().length && /[A-Za-z]{3,}/.test(said.replace(/[A-Z]+(_[A-Z]+)+/g, "")) ) out.push("in English: " + said);
    }
  return [...new Set(out)];
})()`;

const audit = [];
const stopped = [];
let n = 0;
for (const finger of [false, true]) {
  const frames = FRAMES.filter((f) => f.finger === finger);
  if (!frames.length) continue;
  const app = await vaultApp({ features: "vault_sync_ui,vault_ask_replace_unlock,i18n_chinese", width: frames[0].width, height: frames[0].height, webgl: true, chrome: finger ? FINGER : HOVER_FLAGS });
  try {
    await app.listen();
    const { project, thread } = stock(app);
    keepLong(app);
    const elsewhere = madeId(cmd(app.hub, "thread.create", { project, title: "Check the Northwind invoices", harness: "claude-code" }));
    let long;
    cmd(app.hub, "vault.password_enable", { password: PASSWORD });
    for (const f of frames)
      for (const lang of LANGS)
        for (const mode of MODES) {
          const of = `${f.name}-${lang}-${mode === "ink" ? "dark" : "light"}`;
          const save = async (name) => {
            await app.run("document.fonts.ready.then(() => true)");
            await sleep(450);
            const findings = await app.run(MEASURE);
            const errors = app.said.splice(0).filter((s) => s.level === "error").map((s) => s.text.slice(0, 300)).filter((e) => !/favicon|ResizeObserver|net::ERR/.test(e));
            const file = join(OUT, `${String(++n).padStart(3, "0")}-${name}-${of}.png`);
            const shot = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
            writeFileSync(file, Buffer.from(shot.data, "base64"));
            audit.push({ file, shot: name, of, findings, errors });
            console.log(`shot: ${file}${findings.length ? `  FINDINGS: ${findings.join("; ")}` : ""}${errors.length ? `  ERRORS: ${errors.join("; ")}` : ""}`);
          };
          const at = async () => {
            await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.finger });
            if (f.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
            await app.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: mode === "paper" ? "light" : "dark" }] });
            const u = new URL("/", `http://127.0.0.1:${app.port}`);
            u.searchParams.set("mode", mode);
            await app.send("Page.navigate", { url: u.href });
            await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && document.documentElement.lang === ${J(HTML[lang])} && !!document.querySelector('.col, .main')`, 30_000);
          };
          const go = `(document.querySelector('${RS} .vpf-pri').click(), true)`;
          try {
            cmd(app.hub, "member.set_ui_prefs", { locale: lang });
            const ask = askLogin(app, thread);
            await at();
            await openAsk(app, ask);
            await replaceLogin(app, ".akv", LOGIN);
            await save("ask");
            await app.run(type(`${RS} .vpf-in`, "not the password"));
            await save("ask-typed");
            await app.run(go);
            await app.until(`!!document.querySelector('${RS} .vpf-why:not([hidden])') && !document.querySelector('${RS} [aria-busy=true]')`, 20_000);
            await save("ask-wrong");
            await app.run(`(document.querySelector('${RS} .vpf-alt').click(), true)`);
            await save("ask-recovery-key");
            // Out, its answer not come yet; then with the line lost. Never sent: the page is loaded anew after it.
            await app.run(`(document.querySelector('${RS} .vpf-alt').click(), true)`);
            await app.run(HOLD);
            await app.run('(window.__hold = "vault.replace_secret_for_ask", true)');
            await app.run(type(`${RS} .vpf-in`, PASSWORD));
            await sleep(50);
            await app.run(go);
            await app.until("window.__held.length === 1", 10_000);
            await save("ask-replacing");
            await app.run(DROP);
            await app.until(`!!document.querySelector('${RS} .u-sheet-x')`, 10_000);
            await save("ask-line-lost");
            await at();
            await goTo(app, { project, screen: { kind: "thread", id: thread } });
            await replaceLogin(app, "article.ask:has([data-part=l]:not([data-mode=sealed]))", LOGIN);
            await save("card");
            await app.run(type(`${RS} .vpf-in`, PASSWORD));
            await sleep(50);
            await app.run(go);
            await app.until(`!document.querySelector('${RS}')`, 20_000);
            if (partOf(app, ask)?.answer?.value?.how_kept !== "replaced") throw new Error("the ask was not answered");
            await openAsk(app, ask);
            await app.until("!!document.querySelector('.akv .um-secret[data-mode=sealed]')", 20_000);
            await save("answered");
            // Raised last, and never answered: one for every frame, so no list shows it twice.
            long ??= askLogin(app, elsewhere, "Sign in to the billing portal", [], LONG);
            await openAsk(app, long);
            await replaceLogin(app, ".akv", LOGIN);
            await save("ask-long-name");
          } catch (e) {
            stopped.push(of);
            console.log(`STOPPED ${of}: ${e instanceof Error ? e.message : e}`);
            const shot = await app.send("Page.captureScreenshot", { format: "png" }).catch(() => null);
            if (shot) writeFileSync(join(OUT, `stopped-${of}.png`), Buffer.from(shot.data, "base64"));
          }
        }
  } finally {
    await app.close();
  }
}
writeFileSync(join(OUT, "audit.json"), JSON.stringify(audit, null, 1));
const bad = audit.filter((a) => a.findings.length || a.errors.length);
console.log(`${audit.length} shots, ${bad.length} with findings, ${stopped.length} stopped${stopped.length ? `: ${stopped.join(", ")}` : ""}`);
if (stopped.length || bad.length) process.exitCode = 1;
