// Pictures of a connection whose built-in has left the catalog, for the UI quality gate (engineering/ui-quality-gate,
// Layer 3): its row on Settings → Integrations' Connected tab among ones that still ship, and its confirm. On the real
// app and a real hub (demo/run.mjs, target/release/pill-hub), Desktop 1440x900 (a mouse), Tablet 834x1194 and Phone
// 390x844 (a finger), Dark and Light; on the phone, one that nothing uses too. Not a test: it says what it could not
// reach, and what does not measure as it should, among the missed (notes.json), and goes on.
//
//   CHROME=… node test/integrations-removed-row-shots.mjs <folder>

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";
import { signInSeeded } from "./integrations-signed-in.mjs";

const HUB = resolve(dirname(fileURLToPath(import.meta.url)), "../../../target/release/pill-hub");
const out = resolve(process.argv[2] ?? "integrations-removed-row-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const missed = [];
const taken = [];
const measured = {};
const btn = (name) => `document.querySelector('button[aria-label="Disconnect ${name}"]')`;
const BTN = btn("Docusign");
/** Each view's row height, a retired one's and a shipped one's alike. */
const ROW_IS = { desktop: 44, tablet: 44, phone: 52 };

/** The row, measured: the button's box, its row's height beside a shipped one's and each Custom one's, and whether anything runs over. */
const MEASURE = `(() => {
  const b = ${BTN}; if (!b) return null;
  const row = b.closest('tr, li'), other = document.querySelector('[data-detail-key="int:github"]')?.closest('tr, li');
  const r = b.getBoundingClientRect(), cs = getComputedStyle(b);
  const name = row.querySelector('.um-int-name');
  return { button: [Math.round(r.width), Math.round(r.height)], radius: cs.borderTopLeftRadius, border: cs.borderTopWidth, row: row.offsetHeight, shipped: other?.offsetHeight ?? null, custom: [...document.querySelectorAll('.um-int-conn .um-int-tier, .um-int-conn-rows .um-int-tier')].map((c) => c.closest('tr, li').offsetHeight), nameCut: name.scrollWidth > name.clientWidth, endGap: Math.round(innerWidth - r.right), overflowX: document.scrollingElement.scrollWidth > innerWidth };
})()`;

/** The confirm, measured: where the question, the lead and what stops each start and end, as their words are drawn. */
const MEASURE_CONFIRM = `(() => {
  const d = document.querySelector('[role="alertdialog"]');
  const box = (el) => { if (!el) return null; const r = document.createRange(); r.selectNodeContents(el); const b = r.getBoundingClientRect(); return [Math.round(b.left * 10) / 10, Math.round(b.right * 10) / 10]; };
  const list = d.querySelector('.us-stops')?.getBoundingClientRect();
  const foot = [...d.querySelectorAll('.u-sheet-f .u-btn')].map((b) => b.getBoundingClientRect());
  return { title: box(d.querySelector('.u-sheet-h > *'))?.[0], lead: box(d.querySelector('.u-sheet-d'))?.[0], list: list ? list.left : null, name: box(d.querySelector('.us-stops .us-row-n'))?.[0] ?? null, count: box(d.querySelector('.us-stops .us-row-v'))?.[1] ?? null, buttons: Math.max(...foot.map((r) => r.right)) };
})()`;

/** What does not measure as it should is missed. */
const check = (tag, what, is, should) => is === should || missed.push(`${tag}: ${what} is ${J(is)}, not ${J(should)}`);

const seed = (hub) => {
  const cmd = (name, args) => {
    try {
      const o = JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
      if (o?.ok === false || o?.result?.ok === false) missed.push(`seed ${name} ${args.integration_id}: ${J(o).slice(0, 200)}`);
    } catch (e) {
      missed.push(`seed ${name} ${args.integration_id}: ${String(e.stderr || e.message).slice(0, 200)}`);
    }
  };
  const rows = (kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
  const node = rows("node").find((n) => n.name === "Studio server" && !n.revoked)?.id;
  const project = rows("project").find((p) => !p.archived)?.id;
  for (const [id, profile, more, own = {}] of [
    ["github", "Work", { default_node: node }],
    ["notion", "Personal", { tier: "official_remote_mcp" }],
    ["aws", "Production", { default_node: node }],
    // As the app's own setup writes a hosted one: a default machine and no tier, and none on its profile.
    ["docusign", "Legal", { default_node: node }],
    // One whose profile names its machine, so the row and the confirm may say it.
    ["actual-budget", "Finance", { default_node: node }, { node }],
  ]) {
    cmd("integration.connect", { integration_id: id, ...more });
    cmd("integration.profile_add", { integration_id: id, name: profile, capability_tier: "read_only", ...own });
  }
  cmd("integration.set_access", { place: { kind: "project", project }, integration_id: "docusign", all_profiles: true, max_capability_tier: "read_only" });
  signInSeeded(HUB, hub);
};

for (const [view, width, height, finger] of [["desktop", 1440, 900, false], ["tablet", 834, 1194, true], ["phone", 390, 844, true]]) {
  const app = await openApp({ width, height, plugins: true, hover: !finger });
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    seed(app.hub);
    for (const mode of ["ink", "paper"]) {
      const tag = `${view}-${mode === "ink" ? "dark" : "light"}`;
      const shot = async (name) => {
        const file = join(out, `${name}-${tag}.png`);
        await app.shot(file);
        taken.push(`${name}-${tag}.png`);
      };
      try {
        await app.send("Page.navigate", { url: "about:blank" });
        await wait(300);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
        await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
        if (finger && !(await app.run(`matchMedia('(pointer: coarse)').matches`))) missed.push(`${tag}: no coarse pointer`);
        await app.run(`(__pill.go({ project: null, screen: { kind: "settings-page", area: "integrations" } }), true)`);
        await app.until(`!!${BTN}`, 15_000);
        await wait(700);
        const m = (measured[tag] = await app.run(MEASURE));
        check(tag, "the retired row's height", m.row, ROW_IS[view]);
        check(tag, "a shipped row's height", m.shipped, ROW_IS[view]);
        if (view === "tablet") {
          if (!m.custom.length) missed.push(`${tag}: no Custom row to measure`);
          for (const h of m.custom) check(tag, "a Custom row's height", h, 44);
        }
        if (finger) check(tag, "the button's height", m.button[1], 44);
        check(tag, "a name cut", m.nameCut, false);
        await shot("connected");
        await app.run(`(${BTN}.click(), true)`);
        await app.until(`!!document.querySelector('[role="alertdialog"]')`, 10_000);
        await wait(700);
        const c = (measured[`${tag}-confirm`] = await app.run(MEASURE_CONFIRM));
        if (view === "phone") {
          const near = (what, a, b) => check(tag, what, a !== null && b !== null && Math.abs(a - b) <= 1, true);
          near("what stops starting with the title", c.list, c.title);
          near("what stops starting with the lead", c.name, c.lead);
          near("its count ending with the buttons", c.count, c.buttons);
        }
        await shot("confirm");
        if (view === "phone") {
          await app.run(`([...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent.trim() === "Cancel").click(), true)`);
          await app.until(`!document.querySelector('[role="alertdialog"]')`, 10_000);
          await app.run(`(${btn("Actual Budget")}.click(), true)`);
          await app.until(`document.querySelector('[role="alertdialog"]')?.innerText.includes("Actual Budget")`, 10_000);
          await wait(700);
          await shot("confirm-actual-budget");
        }
      } catch (e) {
        missed.push(`${tag}: ${String(e.message ?? e).slice(0, 300)}`);
      }
    }
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.json"), J({ taken, missed, measured }, null, 1));
console.log(`shots: ${taken.length} taken, ${missed.length} missed`);
for (const [k, v] of Object.entries(measured)) console.log(`measured ${k}: ${J(v)}`);
if (missed.length) console.log(missed.join("\n"));
