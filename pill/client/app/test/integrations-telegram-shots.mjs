// Pictures of Telegram's sign-in for the UI quality gate's Layer 3 (engineering/ui-quality-gate), at desktop (1440x900,
// a mouse), tablet (834x1194, a finger) and phone (390x844, a finger), in Ink (dark) and Paper (light): the real app on
// a real hub and a real `pill-node`, whose sign-in runs whole on a stand-in Telethon (integrations-telegram-live.mjs).
// Each surface of the spec's inventory (`#53416` §4):
//
//   1a-qr-idle            the sheet as it opens on QR, this machine holding a Telegram app
//   1c-no-app             on a machine built without one: said, and its one action
//   1d-older-pill         on a machine whose Pill is from before it: update it
//   2a-qr-generating      Show a QR code pressed, before the first comes
//   2b-qr-live            the QR, what to do with it, Stop waiting
//   2c-qr-stopped         Stop waiting pressed
//   3a-phone-idle         the phone number
//   3a-phone-sending      the number with Telegram, its code not sent yet: Stop waiting alone
//   3a-phone-refused      a number Telegram does not know: Send code is back
//   3b-phone-code         the code, and where Telegram sent it
//   3c-phone-code-wrong   a wrong one
//   3d-phone-code-refused one its machine would not take, in its own words (owner_step.rs), closed as a sentence: the one
//                         answer stood in here, as a sign-in reaches it only by losing a race
//   4a-password           the cloud password, with the account's hint
//   4b-password-wrong     a wrong one
//   4c-checking           signed in, the profile being checked
//   4d-named              the last step
//   4e-flood              Telegram asks to wait
//   5-session-string      the pasted way, and the line back
//   5b-session-no-app     the same on a machine built without one: no line back
//   6a-connected          Telegram's page, connected
//   6b-profile            the profile's page
//   6c-signed-out         the same, signed out: Sign in again
//   6d-again              its sheet
//   7-legacy              the sheet on a hub that offers no sign-in in the app: one way in, no line to another
//
// Not a test: it says what it could not reach and goes on.
//
//   CHROME=… node test/integrations-telegram-shots.mjs [folder]   SHOTS_VIEWS=desktop,tablet,phone  SHOTS_MODES=ink,paper

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { cmd, missing, rows, sleep } from "./integrations-live-node.mjs";
import { CODE, PASSWORD, PHONE, SHEET, field, offerInAppLogin, olderPill, openSheet, passwordField, press, sheetText, telegramNode, type, typePassword, until } from "./integrations-telegram-live.mjs";

const lack = missing();
if (lack) {
  console.error(lack);
  process.exit(1);
}
offerInAppLogin();
const out = resolve(process.argv[2] ?? process.env.SHOTS_DIR ?? "/tmp/telegram-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const notes = [];
const missed = [];
let taken = 0;

async function shot(app, name, tag, { must = [], never = [], page = false } = {}) {
  await sleep(450);
  const words = String(await app.run(page ? "document.querySelector('.us-page')?.innerText ?? ''" : `${SHEET}?.innerText ?? ''`));
  const sideways = await app.run("document.documentElement.scrollWidth - innerWidth");
  const { data } = await app.send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(out, `${name}-${tag}.png`), Buffer.from(data, "base64"));
  taken++;
  const bad = [...must.filter((m) => !words.includes(m)).map((m) => `missing "${m}"`), ...never.filter((n) => words.includes(n)).map((n) => `says "${n}"`), ...(sideways > 0 ? [`sideways ${sideways}px`] : [])];
  notes.push(`${name}-${tag}: ${bad.length ? `NOT AS ASKED ${bad.join("; ")} | ${words.replace(/\s+/g, " ").slice(0, 500)}` : "ok"}`);
  if (bad.length) missed.push(`${name}-${tag}: ${bad.join("; ")}`);
}

/** The machine's own words for an answer it was not asked for (`owner_step.rs`), as it writes them for its logs. */
const REFUSED = "that sign-in is not asking for that now";
/** While `__tgRefuse` is set, the page's line to the sync worker answers what is typed with it. */
const REFUSE = `(() => {
  const Real = globalThis.Worker;
  globalThis.Worker = class extends Real {
    postMessage(m, ...rest) {
      if (globalThis.__tgRefuse && m?.op === "cmd" && m.name === "integration.owner_step_input") {
        const why = globalThis.__tgRefuse;
        const data = { op: "answer", answer: { id: m.id, ok: false, reason: why, rejected: { kind: "invalid", why } } };
        return void setTimeout(() => this.dispatchEvent(new MessageEvent("message", { data })), 40);
      }
      return super.postMessage(m, ...rest);
    }
  };
})();`;

const load = async (app, mode) => {
  await app.send("Page.navigate", { url: "about:blank" });
  await sleep(200);
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
  await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
  await sleep(500);
};
const closeSheet = async (app) => {
  await app.run(`(${SHEET}?.querySelector('.u-sheet-x')?.click(), true)`);
  await app.until("!document.querySelector('.u-sheet')", 5000).catch(() => {});
  await sleep(500);
};
const page = async (app, path) => {
  await app.run(`(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", path })} }), true)`);
  await app.until("!!document.querySelector('.us-page #us-t')?.textContent", 20_000);
  await sleep(600);
};
const forget = (app) => {
  for (const p of rows(app.hub, "integration_profile").filter((p) => p.integration_id === "telegram")) cmd(app.hub, "integration.profile_remove", { profile: p.id });
  for (const c of rows(app.hub, "integration_connection").filter((c) => c.integration_id === "telegram")) cmd(app.hub, "integration.disconnect", { connection: c.id });
};
/** The sheet on the way asked, whichever this view starts on. */
const on = async (app, how) => press(app, how === "qr" ? /^QR code$/ : /^Phone & code$/);

async function walk(app, node, bare, tag, mode) {
  forget(app);
  await olderPill(app, bare.id);
  await load(app, mode);
  await openSheet(app, { node: bare.id });
  await shot(app, "1d-older-pill", tag, { must: ["Update Pill on Bare server", "Use a session string"], never: ["built without", "Show a QR code", "Send code"] });
  await closeSheet(app);
  await olderPill(app, "");
  await load(app, mode);
  node.scenario({ qr: ["approve"], ttl: 30, password: PASSWORD, hint: "my dog" });
  node.slow(0);

  await openSheet(app, { node: node.id });
  await on(app, "qr");
  await shot(app, "1a-qr-idle", tag, { must: ["QR code", "Phone & code", "Show a QR code", "Use a session string instead"], never: ["own Telegram app", "API ID", "How to connect"] });
  await press(app, /^Show a QR code$/);
  await shot(app, "2a-qr-generating", tag, {});
  await until(() => app.run(`!!${SHEET}?.querySelector('.um-int-qr svg')`), 60_000);
  await shot(app, "2b-qr-live", tag, { must: ["Link Desktop Device", "New code in", "Stop waiting"], never: ["Open in Telegram", "session string"] });
  await press(app, /^Stop waiting$/);
  await shot(app, "2c-qr-stopped", tag, { must: ["Stopped waiting.", "Show a QR code"] });
  await closeSheet(app);

  await openSheet(app, { node: bare.id });
  await shot(app, "1c-no-app", tag, { must: ["Not available on Bare server", "built without Telegram sign-in", "Use a session string"], never: ["Show a QR code", "Send code", "API ID", "instead"] });
  await press(app, /^Use a session string$/);
  await shot(app, "5b-session-no-app", tag, { must: ["API ID", "API hash", "Session string"], never: ["Show a QR code", "QR code or phone"] });
  await closeSheet(app);
  await openSheet(app, { node: node.id });
  await press(app, /^Use a session string instead$/);
  await shot(app, "5-session-string", tag, { must: ["QR code or phone", "API ID", "API hash", "Session string"], never: ["Show a QR code"] });
  await closeSheet(app);

  node.scenario({ phone: "15555550100", code: CODE, raise: { code: ["FloodWaitError", 290] } });
  await openSheet(app, { node: node.id });
  await on(app, "phone");
  await type(app, "Phone number", PHONE);
  await press(app, /^Send code$/);
  await until(() => field(app, "Code"), 60_000);
  await type(app, "Code", CODE);
  await press(app, /^Continue$/);
  await until(async () => /wait 5 minutes/.test(await sheetText(app)));
  await shot(app, "4e-flood", tag, { must: ["Telegram asks you to wait 5 minutes before trying again", "Send code"] });
  await closeSheet(app);

  node.scenario({ phone: "15555550100", code: CODE, password: PASSWORD, hint: "my dog", delivery: "SentCodeTypeApp" });
  node.slow(4);
  await openSheet(app, { node: node.id });
  await on(app, "phone");
  await shot(app, "3a-phone-idle", tag, { must: ["Phone number", "Send code"], never: ["Show a QR code"] });
  await type(app, "Phone number", "+1 555 555 0199");
  node.holdCode(true);
  const asked = node.codesAsked();
  await press(app, /^Send code$/);
  await until(() => node.codesAsked() > asked, 60_000);
  await shot(app, "3a-phone-sending", tag, { must: ["Asking for a code…", "Stop waiting"], never: ["Send code"] });
  node.holdCode(false);
  await until(async () => (await field(app, "Phone number"))?.bad, 60_000);
  await shot(app, "3a-phone-refused", tag, { must: ["Send code", "Stop waiting"] });
  await type(app, "Phone number", PHONE);
  await press(app, /^Send code$/);
  await until(() => field(app, "Code"), 60_000);
  await shot(app, "3b-phone-code", tag, { must: ["Sent to your Telegram app", "Continue", "Stop waiting"] });
  await app.run(`(globalThis.__tgRefuse = ${J(REFUSED)}, true)`);
  await type(app, "Code", "00000");
  await press(app, /^Continue$/);
  await until(async () => /not asking for that/.test(await sheetText(app)));
  await shot(app, "3d-phone-code-refused", tag, { must: ["That sign-in is not asking for that now."] });
  await app.run("(globalThis.__tgRefuse = '', true)");
  await type(app, "Code", "00000");
  await press(app, /^Continue$/);
  await until(async () => /not right/.test(await sheetText(app)));
  await shot(app, "3c-phone-code-wrong", tag, { must: ["That code is not right."] });
  await type(app, "Code", CODE);
  await press(app, /^Continue$/);
  await until(() => passwordField(app));
  await shot(app, "4a-password", tag, { must: ["Cloud password", "Your hint: my dog", "Continue"] });
  await typePassword(app, "a wrong one");
  await press(app, /^Continue$/);
  await until(async () => /not right/.test(await sheetText(app)));
  await shot(app, "4b-password-wrong", tag, { must: ["That password is not right.", "Your hint: my dog"] });
  await typePassword(app, PASSWORD);
  await press(app, /^Continue$/);
  await until(async () => /Signed in\./.test(await sheetText(app)));
  await shot(app, "4c-checking", tag, { must: ["Signed in."] });
  await until(async () => /Profile name/.test(await sheetText(app)), 30_000);
  await shot(app, "4d-named", tag, { must: ["Profile name", "Done"] });
  await press(app, /^Done$/);
  await sleep(600);

  const profile = rows(app.hub, "integration_profile").find((p) => p.integration_id === "telegram");
  await page(app, ["telegram"]);
  await shot(app, "6a-connected", tag, { page: true, must: ["Telegram"] });
  await page(app, ["telegram", profile?.slug ?? "personal"]);
  await shot(app, "6b-profile", tag, { page: true, must: ["QR code or phone"] });
  // Its session gone from the machine: the profile's own check says so.
  cmd(app.hub, "integration.owner_step", { integration_id: "telegram", profile_id: profile?.id, step: "logout" });
  await until(async () => /Sign in again/.test(await app.run("document.querySelector('.us-page')?.innerText ?? ''")));
  await shot(app, "6c-signed-out", tag, { page: true, must: ["Sign in again"] });
  await press(app, /^Sign in again$/, ".us-page");
  await app.until("!!document.querySelector('.u-sheet')", 10_000).catch(() => {});
  await shot(app, "6d-again", tag, { must: ["Sign in to Telegram again"] });
  await closeSheet(app);
}

const VIEWS = [
  ["desktop", 1440, 900, false],
  ["tablet", 834, 1194, true],
  ["phone", 390, 844, true],
].filter(([view]) => !process.env.SHOTS_VIEWS || process.env.SHOTS_VIEWS.split(",").includes(view));
const MODES = ["ink", "paper"].filter((m) => !process.env.SHOTS_MODES || process.env.SHOTS_MODES.split(",").includes(m));

for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, plugins: true });
  const nodes = [];
  try {
    await app.send("Page.addScriptToEvaluateOnNewDocument", { source: REFUSE });
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    nodes.push(await telegramNode(app));
    nodes.push(await telegramNode(app, { name: "Bare server", holds: false }));
    for (const mode of MODES) await walk(app, nodes[0], nodes[1], `${view}-${mode === "ink" ? "dark" : "light"}`, mode).catch((e) => missed.push(`${view}-${mode}: ${String(e.message ?? e).slice(0, 300)}`));
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    for (const node of nodes) await node.stop();
    await app.close();
  }
}
// A hub that does not offer it (an older one, or one told to leave it out): Telegram's one way in from before.
offerInAppLogin(false);
for (const [view, width, height, finger] of VIEWS) {
  const app = await openApp({ width, height, plugins: true });
  let node;
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    node = await telegramNode(app);
    for (const mode of MODES) {
      await load(app, mode);
      await openSheet(app, { node: node.id });
      await shot(app, "7-legacy", `${view}-${mode === "ink" ? "dark" : "light"}`, { must: ["API ID", "API hash", "Session string"], never: ["QR code or phone", "Phone & code", "How to connect", "instead"] });
      await closeSheet(app);
    }
  } catch (e) {
    missed.push(`7-legacy ${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await node?.stop();
    await app.close();
  }
}
rmSync(join(out, "notes.txt"), { force: true });
writeFileSync(join(out, "notes.txt"), `${notes.join("\n")}\n\n${missed.length ? `not as asked:\n  ${missed.join("\n  ")}` : "every picture as asked"}\n`);
console.log(notes.join("\n"));
console.log(`shots: ${taken} taken in ${out}${missed.length ? `\nnot as asked:\n  ${missed.join("\n  ")}` : ""}`);
