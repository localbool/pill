// Pictures of More's signals (itm_01M9V8CQE655623SFJ6189GWER) for looking at by eye (UI Quality Gate L2/L3), with the
// rendered state checked as each is taken:
// - zero state: Home with nothing waiting and no failing routine: the dock's More with no count (the Health dot alone,
//   the demo's Home server being offline), and the More sheet's rows with nothing at their ends;
// - active: senders waiting for approval (the Assistant's stand-in) and one of Home's routines failing (a real run of
//   the demo hub's, failed at dispatch: its thread removed before it ran): the dock's More with one summed count and the
//   Health dot stepped to the icon's left, clear of it, its name saying each; the sheet's Assistant row with its count
//   and Routines with the fault mark and "1 failed".
// Desktop 1440x900 (mouse), tablet 834x1194 and phone 390x844 (both touch, coarse pointer), Ink (dark) and Paper
// (light). The dock is the phone's alone: at desktop and tablet width the pictures show the sidebar's own Assistant
// count and Routines mark for the same state, as a check that the two say the same. Not a test: a step the build lacks
// is noted, its picture taken as the screen stands, and every check is listed in notes.txt (FAIL lines first).
// CHROME=… node test/phone-more-dock-signals-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const J = JSON.stringify;
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const made = (out) => out?.result?.output?.row?.id ?? out?.output?.row?.id ?? null;
const out = resolve(process.argv[2] ?? "shots/phone-more-dock-signals");
mkdirSync(join(out, "jpg"), { recursive: true });
const notes = [];
const checks = [];
const wait = (ms = 500) => new Promise((r) => setTimeout(r, ms));
const MORE = ".u-dock-b[data-tab=more]";

/** One of Home's routines that is on and whose last run failed: its target thread removed, then run now (fails at dispatch). */
function failingHomeRoutine(hub) {
  const target = made(cmd(hub, "thread.create", { title: "Shots routine target", harness: "claude-code" }));
  const routine = made(
    cmd(hub, "routine.create", { scope: { kind: "workspace" }, name: "Nightly digest", when: { kind: "manual" }, does: { kind: "turn", text: "Go.", to: { kind: "thread", thread: target } } }),
  );
  cmd(hub, "thread.remove", { thread: target });
  const ran = cmd(hub, "routine.run_now", { routine });
  for (let i = 0; i < 100; i++) {
    const run = rows(hub, "run").find((r) => r.routine === routine && r.ended);
    if (run) {
      // A run that fails at dispatch turns its routine off; the sidebar marks only one that is on (16a), so it is turned on again.
      const turned = cmd(hub, "routine.turn_on", { routine });
      return { routine, result: run.result, error: run.error ?? null, turnedOn: turned?.result?.ok ?? turned?.ok ?? turned, state: rows(hub, "routine").find((r) => r.id === routine)?.state };
    }
    execFileSync("sleep", ["0.2"]);
  }
  return { routine, result: null, ran };
}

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
  const check = (what, ok, got) => checks.push(`${ok ? "PASS" : "FAIL"} ${device}: ${what}${ok ? "" : ` (got ${J(got)})`}`);
  try {
    if (touch) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const shot = async (scene, theme) => {
      await wait(500);
      await app.shot(join(out, `${device}-${theme}-${scene}.png`));
      // A light copy beside it (jpg/), small enough to carry back from a cloud sandbox's log.
      const g = await app.send("Page.captureScreenshot", { format: "jpeg", quality: 55 });
      writeFileSync(join(out, "jpg", `${device}-${theme}-${scene}.jpg`), Buffer.from(g.data, "base64"));
    };
    const home = async () => {
      await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
      await wait(800);
    };
    const settle = () =>
      app.run(
        `Promise.race([Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => null))), new Promise((r) => setTimeout(r, 3000))]).then(() => true)`,
      );
    const openMore = async () => {
      await app.until(`!!document.querySelector(${J(MORE)})`, 10_000);
      await app.run(`document.querySelector(${J(MORE)}).click()`);
      await app.until(`!!document.querySelector('.u-more .u-more-health')`, 5_000);
      await settle();
    };
    const closeMore = async () => {
      for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
      await app.until(`!document.querySelector('.u-more .u-more-b')`, 5_000).catch(() => null);
    };
    /** What the dock's More and the sheet's rows say, as drawn. */
    const dockState = `(() => { const m = document.querySelector(${J(MORE)}); if (!m) return null; const n = m.querySelector('.u-dock-n'); const r = m.getBoundingClientRect(); return { name: m.getAttribute('aria-label'), count: n ? n.textContent.trim() : null, countHidden: n ? n.getAttribute('aria-hidden') : null, dot: !!m.querySelector('.u-dock-dot'), h: r.height, box: [r.left, r.right], dotBox: (() => { const e = m.querySelector('.u-dock-dot'); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left, b.right, b.top, b.bottom]; })(), nBox: n ? (() => { const b = n.getBoundingClientRect(); return [b.left, b.right, b.top, b.bottom]; })() : null }; })()`;
    const sheetRows = `[...document.querySelectorAll('.u-more .u-more-l:not(.u-more-foot) .u-more-b')].map((b) => { const g = b.querySelector('.u-more-sig'); const r = b.getBoundingClientRect(); return { label: b.querySelector(':scope > span:not(.u-more-sig)').textContent.trim(), name: b.getAttribute('aria-label'), sig: g ? g.textContent.trim() : null, sigHidden: g ? g.getAttribute('aria-hidden') : null, fault: g ? !!g.querySelector('svg > use[href="#i-fault"]') && g.classList.contains('bad') : false, color: g ? getComputedStyle(g).color : null, h: r.height }; })`;
    const sidebar = `(() => { const at = (name) => [...document.querySelectorAll('.col li')].find((li) => li.querySelector('.n, .nm, span')?.textContent.trim() === name || li.textContent.trim().startsWith(name)); const a = at('Assistant'), r = at('Routines'); return { assistant: a ? a.textContent.replace(/\\s+/g, ' ').trim() : null, routines: r ? r.textContent.replace(/\\s+/g, ' ').trim() : null }; })()`;

    // Zero state in both modes first; then one of Home's routines fails (the hub keeps it) and both modes again.
    for (const state of ["zero", "active"]) {
      if (state === "active") notes.push(`${device}: failing Home routine: ${J(failingHomeRoutine(app.hub))}`);
      for (const [mode, theme] of [
        ["ink", "dark"],
        ["paper", "light"],
      ]) {
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
        await app.until(`typeof __pill !== 'undefined' && document.documentElement.dataset.mode === '${mode}' && !!document.querySelector('.col, .main') && __pill.the().status.caughtUp`, 30_000);
        if (touch)
          await app.send("Emulation.setEmulatedMedia", {
            features: [
              { name: "hover", value: "none" },
              { name: "pointer", value: "coarse" },
              { name: "any-hover", value: "none" },
              { name: "any-pointer", value: "coarse" },
            ],
          });
        await app.run(`__pill.the().until((s) => !!s.member)`);
        // The waiting senders: the Assistant's stand-in, whose requests wait (gone with the page's next load).
        if (state === "active") await app.run(`__pill.assistant.fixture()`);
        await home();
        await wait(800);
        if (device === "phone") {
          await tryStep(`${state} dock`, async () => {
            if (state === "active") await app.until(`!!document.querySelector('${MORE} .u-dock-n')`, 15_000);
            else await app.until(`!!document.querySelector(${J(MORE)})`, 15_000);
            const d = await app.run(dockState);
            if (state === "zero") {
              check(`${theme} zero: no count on More`, d.count === null, d);
              check(`${theme} zero: the Health dot alone (the demo's Home server is offline)`, d.dot && !d.nBox, d);
              check(`${theme} zero: More's name has no waiting or failed words`, !/waiting|failed/.test(d.name), d);
            } else {
              check(`${theme} active: one summed count on More`, /^\d+\+?$/.test(d.count ?? "") && Number(d.count) >= 2, d);
              check(
                `${theme} active: the count is aria-hidden, its words in the name`,
                d.countHidden === "true" && /^More, Assistant \d+ waiting for approval, 1 routine failed, /.test(d.name ?? ""),
                d,
              );
              // The demo's Home server is offline: the owner-approved Health dot stays beside the count, never under it.
              check(`${theme} active+unwell: Health dot and count both shown`, d.dot && !!d.nBox, d);
              check(`${theme} active+unwell: the dot clear of the count, inside More`, !!d.dotBox && !!d.nBox && d.dotBox[1] < d.nBox[0] && d.dotBox[0] >= d.box[0] + 8, d);
            }
            check(`${theme} ${state}: More is a 44px target`, d.h >= 44, d);
            check(`${theme} ${state}: no dot but Health's`, (await app.run(`document.querySelectorAll('[class*=dot]:not(.u-dock-dot)').length`)) === 0, null);
            check(
              `${theme} ${state}: no retired 'Needs you' words`,
              !(await app.run(`/needs you/i.test(document.querySelector('.u-dock').textContent + document.querySelector('.u-dock').innerHTML)`)),
              null,
            );
          });
          await shot(`1-dock-${state}`, theme);
          await tryStep(`${state} sheet`, async () => {
            await openMore();
            const r = await app.run(sheetRows);
            const by = Object.fromEntries(r.map((x) => [x.label, x]));
            check(
              `${theme} ${state}: rows are 44px+ targets`,
              r.every((x) => x.h >= 44),
              r,
            );
            if (state === "zero") {
              check(
                `${theme} zero: no row says a signal`,
                r.every((x) => x.sig === null && x.name === null),
                r,
              );
            } else {
              check(
                `${theme} active: Assistant's count and name`,
                /^\d+\+?$/.test(by.Assistant?.sig ?? "") && /^Assistant, \d+ waiting for approval$/.test(by.Assistant?.name ?? "") && by.Assistant?.sigHidden === "true",
                by.Assistant,
              );
              check(`${theme} active: Routines' fault mark, "1 failed" and name`, by.Routines?.sig === "1 failed" && by.Routines?.name === "Routines, 1 failed" && by.Routines?.fault, by.Routines);
              check(
                `${theme} active: Files, Usage, Settings say nothing`,
                ["Files", "Usage", "Settings"].every((l) => by[l]?.sig === null),
                r,
              );
            }
          });
          await shot(`2-more-sheet-${state}`, theme);
          await closeMore();
        } else {
          await tryStep(`${state} sidebar`, async () => notes.push(`${device} ${theme} ${state}: sidebar ${J(await app.run(sidebar))}`));
          await shot(`1-home-sidebar-${state}`, theme);
        }
      }
    }
  } finally {
    await app.close();
  }
}
const fails = checks.filter((c) => c.startsWith("FAIL"));
writeFileSync(join(out, "notes.txt"), [...fails, ...checks.filter((c) => c.startsWith("PASS")), "", ...notes].join("\n") + "\n");
console.log([...checks, "", ...notes].join("\n"));
console.log(`CHECKS: ${checks.length - fails.length} pass, ${fails.length} fail`);
process.exitCode = fails.length ? 1 : 0;
