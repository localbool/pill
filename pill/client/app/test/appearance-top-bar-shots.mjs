// The bar over the page (an iPad's or a phone's status bar over a home-screen app, a PWA's title bar) in the palette's
// ground, on the real app over the demo's hub: desktop (1440x900, a mouse), tablet (834x1194) and phone (390x844, a
// finger), Dark and Light, Pill Default and Catppuccin. What a browser draws that bar from is read back from the page
// (one theme-color, the root's and the body's color), after a palette is chosen and through a reload, where nothing may
// be another ground on the way. Writes a PNG a frame and an audit to <out>, and fails on any miss.
//   node test/appearance-top-bar-shots.mjs [out dir]     (a release pill-hub built, CHROME set)
// APPEARANCE_SHOTS=desktop,tablet,phone picks the frames, so each can run beside the others.
import { mkdirSync, writeFileSync } from "node:fs";
import { openApp } from "./browser.mjs";

process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: "appearance_customization" });
const J = JSON.stringify;
const out = process.argv[2] ?? "/tmp/appearance-top-bar";
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAMES = { desktop: [1440, 900, false], tablet: [834, 1194, true], phone: [390, 844, true] };
const FINGER = [["pointer", "coarse"], ["hover", "none"], ["any-pointer", "coarse"], ["any-hover", "none"]].map(([name, value]) => ({ name, value }));
const GROUND = { pill: { dark: "#121311", light: "#f4f4f1" }, catppuccin: { dark: "#1e1e2e", light: "#eff1f5" } };
const only = (process.env.APPEARANCE_SHOTS ?? "desktop,tablet,phone").split(",").filter((f) => FRAMES[f]);
const audit = [];

const hex = `((c) => '#' + c.match(/\\d+/g).slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join(''))`;
const READ = `(() => {
  const hex = ${hex}, of = (e) => hex(getComputedStyle(e).backgroundColor);
  return { metas: [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.content.toLowerCase()), root: of(document.documentElement), body: of(document.body), said: [document.documentElement, document.body].map((e) => e.style.backgroundColor && hex(e.style.backgroundColor)), ground: getComputedStyle(document.documentElement).getPropertyValue('--u-ground').trim().toLowerCase() };
})()`;
/** From before the page's own scripts: every color the root is given, and every theme-color put on the page. */
const WATCH = `(() => {
  const seen = (window.__bar = { root: [], metas: [] });
  const add = (list, v) => v && list.at(-1) !== v && list.push(v);
  const look = () => { add(seen.root, document.documentElement?.style.backgroundColor); add(seen.metas, [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.content.toLowerCase()).join()); };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'content'] });
})()`;

for (const [frame, [width, height, touch]] of only.map((f) => [f, FRAMES[f]])) {
  const app = await openApp({ width, height, hover: !touch });
  try {
    if (touch) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: FINGER });
    }
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: WATCH });
    const ready = () => app.until("typeof __pillAppearance !== 'undefined' && __pillAppearance.offered() === true && !!document.querySelector('.scr')", 45_000);
    await ready();
    for (const theme of ["dark", "light"])
      for (const palette of ["pill", "catppuccin"]) {
        const want = GROUND[palette][theme];
        const row = { frame, theme, palette, want, misses: [] };
        const check = (what, ok, saw) => ok || row.misses.push({ what, saw });
        const right = (at, r) => check(at, J(r.metas) === J([want]) && [r.root, r.body, ...r.said, r.ground].every((c) => c === want), r);
        await app.run(`(localStorage.setItem('pill.theme', ${J(theme)}), dispatchEvent(new StorageEvent('storage', { key: 'pill.theme', newValue: ${J(theme)}, storageArea: localStorage })), true)`);
        await app.run(`__pillAppearance.changeAppearance(${J({ theme: palette === "pill" ? null : palette })}).then(() => true)`);
        await app.run(`(location.hash = '#/settings/appearance', window.__pill.toasts.dismissAll(), true)`);
        await app.until("!!document.querySelector('.ap-grid')", 20_000);
        await wait(700);
        right("chosen live", (row.live = await app.run(READ)));
        await app.shot(`${out}/${frame}-${theme}-${palette}-appearance.png`);
        await app.run(`(location.hash = '#/', true)`);
        await app.send("Page.reload");
        await wait(300);
        await ready();
        await wait(900);
        right("after a reload", (row.reloaded = await app.run(READ)));
        row.seen = await app.run("window.__bar");
        const roots = await app.run(`window.__bar.root.map(${hex})`);
        check("the root is no other ground on the way", J(roots) === J([want]), roots);
        // index.html ships Dark's: the one the guard then replaces, before a frame is painted.
        const metas = row.seen.metas.filter((m, i) => !(i === 0 && m === "#121311"));
        check("nor is the theme-color", metas.every((m) => m === want || m === ""), row.seen.metas);
        await app.shot(`${out}/${frame}-${theme}-${palette}-home.png`);
        audit.push(row);
        console.log(`${row.misses.length ? "MISS" : "ok  "} ${frame} ${theme} ${palette} ${want}${row.misses.length ? ` ${J(row.misses)}` : ""}`);
      }
  } finally {
    await app.close();
  }
}
writeFileSync(`${out}/audit-${only.join("-")}.json`, JSON.stringify(audit, null, 2));
const missed = audit.filter((r) => r.misses.length).length;
console.log(`${audit.length} frames, ${missed} with a miss`);
process.exit(missed || !only.length || audit.length !== only.length * 4 ? 1 : 0);
