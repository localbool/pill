#!/usr/bin/env node
// A card saved on file, its contact sheet on the real app (UI Quality Gate, layer 2): a real hub that offers it, the real
// Inbox, thread and `/secret` page, at Desktop (1440x900, mouse), Tablet (834x1194, finger) and Phone (390x844, finger),
// Dark (ink) and Light (paper). With no Vault password and with one: the ask's page, the card in its thread, Inbox's row,
// saving allowed, denied, and the link's form. Each frame is measured: no sideways scroll, no mid-dot, no figure, the risk
// word for word with nothing cut, in view with the yes, no card's end while locked, every control 44px under a finger.
// Findings go to `audit.json` beside the shots, and fail the run.
//
//   CHROME=… node test/vault-card-save-shots.mjs --out /tmp/card-save [--frames desk,tablet,phone] [--modes ink,paper]

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOVER_FLAGS } from "./browser.mjs";
import { J, PASSWORD, askCardSave, cmd, goTo, linkFor, openAsk, openInbox, partOf, press, rows, sleep, stock, type, vaultApp } from "./vault-password-world.mjs";

const argv = process.argv.slice(2);
const flag = (name, fallback) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const OUT = flag("out", "/tmp/card-save");
const FRAMES = [
  { name: "desk", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
].filter((f) => flag("frames", "desk,tablet,phone").split(",").includes(f.name));
const MODES = flag("modes", "ink,paper").split(",");
const FINGER = ["--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2"];
const RISK = /"unlock\.cardSaveRisk": "([^"]+)"/.exec(readFileSync(new URL("../src/i18n/catalogs/en/secretForm.ts", import.meta.url), "utf8"))[1];
mkdirSync(OUT, { recursive: true });

const audit = [];
const failed = [];
/** What is wrong with the frame. `risk`: whether what is shown says it (open, or allowed); `locked`: a Vault password is on. */
const measure = ({ risk, locked }) => `(() => {
  const out = [];
  if (document.documentElement.scrollWidth > innerWidth + 1) out.push("sideways scroll: " + document.documentElement.scrollWidth);
  const shown = (sel) => [...document.querySelectorAll(sel)].filter((el) => el.getClientRects().length);
  const inView = (el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; };
  const parts = shown("[data-kind=card_save], .vf-page .vf-card[data-state=form]").filter((el) => el.closest(".akv, .vf-page") || inView(el));
  for (const el of parts) {
    const text = el.innerText;
    if (text.includes("\\u00b7")) out.push("mid-dot");
    if (/[$\\u20ac]|\\bfree\\b|verif|Card saved/i.test(text)) out.push("a word it never says: " + text.slice(0, 120));
    if (${locked} && !el.closest(".vf-page") && /4242|12\\/30/.test(text)) out.push("the card's end while locked");
    if (el.scrollWidth > el.clientWidth + 8) out.push("overflow inside " + el.className);
    const risks = [...el.querySelectorAll(".vt-risk")];
    if (${risk} && (risks.length !== 1 || risks[0].innerText.trim() !== ${J(RISK)})) out.push("the risk is not said once, word for word");
    if (!${risk} && risks.length) out.push("the risk is said of nothing");
    for (const r of risks) {
      if (r.scrollWidth > r.clientWidth || r.scrollHeight > r.clientHeight) out.push("the risk is cut");
      const yes = [...el.querySelectorAll(".vpf-pri")].find((b) => b.getClientRects().length);
      if (yes && !(inView(r) && inView(yes))) out.push("the risk and the yes are not in view together");
      if (yes && r.getBoundingClientRect().bottom > yes.getBoundingClientRect().top) out.push("the yes is over the risk");
    }
    if (matchMedia("(pointer: coarse)").matches)
      for (const c of el.querySelectorAll(".vpf button, .vpf input, .nip-acts .u-btn, .vf-acts > .u-btn")) {
        const r = c.getBoundingClientRect();
        if (r.width && r.height < 43.5) out.push("under 44px: " + (c.getAttribute("aria-label") || c.textContent.trim() || c.id) + " " + Math.round(r.height));
      }
  }
  return [...new Set(out)];
})()`;

let n = 0;
for (const finger of [false, true]) {
  const frames = FRAMES.filter((f) => f.finger === finger);
  if (!frames.length) continue;
  const app = await vaultApp({ features: "vault_sync_ui,vault_card_save", width: frames[0].width, height: frames[0].height, webgl: true, chrome: finger ? FINGER : HOVER_FLAGS });
  try {
    await app.listen();
    const { project, thread } = stock(app);
    const lock = (on) => {
      if ((rows(app.hub, "workspace")[0].vault_lock?.enabled === true) !== on) cmd(app.hub, on ? "vault.password_enable" : "vault.password_disable", { password: PASSWORD });
    };
    const at = async (f, mode, path = "/") => {
      await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.finger });
      if (f.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: mode === "paper" ? "light" : "dark" }] });
      // `/secret` reads its fragment as it loads: the page is left first, so a new link is never a move within it.
      if (path !== "/") await app.send("Page.navigate", { url: "about:blank" });
      const u = new URL(path, `http://127.0.0.1:${app.port}`);
      u.searchParams.set("mode", mode);
      await app.send("Page.navigate", { url: u.href });
      if (path === "/") await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === ${J(mode)} && !!document.querySelector('.col, .main')`, 30_000);
    };
    for (const f of frames) for (const mode of MODES) {
      const light = mode === "ink" ? "dark" : "light";
      const save = async (name, says) => {
        await app.run("document.fonts.ready.then(() => true)");
        await sleep(450);
        const findings = await app.run(measure(says));
        const errors = app.said.splice(0).filter((s) => s.level === "error").map((s) => s.text.slice(0, 300)).filter((e) => !/favicon|ResizeObserver|net::ERR/.test(e));
        const file = join(OUT, `${String(++n).padStart(2, "0")}-${name}-${f.name}-${light}.png`);
        const shot = await app.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
        writeFileSync(file, Buffer.from(shot.data, "base64"));
        audit.push({ file, shot: name, frame: f.name, mode, findings, errors });
        console.log(`shot: ${file}${findings.length ? `  FINDINGS: ${findings.join("; ")}` : ""}${errors.length ? `  ERRORS: ${errors.join("; ")}` : ""}`);
      };
      /** One stretch of the walk: what stops it is said (and fails the run at its end), and the next goes on. */
      const stretch = async (name, fn) => {
        try {
          await fn();
        } catch (e) {
          failed.push(`${name}-${f.name}-${light}`);
          console.log(`STOPPED ${name} (${f.name}, ${light}): ${e instanceof Error ? e.message : e}`);
          const shot = await app.send("Page.captureScreenshot", { format: "png" }).catch(() => null);
          if (shot) writeFileSync(join(OUT, `stopped-${name}-${f.name}-${light}.png`), Buffer.from(shot.data, "base64"));
        }
      };
      const PART = ".akv [data-kind=card_save]";
      const settled = (ask, state) => app.until(`document.querySelector(${J(PART)})?.dataset.state === ${J(state)}`, 40_000).then(() => partOf(app, ask));
      const inThread = async (ask) => {
        await goTo(app, { project, screen: { kind: "thread", id: thread } });
        const card = `[...document.querySelectorAll("article.ask")].find((a) => a.querySelector("[data-kind=card_save][data-state=open]"))`;
        await app.until(`!!${card}`, 20_000);
        await app.run(`(${card}.scrollIntoView({ block: "center" }), true)`);
        return ask;
      };
      for (const locked of [false, true]) {
        const word = locked ? "locked" : "unlocked";
        const open = { risk: true, locked };
        lock(locked);
        const first = askCardSave(app, thread);
        await stretch(`page-${word}`, async () => {
          await at(f, mode);
          await openAsk(app, first);
          await app.until(`!!document.querySelector(${J(`${PART} .nip-acts`)})`, 20_000);
          await save(`page-${word}`, open);
          if (locked) {
            await app.run(type(".akv .vpf-in", PASSWORD));
            await save("page-locked-typed", open);
          }
        });
        await stretch(`inline-${word}`, async () => {
          await inThread(first);
          await save(`inline-${word}`, open);
        });
        await stretch(`row-${word}`, async () => {
          await openInbox(app);
          await app.until(`!!document.querySelector('[data-ask-id="${first}"], li.mbi-ask')`, 20_000);
          await app.run(`(document.querySelector('[data-ask-id="${first}"]')?.scrollIntoView({ block: "center" }), true)`);
          await save(`inbox-row-${word}`, open);
        });
        if (locked)
          await stretch("form", async () => {
            await at(f, mode, linkFor(app, { mode: "vault_unlock", ask: first, part: "c" }, thread));
            await app.until("!!document.querySelector('.vf-card .vpf-in')", 20_000);
            await save("form", open);
            await app.run(type(".vf-card .vpf-in", PASSWORD));
            await save("form-typed", open);
          });
        await stretch(`allowed-${word}`, async () => {
          await at(f, mode);
          await openAsk(app, first);
          await app.until(`!!document.querySelector(${J(`${PART} .nip-acts`)})`, 20_000);
          if (locked) await app.run(type(".akv .vpf-in", PASSWORD));
          await sleep(50);
          await app.run(press(PART, locked ? "Unlock & Allow saving" : "Allow saving"));
          await settled(first, "allowed");
          await save(`allowed-${word}`, open);
        });
        if (!locked)
          await stretch("denied", async () => {
            const no = askCardSave(app, thread, "Keep the staging workspace running");
            await openAsk(app, no);
            await app.until(`document.querySelector(${J(PART)})?.dataset.state === "open"`, 20_000);
            await app.run(press(PART, "Deny"));
            await settled(no, "denied");
            await save("denied", { risk: false, locked });
          });
      }
      lock(false);
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(OUT, "audit.json"), JSON.stringify(audit, null, 1));
const bad = audit.filter((a) => a.findings.length || a.errors.length);
console.log(`${audit.length} shots, ${bad.length} with findings, ${failed.length} stretches stopped${failed.length ? `: ${failed.join(", ")}` : ""}`);
if (failed.length || bad.length) process.exitCode = 1;
