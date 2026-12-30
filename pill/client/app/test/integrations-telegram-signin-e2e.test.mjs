// Telegram's own sign-in (`#53416`), end to end: the real page, hub, node and sign-in driver, with a stand-in Telethon
// (integrations-telegram-live.mjs). A QR drawn live and drawn again, scanned, then the cloud password; a phone number,
// a wrong code, the right one and the password; the server run on Pill's own Telegram app with nothing of it kept; a
// machine built without that app; switching way mid-sign-in, and after a try that failed; and that nothing typed, nor
// the session, is anywhere but the profile's sealed file on its machine. All on a public hub, which offers it; two are on
// one told to leave it out, one of them after a sign-in: there Telegram is as it was, a pasted session string.
//
//   CHROME=… node --test test/integrations-telegram-signin-e2e.test.mjs   (release pill-hub, pill-node, stand-in node; python3)

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { saidAt } from "./product-features.mjs";
import { SPY, cmd, missing, rows, sleep } from "./integrations-live-node.mjs";
import { CODE, LEFT_OUT, NODE_APP, OWN, PASSWORD, PASTED, PHONE, SHEET, field, holding, offerInAppLogin, olderPill, openSheet, passwordField, pastePassword, press, sheetText, telegramNode, type, typePassword, typeSecret, until } from "./integrations-telegram-live.mjs";

const why = missing();
const SESSION = "1AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8g";
const profiles = (app) => rows(app.hub, "integration_profile").filter((p) => p.integration_id === "telegram");
const plate = (app) => app.run(`${SHEET}?.querySelector('.um-int-qr svg path')?.getAttribute('d') ?? ''`);
const says = (app, re, ms) => until(async () => re.test(await sheetText(app)), ms);

async function world(t, view = { width: 1440, height: 900 }, offered = true, more = {}) {
  offerInAppLogin(offered);
  const app = await openApp({ ...view, plugins: true, ...more, signal: t.signal });
  await app.send("Page.addScriptToEvaluateOnNewDocument", { source: SPY });
  const node = await telegramNode(app);
  await app.send("Page.reload", {});
  await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col') && Array.isArray(globalThis.__osSent)", 30_000);
  return { app, node };
}

/** Signed in and named: the profile checked good, its session sealed on its machine alone. */
async function signedIn(app, node, typed) {
  assert.ok(await press(app, /^Done$/), `the last step: ${await sheetText(app)}\n${node.log().slice(-2000)}`);
  const [p, ...others] = profiles(app);
  assert.equal(others.length, 0, "one profile");
  assert.equal(p.auth_state, "ok", "its own check passed on the machine");
  assert.equal(p.provider, "telegram_login");
  assert.equal(p.name, "Personal", "named as an account, not for how it signs in");
  const sealed = node.secrets(p.slug);
  assert.equal(sealed.mode, 0o600);
  assert.ok(sealed.kept.TELEGRAM_SESSION_STRING.startsWith(SESSION));
  // The server was given Pill's own app by its machine, and the profile keeps nothing of one: no value, no secret.
  assert.equal(node.ranAs(), `${NODE_APP.PILL_TELEGRAM_API_ID} ${NODE_APP.PILL_TELEGRAM_API_HASH}`, "the server ran on the machine's app");
  assert.deepEqual([p.fields ?? {}, Object.keys(sealed.kept)], [{}, ["TELEGRAM_SESSION_STRING"]], "the session alone is kept");
  // Not on the hub, not in the node's log or any other file of its, not on this device.
  const secrets = [SESSION, NODE_APP.PILL_TELEGRAM_API_HASH, ...typed];
  for (const needle of secrets) {
    assert.deepEqual(holding(app.hub, needle), [], `the hub holds ${needle}`);
    assert.ok(!node.log().includes(needle), `the node logged ${needle}`);
    assert.deepEqual(holding(node.data, needle).filter((f) => !f.includes("/integrations/secrets/")), [], `the node keeps ${needle} elsewhere`);
  }
  const kept = await app.run(`(async () => { let out = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }); for (const { name } of await indexedDB.databases()) { const db = await new Promise((ok, no) => { const r = indexedDB.open(name); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); for (const s of db.objectStoreNames) out += JSON.stringify(await new Promise((ok) => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); })); db.close(); } return out; })()`);
  for (const needle of secrets) assert.ok(!String(kept).includes(needle), `this device keeps ${needle}`);
  return p;
}

test("a QR drawn live and again, scanned, then the cloud password asked again when wrong", { skip: why || false, timeout: 240_000 }, async (t) => {
  const { app, node } = await world(t);
  try {
    node.scenario({ qr: ["approve"], ttl: 5, password: PASSWORD, hint: "my dog" });
    await openSheet(app, { node: node.id });
    const idle = await sheetText(app);
    assert.match(idle, /QR code/);
    assert.match(idle, /Phone & code/);
    assert.equal(await app.run(`${SHEET}.querySelectorAll('.u-seg').length`), 1, "one switch: QR or phone");
    assert.match(idle, /Use a session string instead/);
    assert.doesNotMatch(idle, /own Telegram app|API ID|API hash|official Pill build/, "nothing of an app is asked for");
    // Its buttons stay the ones drawn while the machines' health beats behind it: a press is never lost to a new one.
    await app.run(`(() => { globalThis.__foot = 0; new MutationObserver((m) => (globalThis.__foot += m.length)).observe(${SHEET}.querySelector('.u-sheet-f'), { childList: true }); return true; })()`);
    await sleep(12_000);
    assert.equal(await app.run("globalThis.__foot"), 0, "the foot is not drawn again while nothing changes");
    assert.ok(await press(app, /^Show a QR code$/));
    const first = await until(() => plate(app), 60_000);
    assert.ok(first, `a QR is drawn: ${await sheetText(app)}\n${node.log().slice(-2000)}`);
    const live = await sheetText(app);
    assert.match(live, /Settings[\s,]+Devices[\s,]+Link Desktop Device/);
    assert.match(live, /New code in \ds/, "and when the next one comes");
    assert.doesNotMatch(live, /session string/, "no other way in while it waits");
    assert.equal(await app.run("document.querySelectorAll('a[href^=\"tg:\"]').length"), 0, "a login address is drawn, never opened");
    assert.doesNotMatch(live, /Open in Telegram/);
    assert.ok(await until(async () => (await plate(app)) && (await plate(app)) !== first, 15_000), "drawn again in place once it ran out");
    node.scan();
    assert.ok(await until(() => passwordField(app)), `the password is asked for: ${await sheetText(app)}`);
    assert.equal(await plate(app), "", "no QR left drawn");
    assert.ok(await until(async () => (await passwordField(app)).focused), "it takes the focus");
    let f = await passwordField(app);
    assert.deepEqual([f.covered, f.autocomplete], [true, "off"]);
    assert.match(f.says, /Your hint: my dog/);
    assert.ok(await press(app, /^Continue$/));
    assert.match((await passwordField(app)).says, /Type your password\./, "nothing empty is sent");
    await typePassword(app, "not-the-one-7Qx");
    await press(app, /^Continue$/);
    assert.ok(await until(async () => /not right/.test((await passwordField(app))?.says ?? "")), await sheetText(app));
    f = await passwordField(app);
    assert.equal(f.empty, true);
    assert.match(f.says, /Your hint: my dog/, "the hint stays beside the error");
    await typePassword(app, PASSWORD);
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await signedIn(app, node, ["not-the-one-7Qx", PASSWORD]);
  } finally {
    await node.stop();
    await app.close();
  }
});

test("a phone starts on its number: a wrong code, the right one, the password; the other way chosen ends it first", { skip: why || false, timeout: 240_000 }, async (t) => {
  const { app, node } = await world(t, { width: 390, height: 844 });
  try {
    node.scenario({ phone: "15555550100", code: CODE, password: PASSWORD, delivery: "SentCodeTypeSms", qr: ["hold"] });
    await openSheet(app, { node: node.id });
    const f = await field(app, "Phone number");
    assert.deepEqual([f?.type, f?.autocomplete], ["tel", "tel"], await sheetText(app));
    await press(app, /^QR code$/);
    assert.match(await sheetText(app), /To sign in on this one, use Phone & code\./);
    await press(app, /^Phone & code$/);
    assert.ok(await press(app, /^Send code$/));
    assert.match((await field(app, "Phone number")).says, /Type your phone number\./);
    assert.equal((await app.run("globalThis.__osSent")).filter((s) => s.name !== "integration.catalog").length, 0, "nothing sent, nothing made");
    // While Telegram has the number, the foot is Stop waiting alone; refused, Send code is back to be pressed.
    const foot = () => app.run(`[...${SHEET}.querySelectorAll('.u-sheet-f button')].map((b) => b.textContent.trim() + (b.disabled ? ' (off)' : ''))`);
    await type(app, "Phone number", "+1 555 555 0199");
    node.holdCode(true);
    const asked = node.codesAsked();
    await press(app, /^Send code$/);
    assert.ok(await until(() => node.codesAsked() > asked, 60_000), `the number is with Telegram: ${await sheetText(app)}\n${node.log().slice(-2000)}`);
    assert.deepEqual(await foot(), ["Stop waiting"]);
    node.holdCode(false);
    assert.ok(await until(async () => /country code/.test((await field(app, "Phone number"))?.says ?? "") && (await field(app, "Phone number")).bad, 60_000), `Telegram's word on it: ${await sheetText(app)}\n${node.log().slice(-2000)}`);
    assert.deepEqual(await foot(), ["Stop waiting", "Send code"]);
    await type(app, "Phone number", PHONE);
    await press(app, /^Send code$/);
    assert.ok(await until(() => field(app, "Code")), await sheetText(app));
    const code = await field(app, "Code");
    assert.deepEqual([code.inputmode, code.autocomplete, code.says], ["numeric", "one-time-code", "Sent by SMS."]);
    await type(app, "Code", "00000");
    await press(app, /^Continue$/);
    assert.ok(await until(async () => /not right/.test((await field(app, "Code"))?.says ?? "")), await sheetText(app));

    // The QR instead: this sign-in ends on the machine, a new one draws a QR, and back again.
    assert.ok(await press(app, /^QR code$/));
    assert.ok(await until(() => plate(app), 30_000), await sheetText(app));
    assert.ok((await app.run("globalThis.__osSent")).some((s) => s.name === "integration.owner_step_cancel"), "the first is called off");
    assert.ok(await press(app, /^Phone & code$/));
    assert.equal((await field(app, "Phone number")).value, PHONE, "the number typed is kept");
    assert.ok(await press(app, /^Send code$/));
    assert.ok(await until(() => field(app, "Code"), 30_000), await sheetText(app));
    await type(app, "Code", CODE);
    await press(app, /^Continue$/);
    assert.ok(await until(() => passwordField(app)), await sheetText(app));
    // Pasted with the line break a copy ends in: that goes, the password's own spaces do not.
    await pastePassword(app, `${PASSWORD}\n`);
    await press(app, /^Continue$/);
    await signedIn(app, node, [PHONE, "555 0100", PASSWORD]);
  } finally {
    await node.stop();
    await app.close();
  }
});

test("a machine built without Pill's Telegram app: said plainly, nothing to press there, and a session string connects on it", { skip: why || false, timeout: 240_000 }, async (t) => {
  const { app, node } = await world(t);
  let bare;
  try {
    bare = await telegramNode(app, { name: "Bare server", holds: false });
    await app.send("Page.reload", {});
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    await openSheet(app, { node: bare.id });
    assert.ok(await says(app, /Not available on Bare server\s+Pill there was built without Telegram sign-in\. Install an official build, or use a session string\./), await sheetText(app));
    assert.doesNotMatch(await sheetText(app), /Show a QR code|Send code|Phone & code|API ID|instead/);
    assert.equal(await app.run(`[...${SHEET}.querySelectorAll('button')].filter((b) => /session string/i.test(b.textContent)).length`), 1, "one thing to do");
    // Asked all the same, the hub says so too, and the machine is asked nothing.
    const refused = cmd(app.hub, "integration.owner_step_start", { integration_id: "telegram", provider: "telegram_login", node_id: bare.id });
    assert.match(JSON.stringify(refused), /built without Telegram sign-in/);
    assert.equal(profiles(app).length, 0);
    // The same machine, its Pill from before this sign-in: it is told to update, never that it was built without it.
    const reload = async () => {
      await app.send("Page.reload", {});
      await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
      await openSheet(app, { node: bare.id });
    };
    await olderPill(app, bare.id);
    await reload();
    assert.ok(await says(app, /Update Pill on Bare server\s+QR code and phone sign-in need a newer version there\. A session string works now\./), await sheetText(app));
    assert.doesNotMatch(await sheetText(app), /built without|official|Show a QR code|Send code/);
    await olderPill(app, "");
    await reload();

    assert.ok(await press(app, /^Use a session string$/));
    assert.ok(await type(app, "API ID", OWN.id), await sheetText(app));
    assert.doesNotMatch(await sheetText(app), /QR code or phone/, "no way back to what this machine cannot do");
    assert.ok(await typeSecret(app, "api_hash", OWN.hash));
    assert.ok(await typeSecret(app, "session_string", PASTED));
    assert.ok(await press(app, /^Test and connect$/));
    assert.ok(await press(app, /^Done$/), `${await sheetText(app)}\n${bare.log().slice(-2000)}`);
    const [p] = profiles(app);
    assert.deepEqual([p.provider, p.auth_state, p.fields], ["session_string", "ok", { api_id: OWN.id }]);
    assert.equal(bare.ranAs(), `${OWN.id} ${OWN.hash}`, "it runs on the app it was made with");
  } finally {
    await bare?.stop();
    await node.stop();
    await app.close();
  }
});

test("another way after a try that failed: a session string, then the QR; the QR, then a session string", { skip: why || false, timeout: 240_000 }, async (t) => {
  const { app, node } = await world(t);
  const paste = async () => {
    assert.ok(await type(app, "API ID", OWN.id), await sheetText(app));
    assert.ok(await typeSecret(app, "api_hash", OWN.hash));
    assert.ok(await typeSecret(app, "session_string", PASTED));
    assert.ok(await press(app, /^Test and connect$/));
  };
  try {
    // A session Telegram no longer knows: kept with its profile, its check refused.
    node.deny(true);
    await openSheet(app, { node: node.id });
    assert.ok(await press(app, /^Use a session string instead$/));
    await paste();
    assert.ok(await until(async () => !!(await app.run(`${SHEET}?.querySelector('.u-note.fault')?.textContent ?? ''`)), 60_000), await sheetText(app));
    assert.deepEqual(Object.keys(node.secrets(profiles(app)[0].slug).kept).sort(), ["TELEGRAM_API_HASH", "TELEGRAM_SESSION_STRING"], "kept for the next try");
    node.scenario({ qr: ["scan"] });

    // The QR with Pill's app: signed in, and what the check could not read says where the sign-in is still listed.
    assert.ok(await press(app, /^QR code or phone$/));
    assert.ok(await press(app, /^Show a QR code$/));
    assert.ok(await says(app, /still lists this sign-in: to end it, open Settings, Devices in Telegram/, 60_000), `${await sheetText(app)}\n${node.log().slice(-2000)}`);
    node.deny(false);
    assert.ok(await press(app, /^Show a QR code$/));
    const p = await signedIn(app, node, [OWN.hash, PASTED]);
    // Signed in again, and that check fails: the profile keeps its new session, so nobody is told to end it.
    node.deny(true);
    await openSheet(app, { node: node.id, again: p.id });
    assert.ok(await press(app, /^Show a QR code$/), await sheetText(app));
    assert.ok(await until(async () => !!(await app.run(`${SHEET}?.querySelector('.u-note.fault')?.textContent ?? ''`)), 60_000), await sheetText(app));
    assert.doesNotMatch(await sheetText(app), /still lists this sign-in/);
    node.deny(false);
    assert.ok(await press(app, /^Cancel$/));
    assert.equal(cmd(app.hub, "integration.profile_remove", { profile: p.id }).ok, true);
    for (const c of rows(app.hub, "integration_connection").filter((c) => c.integration_id === "telegram")) cmd(app.hub, "integration.disconnect", { connection: c.id });
    await sleep(800);

    // Pill's app, refused by Telegram; then a session string made with the member's own.
    node.scenario({ raise: { connect: ["ApiIdInvalidError", 0] }, qr: ["scan"] });
    await openSheet(app, { node: node.id });
    assert.ok(await press(app, /^Show a QR code$/));
    assert.ok(await says(app, /did not accept Pill's sign-in from this machine\. Update Pill on it/, 60_000), await sheetText(app));
    assert.ok(await press(app, /^Use a session string instead$/));
    await paste();
    assert.ok(await press(app, /^Done$/), `${await sheetText(app)}\n${node.log().slice(-2000)}`);
    const [made, ...others] = profiles(app);
    assert.equal(others.length, 0);
    assert.deepEqual([made.provider, made.auth_state, made.fields], ["session_string", "ok", { api_id: OWN.id }]);
    assert.deepEqual(node.secrets(made.slug).kept, { TELEGRAM_API_HASH: OWN.hash, TELEGRAM_SESSION_STRING: PASTED });
    assert.equal(node.ranAs(), `${OWN.id} ${OWN.hash}`, "the app it was made with, never Pill's");
  } finally {
    await node.stop();
    await app.close();
  }
});

test("a hub told to leave it out: Telegram is as it was, a pasted session string with no choice of ways, and it signs in", { skip: why || false, timeout: 240_000 }, async (t) => {
  const { app, node } = await world(t, { width: 1440, height: 900 }, false);
  try {
    assert.deepEqual(await app.run("(__pill.the().status.features ?? []).filter((f) => f.startsWith('feat:'))"), saidAt("Stable").filter((f) => f !== "feat:telegram_in_app_login"));
    await openSheet(app, { node: node.id });
    const idle = await sheetText(app);
    assert.doesNotMatch(idle, /QR code|Phone & code|How to connect|official Pill build|instead/);
    assert.equal(await app.run(`${SHEET}.querySelectorAll('.um-int-way, .um-int-setup-top').length`), 0, "no line to another way, nor back from one");
    assert.ok(await type(app, "API ID", OWN.id), idle);
    assert.ok(await typeSecret(app, "api_hash", OWN.hash));
    assert.ok(await typeSecret(app, "session_string", PASTED));
    assert.ok(await press(app, /^Test and connect$/));
    assert.ok(await press(app, /^Done$/), `${await sheetText(app)}\n${node.log().slice(-2000)}`);
    const [p] = profiles(app);
    assert.deepEqual([p.provider ?? null, p.auth_state, p.fields], [null, "ok", { api_id: OWN.id }], "no way's id is sent, as an older hub needs");
    assert.deepEqual(node.secrets(p.slug).kept, { TELEGRAM_API_HASH: OWN.hash, TELEGRAM_SESSION_STRING: PASTED });
    assert.ok(!(await app.run("globalThis.__osSent")).some((s) => s.name.startsWith("integration.owner_step")));
    const refused = cmd(app.hub, "integration.owner_step_start", { integration_id: "telegram", provider: "telegram_login" });
    assert.match(JSON.stringify(refused), /does not offer Telegram's sign-in by QR code or phone yet/);
  } finally {
    await node.stop();
    await app.close();
  }
});

test("a public build offers it with nothing told; told to leave it out it does not, and keeps the profile it made", { skip: why || false, timeout: 300_000 }, async (t) => {
  const { app, node } = await world(t, { width: 1440, height: 900 }, true, { restartable: true });
  const said = () => app.run("(__pill.the().status.features ?? []).includes('feat:telegram_in_app_login')");
  const on = async (version, offers, env = {}) => {
    await app.restartHub(version, env);
    await app.send("Page.reload", {});
    await app.until("typeof __pill !== 'undefined' && !!document.querySelector('.col')", 30_000);
    assert.ok(await until(async () => (await app.run("(__pill.the().status.features ?? []).length")) > 0 && (await said()) === offers, 30_000), `${version}: ${offers ? "offered" : "not offered"}`);
  };
  try {
    assert.equal(await said(), true, "a build nobody stamped");
    await on("1.0.0", true);
    node.scenario({ qr: ["scan"] });
    // The machine dials again after the hub: its word on what it can do comes with it.
    assert.ok(await until(async () => (await openSheet(app, { node: node.id }), /Show a QR code/.test(await sheetText(app))), 60_000), await sheetText(app));
    assert.ok(await press(app, /^Show a QR code$/));
    const p = await signedIn(app, node, []);

    await on("1.0.0", false, LEFT_OUT);
    await openSheet(app, { again: p.id });
    assert.ok(await says(app, /Personal signed in a way this Pill does not offer now\. To connect again, add a new profile\./), await sheetText(app));
    assert.doesNotMatch(await sheetText(app), /API ID|Session string|QR code|Test and connect|Runs on/, "nothing it would refuse is asked for");
    assert.ok(await press(app, /^Close$/));
    assert.ok(await until(async () => !(await app.run("!!document.querySelector('.u-sheet')"))));
    // What it signed in to still runs there.
    const tested = await until(() => {
      const a = cmd(app.hub, "integration.profile_test", { integration_id: "telegram", profile_id: p.id });
      return JSON.stringify(a).includes('"ok":true') && a;
    }, 60_000);
    assert.ok(tested, "its own check passes on that hub");
    assert.equal(profiles(app)[0].auth_state, "ok");
  } finally {
    await node.stop();
    await app.close();
  }
});
