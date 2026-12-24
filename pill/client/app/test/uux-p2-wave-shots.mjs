// Pictures for the UUX P2 bugfix wave (waves/active #39951), for the 4-layer UI gate's Layer 3 and the owner's visual
// sign-off: Places' "Where new runs start" naming the hub's own machine "Pill hub" (#36979), a spreadsheet's
// three-digit note marker clear of a right-aligned number left to right and right to left (itm_…XKVR8K), and a
// thread's suggested pins of a live and an archived Wiki doc (#36990). (Expanded's Steer bar, #36979 1b, is gone: the
// owner removed it, #38561.) On a desktop (1440x900, a mouse), a tablet (834x1194, a finger) and a phone (390x844, a finger), in Ink
// (dark) and Paper (light). Files' rows with each row's More 8px or more from a phone's edge (#36979 1c). The sidebar's New discussion +
// is in hive-mind-v2-shots.mjs. Not a test: a surface that does not open is still shot, and named in
// manifest.json with what was missing, with what each picture measured.
//
//   CHROME=… PILL_DEMO_HUB_ENV='{"PILL_HUB_LOCAL_NODE":"…/pill-node"}' node test/uux-p2-wave-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, rows, seedDeliverables } from "./deliverables-seed.mjs";

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = resolve(process.argv[2] ?? "uux-p2-wave-shots");
mkdirSync(out, { recursive: true });
const RAW = "box-node-04518fd945048e5b";
const DEVICES = [
  { name: "desktop", width: 1440, height: 900, touch: false },
  { name: "tablet", width: 834, height: 1194, touch: true },
  { name: "phone", width: 390, height: 844, touch: true },
];
const MODES = [
  { name: "dark", mode: "ink" },
  { name: "light", mode: "paper" },
];
const R = `const R = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10, top: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 }; };`;

const manifest = [];
try {
  for (const device of DEVICES) {
    const app = await openApp({ width: device.width, height: device.height });
    try {
      if (device.touch) {
        await app.send("Emulation.setDeviceMetricsOverride", { width: device.width, height: device.height, deviceScaleFactor: 2, mobile: true });
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      }
      const go = (place) => app.run(`(__pill.go(${J(place)}), true)`);
      const shown = (sel, ms = 15_000) => app.until(`!!document.querySelector(${J(sel)})`, ms).then(() => true, () => false);
      const said = [];

      // The hub's own machine, named by its container (a hub in Docker): Places' default picker chose it.
      const ws = () => rows(app.hub, "workspace")[0] ?? {};
      let local = rows(app.hub, "node").find((n) => n.id === ws().local_node && !n.revoked);
      if (!local) {
        cmd(app.hub, "node.enable_on_hub", {});
        for (let i = 0; i < 60 && !local; i++) {
          await sleep(250);
          local = rows(app.hub, "node").find((n) => n.id === ws().local_node && !n.revoked);
        }
      }
      if (local) {
        cmd(app.hub, "node.rename", { node: local.id, name: RAW });
        cmd(app.hub, "workspace.set_target", { target: `node:${local.id}` });
      } else said.push("no node of the hub's own (PILL_DEMO_HUB_ENV PILL_HUB_LOCAL_NODE)");

      // A spreadsheet with a note on Summary!B2 (42000, right-aligned).
      const w = seedDeliverables(app.hub);
      cmd(app.hub, "deliverable.note_add", { deliverable: w.deliverable, revision: w.head, selector: { kind: "cells", sheet_name: "Summary", range: "B2" }, body: "Check this against the October actuals.", send: true }, w.thread);

      // A thread that suggested two Wiki doc pins, one doc then archived.
      const project = w.project;
      for (const [slug, title] of [["ops/live-checklist", "Live checklist"], ["ops/legacy-rollout", "Legacy rollout"]]) cmd(app.hub, "wiki.write", { project, slug, title, summary: `About ${title}`, body: "Body.\n" });
      cmd(app.hub, "thread.create", { project, title: "Suggests docs", harness: "claude-code" });
      const thread = rows(app.hub, "thread").find((t) => t.title === "Suggests docs")?.id;
      const doc = (slug) => rows(app.hub, "wiki_page").find((p) => p.project === project && p.slug === slug)?.id;
      if (thread) {
        cmd(app.hub, "sidebar_page.upsert", { wiki_page: doc("ops/live-checklist"), status: "draft" }, thread);
        cmd(app.hub, "sidebar_page.upsert", { wiki_page: doc("ops/legacy-rollout"), status: "draft" }, thread);
        cmd(app.hub, "wiki.archive", { project, slug: "ops/legacy-rollout" });
      }
      await sleep(500);

      const marker = (dir) => async () => {
        await go({ project, screen: { kind: "deliverable", id: w.deliverable } });
        if (!(await shown("section.dlv .dlv-grid td.has-note .dlv-marker", 40_000))) return { missing: "no noted cell" };
        return {
          facts: await app.run(`(() => { ${R}
            const b = document.querySelector('section.dlv .dlv-grid td.has-note .dlv-marker'), td = b.closest('td');
            b.textContent = '123';
            ${dir === "rtl" ? "td.setAttribute('dir', 'rtl');" : "td.removeAttribute('dir');"}
            td.scrollIntoView({ block: 'center', inline: 'center' });
            const text = [...(td.querySelector('.dlv-cell-v') ?? td).childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
            const range = document.createRange(); if (text) range.selectNodeContents(text);
            const m = R(b), words = text ? R(range) : null;
            return { dir: ${J(dir)}, marker: m, words, clear: words ? Math.round((words.left - m.right) * 10) / 10 : null, cell: R(td) };
          })()`),
        };
      };
      // The demo's own machine and its files (as sidebar-views-s4-shots reads them): a folder listed row by row.
      const filesNode = rows(app.hub, "node").find((n) => /studio/i.test(String(n.name ?? "")))?.id ?? null;
      const film = join(dirname(app.hub), "files", "Film");
      const SURFACES = [
        {
          name: "files-rows",
          async open() {
            if (!filesNode) return { missing: "no machine to browse" };
            await go({ project: null, screen: { kind: "files", node: filesNode, path: film } });
            const phone = device.width <= 600;
            if (!(await shown(phone ? ".fx-rows .fx-li .fx-rm" : ".fx-list", 20_000))) return { missing: phone ? "no row More on the phone" : "no file list" };
            await sleep(300);
            return {
              facts: await app.run(`(() => { ${R} const vw = document.documentElement.clientWidth;
                const more = [...document.querySelectorAll('.fx-rows .fx-li .fx-rm')].map((b) => b.getBoundingClientRect()).filter((r) => r.width && r.height);
                return { phone: ${J(device.width <= 600)}, rows: more.length, edge: more.length ? Math.round(Math.min(...more.map((r) => Math.min(r.left, vw - r.right))) * 10) / 10 : null, target: more.length ? Math.round(Math.min(...more.map((r) => Math.min(r.width, r.height)))) : null }; })()`),
            };
          },
        },
        {
          name: "places-default",
          async open() {
            await go({ project: null, screen: { kind: "settings-page", area: "places" } });
            if (!(await shown("#pl-def-t", 20_000))) return { missing: "no Where new runs start" };
            if (local) await app.until(`document.querySelector('#pl-def-t')?.value === ${J(`node:${local.id}`)}`, 15_000).catch(() => said.push("the default did not settle"));
            return {
              facts: await app.run(`(() => { const s = document.querySelector('#pl-def-t'); s.scrollIntoView({ block: 'center' });
                return { chosen: s.selectedOptions[0]?.textContent.trim() ?? null, options: [...s.options].map((o) => o.textContent.trim()), raw: document.body.innerText.includes(${J(RAW)}) || [...s.options].some((o) => o.textContent.includes(${J(RAW)})) }; })()`),
            };
          },
        },
        { name: "sheet-marker-ltr", open: marker("ltr") },
        { name: "sheet-marker-rtl", open: marker("rtl") },
        {
          name: "thread-wiki-suggestions",
          async open() {
            if (!thread) return { missing: "no thread" };
            await go({ project, screen: { kind: "thread", id: thread } });
            if (!(await shown(".vwd", 20_000))) return { missing: "no suggestion card" };
            await app.until(`[...document.querySelectorAll('.vwd')].some((c) => [...c.querySelectorAll('.vwd-a button')].some((b) => b.textContent.trim() === 'Pin to sidebar'))`, 15_000).catch(() => said.push("the live doc never offered Pin"));
            await app.run(`(document.querySelector('.vwd-list')?.scrollIntoView({ block: 'center' }), true)`);
            await sleep(300);
            return {
              facts: await app.run(`[...document.querySelectorAll('.vwd')].map((c) => ({ title: c.querySelector('.vwd-n')?.textContent.trim(), buttons: [...c.querySelectorAll('.vwd-a button')].map((b) => b.textContent.trim()) }))`),
            };
          },
        },
      ];

      for (const mode of MODES) {
        for (const s of SURFACES) {
          let got;
          try {
            got = await s.open();
          } catch (e) {
            got = { missing: `failed: ${String(e?.message ?? e).slice(0, 300)}` };
          }
          await app.run(`(() => { document.documentElement.dataset.mode = ${J(mode.mode)}; document.querySelectorAll('.scr').forEach((s) => (s.dataset.mode = ${J(mode.mode)})); return true; })()`);
          await app.run(`document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => r(true))))`);
          await sleep(300);
          const file = `${s.name}-${device.name}-${mode.name}.png`;
          await app.shot(join(out, file));
          const missing = got?.missing ?? (said.length ? said.join("; ") : null);
          manifest.push({ file, surface: s.name, device: device.name, mode: mode.name, missing, facts: got?.facts ?? null });
          console.log(`${missing ? "SHOT (missing)" : "SHOT"} ${file}${missing ? `: ${missing}` : ""} ${J(got?.facts ?? null)}`);
        }
      }
    } finally {
      await app.close();
    }
  }
} finally {
  writeFileSync(join(out, "manifest.json"), J(manifest, null, 1));
}
// What each picture says against the wave's floors, said (never failing the run: a picture is still looked at).
for (const m of manifest) {
  const f = m.facts ?? {};
  const bad = [];
  if (m.surface === "places-default" && (f.chosen !== "Pill hub" || f.raw)) bad.push(`default reads ${J(f.chosen)}${f.raw ? ", the container's hostname on the page" : ""}`);
  if (m.surface.startsWith("sheet-marker") && !(f.clear >= 1)) bad.push(`a three-digit marker ${f.clear}px clear of the number`);
  if (m.surface === "files-rows" && f.phone && !(f.rows > 0 && f.edge >= 8 && f.target >= 44)) bad.push(`a row's More ${f.edge}px from the edge, ${f.target}px: ${J(f)}`);
  if (m.surface === "thread-wiki-suggestions" && Array.isArray(m.facts)) {
    const by = Object.fromEntries(m.facts.map((c) => [c.title, c.buttons.join("|")]));
    if (by["Live checklist"] !== "Dismiss|Open|Pin to sidebar" || by["Legacy rollout"] !== "Dismiss|Open") bad.push(`suggestions ${J(by)}`);
  }
  if (bad.length) console.log(`CHECK ${m.file}: ${bad.join("; ")}`);
}
const missed = manifest.filter((m) => m.missing);
console.log(`${manifest.length} pictures in ${out}; ${missed.length} with something missing`);
if (!manifest.length) process.exit(1);
