// Pictures of the live sign-in (§15.3) for the UI quality gate's Layer 2 (engineering/ui-quality-gate): the sign-in
// sheet opened from a profile's "Sign in again", its `device_code` (GitHub) and `qr_code` (WhatsApp) kinds live, the
// step still waiting on a real `pill-node` (integrations-live-node.mjs), at desktop (1440x900, a mouse), tablet
// (834x1194, a finger) and phone (390x844, a finger), in Dark (Ink) and Light (Paper). The QR is pictured after the
// machine drew a new one over the first. Not a test: it says what it could not reach and goes on.
//
//   CHROME=… node test/integrations-owner-step-shots.mjs <folder>      (SHOTS_MODES=ink|paper, SHOTS_VIEWS=desktop,…)
//
// SHOTS_PRINT=1 also prints each picture as base64 between `@@shot <name>` and `@@end` lines, for a sandbox whose
// files do not come back.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { liveNode, seedSignedOut, sleep } from "./integrations-live-node.mjs";

const J = JSON.stringify;
const out = resolve(process.argv[2] ?? "owner-step-shots");
mkdirSync(out, { recursive: true });
const taken = [];
const missed = [];
const MODES = (process.env.SHOTS_MODES ?? "ink,paper").split(",");
/** SHOTS_ONLY=device|qr: one kind's pictures alone. */
const ONLY = process.env.SHOTS_ONLY ?? "";
const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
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
const sheetText = (app) => app.run(`document.querySelector('.u-sheet')?.innerText ?? ''`);

async function shot(app, name) {
  await sleep(500);
  const g = await app.send("Page.captureScreenshot", { format: "webp", quality: 72 });
  const file = join(out, `${name}.webp`);
  writeFileSync(file, Buffer.from(g.data, "base64"));
  taken.push(file);
  if (process.env.SHOTS_PRINT) console.log(`@@shot ${name}.webp\n${g.data}\n@@end`);
}

async function fresh(app, mode) {
  await app.send("Page.navigate", { url: "about:blank" });
  await sleep(200);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await sleep(300);
}

async function signInAgain(app, integration, slug) {
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path: [integration, slug] })} }), true)`);
  await app.until(`!!document.querySelector('.us-page #us-t')?.textContent`, 20_000);
  if (!(await until(() => click(app, ".us-page", /^Sign in again$/)))) throw new Error(`${integration}: no Sign in again`);
  await app.until(`!!document.querySelector('.u-sheet')`, 10_000);
  await sleep(300);
}

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, plugins: true });
  let node;
  try {
    node = await liveNode(app);
    seedSignedOut(app.hub, node.id);
    // A quick first QR, so the picture is of the one drawn over it.
    writeFileSync(join(node.dir, "qr-refresh"), "1");
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    for (const mode of MODES) {
      const tag = `${view}-${mode === "ink" ? "dark" : "light"}`;
      if (ONLY !== "qr") try {
        await fresh(app, mode);
        await signInAgain(app, "github", "work");
        if (!(await click(app, ".u-sheet", /^Get a code$/))) throw new Error("no Get a code");
        if (!(await until(async () => (await sheetText(app)).includes("E2E7-C0DE")))) throw new Error(`no code: ${await sheetText(app)}`);
        await shot(app, `b-live-device-code-${tag}`);
        await click(app, ".u-sheet", /^Stop waiting$/);
        await sleep(600);
      } catch (e) {
        missed.push(`b-live-device-code-${tag}: ${String(e.message ?? e).slice(0, 300)}`);
      }
      if (ONLY !== "device") try {
        await fresh(app, mode);
        await signInAgain(app, "wacli", "phone");
        if (!(await click(app, ".u-sheet", /^Show a QR code$/))) throw new Error("no Show a QR code");
        const plate = () => app.run(`document.querySelector('.u-sheet .um-int-qr')?.innerHTML ?? ''`);
        const first = await until(plate);
        if (!first) throw new Error(`no QR: ${await sheetText(app)}`);
        await until(async () => {
          const now = await plate();
          return now && now !== first;
        });
        await shot(app, `b-live-qr-code-${tag}`);
        await click(app, ".u-sheet", /^Stop waiting$/);
        await sleep(600);
      } catch (e) {
        missed.push(`b-live-qr-code-${tag}: ${String(e.message ?? e).slice(0, 300)}`);
      }
    }
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}${node ? `\n${node.log().slice(-800)}` : ""}`);
  } finally {
    await node?.stop();
    await app.close();
  }
}

writeFileSync(join(out, "manifest.json"), J({ taken: taken.map((f) => f.slice(out.length + 1)), missed }, null, 1));
console.log(`shots: ${taken.length} taken in ${out}`);
if (missed.length) console.log(`shots: not taken:\n  ${missed.join("\n  ")}`);
