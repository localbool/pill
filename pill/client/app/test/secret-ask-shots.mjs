#!/usr/bin/env node
// The secret ask's contact sheet (UI Quality Gate, layer 3): every touched route and modal at Desktop (1440x900,
// mouse), Tablet (834x1194, finger) and Phone (390x844, finger), in Dark (ink) and Light (paper). Raises its own secret
// asks in the seeded thread, a fresh set per frame, so each state is drawn as a member meets it: the Inbox row, the
// ask's page (fresh, filled, a key of several lines shown, answer in words and its guard, a saved one, Replace, sent
// and answered), and the card in its thread with the composer's guard.
//
//   CHROME=/path/to/chrome node test/secret-ask-shots.mjs --out /tmp/secret-shots
//
// Sample values are put together here, so no file holds a string a scanner for leaked keys would match.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
const argv = process.argv.slice(2);
const OUT = argv[argv.indexOf("--out") + 1] && argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : "/tmp/secret-shots";
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const rows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", J({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const cmd = (hub, name, args) => JSON.parse(execFileSync(HUB, ["cmd", name, J(args), "--data", hub]).toString());
const keep = (hub, name, value) => execFileSync(HUB, ["secret", name, "--data", hub], { input: value, stdio: ["pipe", "ignore", "pipe"] });
const TOKEN = ["ghp", "SAMPLE", "not", "a", "real", "token", "1234"].join("_");
const PEM = () => {
  const line = "SAMPLEnotArealKEY".repeat(5).slice(0, 70);
  return ["-----BEGIN " + "OPENSSH PRIVATE KEY-----", ...Array.from({ length: 5 }, () => line), "-----END " + "OPENSSH PRIVATE KEY-----"].join("\n") + "\n";
};

const FRAMES = [
  { name: "desk", width: 1440, height: 900, finger: false },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
];
const MODES = ["ink", "paper"];

const app = await openApp({ width: 1440, height: 900, hover: true });
const base = `http://127.0.0.1:${app.port}/`;
const thread = rows(app.hub, "thread").find((t) => t.title === "Weekend plans" && !t.project)?.id;
if (!thread) throw new Error("the seeded thread is not there");
keep(app.hub, "STRIPE_SECRET_KEY", ["sk", "live", "SAMPLE", "not", "a", "real", "key"].join("_"));
keep(app.hub, "deploy-key-2025", PEM());

let n = 0;
const raise = (title, part) => {
  const out = cmd(app.hub, "ask.raise", { thread, title, context: "Workhorse is setting up the release pipeline and needs this to push the tagged build.", parts: [{ id: "s", ...part }] });
  if (out.ok === false) throw new Error(J(out).slice(0, 500));
  return rows(app.hub, "ask").find((a) => a.title === title && a.state === "open")?.id;
};
/** An ask of several parts, as raised: the bar of the page and the secret parts' own bars never stack on one edge. */
const raiseMany = (title, parts) => {
  const out = cmd(app.hub, "ask.raise", { thread, title, context: "Workhorse is setting up the release pipeline and needs these to push the tagged build.", parts });
  if (out.ok === false) throw new Error(J(out).slice(0, 500));
  return rows(app.hub, "ask").find((a) => a.title === title && a.state === "open")?.id;
};
/** An ask as raised, whole (its context, figures and blocks): the long ones below. */
const raiseAsk = (args) => {
  const out = cmd(app.hub, "ask.raise", { thread, ...args });
  if (out.ok === false) throw new Error(J(out).slice(0, 500));
  return rows(app.hub, "ask").find((a) => a.title === args.title && a.state === "open")?.id;
};
// Long enough to scroll on a desktop (900) and a tablet (1194) both: the secret part's own bar docks on the pane's foot.
const LONG_CONTEXT = Array.from(
  { length: 6 },
  (_, i) => `Step ${i + 1} of the release: the job checks out the tagged commit, builds every target, signs what it built and uploads it to the release server, then waits for the mirrors to report the new files before it moves on to the next step.`,
).join("\n\n");
const figures = (n) => Array.from({ length: n }, (_, i) => ({ label: `Step ${i + 1}`, value: `${12 + ((i * 7) % 50)} s`, note: "timed on the last release run" }));
const QUOTES = Array.from({ length: 8 }, (_, i) => ({ kind: "quote", text: `Release ${i + 1}: the signing step took the key from the hub, signed every file the build made and wrote its receipt beside them; nothing was signed by hand and the mirrors had the files within the hour.`, author: "Release notes" }));
const longPart = (tag, k) => [{ id: "s", kind: "secret", name: `release-key-${k}-${tag}`, what: "The signing key the release job signs with", service: "Release signing" }];
const askSet = (tag) => ({
  // (a) No blocks: "What it rests on" stands before the parts, the bar is the ask's last box and ends it on the foot.
  long: raiseAsk({ title: `Signing key, long ${tag}`, context: LONG_CONTEXT, figures: figures(20), parts: longPart(tag, "a") }),
  // (b) Blocks: "What it rests on" follows the parts, under the bar; the bar never ends the ask over it.
  longBk: raiseAsk({ title: `Signing key, with blocks ${tag}`, context: LONG_CONTEXT, figures: figures(4), blocks: QUOTES, parts: longPart(tag, "b") }),
  two: raiseMany(`Two keys ${tag}`, [
    { id: "a", kind: "secret", name: `npm-token-${tag}`, what: "The npm token the release publishes with", service: "npm" },
    { id: "b", kind: "secret", name: `sentry-token-${tag}`, what: "The Sentry token the release uploads its source maps with", service: "Sentry" },
  ]),
  mixed: raiseMany(`Release with a key ${tag}`, [
    { id: "a", kind: "approve", action: "Tag the release", does: "Tags main as v3.2.0 and starts the release job.", where: "The release pipeline", undo: "Delete the tag before the job finishes." },
    { id: "b", kind: "secret", name: `release-key-${tag}`, what: "The signing key the release job signs with", service: "Release signing" },
  ]),
  token: raise(`Add a GitHub token ${tag}`, { kind: "secret", name: `github-token-${tag}`, what: "A GitHub token Workhorse can push the release with", service: "GitHub", setup_url: "https://github.com/settings/personal-access-tokens/new", env: "GITHUB_TOKEN" }),
  stripe: raise(`Stripe key ${tag}`, { kind: "secret", name: "STRIPE_SECRET_KEY", what: "The Stripe secret key for the billing tests", service: "Stripe" }),
  deploy: raise(`Deploy key ${tag}`, { kind: "secret", name: `deploy-key-${tag}`, what: "The SSH deploy key for the release server", service: "Release server" }),
});

let touched = false;
async function frame(f, mode, route) {
  if (!f.finger && touched) {
    await app.renew();
    touched = false;
  }
  await app.send("Emulation.setDeviceMetricsOverride", { width: f.width, height: f.height, deviceScaleFactor: 2, mobile: f.finger });
  if (f.finger) {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    touched = true;
  }
  await app.send("Page.navigate", { url: `${base}${mode === "paper" ? "?mode=paper" : ""}#${route}` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await sleep(700);
}
const shot = async (label) => {
  await sleep(350);
  const file = join(OUT, `${String(++n).padStart(3, "0")}-${label}.png`);
  await app.shot(file);
  console.log(`shot: ${file}`);
};
const page = (id) => `.main.akv[data-ask="${id}"]`;
const typeInto = async (selector, text) => {
  await app.run(`(() => { const el = document.querySelector(${J(selector)}); el.focus(); return !!el; })()`);
  await app.send("Input.insertText", { text });
  await sleep(200);
};
const click = (selector) => app.run(`(() => { const el = document.querySelector(${J(selector)}); if (!el) return false; el.click(); return true; })()`);
/** Every check the long asks' geometry must hold; a failed one fails the run (exit 1) after every shot is taken. */
const checks = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: !!ok, detail: ok ? "" : J(detail).slice(0, 600) });
  if (!ok) console.log(`  ✖ ${name}: ${J(detail).slice(0, 300)}`);
};
/** The secret part's own bar against its pane, scrolled to the top, docked or the end: the bar's foot and the pane's, its
 * buttons' foot, and "What it rests on" (`.akl-bk`), where it follows the parts. The bar is sticky inside its own part
 * (`.um-secret-wrap`, its containing block), so on a long ask it docks only while its part is on screen: `docked`
 * scrolls its part in, with the bar's own place 120px past the pane's foot, so it stands on the foot over what runs on. */
const dock = (id, at) =>
  app.run(`(async () => {
    const m = document.querySelector(${J(page(id))});
    const bar = m?.querySelector('.um-secret-stick > .um-secret-bar');
    if (!bar) return null;
    let sc = bar.parentElement;
    while (sc && !(/auto|scroll/.test(getComputedStyle(sc).overflowY) && sc.scrollHeight > sc.clientHeight + 1)) sc = sc.parentElement;
    sc = sc ?? document.scrollingElement;
    const R = (e) => e.getBoundingClientRect();
    const wait = () => new Promise((r) => setTimeout(r, 300));
    const paneTop = () => (sc === document.scrollingElement ? 0 : R(sc).top);
    sc.scrollTop = 0;
    await wait();
    // The bar's own place in the scroll, never lifted: read with it out of sticky for one frame (a sticky bar below the
    // fold already rides up its part, as far as the part's top).
    const was = bar.style.position;
    bar.style.position = 'static';
    const own = R(bar).bottom - paneTop() + sc.scrollTop;
    bar.style.position = was;
    // Docked: its part on screen and its own place 120px past the pane's foot.
    if (${J(at)} === "docked") sc.scrollTop = own + paneTop() - R(sc).bottom - 120;
    if (${J(at)} === "end") sc.scrollTop = sc.scrollHeight;
    await wait();
    const pane = sc === document.scrollingElement ? innerHeight : R(sc).bottom;
    const b = R(bar);
    const acts = [...bar.querySelectorAll('.um-secret-acts > *')].filter((e) => e.getClientRects().length);
    const bk = m.querySelector('.akl-bk');
    const parts = m.querySelector('.akv-parts');
    return {
      own: Math.round(own),
      paneTop: Math.round(paneTop()),
      scrollTop: Math.round(sc.scrollTop),
      position: getComputedStyle(bar).position,
      overflow: sc.scrollHeight > sc.clientHeight + 1,
      barTop: Math.round(b.top),
      barBottom: Math.round(b.bottom),
      paneBottom: Math.round(pane),
      actsBottom: acts.length ? Math.round(Math.max(...acts.map((e) => R(e).bottom))) : null,
      backingAfter: !!bk && !!parts && !!(parts.compareDocumentPosition(bk) & Node.DOCUMENT_POSITION_FOLLOWING),
      backingTop: bk ? Math.round(R(bk).top) : null,
      safe: getComputedStyle(document.documentElement).getPropertyValue('--u-safe-b').trim(),
    };
  })()`);
const clickText = (scope, text) => app.run(`(() => { const el = [...document.querySelectorAll(${J(scope)})].find((b) => b.textContent.trim() === ${J(text)}); if (!el) return false; el.click(); return true; })()`);

for (const mode of MODES) {
  for (const f of FRAMES) {
    const tag = `${mode}-${f.name}`;
    const a = askSet(tag);
    const L = (s) => `${tag}-${s}`;
    // The Inbox: a key and "Secret" where the answer would be, no tick.
    await frame(f, mode, "/inbox");
    // The secret asks are non-blocking: their group is unfolded so their rows show.
    await app.run(`(() => { const b = [...document.querySelectorAll('.main.akn button[aria-expanded="false"]')].find((x) => /Non-blocking/.test(x.textContent)); b?.click(); return !!b; })()`);
    await sleep(400);
    // The newest asks stand past the group's fold: shown whole.
    await app.run(`(() => { const b = [...document.querySelectorAll('.main.akn button')].find((x) => /^Show \\d+ more$/.test(x.textContent.trim())); b?.click(); return !!b; })()`);
    await sleep(400);
    await app.run(`document.querySelector('.main.akn li .akr-key')?.closest('li')?.scrollIntoView({ block: 'center' }); true`);
    await shot(L("inbox"));
    // The ask's page, a new name: fresh, then filled.
    await frame(f, mode, `/inbox/${a.token}`);
    await app.until(`!!document.querySelector('${page(a.token)} .um-secret-in')`, 20_000);
    await shot(L("token-fresh"));
    await click(`${page(a.token)} .um-secret-bar .u-btn.pri`);
    await shot(L("token-pressed-empty"));
    await typeInto(`${page(a.token)} .um-secret-in`, TOKEN);
    await shot(L("token-filled"));
    await click(`${page(a.token)} .um-secret-b[aria-label="Show secret"]`);
    await shot(L("token-shown"));
    // Answer in words, and the guard for words that look like a secret.
    await clickText(`${page(a.token)} .um-secret-lk`, "Answer in words");
    await sleep(300);
    await typeInto(`${page(a.token)} .um-secret-bar textarea`, `Here it is: ${TOKEN}`);
    await clickText(`${page(a.token)} .um-secret-bar .u-btn`, "Send answer");
    await shot(L("token-words-guard"));
    // Moved into the covered field, then saved: the answered form, from the hub.
    await clickText(`${page(a.token)} .um-secret-guard .u-btn`, "Move it to the secret field");
    await shot(L("token-moved"));
    await click(`${page(a.token)} .um-secret-b`); // Clear
    await typeInto(`${page(a.token)} .um-secret-in`, TOKEN);
    await click(`${page(a.token)} .um-secret-bar .u-btn.pri`);
    await app.until(`!!document.querySelector('${page(a.token)} .um-secret[data-mode=sealed]')`, 20_000);
    await shot(L("token-saved"));
    // A key of several lines, shown.
    await frame(f, mode, `/inbox/${a.deploy}`);
    await app.until(`!!document.querySelector('${page(a.deploy)} .um-secret-in')`, 20_000);
    await app.run(`(() => { const el = document.querySelector('${page(a.deploy)} .um-secret-in'); el.focus(); const dt = new DataTransfer(); dt.setData('text/plain', ${J(PEM())}); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
    await shot(L("deploy-filled"));
    await click(`${page(a.deploy)} .um-secret-b[aria-label="Show secret"]`);
    await shot(L("deploy-shown"));
    // A name saved already: it opens on From vault; then Replace.
    await frame(f, mode, `/inbox/${a.stripe}`);
    await app.until(`!!document.querySelector('${page(a.stripe)} .um-secret[data-mode=saved]')`, 20_000);
    await shot(L("stripe-saved"));
    await clickText(`${page(a.stripe)} .um-secret-seg button, ${page(a.stripe)} .um-secret-seg [role=radio]`, "New value");
    await sleep(300);
    await typeInto(`${page(a.stripe)} .um-secret-in`, ["sk", "live", "SAMPLE", "new", "value"].join("_"));
    await shot(L("stripe-paste-over"));
    await click(`${page(a.stripe)} .um-secret-bar .u-btn.pri`);
    await app.until(`!!document.querySelector('.um-secret-rs')`, 10_000);
    await shot(L("stripe-replace-sheet"));
    await click(`.um-secret-rs .um-secret-keep`);
    // Several parts: two secret parts, each with its bar in the flow; a secret part beside the page's own bar.
    await frame(f, mode, `/inbox/${a.two}`);
    await app.until(`document.querySelectorAll('${page(a.two)} .um-secret-in').length === 2`, 20_000);
    await shot(L("two-secret-parts"));
    await app.run(`(() => { const m = document.querySelector('.main.akv'); const sc = m?.closest('.col') ?? document.scrollingElement; window.scrollTo(0, document.body.scrollHeight); m?.scrollTo?.(0, m.scrollHeight); return !!sc; })()`);
    await shot(L("two-secret-parts-end"));
    await frame(f, mode, `/inbox/${a.mixed}`);
    await app.until(`!!document.querySelector('${page(a.mixed)} .um-secret-in')`, 20_000);
    await app.run(`window.scrollTo(0, document.body.scrollHeight); document.querySelector('.main.akv')?.scrollTo?.(0, 1e6); true`);
    await shot(L("mixed-secret-and-approve"));
    // Long secret-only asks (#31708 Minor 1), on the desktop frame (desktop, tablet): the bar docked on the pane's foot
    // from the top; at the end, (a) still on it (the ask ends there) and (b) over "What it rests on", never covering it.
    if (f.name !== "phone") {
      for (const [k, id, after] of [["long", a.long, false], ["long-backing", a.longBk, true]]) {
        await frame(f, mode, `/inbox/${id}`);
        await app.until(`!!document.querySelector('${page(id)} .um-secret-stick > .um-secret-bar')`, 20_000);
        const top = await dock(id, "top");
        check(`${tag} ${k}: the ask scrolls under a sticky bar`, top?.position === "sticky" && top.overflow, top);
        // Never vacuous: "What it rests on" is drawn (its top measured) on either side of the parts.
        check(`${tag} ${k}: "What it rests on" ${after ? "after" : "before"} the parts`, top?.backingTop != null && top.backingAfter === after, top);
        await shot(L(`${k}-top`));
        // Its part on screen, the bar's own place past the foot: docked on the pane's very foot, no strip under it.
        const docked = await dock(id, "docked");
        check(`${tag} ${k}: docked, the bar's foot on the pane's foot (±1px)`, docked && docked.barBottom < docked.own - docked.scrollTop + docked.paneTop - 1 && Math.abs(docked.barBottom - docked.paneBottom) <= 1, docked);
        await shot(L(`${k}-docked`));
        const end = await dock(id, "end");
        if (after) check(`${tag} ${k}: at the end, "What it rests on" starts at or under the bar's foot`, end && end.backingTop !== null && end.backingTop >= end.barBottom, end);
        else check(`${tag} ${k}: at the end, the bar's foot still on the pane's foot (±1px)`, end && Math.abs(end.barBottom - end.paneBottom) <= 1, end);
        await shot(L(`${k}-end`));
        if (f.name === "tablet" && !after) {
          // An iPad's home indicator, set (a headless browser has none): the bar reaches past it, its buttons clear of it.
          await app.run(`(() => { const s = document.createElement('style'); s.id = 'shot-safe-b'; s.textContent = 'html:root{--u-safe-b:20px}'; document.head.append(s); return true; })()`);
          for (const at of ["docked", "end"]) {
            const g = await dock(id, at);
            check(`${tag} ${k} safe ${at}: --u-safe-b is 20px`, g?.safe === "20px", g);
            check(`${tag} ${k} safe ${at}: the bar's foot on the pane's foot (±1px)`, g && Math.abs(g.barBottom - g.paneBottom) <= 1, g);
            check(`${tag} ${k} safe ${at}: the buttons 16px + 20px above the bar's foot`, g && g.actsBottom !== null && g.actsBottom <= g.barBottom - 36 + 1, g);
            await shot(L(`${k}-safe-${at}`));
          }
          await app.run(`(document.getElementById('shot-safe-b')?.remove(), true)`);
        }
      }
    }
    // The card in its thread, and the composer's guard.
    await frame(f, mode, `/t/${thread}`);
    await app.until(`!!document.querySelector('.um-secret-inl')`, 20_000);
    await app.run(`document.querySelector('.um-secret-inl')?.scrollIntoView({ block: 'start' }); true`);
    await shot(L("thread-card"));
    await typeInto(`#msg`, `token ${TOKEN}`);
    await app.run(`(() => { const f = document.querySelector('#msg')?.closest('form'); f?.requestSubmit(); return !!f; })()`);
    await app.until(`!!document.querySelector('.um-secret-cg')`, 10_000).catch(() => null);
    await shot(L("thread-composer-guard"));
    await clickText(`.um-secret-cg .u-btn`, "Move it to the secret field");
    await shot(L("thread-moved"));
  }
}
await app.close();
const failed = checks.filter((c) => !c.ok);
writeFileSync(join(OUT, "checks.json"), J({ sha: process.env.PILL_SHOT_SHA ?? null, checks }, null, 2));
console.log(`secret-ask-shots: ${n} shots in ${OUT}; long-ask checks ${checks.length - failed.length}/${checks.length}`);
process.exit(failed.length || !checks.length ? 1 : 0);
