// Pictures of every surface sidebar-pinned Wiki docs touch (waves/active #30646, itm_01MA5M9ASNPB9XBBPZWMH2BWXF), for
// the 4-layer UI gate's Step 3 visual audit: the project's sidebar with a pinned Wiki doc inline after Roles among its
// Views and pinned Deliverables, the same row marked open while its doc is (the open-item invariant), a doc's More with
// "Pin to top of Wiki" and "Pin to sidebar" / "Unpin from sidebar", Rules' More (its sidebar pin free, "Unpin from
// top" off), an archived doc's More (no "Pin to sidebar"), All views counting the wiki docs with the doc's row and its
// menu, a pin's own address led on to its doc, and a thread's suggested pins (`draft-card-archived`: a live doc's with
// Pin to sidebar, an archived doc's with Dismiss and Open alone, full width on a phone). On a desktop (1440 by 900, a mouse), a tablet (834 by 1194, a
// finger) and a phone (390 by 844, a finger), in Dark and in Light. Not a test: a view that does not open is still
// shot, and named in manifest.json with what was missing.
//
//   CHROME=… [SHOT_DEVICES=desktop,phone] [SHOT_SURFACES=sidebar,wiki-more] node test/sidebar-wiki-pins-shots.mjs <folder>
//
// Besides each 2x PNG, a 1x WebP (`SHOT_IMG=1`: also printed as `IMG <name> <base64>`, kept in a job's output). Each picture's facts: the pinned rows in the column and the open one, the menu's
// items when one is open, the smallest finger target, any raw id or retired word on screen.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows } from "./deliverables-seed.mjs";
import { seedViews } from "./views-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "sidebar-wiki-pins-shots");
mkdirSync(out, { recursive: true });

const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false, mobile: false },
  { name: "tablet", width: 834, height: 1194, touch: true, mobile: false },
  { name: "phone", width: 390, height: 844, touch: true, mobile: true },
];
const only = (process.env.SHOT_DEVICES ?? "").split(",").map((x) => x.trim()).filter(Boolean);
if (only.length) DEVICES.splice(0, DEVICES.length, ...DEVICES.filter((d) => only.includes(d.name)));
const ONLY_SURFACES = (process.env.SHOT_SURFACES ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const MODES = [
  { name: "dark", theme: "dark" },
  { name: "light", theme: "light" },
];
const WEBP_Q = Number(process.env.SHOT_WEBP_Q ?? 80);

const manifest = [];
const app = await openApp({ width: 1440, height: 900 });
await app.listen();
try {
  const w = seedViews(app.hub);
  const project = w.project;
  const said = [...w.said];
  const step = (what, fn) => {
    try {
      return fn();
    } catch (e) {
      said.push(`${what}: ${String(e?.message ?? e).slice(0, 400)}`);
      return null;
    }
  };
  const doc = (slug) => rows(app.hub, "wiki_page").find((p) => p.project === project && p.slug === slug) ?? null;
  const pinRow = (wikiPage) => rows(app.hub, "sidebar_page").find((r) => r.wiki_page === wikiPage) ?? null;
  // The Wiki docs: one pinned (moved up to second on the sidebar), one pinned nowhere, Rules, and an archived one.
  for (const [slug, title, summary, body] of [
    ["ops/launch-runbook", "Launch runbook", "Steps for launch day", "## Before\n\n- Freeze the release branch\n- Warm the caches\n\n## On the day\n\n1. Flip the flag\n2. Watch the error rate\n"],
    ["decisions", "Decisions", "What we agreed", "## Pricing\n\nOne plan at launch.\n"],
    ["old-onboarding", "Old onboarding", "Replaced by the new guide", "The old steps.\n"],
  ])
    if (!doc(slug)) step(`write ${slug}`, () => cmd(app.hub, "wiki.write", { project, slug, title, summary, body }));
  const runbook = doc("ops/launch-runbook");
  if (runbook && !pinRow(runbook.id)) step("pin the runbook", () => cmd(app.hub, "sidebar_page.upsert", { wiki_page: runbook.id, project }));
  const pin = runbook ? pinRow(runbook.id) : null;
  const order = rows(app.hub, "sidebar_page").filter((r) => r.project === project && r.status === "pinned" && r.id !== pin?.id).sort((a, b) => (a.rank < b.rank ? -1 : 1));
  if (pin && order[1]) step("move the pin up", () => cmd(app.hub, "sidebar_page.update_meta", { page: pin.id, before: order[1].id }));
  if (doc("old-onboarding") && !doc("old-onboarding").archived) step("archive old-onboarding", () => cmd(app.hub, "wiki.archive", { project, slug: "old-onboarding" }));
  // A thread that suggested two pins: a live doc's, and one whose doc was archived since.
  const suggester = step("the suggesting thread", () => {
    const title = "Suggests docs";
    if (!rows(app.hub, "thread").some((t) => t.title === title)) cmd(app.hub, "thread.create", { project, title, harness: "claude-code" });
    return rows(app.hub, "thread").find((t) => t.title === title)?.id ?? null;
  });
  for (const [slug, title, summary, body] of [
    ["ops/release-checklist", "Release checklist", "What ships, in order", "## Gates\n\n- Review\n- Visual audit\n"],
    ["ops/legacy-rollout", "Legacy rollout plan", "The rollout before the new one", "The old rollout.\n"],
  ])
    if (!doc(slug)) step(`write ${slug}`, () => cmd(app.hub, "wiki.write", { project, slug, title, summary, body }));
  if (suggester)
    for (const slug of ["ops/release-checklist", "ops/legacy-rollout"]) {
      const d = doc(slug);
      if (d && !pinRow(d.id)) step(`suggest ${slug}`, () => cmd(app.hub, "sidebar_page.upsert", { wiki_page: d.id, status: "draft" }, suggester));
    }
  if (doc("ops/legacy-rollout") && !doc("ops/legacy-rollout").archived) step("archive ops/legacy-rollout", () => cmd(app.hub, "wiki.archive", { project, slug: "ops/legacy-rollout" }));
  console.log(`seeded ${J({ project, pin: pin?.slug ?? null, suggester, said })}`);
  await sleep(800);

  const go = (screen, p = project) => app.run(`(__pill.go({ project: ${J(p)}, screen: ${J(screen)} }), true)`);
  const shown = (sel, ms = 30_000) => app.until(`(() => { const e = document.querySelector(${J(sel)}); return !!e && e.getBoundingClientRect().height > 0; })()`, ms).then(() => true, () => false);
  const reload = async () => {
    await app.send("Page.reload", { ignoreCache: false });
    await sleep(500);
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await sleep(300);
  };
  const fresh = async () => {
    await go({ kind: "none" }, null);
    await sleep(250);
  };
  const onPhone = () => app.run(`matchMedia("(max-width: 600px)").matches`);
  /** A wiki doc open, its More open. */
  const docMore = async (slug) => {
    await fresh();
    await go({ kind: "wiki", slug });
    if (!(await shown("#wk-dt", 20_000))) return `${slug} did not open`;
    await sleep(500);
    await app.run(`document.querySelector('.wk .wk-bar .wk-more')?.click()`);
    return (await shown(".u-menu .u-menu-i", 8_000)) ? null : "no More menu";
  };

  const SURFACES = [
    {
      name: "sidebar",
      async open() {
        if (!pin) return `no wiki pin: ${said.join("; ")}`;
        await fresh();
        await go({ kind: "none" }, project);
        return (await shown(`.col li.vw-li > button.vw-row[data-view="${pin.id}"]`)) ? null : "no pinned wiki doc row in the column";
      },
    },
    {
      name: "sidebar-open-doc",
      async open() {
        if (!pin) return "no wiki pin";
        await fresh();
        await go({ kind: "wiki", slug: "ops/launch-runbook" });
        if (!(await shown("#wk-dt", 20_000))) return "the doc did not open";
        // A phone's column is its drawer, never on screen with a doc open (Back steps up the doc's sub-wikis to the
        // Wiki's list first): the doc is shot, and the facts say which nav rows are marked open, drawn or not.
        if (await onPhone()) return null;
        return (await shown(`.col li.vw-li > button.vw-row[data-view="${pin.id}"][aria-current=page]`, 8_000)) ? null : "the open doc's row is not marked in the column";
      },
    },
    { name: "wiki-more", open: () => docMore("ops/launch-runbook") },
    { name: "wiki-more-unpinned", open: () => docMore("decisions") },
    { name: "wiki-more-rules", open: () => docMore("rules") },
    { name: "wiki-more-archived", open: () => docMore("old-onboarding") },
    {
      name: "views-index",
      async open() {
        await fresh();
        await go({ kind: "views" });
        return (await shown(".vw-index")) ? null : "All views did not open";
      },
    },
    {
      name: "views-index-menu",
      async open() {
        if (!pin) return "no wiki pin";
        await fresh();
        await go({ kind: "views" });
        if (!(await shown(".vw-index"))) return "All views did not open";
        const opened = await app.run(`(() => { const b = document.querySelector(${J(`.vw-index [aria-label="Actions for ${pin.title}"]`)}); b?.click(); return !!b; })()`);
        if (!opened) return "no actions for the wiki doc's row";
        return (await shown(".u-menu .u-menu-i", 8_000)) ? null : "no menu";
      },
    },
    {
      name: "pin-address",
      async open() {
        if (!pin) return "no wiki pin";
        await fresh();
        await go({ kind: "view", slug: pin.slug });
        return (await app.until(`/\\/wiki\\/ops%2Flaunch-runbook$|\\/wiki\\/ops\\/launch-runbook$/.test(location.hash) && document.getElementById('wk-dt')?.textContent === 'Launch runbook'`, 20_000).then(() => true, () => false)) ? null : "the pin's address did not lead to its doc";
      },
    },
    {
      name: "draft-card-archived",
      async open() {
        if (!suggester) return `no suggesting thread: ${said.join("; ")}`;
        await fresh();
        await go({ kind: "thread", id: suggester });
        const both = await app.until(`document.querySelectorAll('.vwd').length === 2`, 20_000).then(() => true, () => false);
        if (!both) return "the thread does not show both suggested pins";
        await app.run(`document.querySelector('.vwd-list')?.scrollIntoView({ block: "center" })`);
        await sleep(300);
        const ok = await app.run(`(() => { const c = [...document.querySelectorAll('.vwd')]; const off = c.filter(x => x.querySelector('.vwd-a')?.hasAttribute('data-no-pin')); return off.length === 1 && !off[0].textContent.includes('Pin to sidebar'); })()`);
        return ok ? null : "the archived doc's suggestion still offers Pin to sidebar";
      },
    },
  ];

  for (const device of DEVICES) {
    await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 0, mobile: device.mobile });
    await app.send("Emulation.setTouchEmulationEnabled", device.touch ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    for (const mode of MODES) {
      await app.run(`(localStorage.setItem("pill.theme", ${J(mode.theme)}), true)`);
      await reload();
      for (const s of SURFACES) {
        if (ONLY_SURFACES.length && !ONLY_SURFACES.includes(s.name)) continue;
        const file = `${s.name}-${device.name}-${mode.name}.png`;
        let missing = null;
        try {
          missing = await s.open();
        } catch (e) {
          missing = `failed: ${String(e?.message ?? e).slice(0, 300)}`;
        }
        await sleep(400);
        const facts = await app
          .run(`(() => {
            const vis = (e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
            const finger = matchMedia("(pointer: coarse)").matches;
            let target = Infinity, small = null;
            for (const c of [...document.querySelectorAll("button, a[href], [role=menuitem]")].filter(vis)) {
              const r = c.getBoundingClientRect();
              if (r.right <= 0 || r.left >= innerWidth || r.bottom <= 0 || r.top >= innerHeight || r.width <= 2 || r.height <= 2) continue;
              const t = Math.min(r.width, r.height);
              if (finger && t < target) { target = t; small = (c.getAttribute("aria-label") || c.textContent || "").trim().slice(0, 40); }
            }
            const words = document.body.innerText;
            return {
              hash: location.hash,
              rows: [...document.querySelectorAll(".col li.vw-li:not(.vw-all) .one")].map((e) => e.textContent.trim()),
              open: document.querySelector(".col li.vw-li > [aria-current=page] .one")?.textContent.trim() ?? null,
              current: [...document.querySelectorAll(".col [aria-current=page]")].map((e) => e.textContent.trim()),
              allViews: document.querySelector(".col li.vw-all")?.textContent.trim() ?? null,
              menu: [...document.querySelectorAll(".u-menu .u-menu-i")].map((m) => ((m.querySelector(".u-menu-l")?.firstChild?.textContent ?? m.textContent).trim()) + (m.getAttribute("aria-disabled") === "true" || m.hasAttribute("data-disabled") ? " (off)" : "")),
              sub: document.querySelector(".vw-index .u-bar")?.innerText.split("\\n").slice(1).join(" ") ?? null,
              cards: [...document.querySelectorAll(".vwd")].map((c) => ({ title: c.querySelector(".vwd-n")?.textContent.trim() ?? null, noPin: !!c.querySelector(".vwd-a")?.hasAttribute("data-no-pin"), buttons: [...c.querySelectorAll(".vwd-a button")].filter(vis).map((b) => b.textContent.trim() + " " + Math.round(b.getBoundingClientRect().width) + "px"), row: Math.round(c.querySelector(".vwd-a")?.getBoundingClientRect().width ?? 0) })),
              target: finger && Number.isFinite(target) ? Math.round(target) : null,
              small: finger ? small : null,
              rawId: (words.match(/\\b(spg|del|thr|prj|wk|nod)_[0-9A-HJKMNP-TV-Z]{20,}\\b/) ?? [null])[0],
              retired: (words.match(/Sidebar page|\\bNode\\b/) ?? [null])[0],
            };
          })()`)
          .catch((e) => ({ error: String(e?.message ?? e).slice(0, 200) }));
        await app.shot(join(out, file));
        try {
          const g = await app.send("Page.captureScreenshot", { format: "webp", quality: WEBP_Q, clip: { x: 0, y: 0, width: device.width, height: device.height, scale: 0.5 } });
          writeFileSync(join(out, file.replace(/\.png$/, ".webp")), Buffer.from(g.data, "base64"));
          if (process.env.SHOT_IMG === "1") console.log(`IMG ${file.replace(/\.png$/, ".webp")} ${g.data}`);
        } catch (e) {
          console.log(`no WebP for ${file}: ${String(e?.message ?? e).slice(0, 200)}`);
        }
        manifest.push({ file, surface: s.name, device: device.name, mode: mode.name, missing, facts });
        console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} ${J(facts)}`);
      }
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), J(manifest, null, 1));
  await app.close();
}
const missed = manifest.filter((m) => m.missing);
console.log(`${manifest.length} pictures in ${out}; ${missed.length} with something missing`);
for (const m of manifest) {
  const f = m.facts ?? {};
  const bad = [];
  if (f.target !== null && f.target !== undefined && f.target < 44) bad.push(`a ${f.target}px finger target (${f.small})`);
  if (f.rawId) bad.push(`raw id ${f.rawId}`);
  if (f.retired) bad.push(`retired word "${f.retired}"`);
  if (bad.length) console.log(`CHECK ${m.file}: ${bad.join("; ")}`);
}
