// "Connect" on Telegram, pressed before the hub's catalog has come (`#67928`): pictures for the UI quality gate's Layer 3,
// at desktop (1440x900, a mouse), tablet (834x1194, a finger) and phone (390x844, a finger), in Ink (dark) and Paper
// (light): the real app on a real hub and a real `pill-node`, as integrations-telegram-again-shots.mjs has it. Only the
// page's own `integration.catalog` reads are held or refused on their way out; every answer shown is the hub's.
//
//   connect-loading              the catalog on its way
//   connect-retry                it failed: said, and Try again
//   connect-resolved-offered     Try again pressed, and the hub offers the sign-in: its QR or phone
//   connect-resolved-unoffered   the same on a hub that does not offer it: the pasted session's form
//
// Each is held to its words, to no word of the others, to no sideways scroll, and to the focus staying in the sheet; the
// wait's own eight seconds are run out once on each screen, and a second profile's wait has the title its sheet has.
// Exits 1 where one is not as asked, or the page said an error.
//
//   CHROME=… node test/integrations-telegram-connect-shots.mjs [folder]   SHOTS_VIEWS=desktop,tablet,phone  SHOTS_MODES=ink,paper

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, createdId, missing, rows, sleep } from "./integrations-live-node.mjs";
import { LEFT_OUT, SHEET, offerInAppLogin, press, sheetText, telegramNode, until } from "./integrations-telegram-live.mjs";

const lack = missing();
if (lack) {
  console.error(lack);
  process.exit(1);
}
offerInAppLogin();
const out = resolve(process.argv[2] ?? process.env.SHOTS_DIR ?? "/tmp/telegram-connect-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const notes = [];
const missed = [];
let taken = 0;

const TITLE = "Connect Telegram";
const ANOTHER = "New Telegram profile";
const LOST = "Sign-in options did not load.";
const FORM = ["API ID", "API hash", "Session string"];
const WAYS = ["QR code", "Phone & code"];

/** The page's catalog reads, by the word kept in `sessionStorage`: "hold" (never answered), "fail" (refused), else sent. */
const GATE = `(() => {
  const Real = globalThis.Worker;
  // What the last press landed on.
  addEventListener("mousedown", (e) => (globalThis.__pressed = e.target.closest?.("button")?.textContent.trim() || e.target.className || e.target.nodeName), true);
  globalThis.Worker = class extends Real {
    postMessage(m, ...rest) {
      const how = sessionStorage.getItem("catalog-reads");
      if (how && m && m.req !== undefined && JSON.stringify(m.ask ?? "").includes('"integration.catalog"')) {
        globalThis.__catalogStopped = (globalThis.__catalogStopped ?? 0) + 1;
        if (how === "fail") setTimeout(() => this.dispatchEvent(new MessageEvent("message", { data: { op: "reply", req: m.req, failed: "the hub is busy" } })), 0);
        return;
      }
      return super.postMessage(m, ...rest);
    }
  };
})();`;
const reads = (app, how) => app.run(`(${how ? `sessionStorage.setItem("catalog-reads", ${J(how)})` : 'sessionStorage.removeItem("catalog-reads")'}, true)`);

async function shot(app, name, tag, { must = [], never = [], foot }) {
  await sleep(500);
  const words = String(await sheetText(app));
  const seen = await app.run(`(() => { const s = ${SHEET}; return { sideways: document.documentElement.scrollWidth - innerWidth, inside: s ? s.scrollWidth - s.clientWidth : 0, focus: !!s && s.contains(document.activeElement), sheets: document.querySelectorAll('.u-sheet').length, foot: [...(s?.querySelectorAll('.u-sheet-f button') ?? [])].filter((b) => b.getClientRects().length).map((b) => b.textContent.trim()) }; })()`);
  const { data } = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(out, `${name}-${tag}.png`), Buffer.from(data, "base64"));
  taken++;
  const bad = [
    ...[TITLE, ...must].filter((m) => !words.includes(m)).map((m) => `missing "${m}"`),
    ...never.filter((n) => words.includes(n)).map((n) => `says "${n}"`),
    ...(seen.sideways > 0 || seen.inside > 0 ? [`sideways ${seen.sideways}/${seen.inside}px`] : []),
    ...(seen.focus ? [] : ["the focus is not in the sheet"]),
    ...(seen.sheets === 1 ? [] : [`${seen.sheets} sheets`]),
    ...(!foot || J(foot) === J(seen.foot) ? [] : [`foot ${J(seen.foot)}`]),
  ];
  notes.push(`${name}-${tag}: ${bad.length ? `NOT AS ASKED ${bad.join("; ")} | ${words.replace(/\s+/g, " ").slice(0, 400)}` : "ok"}`);
  if (bad.length) missed.push(`${name}-${tag}: ${bad.join("; ")}`);
}

/** The app opened anew in `mode` with its catalog reads as `how` says, on Telegram's page. */
async function page(app, mode, how) {
  await reads(app, how);
  await app.send("Page.navigate", { url: "about:blank" });
  await sleep(200);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)} && Array.isArray(__pill.the?.()?.status?.features)`, 30_000);
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path: ["telegram"] })} }), true)`);
  await app.until("!!document.querySelector('.us-page #us-t')?.textContent", 20_000);
  await sleep(500);
}
/** The same, then its own Connect pressed. */
async function connect(app, mode, how) {
  await page(app, mode, how);
  await app.until("!!document.querySelector('.us-page .um-int-connect:not([disabled])')", 10_000);
  const at = await app.run("(() => { const b = document.querySelector('.us-page .um-int-connect'); b.scrollIntoView({ block: 'center' }); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await app.send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 });
  await app.until(`!!${SHEET}`, 10_000);
}
const heading = (app) => app.run(`${SHEET}?.querySelector('.u-sheet-h')?.innerText.trim() ?? ''`);
const close = async (app) => {
  await app.run(`(${SHEET}?.querySelector('.u-sheet-x')?.click(), true)`);
  await app.until("!document.querySelector('.u-sheet')", 5000);
};
/** The sheet has come to rest: a phone's slides up for 320ms, and a press aimed at it meanwhile lands elsewhere. */
const settled = (app) =>
  app.until(`(() => { const s = ${SHEET}; return !!s && s.getAnimations().every((a) => a.playState !== 'running'); })()`, 5000);
/** The way in the sheet and its scrim were drawn with: the wait's have one, the real sheet in its place none. */
const wayIn = (app) => app.run(`(() => { const s = ${SHEET}; const of = (el) => (el ? getComputedStyle(el).animationName : 'missing'); return [of(s), of(s?.previousElementSibling)].join(); })()`);
/** Try again pressed, once the sheet is at rest; an error where the press landed on anything else. */
async function tryAgain(app) {
  await settled(app);
  await app.run("(globalThis.__pressed = '', true)");
  await press(app, /^Try again$/);
  const on = await app.run("globalThis.__pressed");
  if (on !== "Try again") throw new Error(`the press on Try again landed on ${J(on)}`);
}
/**
 * The sheet Connect opens starts on the hub's own machine, here the demo's "Studio server", whose Pill is from before
 * this sign-in: the real `pill-node` is chosen under Runs on, as a member would.
 */
async function onLiveStudio(app) {
  const at = `${SHEET}?.querySelector('.um-int-setup-on [data-k=on] select')`;
  if (!(await until(() => app.run(`!!${at}`), 15_000))) throw new Error(`no Runs on to choose from: ${(await sheetText(app)).replace(/\s+/g, " ").slice(0, 200)}`);
  const had = await app.run(`(() => { const s = ${at}; const o = [...s.options].find((o) => o.textContent.trim() === 'Live studio' && !o.disabled); if (!o) return ''; s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); return o.value; })()`);
  if (!had) throw new Error("Live studio is not offered under Runs on");
}
const says = (app, words, ms) => until(async () => (await sheetText(app)).includes(words), ms);

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));
const MODES = ["ink", "paper"].filter((m) => !process.env.SHOTS_MODES || process.env.SHOTS_MODES.split(",").includes(m));

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, plugins: true, restartable: true, listen: true });
  let node;
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: GATE });
    node = await telegramNode(app);
    for (const mode of MODES) {
      const tag = `${view}-${mode === "ink" ? "dark" : "light"}`;
      try {
        await connect(app, mode, "hold");
        await shot(app, "connect-loading", tag, { never: [LOST, ...FORM, ...WAYS], foot: ["Cancel"] });
        if (!(await app.run("globalThis.__catalogStopped > 0"))) missed.push(`${tag}: no catalog read was held`);
        // Never answered: said once the wait runs out, and Try again goes past the read still out.
        if (mode === MODES[0]) {
          if (!(await says(app, LOST, 12_000))) missed.push(`${tag}: the wait never ended`);
          // Held again: Try again stays, busy, with its focus, and the wait runs out once more.
          await tryAgain(app);
          const at = await app.run("document.activeElement?.textContent.trim() + (document.activeElement?.getAttribute('aria-busy') === 'true' ? ', busy' : '')");
          if (at !== "Try again, busy" || (await sheetText(app)).includes(LOST)) missed.push(`${tag}: after Try again the focus is on ${J(at)}`);
          if (!(await says(app, LOST, 12_000))) missed.push(`${tag}: the second wait never ended`);
          await reads(app, "");
          await tryAgain(app);
          await onLiveStudio(app);
          if (!(await says(app, WAYS[1], 15_000))) missed.push(`${tag}: Try again did not go past the held read`);
        }
        await close(app);
        await connect(app, mode, "fail");
        await says(app, LOST, 5000);
        const first = await wayIn(app);
        await shot(app, "connect-retry", tag, { must: [LOST], never: [...FORM, ...WAYS], foot: ["Cancel", "Try again"] });
        await reads(app, "");
        await tryAgain(app);
        await until(() => app.run(`!!${SHEET}?.querySelector('.um-int-setup-on')`), 15_000);
        const second = await wayIn(app);
        await onLiveStudio(app);
        await says(app, WAYS[1], 15_000);
        if (/none|missing/.test(first) || second !== "none,none") missed.push(`${tag}: the wait came in by ${J(first)}, the sheet in its place by ${J(second)}`);
        await shot(app, "connect-resolved-offered", tag, { must: [...WAYS, "Show a QR code"].slice(0, finger && width < 600 ? 2 : 3), never: [LOST, ...FORM] });
        await close(app);
      } catch (e) {
        missed.push(`${tag}: ${String(e.message ?? e).slice(0, 300)}`);
      }
    }
    // With a profile already, the wait and the sheet that takes its place are both for another one.
    try {
      const kept = cmd(app.hub, "integration.connect", { integration_id: "telegram", default_node: node.id });
      const added = cmd(app.hub, "integration.profile_add", { integration_id: "telegram", name: "Personal", slug: "personal", provider: "telegram_login", node: node.id });
      const profile = createdId(added);
      if (!profile) throw new Error(`no profile: ${J(kept)} ${J(added)}`);
      await page(app, MODES[0], "hold");
      await app.run(`(__pill.integrations.openSetup(${J({ integration: "telegram" })}), true)`);
      await app.until(`!!${SHEET}`, 10_000);
      await settled(app);
      const waits = [await heading(app), await app.run(`!!${SHEET}.querySelector('.u-sk')`)];
      await says(app, LOST, 12_000);
      await reads(app, "");
      await tryAgain(app);
      await until(() => app.run(`!!${SHEET}?.querySelector('.um-int-setup-on')`), 15_000);
      const drawn = await heading(app);
      if (J([...waits, drawn]) !== J([ANOTHER, true, ANOTHER])) missed.push(`${view}: another profile's wait is ${J(waits)}, its sheet ${J(drawn)}`);
      else notes.push(`another-profile-${view}: ok`);
      await close(app);
      cmd(app.hub, "integration.profile_remove", { profile });
      for (const c of rows(app.hub, "integration_connection").filter((c) => c.integration_id === "telegram")) cmd(app.hub, "integration.disconnect", { connection: c.id });
      if (!(await until(() => !rows(app.hub, "integration_profile").some((p) => p.integration_id === "telegram"), 5000))) throw new Error("the profile was not taken back");
    } catch (e) {
      missed.push(`another-profile-${view}: ${String(e.message ?? e).slice(0, 300)}`);
    }
    // The same hub, now told to leave the sign-in out: Telegram has its one way in from before. The page is left first, so
    // its line is not dialled while the hub is away.
    await app.send("Page.navigate", { url: "about:blank" });
    await sleep(300);
    await app.restartHub(undefined, LEFT_OUT);
    // Back in the app: a blank page has no storage to keep the next word for its reads in.
    await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/` });
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    for (const mode of MODES) {
      const tag = `${view}-${mode === "ink" ? "dark" : "light"}`;
      try {
        await connect(app, mode, "fail");
        await says(app, LOST, 5000);
        await reads(app, "");
        await tryAgain(app);
        await says(app, FORM[2], 15_000);
        await shot(app, "connect-resolved-unoffered", tag, { must: FORM, never: [LOST, ...WAYS], foot: ["Cancel", "Test and connect"] });
        await close(app);
      } catch (e) {
        missed.push(`connect-resolved-unoffered-${tag}: ${String(e.message ?? e).slice(0, 300)}`);
      }
    }
    const errors = app.said.filter((s) => s.level === "error").map((s) => s.text.slice(0, 300));
    notes.push(`${view}: ${errors.length} console or page errors`);
    if (errors.length) missed.push(`${view}: the page said ${J([...new Set(errors)].slice(0, 6))}`);
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 400)}`);
  } finally {
    await node?.stop();
    await app.close();
  }
}
writeFileSync(join(out, "notes.txt"), `${notes.join("\n")}\n\n${missed.length ? `not as asked:\n  ${missed.join("\n  ")}` : "every picture as asked"}\n`);
console.log(notes.join("\n"));
console.log(`shots: ${taken} taken in ${out}${missed.length ? `\nnot as asked:\n  ${missed.join("\n  ")}` : ""}`);
process.exitCode = missed.length ? 1 : 0;
