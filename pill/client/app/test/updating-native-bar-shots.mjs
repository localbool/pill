// Pictures of "Updating the hub…" (`.uph`, `shell/Updating.tsx`) for the UI quality gate's Layer 3 pack
// (engineering/ui-quality-gate), each checked as it is taken, Ink (dark) and Paper (light):
// - Desktop 1440x900 (a mouse) and tablet 834x1194 (a finger): the card at the top of the window, as shipped;
// - phone 390x844 (a finger, its 34px home indicator), on Home where the dock is:
//   - the dock up (`data-at="dock"`, no bar): the card a row of its own 12px over the dock's room (`--u-dock`, `sync.css`);
//   - the native app's bar said (`keyboard.onInset(55, { bar: true })`, `data-u-kb-bar="native"`): the dock steps
//     aside (`dock.css`, `--u-dock` 0) and the card with it, back to the top (`app.css` `.phn .uphc`), never left at
//     the foot behind the 55px bar (itm_01MA9GPFJQAJRMBE3JM5E9VVEZ m1).
// A grey band stands for the bar, drawn over everything. Every check goes to notes.txt (FAIL lines first) and the
// console; the script exits 1 on a FAIL or a scene it could not reach.
//
//   CHROME=… node test/updating-native-bar-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "shots/updating-native-bar");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const missed = [];
const measures = [];
let taken = 0;

/** The native app's bar (an iPad's Shortcuts Bar, a phone's hardware keyboard's): 55px typical. */
const BAR = 55;
/** The card's top edge, at most, where it stands at the top (under the phone's 60px head, past the status bar). */
const TOP_MAX = 120;
const VERSION = "0.3.0";

/** A grey band `h` px tall at the window's foot, over everything (a manual popover), labelled `label`. */
const band = (h, label) => `(() => {
  let k = document.getElementById('sim-kb');
  if (!k) { k = document.createElement('div'); k.id = 'sim-kb'; k.setAttribute('popover', 'manual'); document.body.append(k); }
  k.textContent = ${J(label)};
  k.style.cssText = 'position:fixed;inset:auto 0 0 0;width:100%;height:${h}px;margin:0;padding:0;border:0;background:repeating-linear-gradient(180deg,#9a9da3 0 1px,#cfd2d7 1px 54px);opacity:.94;display:grid;place-items:center;font:600 13px system-ui;color:#2a2b2e;pointer-events:none';
  if (k.matches(':popover-open')) k.hidePopover();
  k.showPopover();
  return true;
})()`;
/** Everything put back: no native keys, no band, no field, no overlay. */
const reset = `(() => {
  window.__pillKeyboardInset?.(0, { duration: 0 });
  visualViewport.dispatchEvent(new Event('resize'));
  const k = document.getElementById('sim-kb');
  if (k) { if (k.matches(':popover-open')) k.hidePopover(); k.remove(); }
  document.getElementById('sim-field')?.remove();
  document.activeElement?.blur?.();
  __pill.showUpdating(null);
  return true;
})()`;
/** The card against the window and the dock, and the root's marks. */
const FIT = `(() => {
  const c = document.querySelector('.uph .uphc');
  const r = document.querySelector('.uphr');
  const d = document.querySelector('.u-dock');
  const root = document.documentElement;
  const box = (e) => { const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), height: Math.round(b.height) }; };
  const dockUp = !!d && getComputedStyle(d).display !== 'none';
  return {
    card: c ? box(c) : null,
    text: c?.querySelector('.upht')?.textContent ?? null,
    at: r?.dataset.at ?? null,
    dock: dockUp ? box(d) : null,
    mark: root.dataset.uKbBar ?? null,
    uKb: root.hasAttribute('data-u-kb'),
    room: getComputedStyle(root).getPropertyValue('--u-dock').trim(),
    // The dock's room resolved to px (a calc() on the root): what the card's \`bottom\` is measured from.
    roomPx: (() => { const p = document.createElement('div'); p.style.cssText = 'position:fixed;visibility:hidden;height:var(--u-dock,0px)'; document.body.append(p); const h = p.getBoundingClientRect().height; p.remove(); return Math.round(h); })(),
    H: innerHeight,
  };
})()`;
const safeArea = (app, bottom) => app.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, left: 0, right: 0, bottom, bottomMax: bottom } });

for (const [device, width, height, finger, safe] of [
  ["desktop", 1440, 900, false, 0],
  ["tablet", 834, 1194, true, 20],
  ["phone", 390, 844, true, 34],
]) {
  const app = await openApp({ width, height, hover: !finger });
  const check = (what, ok, got) => checks.push(`${ok ? "PASS" : "FAIL"} ${device}: ${what}${ok ? "" : ` (got ${J(got)})`}`);
  const shot = async (name) => {
    await wait(350);
    await app.shot(join(out, `${name}.png`));
    taken++;
  };
  const scene = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      missed.push(`${device}: ${what}: ${String(e.message ?? e).slice(0, 300)}`);
    } finally {
      await app.run(reset).catch(() => null);
      await wait(300);
    }
  };
  /** The overlay up on Home (the dock's screen on the phone), settled; then the fit. */
  const updating = async () => {
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await wait(600);
    await app.run(`__pill.showUpdating(${J(VERSION)})`);
    await app.until(`!!document.querySelector('.uph .uphc')`, 8_000);
    await app.until(`!document.getAnimations().some((a) => a.playState === 'running' && a.effect?.target?.closest?.('.uph'))`, 3_000).catch(() => null);
    await wait(300);
  };
  try {
    if (finger) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const m = (n, v) => ({ name: n, value: v });
      await app.send("Emulation.setEmulatedMedia", { features: [m("hover", "none"), m("pointer", "coarse"), m("any-hover", "none"), m("any-pointer", "coarse")] });
    }
    if (safe) await safeArea(app, safe);
    for (const mode of ["ink", "paper"]) {
      const theme = mode === "ink" ? "dark" : "light";
      const tag = `${device}-${width}x${height}${finger ? "-coarse" : ""}-${theme}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`document.documentElement.dataset.mode === ${J(mode)} && typeof __pill !== 'undefined' && !!document.querySelector('.col, .app')`, 30_000);
      await app.run(`document.fonts.ready.then(() => true)`);

      if (device !== "phone") {
        await scene("Updating the hub… at the top", async () => {
          await updating();
          const f = await app.run(FIT);
          measures.push({ device, theme, state: "top", ...f });
          check(`${theme}: the card says the version`, f.text === `Updating the hub to ${VERSION}…`, f.text);
          check(`${theme}: the card at the top (top < ${TOP_MAX})`, !!f.card && f.card.top >= 0 && f.card.top < TOP_MAX, f);
          await shot(`${tag}-updating`);
        });
        continue;
      }

      // The phone, on Home where the dock is.
      await scene("the dock up: the card 12px over it", async () => {
        await updating();
        const f = await app.run(FIT);
        measures.push({ device, theme, state: "dock", ...f });
        check(`${theme} dock: data-at="dock", the dock drawn, no bar`, f.at === "dock" && !!f.dock && f.mark === null && !f.uKb, f);
        check(`${theme} dock: the card above the dock (bottom <= dock top)`, !!f.card && !!f.dock && f.card.bottom <= f.dock.top, f);
        // `bottom: calc(var(--u-dock) + 12px)`: 12px over the dock's room (the drawn dock plus its own gap above it).
        check(`${theme} dock: 12px over the dock's room (bottom = H - --u-dock - 12)`, !!f.card && Math.abs(f.H - f.roomPx - 12 - f.card.bottom) <= 1, f);
        await shot(`${tag}-updating-dock`);
      });
      await scene(`the native app's bar (${BAR}px): the card back to the top`, async () => {
        // The overlay up on Home, a field focused there (the bar is shown only for one), then the native app's word
        // that the foot is a bar.
        await updating();
        await app.run(`(() => { let i = document.getElementById('sim-field'); if (!i) { i = document.createElement('input'); i.id = 'sim-field'; i.style.cssText = 'position:fixed;top:180px;left:16px;width:200px'; document.body.append(i); } i.focus(); return true; })()`);
        await wait(400);
        await app.run(`(window.__pillKeyboardInset(${BAR}, { duration: 0, bar: true }), ${band(BAR, "keyboard bar (simulated, native app)")})`);
        await app.until(`document.documentElement.dataset.uKbBar === 'native'`, 5_000);
        await wait(400);
        const f = await app.run(FIT);
        measures.push({ device, theme, state: "native-bar", ...f });
        check(`${theme} native bar: data-u-kb-bar="native", the dock away, its room 0`, f.mark === "native" && !f.dock && f.room === "0px", f);
        // The overlay still says `data-at="dock"` (dockSettled reads no keys): the stylesheet's gate alone moves the card.
        check(`${theme} native bar: still data-at="dock" (the CSS gate is what moves it)`, f.at === "dock", f);
        check(`${theme} native bar: the card at the top (top < ${TOP_MAX})`, !!f.card && f.card.top >= 0 && f.card.top < TOP_MAX, f);
        check(`${theme} native bar: the card clear of the bar (bottom <= ${height - BAR})`, !!f.card && f.card.bottom <= height - BAR, f);
        await shot(`${tag}-updating-native-bar-${BAR}px`);
      });
    }
  } catch (e) {
    missed.push(`${device}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

const fails = checks.filter((c) => c.startsWith("FAIL"));
const notes = [...fails, ...missed.map((m) => `MISSED ${m}`), ...checks.filter((c) => !c.startsWith("FAIL")), `${taken} pictures`].join("\n");
writeFileSync(join(out, "notes.txt"), notes + "\n");
writeFileSync(join(out, "measures.json"), J(measures, null, 2) + "\n");
console.log(notes);
console.log(J(measures));
process.exit(fails.length || missed.length ? 1 : 0);
