// Pictures of Hide settled sections (R17) for looking at by eye (UI Quality Gate L3): Settings → General's
// Sidebar switches, settled sections shown and hidden; Home, Cobalt and a project whose only outcome is settled, with every Settled fold shown (opened)
// and then hidden (Snoozed kept); and ⌘K finding settled things while all three are on. Desktop 1440x900, tablet
// 834x1194 and phone 390x844 (both touch, coarse pointer), Ink (dark) and Paper (light). Not a test: a step the build
// lacks is noted and its picture taken as the screen stands.
// CHROME=… node test/hide-settled-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openAppWithRoom as openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const made = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? null;
const out = resolve(process.argv[2] ?? "shots/hide-settled");
mkdirSync(out, { recursive: true });
const notes = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
/** Scrolls only the element's own scroller to it: the app's frame never moves. */
const reveal = (el) => `((el) => { if (!el) return false; let s = el.parentElement; while (s && !/(auto|scroll)/.test(getComputedStyle(s).overflowY)) s = s.parentElement; if (s) { const r = el.getBoundingClientRect(), b = s.getBoundingClientRect(); s.scrollTop += r.top - b.top - 24; } return true; })(${el})`;

function seed(hub) {
  const cobalt = rows(hub, "project").find((p) => p.name === "Cobalt")?.id;
  const id = (name, args) => made(cmd(hub, name, args));
  const home = id("thread.create", { title: "Marigold errand", harness: "claude-code" });
  const nap = id("thread.create", { title: "Marigold nap", harness: "claude-code" });
  const talk = id("thread.create", { project: cobalt, title: "Marigold talk", harness: "claude-code" });
  const pause = id("thread.create", { project: cobalt, title: "Marigold pause", harness: "claude-code" });
  const goal = id("outcome.create", { project: cobalt, title: "Marigold goal" });
  const quiet = id("project.create", { name: "Marigold quiet" });
  const only = id("outcome.create", { project: quiet, title: "Marigold only goal" });
  id("thread.create", { project: quiet, title: "Marigold chat", harness: "claude-code" });
  // A true Discussion: the member wrote in it (the hub's CLI acts as the owner) and their reply pinned it, as the
  // app's own reply does, so Search lists it under Discussions. Settled once that turn is over.
  cmd(hub, "thread.send", { thread: talk, text: "Marigold kickoff notes" });
  for (let i = 0; i < 150; i++) {
    const row = rows(hub, "thread").find((t) => t.id === talk);
    if (row?.turn_by?.kind === "member" && !["running", "queued"].includes(row.state)) break;
    execFileSync("sleep", ["0.2"]);
  }
  cmd(hub, "thread.pin", { thread: talk });
  const later = Date.now() + 7 * 86_400_000;
  cmd(hub, "thread.archive", { thread: home });
  cmd(hub, "thread.archive", { thread: talk });
  cmd(hub, "thread.snooze", { thread: nap, until: later });
  cmd(hub, "thread.snooze", { thread: pause, until: later });
  cmd(hub, "outcome.close", { outcome: goal });
  cmd(hub, "outcome.close", { outcome: only });
  return { cobalt, quiet };
}

const ALL = (on) => ({ hide_settled_outcomes: on, hide_settled_threads: on, hide_settled_discussions: on });

for (const [device, width, height] of [
  ["desktop", 1440, 900],
  ["tablet", 834, 1194],
  ["phone", 390, 844],
]) {
  const app = await openApp({ width, height });
  const touch = device !== "desktop";
  const tryStep = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      notes.push(`${device}: ${what}: ${String(e.message ?? e).slice(0, 240)}`);
    }
  };
  try {
    const s = seed(app.hub);
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const prefs = (on) => app.run(`__pill.the().setMemberUiPrefs(${J(ALL(on))}).answer.then((a) => a.ok)`);
    const go = async (project, screen = { kind: "none" }) => {
      await app.run(`__pill.go({ project: ${J(project)}, screen: ${J(screen)} })`);
      await wait(800);
    };
    const openFolds = () => app.run(`for (const b of document.querySelectorAll('.col .tfl .fh[aria-expanded=false]')) b.click()`);
    const shot = async (scene, theme) => {
      await wait(500);
      await app.shot(join(out, `${device}-${theme}-${scene}.png`));
    };
    for (const [mode, theme] of [
      ["ink", "dark"],
      ["paper", "light"],
    ]) {
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
      if (touch) await app.send("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "pointer", value: "coarse" }] });
      await app.run(`__pill.the().until((s) => !!s.member)`);
      await prefs(false);

      for (const on of [false, true]) {
        const state = on ? "on" : "off";
        if (on) await tryStep("all three on", async () => notes.push(`${device} ${theme}: all on: ${await prefs(true)}`));
        await go(null, { kind: "settings-page", area: "general" });
        await tryStep(`settings ${state}`, async () => {
          await app.until(`!!document.querySelector('section[data-sec-name="Sidebar"] [role=switch]')`, 15_000);
          await app.run(reveal(`document.querySelector('section[data-sec-name="Sidebar"]')`));
        });
        await shot(`1-settings-general-${state}`, theme);

        await go(null);
        await tryStep(`home ${state}`, async () => {
          await app.until(`!!document.querySelector('.col section.tfl[aria-label=Snoozed]')`, 15_000);
          await openFolds();
          await wait(300);
          await app.run(reveal(`document.querySelector('.col section.tfl[aria-label=Snoozed]')`));
        });
        await shot(`2-home-settled-${on ? "hidden" : "visible"}`, theme);

        await go(s.cobalt);
        await tryStep(`cobalt ${state}`, async () => {
          await app.until(`!!document.querySelector('.col section.tfl[aria-label=Snoozed]')`, 15_000);
          await openFolds();
          await wait(300);
          // The same anchor shown and hidden: the top of the list (the Outcomes half, which Cobalt keeps either way).
          await app.run(reveal(`document.querySelector('.col section[aria-label="Outcomes"]')`));
        });
        await shot(`3a-project-settled-${on ? "hidden" : "visible"}`, theme);
        await tryStep(`cobalt ${state} discussions`, async () => {
          // The same anchor shown and hidden: the Discussions half's head.
          await app.run(reveal(`document.querySelector('.col section[aria-label=Discussions]')`));
        });
        await shot(`3b-project-discussions-settled-${on ? "hidden" : "visible"}`, theme);

        await go(s.quiet);
        await tryStep(`quiet ${state}`, async () => {
          await app.until(`[...document.querySelectorAll('.col li.trw')].some((r) => r.textContent.includes('Marigold chat'))`, 15_000);
          await openFolds();
        });
        await shot(`3c-only-settled-outcomes-${on ? "hidden" : "visible"}`, theme);
      }

      await go(null);
      await tryStep("search", async () => {
        await app.run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }))`);
        await app.until(`!!document.querySelector('.pal input, .srp input')`, 10_000);
        await app.run(`(() => { const i = document.querySelector('.pal input, .srp input'); i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'Marigold'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await app.until(`[...document.querySelectorAll('.rr .rn')].some((e) => e.textContent.includes('Marigold only goal'))`, 10_000);
        notes.push(`${device} ${theme}: search found ${J(await app.run(`[...document.querySelectorAll('.rr .rn')].map((e) => e.firstChild?.textContent)`))}`);
      });
      await shot("4-search-all-on", theme);
      await app.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      await prefs(false);
    }
  } finally {
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), notes.join("\n") + "\n");
console.log(notes.join("\n"));
