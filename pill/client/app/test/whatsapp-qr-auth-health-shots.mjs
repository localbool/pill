// Pictures for itm_01MA7KBN3MNKNZXSTJW38FBPSA (WhatsApp QR linking, no phantom "Connected"), the UI quality gate's
// Layer 2 (engineering/ui-quality-gate): a first WhatsApp link on a real `pill-node` (integrations-live-node.mjs, whose
// `wacli` prints WhatsApp's universal-link QR as v0.28.0 does), at desktop (1440x900, a mouse), tablet portrait
// (834x1194) and landscape (1194x834) and phone (390x844, a finger), in Dark (Ink) and Light (Paper):
//
//   a0-idle            the sheet as it opens: "Connect WhatsApp", its one lead sentence, Can do and Runs on as rows
//   a-waiting          the sheet waiting for the machine's first QR, WhatsApp's page behind it (never "Connected")
//   b-live-qr          the universal-link QR drawn on its plate
//   c-qr-refreshed     the machine's next QR drawn over it in place
//   d-stopped-sheet    "Stop waiting": the sheet ready again, "Stopped waiting.", no QR left drawn (Review 1 P1-2)
//   d-after-stop       then the sheet closed: WhatsApp's page, no profile left, "Not signed in"
//   e-unchecked-detail a setup left before it finished (an unchecked profile): WhatsApp's page, "Unchecked", Sign in
//   e-unchecked-area   Settings, Integrations: its Connected table, the unchecked one not counted as connected
//   e-unchecked-profile the profile's own page: its Status "Unchecked", never "Signed in"
//
// Not a test: it says what it could not reach and goes on.
//
//   CHROME=… node test/whatsapp-qr-auth-health-shots.mjs <folder>   (SHOTS_MODES=ink|paper, SHOTS_VIEWS=desktop,…)

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, createdId, liveNode, rows, sleep } from "./integrations-live-node.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "whatsapp-qr-auth-health-shots");
mkdirSync(out, { recursive: true });
const taken = [];
const missed = [];
const notes = [];
const MODES = (process.env.SHOTS_MODES ?? "ink,paper").split(",");
const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet-portrait", 834, 1194, true],
  ["tablet-landscape", 1194, 834, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));

const until = async (ok, ms = 20_000) => {
  for (let i = 0; i < ms / 100; i++) {
    const v = await ok();
    if (v) return v;
    await sleep(100);
  }
  return ok();
};
/** Clicks the last visible, enabled button in `scope` whose words match. */
const click = (app, scope, re) =>
  app.run(`(() => { const re = new RegExp(${J(re.source)}, ${J(re.flags)}); const b = [...document.querySelectorAll(${J(`${scope} button`)})].filter((b) => b.getClientRects().length && !b.disabled && re.test((b.textContent || '').trim())).at(-1); if (!b) return false; b.scrollIntoView({ block: 'center' }); b.click(); return true; })()`);
const text = (app, sel) => app.run(`document.querySelector(${J(sel)})?.innerText ?? ''`);

async function shot(app, name) {
  await sleep(500);
  const g = await app.send("Page.captureScreenshot", { format: "png" });
  const file = join(out, `${name}.png`);
  writeFileSync(file, Buffer.from(g.data, "base64"));
  taken.push(file);
}

async function fresh(app, mode) {
  await app.send("Page.navigate", { url: "about:blank" });
  await sleep(200);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await sleep(300);
}

async function page(app, path) {
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path })} }), true)`);
  await app.until(`!!document.querySelector('.us-page')?.textContent`, 20_000);
  await sleep(400);
}

const wacliProfiles = (app) => rows(app.hub, "integration_profile").filter((r) => r.integration_id === "wacli");
const removeAll = (app) => {
  for (const p of wacliProfiles(app)) cmd(app.hub, "integration.profile_remove", { profile: p.id });
};

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, plugins: true });
  let node;
  try {
    node = await liveNode(app);
    const c = cmd(app.hub, "integration.connect", { integration_id: "wacli", default_node: node.id });
    if (c?.ok === false) throw new Error(`connect wacli: ${J(c)}`);
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of MODES) {
      const tag = `${view}-${mode === "ink" ? "dark" : "light"}`;
      // a–d: a first link, its QR, a new QR over it, then "Stop waiting" and the sheet closed.
      try {
        removeAll(app);
        writeFileSync(join(node.dir, "qr-first"), "5");
        writeFileSync(join(node.dir, "qr-refresh"), "3");
        await fresh(app, mode);
        await page(app, ["wacli"]);
        await app.run(`(__pill.integrations.openSetup(${J({ integration: "wacli", node: node.id })}), true)`);
        await app.until(`!!document.querySelector('.u-sheet')`, 10_000);
        await sleep(300);
        const look = () =>
          app.run(`(() => {
            const sheet = document.querySelector('.u-sheet');
            const qr = sheet?.querySelector('.um-int-qr, .um-int-qr-loading');
            const s = sheet?.getBoundingClientRect(), q = qr?.getBoundingClientRect();
            const coarse = matchMedia('(pointer: coarse)').matches;
            const small = coarse ? [...(sheet?.querySelectorAll('.u-sheet-f .u-btn, .u-seg > button') ?? [])].filter((b) => b.getClientRects().length && b.getBoundingClientRect().height < 44).map((b) => b.textContent.trim()) : [];
            return {
              title: sheet?.querySelector('h2')?.textContent?.trim() ?? '',
              overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth || (sheet ? sheet.scrollWidth > sheet.clientWidth + 1 : false),
              qrOffset: s && q ? Math.round((q.left + q.width / 2) - (s.left + s.width / 2)) : null,
              under44: small,
            };
          })()`);
        const seenNow = async (name) => notes.push(`${name}: ${J(await look())}`);
        await seenNow(`a0-idle-${tag}`);
        await shot(app, `a0-idle-${tag}`);
        if (!(await click(app, ".u-sheet", /^Show a QR code$/))) throw new Error(`no Show a QR code: ${await text(app, ".u-sheet")}`);
        await until(async () => /Generating QR code/.test(await text(app, ".u-sheet")), 5_000);
        await seenNow(`a-waiting-${tag}`);
        await shot(app, `a-waiting-${tag}`);
        const made = wacliProfiles(app)[0];
        notes.push(`a-waiting-${tag}: profile ${made ? made.auth_state : "none yet"}`);
        const plate = () => app.run(`document.querySelector('.u-sheet .um-int-qr')?.innerHTML ?? ''`);
        const first = await until(plate, 20_000);
        if (!first) throw new Error(`no QR: ${await text(app, ".u-sheet")}`);
        await seenNow(`b-live-qr-${tag}`);
        await shot(app, `b-live-qr-${tag}`);
        await until(async () => {
          const now = await plate();
          return now && now !== first;
        }, 15_000);
        await shot(app, `c-qr-refreshed-${tag}`);
        if (!(await click(app, ".u-sheet", /^Stop waiting$/))) throw new Error("no Stop waiting");
        await until(() => wacliProfiles(app).length === 0, 15_000);
        notes.push(`d-after-stop-${tag}: ${wacliProfiles(app).length} profiles left`);
        await until(async () => /Show a QR code/.test(await text(app, ".u-sheet")), 5_000);
        const left = await app.run(`document.querySelectorAll('.u-sheet .um-int-qr, .u-sheet .um-int-qr svg').length`);
        if (left) missed.push(`d-stopped-sheet-${tag}: ${left} QR element(s) still drawn after Stop waiting`);
        notes.push(`d-stopped-sheet-${tag}: ${left} QR elements, says ${J((await text(app, ".u-sheet")).replace(/\s+/g, " ").slice(0, 160))}`);
        await seenNow(`d-stopped-sheet-${tag}`);
        await shot(app, `d-stopped-sheet-${tag}`);
        await click(app, ".u-sheet", /^Cancel$/);
        await app.run(`(document.querySelector('.u-sheet') && document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
        await until(async () => !(await app.run(`!!document.querySelector('.u-sheet')`)), 5_000);
        await page(app, ["wacli"]);
        await shot(app, `d-after-stop-${tag}`);
      } catch (e) {
        missed.push(`a-d ${tag}: ${String(e.message ?? e).slice(0, 300)}`);
      } finally {
        rmSync(join(node.dir, "qr-first"), { force: true });
      }
      // e: a setup left before it finished (the iPad's sheet swiped away): an unchecked profile.
      try {
        removeAll(app);
        const p = cmd(app.hub, "integration.profile_add", { integration_id: "wacli", name: "Phone", slug: "phone", account_label: "" });
        const id = createdId(p) ?? createdId(cmd(app.hub, "integration.profile_add", { integration_id: "wacli", name: "Phone", slug: "phone", node: node.id }));
        if (!id) throw new Error(`profile: ${J(p)}`);
        notes.push(`e-${tag}: profile ${wacliProfiles(app).find((r) => r.id === id)?.auth_state}`);
        await fresh(app, mode);
        await page(app, ["wacli"]);
        await shot(app, `e-unchecked-detail-${tag}`);
        await page(app, []);
        await shot(app, `e-unchecked-area-${tag}`);
        await page(app, ["wacli", "phone"]);
        await shot(app, `e-unchecked-profile-${tag}`);
      } catch (e) {
        missed.push(`e ${tag}: ${String(e.message ?? e).slice(0, 300)}`);
      }
    }
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}${node ? `\n${node.log().slice(-800)}` : ""}`);
  } finally {
    await node?.stop();
    await app.close();
  }
}

writeFileSync(join(out, "manifest.json"), J({ taken: taken.map((f) => f.slice(out.length + 1)), missed, notes }, null, 1));
console.log(`shots: ${taken.length} taken in ${out}`);
for (const n of notes) console.log(`note: ${n}`);
if (missed.length) console.log(`shots: not taken:\n  ${missed.join("\n  ")}`);
