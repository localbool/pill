// A sheet open and a failed toast, on a member's own theme whose ground is the other tone than its mode's name, on the
// real app over the demo's hub: a dark ground for Light (#10141F) and a light one for Dark (#FBF7EF); desktop (1440x900, a
// mouse), tablet (834x1194) and phone (390x844, a finger). Pill Default's two modes are drawn beside them to compare.
//   sheet     New project open: its scrim, as painted, dims the page, what falls under it is dark, and it has a lit edge on
//             a dark page alone.
//   toast     a failure at rest on the page: its icon is the theme's fault, a red that reads on every surface.
//   both      the toast over the sheet.
//   confirm   a server's Disconnect in Settings, Places (the shared Confirm): dimmed by `--u-scrim`, its edge as the sheet's.
//   search    Search open: dimmed by `--u-scrim`.
// Writes a PNG a frame and an audit to <out>, and fails on any miss.
//   node test/appearance-inverted-tone-shots.mjs [out dir]     (a release pill-hub and stand-in node built, CHROME set)
// The edges and those two backdrops go by `data-ground` on the root (itm_01MAZAEGRRX128SWP8Y0EG31TW): they miss without it.
// APPEARANCE_SHOTS=desktop,tablet,phone picks the frames. TOAST_CARD=1 also holds the icon to 4.5:1 on the toast's own
// card, which takes the palette's surfaces only once itm_01MAZAEGRRX128SWP8Y0EG31TW has landed.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp, rows } from "./browser.mjs";
import { HUB } from "./deliverables-seed.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

process.env.PILL_DEMO_HUB_ENV = JSON.stringify({ PILL_HUB_FEATURES: "appearance_customization" });
const J = JSON.stringify;
const out = process.argv[2] ?? "/tmp/appearance-inverted-tone";
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAMES = { desktop: [1440, 900, false], tablet: [834, 1194, true], phone: [390, 844, true] };
const FINGER = [["pointer", "coarse"], ["hover", "none"], ["any-pointer", "coarse"], ["any-hover", "none"]].map(([name, value]) => ({ name, value }));
const only = (process.env.APPEARANCE_SHOTS ?? "desktop,tablet,phone").split(",").filter((f) => FRAMES[f]);

const NIGHT = { ground: "#10141F", panel: "#181D2B", control: "#252C3F", text: "#E6EAF4", text_muted: "#A3ACC2" };
const DAY = { ground: "#FBF7EF", panel: "#EFE8DA", control: "#E0D6C2", text: "#2B2419", text_muted: "#5F5545" };
const NONE = { theme: null, accent: null, custom_themes: null };
const own = (id, name, c) => ({ ...NONE, theme: `custom:${id}`, custom_themes: [{ id, name, base: "pill", dark: c, light: c }] });
// Each look: its name, the mode, the choices, its ground, whether that ground is dark, and whether its mode's name says so.
const LOOKS = [
  ["dark-ground-in-light", "light", own("night", "Night both ways", NIGHT), "#10141F", true, false],
  ["light-ground-in-dark", "dark", own("day", "Day both ways", DAY), "#FBF7EF", false, false],
  ["pill-light", "light", NONE, "#F4F4F1", false, true],
  ["pill-dark", "dark", NONE, "#121311", true, true],
];
const FAIL = { id: "shot-fail", text: "Couldn't upload report.pdf", subtitle: "The machine went away before it finished.", tone: "fault", duration: 600_000 };

// Colors as the page paints them, read through a canvas: whatever a style is written in, four bytes come back.
const LIB = `const cv = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const px = (...cs) => { cv.clearRect(0, 0, 1, 1); for (const c of cs) { cv.fillStyle = '#000'; cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); } return [...cv.getImageData(0, 0, 1, 1).data]; };
  const lin = (v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)]; return +((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)).toFixed(2); };
  const root = getComputedStyle(document.documentElement);
  const role = (n) => { const e = document.createElement('i'); e.style.color = 'var(--u-' + n + ')'; document.body.append(e); const c = getComputedStyle(e).color; e.remove(); return c; };`;
// The inset layers of a shadow that draw something: a lit edge. One of no size, or of no color, is none.
const EDGE = `const layers = (shadow) => shadow.split(/,(?![^(]*\\))/).map((l) => l.trim());
  const colorOf = (l) => l.match(/(?:rgba?|color|oklab|oklch)\\([^)]*\\)/)?.[0] ?? 'transparent';
  const edge = (shadow) => layers(shadow).filter((l) => /\\binset\\b/.test(l) && px(colorOf(l))[3] > 0 && (l.replace(colorOf(l), '').match(/-?[\\d.]+(?=px)/g) ?? []).some((n) => +n !== 0));`;
const SHEET = `(() => { ${LIB} ${EDGE}
  const scrim = [...document.querySelectorAll('.u-scrim')].find((e) => e.getBoundingClientRect().width > 0), sheet = document.querySelector('.u-sheet.np-sh');
  if (!scrim || !sheet) return null;
  const wash = getComputedStyle(scrim).backgroundColor, shadow = getComputedStyle(sheet).boxShadow, r = scrim.getBoundingClientRect();
  // What falls outside the sheet alone: an inset layer is its own lit edge. A phone's sheet stands on the foot, with none.
  const falls = shadow.split(/,(?![^(]*\\))/).filter((l) => !/\\binset\\b/.test(l)).flatMap((l) => l.match(/(?:rgba?|color)\\([^)]*\\)/g) ?? []).map((c) => px(c));
  const dims = Object.fromEntries(['ground', 'panel'].map((n) => [n, { from: px(role(n)), to: px(role(n), wash) }]));
  return { ground: root.getPropertyValue('--u-ground').trim(), wash, shadow, covers: r.width >= innerWidth && r.height >= innerHeight, edge: edge(shadow), falls: falls.length, dark: falls.filter((c) => c[3] > 0).every((c) => lum(c) < 0.02), dims, dimmed: Object.values(dims).every((d) => lum(d.to) < lum(d.from)) };
})()`;
const TOAST = `(() => { ${LIB}
  const card = document.querySelector('.u-toast-card[data-tone="fault"]'), icon = card?.querySelector('.u-toast-ic');
  if (!icon) return null;
  const ink = getComputedStyle(icon).stroke, c = px(ink), fault = px(role('fault'));
  return { ground: root.getPropertyValue('--u-ground').trim(), ink, isFault: c.join() === fault.join(), red: c[0] - Math.max(c[1], c[2]), on: Object.fromEntries(['ground', 'panel', 'control', 'float'].map((n) => [n, ratio(c, px(role(n)))])), card: ratio(c, px(role('ground'), getComputedStyle(card).backgroundColor)) };
})()`;
// What stands over the page, and what dims the page behind it: the shared Confirm (settings/Overlay.tsx), and Search.
const OVER = (win, back) => `(() => { ${LIB} ${EDGE}
  const w = document.querySelector(${J(win)}), b = [...document.querySelectorAll(${J(back)})].find((e) => e.getBoundingClientRect().width > 0);
  if (!w || !b) return null;
  const s = getComputedStyle(b), r = b.getBoundingClientRect(), wash = s.backgroundColor, shadow = getComputedStyle(w).boxShadow;
  const from = px(role('ground')), to = px(role('ground'), wash);
  return { ground: root.getPropertyValue('--u-ground').trim(), wash, scrim: role('scrim'), isScrim: px(wash).join() === px(role('scrim')).join(), filter: s.backdropFilter, opacity: s.opacity, covers: r.width >= innerWidth && r.height >= innerHeight, from, to, dimmed: lum(to) < lum(from), shadow, edge: edge(shadow) };
})()`;
const CONFIRM = OVER(".pcf", ".pdk");
const SEARCH = OVER(".srw :is(.pal, .srp)", ".srw .veil");
/** Open, and done coming in: nothing of it still moves. */
const SETTLED = (win, back) => `(() => { const all = [document.querySelector(${J(win)}), document.querySelector(${J(back)})]; return all.every((e) => e && !e.matches('[data-starting-style],[data-ending-style]') && e.getAnimations({ subtree: true }).every((a) => a.playState !== 'running')); })()`;
const STILL = `(() => { const els = [...document.querySelectorAll('.u-toasts .u-toast-item')]; return els.length === 1 && els.every((e) => !e.dataset.entering && !e.getAnimations({ subtree: true }).length); })()`;

const NODE = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/examples/stand_in_node");
const SERVER = "web-prod-1";
/**
 * A server an agent attached, so that Settings, Places has one to disconnect (as amn3-visual-qa.mjs makes its own): a
 * project and its thread, Hetzner Cloud signed in, the thread's ask, the member's yes, and a stand-in joining with the token.
 */
async function attachServer(hub, kids) {
  const cmd = (name, args, ...more) => {
    try {
      return JSON.parse(execFileSync(HUB, ["cmd", name, J(args), ...more, "--data", hub], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 }));
    } catch (e) {
      throw new Error(`${name}: ${`${e.stdout ?? ""}${e.stderr ?? ""}`.slice(0, 600) || e.message}`);
    }
  };
  const said = (o) => o?.result?.output ?? o?.output;
  const idIn = (o, prefix) => J(o).match(new RegExp(`"(${prefix}_[0-9A-HJKMNP-TV-Z]{26})"`))?.[1];
  const project = idIn(cmd("project.create", { name: "Storefront" }), "prj");
  const thread = idIn(cmd("thread.create", { title: "Provision the storefront servers", project, harness: "claude-code" }), "thr");
  cmd("integration.connect", { integration_id: "hetzner-cloud" });
  cmd("integration.profile_add", { integration_id: "hetzner-cloud", name: "Work" });
  const { refused } = signInSeeded(HUB, hub);
  if (refused.length) throw new Error(`sign in: ${J(refused)}`);
  const asked = said(cmd("agent_node.attach", { integration_id: "hetzner-cloud", profile: "work", label: SERVER, purpose: "Serve the storefront", transport: "outbound_join", host_display: "203.0.113.7", external_id: "4712", persistent: true }, "--as-thread-id", thread));
  const token = asked?.token ?? said(cmd("ask.answer", { ask: asked?.ask?.id, part: asked?.ask?.parts?.[0]?.id, value: { kind: "yes" } }))?.token;
  if (!token) throw new Error(`${SERVER}: no token: ${J(asked).slice(0, 600)}`);
  const id = `nod_01JD${Array.from({ length: 22 }, () => "0123456789ABCDEFGHJKMNPQRSTVWXYZ"[Math.floor(Math.random() * 32)]).join("")}`;
  kids.push(spawn(NODE, ["--hub", readFileSync(join(hub, "nodes.addr"), "utf8").trim(), "--node", id, "--key", `${"k".repeat(24)}${id.slice(-16)}`, "--join", token, "--machine", "cx32", "--os", "Ubuntu 24.04"], { stdio: ["pipe", "ignore", "ignore"] }));
  for (let i = 0; i < 100; i++) {
    const n = rows(hub, "node").find((x) => x.agent_managed?.label === SERVER && !x.revoked);
    if (n) return n.agent_managed.integration_id ?? "hetzner-cloud";
    await wait(200);
  }
  throw new Error(`${SERVER}: never joined`);
}

const audit = [];
for (const frame of only) {
  const [width, height, touch] = FRAMES[frame];
  const app = await openApp({ width, height, hover: !touch });
  const kids = [];
  try {
    if (touch) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: FINGER });
    }
    await app.until("typeof __pillAppearance !== 'undefined' && __pillAppearance.offered() === true && !!document.querySelector('.scr')", 45_000);
    const integration = await attachServer(app.hub, kids);
    for (const [name, theme, patch, ground, dark, named] of LOOKS) {
      const row = (part, saw, misses) => {
        audit.push({ frame, name, part, misses, saw });
        console.log(`${misses.length ? "MISS" : "ok  "} ${frame} ${name} ${part}${misses.length ? ` ${J(misses)} ${J(saw)}` : ""}`);
      };
      const drawn = (saw, misses) => void (saw && saw.ground.toUpperCase() !== ground && misses.push(`the theme is not drawn: ${saw.ground}`));
      // Pill's own dark sheet is held by a lit edge, its light one by its shadow alone: so is a theme's, by its page.
      const edged = (saw, misses) => void (saw && !!saw.edge.length !== dark && misses.push(dark ? `no lit edge on a dark page: ${saw.shadow}` : `a lit edge on a light page: ${saw.edge}`));
      await app.run(`(localStorage.setItem('pill.theme', ${J(theme)}), dispatchEvent(new StorageEvent('storage', { key: 'pill.theme', newValue: ${J(theme)}, storageArea: localStorage })), true)`);
      await app.run(`__pillAppearance.changeAppearance(${J(patch)}).then(() => true)`);
      await app.run(`(window.__pill.toasts.dismissAll(), __pill.go({ project: null, screen: { kind: "none" } }), true)`);
      await app.until("!document.querySelector('.u-toasts .u-toast-item') && !document.querySelector('.u-sheet.np-sh')", 8_000);
      await wait(600);

      await app.run(`(__pill.toast(${J(FAIL)}), true)`);
      await app.until(STILL, 10_000);
      await wait(300);
      const toast = await app.run(TOAST);
      const off = toast ? [] : ["no failed toast"];
      drawn(toast, off);
      if (toast && !toast.isFault) off.push(`the icon is ${toast.ink}, not the fault`);
      if (toast && toast.red < 60) off.push(`the icon is not red: ${toast.ink}`);
      for (const [on, r] of Object.entries(toast?.on ?? {})) if (r < 4.5) off.push(`the icon on ${on}: ${r}`);
      if (process.env.TOAST_CARD === "1" && toast && toast.card < 4.5) off.push(`the icon on its card: ${toast.card}`);
      row("toast", toast, off);
      await app.shot(`${out}/${frame}-${name}-toast.png`);

      await app.run(`(window.__pill.toasts.dismissAll(), location.hash = '#/settings/projects/add', true)`);
      await app.until("!!document.querySelector('.u-sheet.np-sh') && !document.querySelector('.u-toasts .u-toast-item')", 15_000);
      await wait(700);
      const sheet = await app.run(SHEET);
      const bad = sheet ? [] : ["no sheet with a scrim"];
      drawn(sheet, bad);
      if (sheet && !sheet.covers) bad.push("the scrim does not cover the page");
      if (sheet && !sheet.dimmed) bad.push(`the scrim does not dim the page: ${sheet.wash}`);
      if (sheet && !sheet.falls && frame !== "phone") bad.push("nothing falls under the sheet");
      edged(sheet, bad);
      if (sheet && !sheet.dark) bad.push(`the shadow is not dark: ${sheet.shadow}`);
      row("sheet", sheet, bad);
      await app.shot(`${out}/${frame}-${name}-sheet.png`);
      await app.run(`(__pill.toast(${J(FAIL)}), true)`);
      await app.until(STILL, 10_000);
      await wait(300);
      await app.shot(`${out}/${frame}-${name}-both.png`);
      await app.run(`(window.__pill.toasts.dismissAll(), document.querySelector('.u-sheet.np-sh .u-sheet-x')?.click(), true)`);
      await wait(500);

      // Pill's own two keep the washes they had (places.css, app.css): only a theme of the other tone takes `--u-scrim`.
      const over = (saw, what) => {
        const misses = saw ? [] : [`no ${what} with a backdrop`];
        drawn(saw, misses);
        if (saw && !saw.covers) misses.push("the backdrop does not cover the page");
        if (saw && !named && !(saw.isScrim && saw.opacity === "1" && saw.filter === "none")) misses.push(`the backdrop is not --u-scrim: ${saw.wash}, ${saw.opacity}, ${saw.filter}; ${saw.scrim}`);
        if (saw && !named && !saw.dimmed) misses.push(`the backdrop does not dim the page: ${saw.wash}`);
        return misses;
      };
      await app.run(`(__pill.go({ project: null, screen: { kind: "settings-page", area: "places", path: ["sandboxes", "managed", ${J(integration)}] } }), true)`);
      const press = `[...document.querySelectorAll('.us-page .amn-srv button')].find((b) => b.getAttribute('aria-label') === ${J(`Disconnect ${SERVER}`)})`;
      await app.until(`!!${press}`, 20_000);
      await app.run(`(${press}.scrollIntoView({ block: 'center' }), ${press}.click(), true)`);
      await app.until(SETTLED(".pcf", ".pdk"), 10_000);
      await wait(300);
      const confirm = await app.run(CONFIRM);
      const unlike = over(confirm, "Confirm");
      edged(confirm, unlike);
      row("confirm", confirm, unlike);
      await app.shot(`${out}/${frame}-${name}-confirm.png`);
      await app.run(`(document.querySelector('.pcf [data-cancel]').click(), true)`);
      await app.until("!document.querySelector('.pcf')", 10_000);

      await app.run(`(__pill.go({ project: null, screen: { kind: "none" } }), true)`);
      await wait(400);
      for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 2 });
      await app.until(SETTLED(".srw :is(.pal, .srp)", ".srw .veil"), 10_000);
      await wait(300);
      const search = await app.run(SEARCH);
      row("search", search, over(search, "Search"));
      await app.shot(`${out}/${frame}-${name}-search.png`);
      for (const type of ["rawKeyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await app.until("!document.querySelector('.srw .pcm')", 10_000);
    }
  } finally {
    for (const k of kids) k.kill("SIGTERM");
    await app.close();
  }
}
writeFileSync(`${out}/audit-${only.join("-")}.json`, J(audit, null, 2));
const missed = audit.filter((r) => r.misses.length).length;
console.log(`${audit.length} checks, ${missed} with a miss`);
process.exit(missed || !only.length || audit.length !== only.length * LOOKS.length * 4 ? 1 : 0);
