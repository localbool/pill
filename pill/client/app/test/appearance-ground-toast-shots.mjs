// The toasts' deck and the pill.dev wordmark on palettes that are not Pill Default, on the real app over the demo's hub:
// desktop (1440x900, a mouse), tablet (834x1194) and phone (390x844, a finger), Dark and Light.
//   deck      three toasts at rest on Catppuccin, Gruvbox and Pill Default: each card's color is held to its palette's
//             own surfaces.
//   wordmark  a member's own theme with a dark ground for both halves, and one with a light ground for both: the drawing
//             shown is held to the ground, in the sidebar and (the app's own sheets, a copy of the lockup) in each other
//             place one stands.
// Writes a PNG a frame, a sheet of the toasts' corners and an audit to <out>, and fails on any miss.
//   node test/appearance-ground-toast-shots.mjs [out dir]     (a release pill-hub built, CHROME set)
// APPEARANCE_SHOTS=desktop,tablet,phone picks the frames.
import { mkdirSync, writeFileSync } from "node:fs";
import { openApp } from "./browser.mjs";

process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: "appearance_customization" });
const J = JSON.stringify;
const out = process.argv[2] ?? "/tmp/appearance-ground-toast";
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAMES = { desktop: [1440, 900, false], tablet: [834, 1194, true], phone: [390, 844, true] };
const FINGER = [["pointer", "coarse"], ["hover", "none"], ["any-pointer", "coarse"], ["any-hover", "none"]].map(([name, value]) => ({ name, value }));
const only = (process.env.APPEARANCE_SHOTS ?? "desktop,tablet,phone").split(",").filter((f) => FRAMES[f]);

const NIGHT = { ground: "#10141F", panel: "#181D2B", control: "#252C3F", text: "#E6EAF4", text_muted: "#A3ACC2" };
const DAY = { ground: "#FBF7EF", panel: "#EFE8DA", control: "#E0D6C2", text: "#2B2419", text_muted: "#5F5545" };
const own = (id, name, c) => ({ theme: `custom:${id}`, custom_themes: [{ id, name, base: "pill", dark: c, light: c }] });
const NONE = { theme: null, accent: null, custom_themes: null };
const DECKS = [["pill", NONE], ["catppuccin", { ...NONE, theme: "catppuccin" }], ["gruvbox", { ...NONE, theme: "gruvbox" }]];
const MARKS = [["own-dark-ground", { ...NONE, ...own("night", "Night both ways", NIGHT) }, "ink"], ["own-light-ground", { ...NONE, ...own("day", "Day both ways", DAY) }, "paper"]];
const TOASTS = [
  { id: "shot-undo", text: "Approved “Ship the toast deck”", icon: "i-ask", duration: 600_000 },
  { id: "shot-copy", text: "Thread ID copied", icon: "i-copy", duration: 600_000 },
  { id: "shot-fail", text: "Couldn't upload report.pdf", subtitle: "The machine went away before it finished.", tone: "fault", duration: 600_000 },
];

// Each card as painted, against what its palette's roles come to: painted too, so both are read the same way.
const DECK = `(() => {
  const host = document.querySelector('.u-toasts'), light = document.documentElement.dataset.mode === 'paper';
  const paint = (v) => { const e = document.createElement('i'); e.style.background = v; host.append(e); const c = getComputedStyle(e).backgroundColor; e.remove(); return c; };
  const mix = (a, n, b) => paint('color-mix(in srgb, var(--u-' + a + ') ' + n + '%, var(--u-' + b + '))');
  const want = light ? [paint('var(--u-ground)'), mix('ground', 50, 'panel'), paint('var(--u-panel)')] : [mix('panel', 60, 'float'), paint('var(--u-panel)'), mix('ground', 45, 'panel')];
  const got = [0, 1, 2].map((i) => { const c = document.querySelector('.u-toast-item[data-index="' + i + '"] .u-toast-card'); return c && getComputedStyle(c).backgroundColor; });
  return { want, got, root: getComputedStyle(document.documentElement).getPropertyValue('--u-ground').trim(), expanded: document.querySelector('.u-toast-stack')?.dataset.expanded };
})()`;
const STILL = `(() => { const els = [...document.querySelectorAll('.u-toasts .u-toast-item')]; return els.length === 3 && els.every((e) => !e.dataset.entering && !e.getAnimations({ subtree: true }).length); })()`;
// Which drawing each lockup shows: "ink" (the first), "paper" (the last), or what else.
const MARK = `(() => {
  const which = (w) => [...w.querySelectorAll(':scope > svg')].map((s, i) => getComputedStyle(s).display !== 'none' && ['ink', 'paper'][i]).filter(Boolean).join('+') || 'none';
  const shown = [...document.querySelectorAll('.wmk')].filter((w) => w.getBoundingClientRect().width > 0 && w.checkVisibility());
  const src = document.querySelector('.wmk > svg').parentElement.innerHTML, mode = document.documentElement.dataset.mode;
  const PLACES = { signIn: ['scr pd gate si', 'gth'], lock: ['pd alk'], screenH: ['scr pd', 's10h'], screenE: ['scr pd', 's10e'], askCard: ['scr pd', 'th', 'ask'], guide: ['scr pd', 'onb', 'onb-logo'], setup: ['scr pd', 'onb ofl', 'onb-logo'], secret: ['vf-page pd', 'vf-foot'] };
  const places = {};
  for (const [name, path] of Object.entries(PLACES)) {
    const box = document.createElement('div');
    box.className = 'bd';
    box.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden';
    let at = box;
    for (const [i, c] of path.entries()) { const d = document.createElement('div'); d.className = c; if (!i) d.dataset.mode = mode; at.append(d); at = d; }
    const w = document.createElement('span');
    w.className = name === 'secret' ? 'wmk vf-wmk' : 'wmk';
    w.innerHTML = src;
    at.append(w);
    document.body.append(box);
    places[name] = which(w);
    box.remove();
  }
  return { mode, ground: document.documentElement.dataset.ground, real: shown.map(which), places };
})()`;

const audit = [];
const corners = [];
for (const frame of only) {
  const [width, height, touch] = FRAMES[frame];
  const app = await openApp({ width, height, hover: !touch });
  try {
    if (touch) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: FINGER });
    }
    await app.until("typeof __pillAppearance !== 'undefined' && __pillAppearance.offered() === true && !!document.querySelector('.scr')", 45_000);
    // The secret form's sheet comes late: the app's own, once it is asked for (design/late.ts).
    await app.until("[...document.styleSheets].some((s) => { try { return [...s.cssRules].some((r) => r.cssText.includes('.vf-wmk')); } catch { return false; } })", 20_000).catch(() => {});
    const look = async (theme, patch) => {
      await app.run(`(localStorage.setItem('pill.theme', ${J(theme)}), dispatchEvent(new StorageEvent('storage', { key: 'pill.theme', newValue: ${J(theme)}, storageArea: localStorage })), true)`);
      await app.run(`__pillAppearance.changeAppearance(${J(patch)}).then(() => true)`);
      await app.run(`(window.__pill.toasts.dismissAll(), __pill.go({ project: null, screen: { kind: "none" } }), true)`);
      await app.until("!document.querySelector('.u-toasts .u-toast-item')", 8_000);
      await wait(600);
    };
    const row = (name, theme, misses, saw) => {
      audit.push({ frame, theme, name, misses, saw });
      console.log(`${misses.length ? "MISS" : "ok  "} ${frame} ${theme} ${name}${misses.length ? ` ${J(misses)} ${J(saw)}` : ""}`);
    };
    for (const theme of ["dark", "light"]) {
      for (const [name, patch] of DECKS) {
        await look(theme, patch);
        for (const t of TOASTS) await app.run(`(__pill.toast(${J(t)}), true)`);
        await app.until(STILL, 10_000);
        await wait(300);
        const saw = await app.run(DECK);
        const misses = saw.got.flatMap((c, i) => (c === saw.want[i] ? [] : [`card ${i} is ${c}, not ${saw.want[i]}`]));
        if (saw.expanded !== "0") misses.push("the deck is not at rest");
        if (new Set(saw.got).size !== 3) misses.push("the cards do not step");
        if (name !== "pill" && saw.root.toLowerCase() === (theme === "dark" ? "#121311" : "#f4f4f1")) misses.push("the palette is not drawn");
        row(`toasts-${name}`, theme, misses, saw);
        await app.shot(`${out}/${frame}-${theme}-toasts-${name}.png`);
        const w = Math.min(width, 460);
        const crop = await app.send("Page.captureScreenshot", { format: "png", clip: { x: width - w, y: 0, width: w, height: 190, scale: 1 } });
        corners.push({ label: `${frame} ${theme} ${name}`, png: crop.data });
      }
      for (const [name, patch, tone] of MARKS) {
        await look(theme, patch);
        const saw = await app.run(MARK);
        const misses = [];
        if (saw.ground !== tone) misses.push(`the root says ${saw.ground}`);
        if (!saw.real.length || saw.real.some((x) => x !== tone)) misses.push(`on screen: ${saw.real.join() || "no wordmark"}`);
        for (const [place, x] of Object.entries(saw.places)) if (x !== tone) misses.push(`${place}: ${x}`);
        row(name, theme, misses, saw);
        await app.shot(`${out}/${frame}-${theme}-${name}.png`);
      }
    }
    // One sheet of the corners, three palettes across, Dark over Light.
    const mine = corners.splice(0);
    const figs = mine.map((s) => `<figure><img src="data:image/png;base64,${s.png}"><figcaption>${s.label}</figcaption></figure>`).join("");
    await app.send("Emulation.setDeviceMetricsOverride", { width: 1480, height: 900, deviceScaleFactor: 1, mobile: false });
    await app.run(`(() => { document.open(); document.write(${J(`<!doctype html><style>body{margin:0;padding:12px;background:#777;font:12px/16px system-ui;display:grid;grid-template-columns:repeat(3,auto);gap:12px;width:max-content}figure{margin:0}img{display:block;zoom:.5}</style>${figs}`)}); document.close(); return true; })()`);
    await wait(500);
    await app.shot(`${out}/${frame}-toasts-sheet.png`);
  } finally {
    await app.close();
  }
}
writeFileSync(`${out}/audit-${only.join("-")}.json`, J(audit, null, 2));
const missed = audit.filter((r) => r.misses.length).length;
console.log(`${audit.length} frames, ${missed} with a miss`);
process.exit(missed || !only.length || audit.length !== only.length * 10 ? 1 : 0);
