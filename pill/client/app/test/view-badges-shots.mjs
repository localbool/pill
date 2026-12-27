// Pictures of Views' badges and icons of their own on the running app and a real hub, for looking at by eye: the
// project's sidebar (a count, a quiet total, an icon alone, an icon with a count, a brand, an SVG), All views (a
// picture too), Rename's three kinds of icon, a View open with its badge gone down by one, the menu between Views and a
// View a thread suggested. Desktop 1440x900 (a mouse), Tablet 834x1194 and Phone 390x844 (a finger), Dark and Light,
// and the sidebar in High Contrast and right to left. Not a test: a state that does not open is still shot and named.
//
//   CHROME=… node test/view-badges-shots.mjs --out <folder> [--devices desktop,phone] [--modes dark] [--surfaces index]

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";
import { OWN_SVG, seedBadges } from "./view-badges-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arg = (name, fallback = "") => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const list = (name) => arg(name).split(",").map((x) => x.trim()).filter(Boolean);
const pick = (all, names) => (names.length ? all.filter((x) => names.includes(x.name)) : all);
const out = resolve(arg("out", "view-badges-shots"));
mkdirSync(out, { recursive: true });
const DEVICES = pick(
  [
    { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
    { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
    { name: "phone", width: 390, height: 844, touch: true, mobile: true },
  ],
  list("devices"),
);
const MODES = pick([{ name: "dark" }, { name: "light" }], list("modes"));
const ONLY = list("surfaces");

process.env.PILL_DEMO_HUB_ENV ??= J({ PILL_HUB_REDPILL: "1" });
const app = await openApp({ width: 1440, height: 900, realistic: true, room: 40 });
await app.listen();
const manifest = [];
try {
  const w = seedBadges(app.hub);
  const title = "Triage the December backlog";
  try {
    cmd(app.hub, "thread.create", { project: w.project, title, harness: "claude-code" });
    const thread = rows(app.hub, "thread").find((t) => t.title === title).id;
    cmd(app.hub, "sidebar_page.upsert", { slug: "linear-triage", title: "Linear triage", icon: "kanban", custom_icon: { kind: "brand", brand: "linear" }, status: "draft", html: '<main class="u-page"><h2>Triage</h2></main><script>pill.ready();</script>' }, thread);
    w.thread = thread;
  } catch (e) {
    w.said.push(`suggest: ${String(e?.message ?? e).slice(0, 300)}`);
  }
  console.log(`seeded ${J({ project: w.project, said: w.said })}`);
  await sleep(1500);
  const go = (screen, project = w.project) => app.run(`(__pill.go({ project: ${J(project)}, screen: ${J(screen)} }), true)`);
  const shown = (sel, ms = 15_000) => app.until(`(() => { const e = document.querySelector(${J(sel)}); return !!e && e.getBoundingClientRect().height > 0; })()`, ms).then(() => true, () => false);
  const press = (name, within = "body") =>
    app.run(`(() => { const b = [...document.querySelectorAll(${J(`${within} button, ${within} [role=menuitem], ${within} [role=radio]`)})].filter((x) => x.getBoundingClientRect().height > 0).find((x) => (x.getAttribute("aria-label") ?? "").trim() === ${J(name)} || x.textContent.trim() === ${J(name)}); if (!b) return false; b.click(); return true; })()`);
  const fresh = async () => {
    for (const type of ["keyDown", "keyUp"]) await app.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await go({ kind: "none" }, null);
    await sleep(350);
  };
  const index = async () => {
    await fresh();
    await go({ kind: "views" });
    return (await shown(".vw-index .vw-open")) ? null : "All views did not open";
  };
  const rename = async (view, kind) => {
    const miss = await index();
    if (miss) return miss;
    if (!(await press(`Actions for ${view}`, ".vw-index"))) return "no row menu";
    if (!(await shown("[role=menuitem]", 5000)) || !(await press("Rename", "[role=menu]"))) return "no Rename";
    if (!(await shown(".vw-rename .vw-choice", 5000))) return "Rename has no choice of icon";
    if (kind && !(await press(kind, ".vw-choice-seg"))) return `no ${kind}`;
    await sleep(400);
    return null;
  };
  const view = async (slug) => {
    await fresh();
    await go({ kind: "view", slug });
    const ok = await shown('.vw-stage[data-state="ready"]', 20_000);
    await sleep(1500);
    return ok ? null : `${slug} was not ready`;
  };
  const reset = () => {
    const id = w.id("open-prs");
    cmd(app.hub, "sidebar_page.badge_set", { page: id, badge: { count: 4, label: "Pull requests to decide" } });
  };
  const SURFACES = [
    {
      name: "sidebar",
      open: async (device) => {
        reset();
        await fresh();
        await go(device.name === "phone" ? { kind: "none" } : { kind: "views" });
        const ok = await shown(".col li.vw-li > .vw-row .vw-badge");
        await app.run(`(document.querySelector('.col li.vw-li')?.scrollIntoView({ block: "center" }), true)`);
        return ok ? null : "no badge in the column";
      },
    },
    { name: "index", open: () => (reset(), index()) },
    { name: "rename-icons", open: () => rename("Budget", "Icons") },
    { name: "rename-brands", open: () => rename("Open PRs", null) },
    {
      name: "rename-brands-found",
      open: async () => {
        const miss = await rename("Budget", "Brands");
        if (miss) return miss;
        await app.run(`(() => { const i = document.querySelector('.vw-choice .u-search-in'); i.value = "s"; i.dispatchEvent(new InputEvent("input", { bubbles: true })); return true; })()`);
        return null;
      },
    },
    { name: "rename-custom-none", open: () => rename("Budget", "Custom") },
    { name: "rename-custom-svg", open: () => rename("Growth", null) },
    {
      name: "rename-custom-refused",
      open: async () => {
        const miss = await rename("Budget", "Custom");
        if (miss) return miss;
        await app.run(`(() => { const i = document.querySelector('.vw-rename input[type=file]'); const d = new DataTransfer(); d.items.add(new File([${J(OWN_SVG.replace("<path", "<image/><path"))}], "a.svg", { type: "image/svg+xml" })); i.files = d.files; i.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
        return (await shown(".vw-own-why", 5000)) ? null : "not refused";
      },
    },
    { name: "view-open", open: () => (reset(), view("open-prs")) },
    {
      name: "view-switch",
      open: async () => {
        const miss = await view("open-prs");
        if (miss) return miss;
        if (!(await press("Switch view"))) return "no way to another view";
        return (await shown("[role=menuitem]", 5000)) ? null : "no menu";
      },
    },
    {
      name: "thread-draft",
      open: async () => {
        if (!w.thread) return "no thread";
        await fresh();
        await go({ kind: "thread", id: w.thread });
        const ok = await shown(".vwd", 20_000);
        await app.run(`(document.querySelector(".vwd")?.scrollIntoView({ block: "center" }), true)`);
        return ok ? null : "no suggestion";
      },
    },
  ];
  const facts = () =>
    app.run(`(() => {
      const r1 = (n) => Math.round(n * 10) / 10;
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < innerHeight; };
      const col = [...document.querySelectorAll('.col li > button.row.nvw')].filter(vis).map((b) => ({ n: b.querySelector('.one').textContent.slice(0, 18), icon: r1(b.querySelector('.nvi').getBoundingClientRect().left), name: r1(b.querySelector('.one').getBoundingClientRect().left), end: b.querySelector(':scope > :is(.np, .rc)') ? r1(b.querySelector(':scope > :is(.np, .rc)').getBoundingClientRect().right) : null, h: r1(b.getBoundingClientRect().height) }));
      const finger = matchMedia("(pointer: coarse)").matches;
      const small = finger ? [...document.querySelectorAll('.vw-sheet button, .vw-sheet input:not([hidden]), .vw-index button, .col li.vw-li > button')].filter(vis).map((e) => { const r = e.getBoundingClientRect(); return [Math.round(Math.min(r.width, r.height)), (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24)]; }).filter(([n]) => n < 44).slice(0, 8) : [];
      const sheet = document.querySelector('.vw-sheet');
      return { col, small, sheetH: sheet ? Math.round(sheet.getBoundingClientRect().height) : null, overflowX: Math.max(0, document.documentElement.scrollWidth - innerWidth) };
    })()`);
  const shoot = async (name, device, mode, missing) => {
    const file = `${name}-${device}-${mode}.png`;
    const f = await facts().catch((e) => ({ error: String(e?.message ?? e).slice(0, 200) }));
    await app.shot(join(out, file));
    manifest.push({ file, missing, facts: f });
    console.log(`${missing ? "MISSING" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} ${J(f)}`);
  };
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(600);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col, .vw-host, .main')", 30_000);
    await sleep(600);
  };
  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 0, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.name)}), true)`);
      await reload();
      for (const s of SURFACES) {
        if (ONLY.length && !ONLY.includes(s.name)) continue;
        const missing = await Promise.resolve(s.open(device)).catch((e) => `failed: ${String(e?.message ?? e).slice(0, 300)}`);
        await sleep(450);
        await shoot(s.name, device.name, mode.name, missing ?? null);
      }
      if (device.name !== "desktop" || (ONLY.length && !ONLY.includes("extremes"))) continue;
      // Under the pointer: a badge stays where it stood, and the row's icon takes its full ink.
      if (!(await index())) {
        const at = await app.run(`(() => { const r = document.querySelector('.vw-index .vw-open').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at[0], y: at[1] });
        await sleep(300);
        await shoot("index-hover", device.name, mode.name, null);
        await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 2, y: 2 });
      }
      const side = SURFACES[0];
      await app.send("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }, { name: "prefers-color-scheme", value: mode.name }] });
      await shoot("sidebar-contrast", device.name, mode.name, (await side.open(device)) ?? null);
      await app.send("Emulation.setEmulatedMedia", { features: [] });
      await app.run(`(document.documentElement.dir = "rtl", true)`);
      await sleep(300);
      await shoot("sidebar-rtl", device.name, mode.name, null);
      await app.run(`(document.documentElement.removeAttribute("dir"), true)`);
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), J(manifest, null, 1));
  await app.close();
}
console.log(`${manifest.length} pictures in ${out}; ${manifest.filter((m) => m.missing).length} with something missing`);
process.exit(0);
