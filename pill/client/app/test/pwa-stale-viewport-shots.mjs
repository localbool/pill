// Pictures of the shell in a window its page was left taller than (waves/active #59804: an iPad's home-screen app come
// back to, turned or resized, the sidebar's foot and the composer under the window's edge), for the UI quality gate's
// Layer 3 pack (engineering/ui-quality-gate), on the real app, each checked as it is taken, Ink (dark) and Paper (light):
// - at rest: Desktop 1440x900 (a mouse), iPad on its side 1376x1032, tablet upright 834x1194 and phone 390x844 (a
//   finger): nothing on the root, the sidebar's foot (`.sft`) and the composer (`.cmp`) whole on screen;
// - stale, on the two iPads: the page really laid out taller (1376, the height it had the other way up) while the window
//   and the visual viewport say what can be seen, as WebKit leaves them. The picture is what can be seen. The shell is
//   clamped by `--app-h` alone, still so with the composer focused (a hardware keyboard), above the keys when they come,
//   and taken off once the page catches up;
// - made shorter, on the iPad on its side: 1032 to 780 with the composer focused, then let go, the page still 1032;
//   and New project's sheet opened there, centred in the window and wholly in it;
// - the phone's viewport said 59px short of its screen, its page whole: never clamped (no gap at the foot); and Home,
//   where its dock is, at rest.
// Taken once the demo's turn has said all it says, so a picture and its `--before` show the same thread.
// Every check goes to notes.txt (FAIL lines first) and the console; exits 1 on a FAIL or a scene it could not reach.
//
//   CHROME=… node test/pwa-stale-viewport-shots.mjs <folder> [--dist <a built app>] [--before]
//
// `--before`: the pictures of a build without the fix, taken for comparison: the stale scenes alone, nothing checked.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const args = process.argv.slice(2);
const before = args.includes("--before");
const dist = args.includes("--dist") ? resolve(args[args.indexOf("--dist") + 1]) : "";
const out = resolve(args[0] && !args[0].startsWith("--") ? args[0] : "shots/pwa-stale-viewport");
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const missed = [];
let taken = 0;

/** The window made shorter at the same width (Stage Manager). */
const SHORT = 780;
/** The page's height left over from the other way up. */
const STALE = 1376;
const KEYS = 400;

/** What can be seen is `h` tall, whatever the page is: the window's height and the visual viewport's, as WebKit says them. */
const seen = (h) => `(() => {
  window.__inner ??= Object.getOwnPropertyDescriptor(window, 'innerHeight');
  Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => ${h} });
  Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => ${h} });
  return true;
})()`;
const keys = (h) => `(Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => ${h} }), visualViewport.dispatchEvent(new Event('resize')), true)`;
const unseen = `(() => {
  if (window.__inner) Object.defineProperty(window, 'innerHeight', window.__inner);
  delete visualViewport.height;
  document.activeElement?.blur?.();
  window.dispatchEvent(new Event('resize'));
  return true;
})()`;
/** The app come back to from another one. */
const back = `(window.dispatchEvent(new Event('pageshow')), window.dispatchEvent(new Event('focus')), true)`;
const appH = `document.documentElement.style.getPropertyValue('--app-h')`;
const FIT = `(() => {
  const box = (sel) => {
    const e = document.querySelector(sel);
    if (!e || getComputedStyle(e).display === 'none') return null;
    const r = e.getBoundingClientRect();
    return r.height > 0 ? { top: Math.round(r.top), bottom: Math.round(r.bottom) } : null;
  };
  const d = document.documentElement;
  return {
    app: box('.app.r27'), sft: box('.app.r27>.sft'), cmp: box('.app.r27>.th>.cmp'), form: box('.app.r27>.th>.cmp .comp'),
    body: Math.round(document.body.getBoundingClientRect().height), page: d.clientHeight,
    appH: d.style.getPropertyValue('--app-h'), kb: d.style.getPropertyValue('--kb'), top: d.style.getPropertyValue('--vv-top'),
    uKb: d.hasAttribute('data-u-kb'), bar: d.hasAttribute('data-u-kb-bar'),
  };
})()`;
const SHEET = `(() => { const s = document.querySelector('.u-sheet.np-sh'); if (!s) return null; const r = s.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), mid: (r.top + r.bottom) / 2 }; })()`;
const DOCK = `(() => { const d = document.querySelector('.u-dock'); if (!d || getComputedStyle(d).display === 'none') return null; const r = d.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom) }; })()`;
/** What the app says, its numbers (times, counts of seconds) aside. */
const WORDS = `(document.querySelector('.app.r27')?.innerText ?? '').replace(/[0-9]+/g, '')`;
const focusComposer = `(() => { const f = document.querySelector('.app.r27>.th form.comp .rte [contenteditable], .app.r27>.th form.comp .rte'); if (!f) return false; f.focus(); return true; })()`;

for (const [device, width, height, finger, safe] of [
  ["desktop", 1440, 900, false, 0],
  ["ipad-landscape", 1376, 1032, true, 20],
  ["tablet-portrait", 834, 1194, true, 20],
  ["phone", 390, 844, true, 34],
]) {
  const ipad = device === "ipad-landscape" || device === "tablet-portrait";
  if (before && !ipad) continue;
  const app = await openApp({ width, height, hover: !finger, ...(dist ? { dist } : {}) });
  const check = (what, ok, got) => before || checks.push(`${ok ? "PASS" : "FAIL"} ${device}: ${what}${ok ? "" : ` (got ${J(got)})`}`);
  // The screen as iOS says it: upright, whichever way it is held.
  const [short, long] = [Math.min(width, height), Math.max(width, height)];
  const screenOf = finger ? { screenWidth: short, screenHeight: long, screenOrientation: width > height ? { type: "landscapePrimary", angle: 90 } : { type: "portraitPrimary", angle: 0 } } : {};
  const pageOf = (h) => app.send("Emulation.setDeviceMetricsOverride", { width, height: h, deviceScaleFactor: 0, mobile: device === "phone", ...screenOf });
  /** What can be seen: the window's own height (`h`), not the page's. */
  const shot = async (name, h = height) => {
    await wait(350);
    const g = await app.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height: h, scale: 1 } });
    writeFileSync(join(out, `${name}.png`), Buffer.from(g.data, "base64"));
    taken++;
  };
  const scene = async (what, fn) => {
    try {
      await fn();
    } catch (e) {
      missed.push(`${device}: ${what}: ${String(e.message ?? e).slice(0, 300)}`);
    } finally {
      await pageOf(height).catch(() => null);
      await app.run(unseen).catch(() => null);
      await app.until(`!${appH}`, 5_000).catch(() => null);
      await wait(300);
    }
  };
  /** Nothing new said for 5 s: the demo's turns are over, or wait for an answer. */
  const quiet = async () => {
    const end = Date.now() + 120_000;
    let was = null;
    let since = Date.now();
    while (Date.now() - since < 5_000) {
      if (Date.now() > end) throw new Error("the demo never went quiet");
      await wait(250);
      const words = await app.run(WORDS);
      if (words !== was) since = Date.now();
      was = words;
    }
  };
  /** The sidebar's foot (a phone has none) and the composer end inside `h`, both drawn. */
  const whole = (f, h) => !!f?.cmp && !!f.form && f.cmp.bottom <= h && f.form.bottom <= h && f.form.top >= 0 && (device === "phone" ? !f.sft : !!f.sft && f.sft.bottom <= h);
  try {
    if (finger) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const m = (n, v) => ({ name: n, value: v });
      await app.send("Emulation.setEmulatedMedia", { features: [m("hover", "none"), m("pointer", "coarse"), m("any-hover", "none"), m("any-pointer", "coarse")] });
    }
    if (safe) await app.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, left: 0, right: 0, bottom: safe, bottomMax: safe } });
    await pageOf(height);
    const first = app.world.threads.find((t) => t);
    const thread = typeof first === "string" ? first : first?.id;
    for (const mode of ["ink", "paper"]) {
      const theme = mode === "ink" ? "dark" : "light";
      const tag = `${before ? "before-" : ""}${device}-${width}x${height}${finger ? "-coarse" : ""}-${theme}`;
      await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}` });
      await app.until(`document.documentElement.dataset.mode === ${J(mode)} && typeof __pill !== 'undefined' && !!document.querySelector('.col, .app')`, 30_000);
      await app.run(`document.fonts.ready.then(() => true)`);
      await app.run(`__pill.go({ project: __pill.the().row('thread', ${J(thread)})?.project ?? null, screen: { kind: "thread", id: ${J(thread)} } })`);
      await app.until(`!!document.querySelector('.app.r27>.th form.comp .rte')`, 20_000);
      await quiet();
      await app.run(`(() => { const m = document.querySelector('.app.r27>.th>.msgs'); if (m) m.scrollTop = m.scrollHeight; return true; })()`);
      await wait(300);

      if (!before) {
        await scene("at rest", async () => {
          const f = await app.run(FIT);
          check(`${theme} at rest: nothing on the root`, !f.appH && !f.kb && !f.top && !f.uKb && !f.bar, f);
          check(`${theme} at rest: the shell is the window (${height})`, f.app?.top === 0 && f.app?.bottom === height && f.body === height, f);
          check(`${theme} at rest: the sidebar's foot and the composer whole on screen`, whole(f, height), f);
          await shot(`${tag}-rest`);
        });
      }
      if (ipad) {
        await scene("the page left too tall", async () => {
          await app.run(seen(height));
          await pageOf(STALE);
          await app.until(`document.documentElement.clientHeight === ${STALE}`, 5_000);
          await app.run(back);
          if (before) {
            await wait(1_200);
            const f = await app.run(FIT);
            console.log(`before ${tag}: window ${height}, ${J(f)}`);
            await shot(`${tag}-stale`);
            return;
          }
          await app.until(`${appH} === '${height}px'`, 5_000);
          await wait(1_200);
          let f = await app.run(FIT);
          check(`${theme} stale: the page really is ${STALE} tall`, f.page === STALE && f.body === STALE, f);
          check(`${theme} stale: --app-h ${height}px alone (no keyboard's marks)`, f.appH === `${height}px` && !f.kb && !f.top && !f.uKb && !f.bar, f);
          check(`${theme} stale: the sidebar's foot and the composer whole in the window`, whole(f, height) && f.app.bottom === height, f);
          await shot(`${tag}-stale`);
          await app.run(focusComposer);
          await wait(800);
          f = await app.run(FIT);
          check(`${theme} stale, the composer focused (no keys): as it was`, f.appH === `${height}px` && !f.kb && !f.uKb && !f.bar && whole(f, height), f);
          await app.run(keys(height - KEYS));
          await app.until(`document.documentElement.hasAttribute('data-u-kb')`, 5_000);
          await wait(500);
          f = await app.run(FIT);
          check(`${theme} stale, the keys up: the composer above them`, f.appH === `${height - KEYS}px` && f.form.bottom <= height - KEYS, f);
          await app.run(`document.activeElement.blur(), ${keys(height)}`);
          await app.until(`!document.documentElement.hasAttribute('data-u-kb')`, 5_000);
          f = await app.run(FIT);
          check(`${theme} stale, the keys gone: clamped again`, f.appH === `${height}px` && !f.kb, f);
          // The page catches up with its window.
          await pageOf(height);
          await app.until(`!${appH}`, 5_000);
          await wait(300);
          f = await app.run(FIT);
          check(`${theme} caught up: nothing on the root, whole`, !f.appH && f.app.bottom === height && whole(f, height), f);
        });
      }
      if (device === "ipad-landscape") {
        await scene("made shorter with the composer focused", async () => {
          await app.run(focusComposer);
          await app.run(`(${seen(SHORT)}, window.dispatchEvent(new Event('resize')), visualViewport.dispatchEvent(new Event('resize')), true)`);
          await wait(800);
          await app.run(`document.activeElement?.blur?.(), true`);
          await wait(1_200);
          const f = await app.run(FIT);
          check(`${theme} made shorter, let go: --app-h ${SHORT}px alone`, f.appH === `${SHORT}px` && !f.kb && !f.top && !f.uKb && !f.bar && f.page === height, f);
          check(`${theme} made shorter, let go: the sidebar's foot and the composer whole in the window`, whole(f, SHORT) && f.app.bottom === SHORT, f);
          if (before) console.log(`before ${tag}: window ${SHORT}, ${J(f)}`);
          await shot(`${tag}-shorter-${SHORT}-let-go`, SHORT);
          await app.run(`document.querySelector('.rail button.npr') ? document.querySelector('.rail button.npr').click() : window.__pillNewProject?.open(); true`);
          await app.until(`!!document.querySelector('.u-sheet.np-sh .np-name')`, 15_000);
          await wait(800);
          const s = await app.run(SHEET);
          check(`${theme} made shorter: a sheet centred in the window, wholly in it`, !!s && Math.abs(s.mid - SHORT / 2) <= 2 && s.top >= 0 && s.bottom <= SHORT, s);
          await shot(`${tag}-shorter-${SHORT}-sheet`, SHORT);
          await app.run(`document.querySelector('.u-sheet.np-sh .u-sheet-x')?.click(); true`);
          await app.until(`!document.querySelector('.u-sheet.np-sh')`, 10_000);
        });
      }
      if (device === "phone") {
        await scene("the viewport said short of the screen", async () => {
          await app.run(`(${seen(height - 59)}, window.dispatchEvent(new Event('resize')), ${back})`);
          await wait(1_200);
          const f = await app.run(FIT);
          const s = await app.run(`[screen.width, screen.height]`);
          check(`${theme} said 59px short: the shell still fills the screen`, !f.appH && f.app.bottom === height && whole(f, height), { ...f, screen: s });
        });
        await scene("Home, with the dock", async () => {
          await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
          await app.until(`!!${DOCK}`, 10_000);
          await wait(600);
          const d = await app.run(DOCK);
          check(`${theme} Home: the dock whole on screen`, d.top > 0 && d.bottom <= height, d);
          await shot(`${tag}-home-dock`);
        });
      }
    }
  } catch (e) {
    missed.push(`${device}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

const failed = checks.filter((c) => c.startsWith("FAIL"));
const lines = [...failed, ...missed.map((m) => `MISSED ${m}`), ...checks.filter((c) => !c.startsWith("FAIL"))];
writeFileSync(join(out, before ? "notes-before.txt" : "notes.txt"), `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
console.log(`${taken} pictures in ${out}; ${checks.length - failed.length} checks passed, ${failed.length} failed, ${missed.length} missed`);
process.exit(failed.length || missed.length ? 1 : 0);
