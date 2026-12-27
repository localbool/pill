// Forms, app-wide, on a real hub with the built-in channel plugins: a focused field draws one ring (on the field's
// own box, never a second one around it), a field fills the room its row gives it, an info tip opens and closes by
// touch and by keyboard, and the channel setup wizard (UNIFIED_SPEC 7.7, which replaced the add drawer) adds Sendblue
// (iMessage) with its two keys only and no webhook secret: Sendblue reads new messages over its own outbound stream,
// never a webhook. Every iMessage provider pill.dev ships is offered by its provider's name, and Photon's Project ID,
// declared required, holds Connect back, and Save on the channel's page.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openApp } from "./browser.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const HUB = resolve(HERE, "../../../target/release/pill-hub");
// The hub starts a built-in channel's program from its own folder; it is pill-plugin's, so `-p pill-hub` builds none.
const SENDBLUE = resolve(dirname(HUB), "pill-sendblue");
const hubRows = (hub, kind) => JSON.parse(execFileSync(HUB, ["get", "rows", JSON.stringify({ kind }), "--data", hub]).toString()).result.map((r) => r.row);
const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (what) => console.log(`step: ${what}`);

const WZ = `document.querySelector('.asx .uw')`;
const button = (words) => `[...${WZ}.querySelectorAll('button')].find((b) => b.textContent.trim() === ${J(words)})`;
/** The labels of step 2's fields that are shown: the keys and the settings it cannot do without, then More settings. */
const labels = (within = ".uw-connect") => `[...${WZ}.querySelectorAll(${J(`${within} .uw-field`)})].filter((f) => f.getClientRects().length).map((f) => f.querySelector('label').textContent)`;
const fieldOf = (label) => `[...${WZ}.querySelectorAll('.uw-field')].find((f) => f.querySelector('label')?.textContent === ${J(label)})`;
const inputOf = (label) => `${fieldOf(label)}.querySelector('input')`;

/** A finger's tap at the middle of the first element the selector expression finds (Input.dispatchTouchEvent). */
async function tap(app, expression) {
  const box = await app.run(`(() => { const r = (${expression}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await app.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x, y: box.y }] });
  await app.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

/**
 * Waits until something stands still: a page just opened may take a row in above it once the hub answers (Places' "Where
 * new runs start"), and a finger or a pointer sent to where it stood would land on what took its place.
 */
async function steady(app, expression) {
  let was = "";
  let since = Date.now();
  for (const end = Date.now() + 10_000; Date.now() < end; await sleep(50)) {
    const now = J(await app.run(`(() => { const r = (${expression})?.getBoundingClientRect(); return r ? [r.x, r.y] : null; })()`));
    if (now !== was || now === "null") [was, since] = [now, Date.now()];
    else if (Date.now() - since >= 500) return;
  }
  throw new Error(`never still: ${expression}`);
}

/** Types into the focused field as keys do. */
async function type(app, text) {
  await app.send("Input.insertText", { text });
}

/** A key pressed and let go. */
async function press(app, key, code, vk) {
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code, windowsVirtualKeyCode: vk });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk });
}

/** Empties a field as keys do: everything in it selected, then Backspace. */
async function clear(app, field) {
  await focusOn(app, field);
  await app.run(`${field}.select()`);
  await press(app, "Backspace", "Backspace", 8);
}

/**
 * A stand-in for Sendblue's API on this machine, so the wizard's check (`channel.check`, the plugin asking Sendblue)
 * passes without reaching Sendblue: every request answers 200 with nothing listed. It keeps what it was asked.
 */
async function fakeSendblue() {
  const asked = [];
  const server = createServer((req, res) => {
    asked.push({ path: req.url, keyId: req.headers["sb-api-key-id"] ?? null });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(req.url?.includes("/messages") ? J({ data: [] }) : "{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, asked, close: () => new Promise((r) => (server.closeAllConnections?.(), server.close(r))) };
}

/**
 * The built-in channel plugins, copied, with Sendblue's also let reach this machine: a plugin reaches only the hosts its
 * manifest names (the hub's proxy answers 403 for any other), and the stand-in is on 127.0.0.1. The shipped manifest
 * never names it.
 */
function pluginsReachingStandIn() {
  const from = resolve(HERE, "../../../plugins");
  const dir = mkdtempSync(join(tmpdir(), "pill-forms-plugins-"));
  for (const p of ["linq", "photon", "sendblue", "telegram", "whatsapp"]) cpSync(join(from, p), join(dir, p), { recursive: true });
  const at = join(dir, "sendblue/pill-plugin.json");
  const manifest = JSON.parse(readFileSync(at, "utf8"));
  assert.ok(!manifest.permissions.network.includes("127.0.0.1"), "the shipped Sendblue plugin may not reach this machine");
  manifest.permissions.network.push("127.0.0.1");
  writeFileSync(at, J(manifest));
  return dir;
}

/** The Assistant's first visit on a hub with no channel: "Set up a channel" opens the wizard (7.7, 7.8). */
async function openWizard(app) {
  await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "requests" } })`);
  await app.until(`!!document.querySelector('.asx .awel-go button')`, 15_000);
  await app.run(`document.querySelector('.asx .awel-go button').click()`);
  await app.until(`location.hash.endsWith('/assistant/lines/add') && ${WZ}?.querySelector('.u-bar-t')?.textContent === 'Add a channel'`, 15_000);
  await app.until(`${WZ}.querySelectorAll('.uw-choose .u-row').length > 0`, 15_000);
}
const services = `[...${WZ}.querySelectorAll('.uw-choose .u-row .u-row-n')].map((n) => n.textContent.trim())`;
const openService = (name) => `[...${WZ}.querySelectorAll('.uw-choose .u-row')].find((r) => r.querySelector('.u-row-n')?.textContent.trim() === ${J(name)}).click()`;
/** The provider columns of a service with several (desktop): each named by its provider. */
const providers = `[...${WZ}.querySelectorAll('.uw-prov')].map((s) => s.getAttribute('aria-label'))`;
const useProvider = (name) => `${WZ}.querySelector(${J(`.uw-prov[aria-label="${name}"] .uw-prov-go button`)}).click()`;
/**
 * Step 2 open: the wizard moves the focus to the open step's heading two frames after it opens (ruling 11), so a field
 * focused before then loses it. Waits for that move first.
 */
const STEP_FOCUSED = `document.activeElement?.matches('.uw-step[data-state=open] [data-uw-focus=step]') && document.activeElement.closest('.uw-step').dataset.step === 'connect'`;
/** Focuses a field and waits until it has the focus, so what is typed next goes into it. */
async function focusOn(app, field) {
  await app.until(`(() => { const i = ${field}; if (document.activeElement !== i) i.focus(); return document.activeElement === i; })()`);
}

test("forms: one focus ring, fields fill their row, info tips by touch and keyboard, and Sendblue added with its two keys only", async (t) => {
  assert.ok(existsSync(SENDBLUE), `no release pill-sendblue beside pill-hub (npm -C ../sync run stand-in): ${SENDBLUE}`);
  // An iPad held upright, by touch: the owner's case, the wizard opened from the Assistant screen, outside Settings.
  const plugins = pluginsReachingStandIn();
  const app = await openApp({ bare: true, plugins, width: 820, height: 1180, signal: t.signal }).catch((e) => (rmSync(plugins, { recursive: true, force: true }), Promise.reject(e)));
  const sendblue = await fakeSendblue();
  try {
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    assert.ok(hubRows(app.hub, "plugin").some((p) => p.id === "dev.pill.sendblue"), "the built-in Sendblue plugin is installed");
    await openWizard(app);
    await app.run(openService("iMessage"));
    await app.until(`${providers}.includes('Sendblue')`);
    await app.run(useProvider("Sendblue"));
    await app.until(`${labels()}.includes('API secret key')`);
    await app.until(STEP_FOCUSED, 5_000).catch(() => {});

    step("Sendblue asks for its two keys and nothing else up front: no webhook secret, and Connect waits for both");
    assert.deepEqual(await app.run(labels(".uw-main")), ["API key id", "API secret key"]);
    assert.doesNotMatch(await app.run(`${WZ}.innerText`), /webhook/i);
    const enter = async (label, value) => {
      await focusOn(app, inputOf(label));
      await type(app, value);
      await app.until(`${inputOf(label)}.value === ${J(value)}`);
    };
    // Connect with a key left empty: the client says so at that field and never asks the hub (7.7, States).
    const connectSays = async (label) => {
      await app.run(`${button("Connect")}.click()`);
      await app.until(`${inputOf(label)}.getAttribute('aria-invalid') === 'true'`);
      // The wizard moves the focus to the field at fault two frames later (`focusField`): waited for, so it never lands
      // in the middle of what is typed or tabbed next.
      await app.until(`document.activeElement === ${inputOf(label)}`);
      return app.run(`${fieldOf(label)}.querySelector('.u-field-h').textContent`);
    };
    await enter("API key id", "sb-key-id-0123");
    assert.equal(await connectSays("API secret key"), "Paste the API secret key first.", "Connect with the key id alone");
    assert.equal(await app.run(`${inputOf("API key id")}.getAttribute('aria-invalid')`), null);
    await clear(app, inputOf("API key id"));
    await app.until(`${inputOf("API key id")}.value === ''`);
    await enter("API secret key", "sb-secret-4567");
    assert.match(await connectSays("API key id"), /^Paste the API key id first\.$/, "Connect with the secret key alone");
    await enter("API key id", "sb-key-id-0123");
    assert.equal(hubRows(app.hub, "channel").length, 0, "nothing asked or added while a key was empty");
    assert.deepEqual(sendblue.asked, [], "Sendblue never asked while a key was empty");

    step("a focused field: no ring, on the field or around it (no-focus-outline.css)");
    // By keyboard, where a browser would draw its ring: Tab from the key id past its Paste or Clear to the secret key.
    await app.run(`${inputOf("API key id")}.focus()`);
    await press(app, "Tab", "Tab", 9);
    await press(app, "Tab", "Tab", 9);
    await app.until(`document.activeElement === ${inputOf("API secret key")}`).catch(async (e) => {
      throw new Error(`${e.message}\nfocus on: ${await app.run(`(() => { const a = document.activeElement; return a ? a.tagName + '.' + String(a.className).slice(0, 40) + ' [' + (a.getAttribute('aria-label') ?? a.closest('.uw-field')?.querySelector('label')?.textContent ?? a.textContent.trim().slice(0, 30)) + ']' : null; })()`)}`);
    });
    const focus = await app.run(`(() => {
      const i = ${inputOf("API secret key")}, w = i.closest('.uw-in'), f = i.closest('.uw-field'), si = getComputedStyle(i), sw = getComputedStyle(w), sf = getComputedStyle(f);
      return { input: [si.outlineStyle, si.outlineWidth], around: [sw.outlineStyle, sw.boxShadow, sw.borderTopStyle, sf.outlineStyle, sf.boxShadow] };
    })()`);
    assert.equal(focus.input[0], "none", J(focus));
    assert.deepEqual(focus.around, ["none", "none", "none", "none", "none"], J(focus));

    step("a field fills its row");
    const fill = await app.run(`(() => { const f = ${fieldOf("API secret key")}, i = f.querySelector('input'); return [Math.round(i.getBoundingClientRect().width), Math.round(f.getBoundingClientRect().width)]; })()`);
    assert.ok(fill[0] >= fill[1] - 1, `field ${fill[0]}px in a ${fill[1]}px row`);

    step("More settings, closed at first: the line it sends from, and Sendblue's address prefilled");
    const fold = `${WZ}.querySelector('.uw-more-f .u-fold-t')`;
    assert.equal(await app.run(`${fold}.textContent.trim()`), "More settings");
    assert.equal(await app.run(`${fold}.getAttribute('aria-expanded')`), "false", "More settings starts closed");
    await app.run(`${fold}.click()`);
    await app.until(`${labels(".uw-more")}.includes("Sendblue's address")`);
    assert.deepEqual(await app.run(labels(".uw-more")), ["The line it sends from", "Sendblue's address"]);
    const address = inputOf("Sendblue's address");
    assert.equal(await app.run(`${address}.value`), "https://api.sendblue.com", "prefilled with its default");
    assert.equal(await app.run(`${address}.scrollWidth <= ${address}.clientWidth`), true, "the address reads whole");
    assert.doesNotMatch(await app.run(`${WZ}.innerText`), /Your own channel/);
    // "Message your assistant here" is a row of the channel's page (7.8, Setup); the wizard's channel always is one.
    assert.doesNotMatch(await app.run(`${WZ}.innerText`), /Message your assistant here/);

    step("added with its two keys: Sendblue (here, its stand-in) accepts them, and the hub keeps them and names no webhook");
    await focusOn(app, address);
    await app.run(`${address}.select()`);
    await type(app, sendblue.url);
    await app.until(`${address}.value === ${J(sendblue.url)}`);
    await app.run(`${button("Connect")}.click()`);
    let added;
    for (let i = 0; i < 300 && !added; i++, await sleep(100)) added = hubRows(app.hub, "channel").find((c) => c.plugin === "dev.pill.sendblue");
    assert.ok(added, `the channel is added: ${await app.run(`${WZ}.innerText`)}`);
    assert.ok(sendblue.asked.length > 0 && sendblue.asked.every((a) => a.keyId === null || a.keyId === "sb-key-id-0123"), J(sendblue.asked.slice(0, 3)));
    assert.deepEqual(added.secrets.map((s) => s.name).sort(), ["api_key_id", "api_secret"], J(added.secrets));
    // Named after the service; the wizard's channel is the assistant's, and half made until hello is said (8.2).
    assert.equal(added.name, "iMessage");
    assert.equal(added.assistant, true);
    assert.equal(added.setting_up, true);
    assert.equal(added.settings?.base_url, sendblue.url, J(added.settings));
    assert.doesNotMatch(J(added), /sb-key-id-0123|sb-secret-4567/, "a pasted key in the record");
    // Saved: step 3 opens, and the keys are gone from the page.
    await app.until(`!!${WZ}.querySelector('.uw-step[data-step=hello][data-state=open]')`, 15_000);

    step("an info tip (Settings, Places): a tap opens it, a tap elsewhere closes it");
    // The wizard says its hints under each field; the app's one info tip is Settings' (settings/Form.tsx, Help).
    await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "places" } })`);
    const tip = `document.querySelector('.us-page .inf[aria-label="Machines help"]')`;
    await app.until(`!!${tip}`, 15_000);
    await app.run(`${tip}.scrollIntoView({ block: 'center' })`);
    await steady(app, tip);
    await tap(app, tip);
    await app.until(`${tip}.getAttribute('aria-expanded') === 'true'`);
    const said = await app.until(`(() => { const id = ${tip}.getAttribute('aria-controls'); const p = id && document.getElementById(id); return p && p.getClientRects().length ? p.textContent : ''; })()`);
    assert.match(said, /Machines that run threads and their commands/);
    await tap(app, `document.querySelector('.us-page #us-t')`);
    await app.until(`${tip}.getAttribute('aria-expanded') !== 'true'`);

    step("and by keyboard: Enter opens it, Escape closes it and gives focus back");
    await app.run(`${tip}.focus()`);
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await app.until(`${tip}.getAttribute('aria-expanded') === 'true'`);
    const tipBox = `document.getElementById(${tip}.getAttribute('aria-controls'))`;
    // Opened from the keyboard, focus moves into the tip as a popover's does.
    await app.until(`!!${tipBox} && ${tipBox}.contains(document.activeElement)`);
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await app.until(`${tip}.getAttribute('aria-expanded') !== 'true' && document.activeElement === ${tip}`);

    step("and by a mouse resting on it: it opens, and focus stays where it was (no ring inside it, as on Outcomes' Learn more)");
    // Touch off, in a fresh tab: Chrome 151 headless drops the launch flags' mouse with touch emulation (browser.mjs, renew).
    await app.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await app.renew();
    await app.run(`__pill.go({ project: null, screen: { kind: "settings-page", area: "places" } })`);
    await app.until(`!!${tip}`, 15_000);
    await app.run(`${tip}.scrollIntoView({ block: 'center' })`);
    await steady(app, tip);
    await sleep(300);
    await app.run(`document.activeElement?.blur()`);
    const mark = await app.run(`(() => { const r = ${tip}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: mark.x, y: mark.y });
    await app.until(`${tip}.getAttribute('aria-expanded') === 'true' && !!${tipBox} && ${tipBox}.getClientRects().length > 0`);
    await sleep(300); // past the popover's focus move (a microtask, then a frame)
    assert.equal(await app.run(`${tipBox}.contains(document.activeElement)`), false, "a hover never moves focus into the tip");
    assert.equal(await app.run(`!!${tipBox}.querySelector(':focus-visible')`), false, "nothing in the tip draws a focus ring");
    await app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 4 });
    await app.until(`${tip}.getAttribute('aria-expanded') !== 'true'`);
  } finally {
    await app.close();
    await sendblue.close();
    rmSync(plugins, { recursive: true, force: true });
  }
});

test("forms: every iMessage provider is offered by name, and Photon's required Project ID holds Connect, and Save on its page, back", async (t) => {
  const app = await openApp({ bare: true, plugins: true, width: 1280, height: 900, signal: t.signal });
  try {
    await openWizard(app);

    step("iMessage once among the services, then its three providers side by side, each by its provider; WhatsApp and Telegram plainly");
    const offered = await app.run(services);
    for (const n of ["iMessage", "WhatsApp", "Telegram"]) assert.ok(offered.includes(n), `${n} in ${J(offered)}`);
    assert.equal(offered.filter((n) => n === "iMessage").length, 1, `one iMessage, its providers a step on: ${J(offered)}`);
    assert.ok(!offered.some((n) => /\(/.test(n)), `no provider in a service's name: ${J(offered)}`);
    await app.run(openService("iMessage"));
    await app.until(`${providers}.length === 3`);
    assert.deepEqual([...(await app.run(providers))].sort(), ["Linq", "Photon", "Sendblue"]);
    assert.deepEqual(await app.run(`[...${WZ}.querySelectorAll('.uw-prov .uw-prov-go button')].map((b) => b.textContent.trim()).sort()`), ["Use Linq", "Use Photon", "Use Sendblue"]);

    step("Photon: its key, then the Project ID up front and required; Connect asks for it and never the hub");
    await app.run(useProvider("Photon"));
    await app.until(`${labels(".uw-main")}.includes('Project ID')`);
    await app.until(STEP_FOCUSED, 5_000).catch(() => {});
    const main = await app.run(labels(".uw-main"));
    assert.equal(main.length, 2, J(main));
    assert.equal(main[1], "Project ID", J(main));
    const project = inputOf("Project ID");
    assert.equal(await app.run(`${project}.required`), true, "marked required");
    await focusOn(app, inputOf(main[0]));
    await type(app, "pho_sk_test");
    await app.until(`${inputOf(main[0])}.value === 'pho_sk_test'`);
    await app.run(`${button("Connect")}.click()`);
    await app.until(`${project}.getAttribute('aria-invalid') === 'true'`);
    assert.equal(await app.run(`${fieldOf("Project ID")}.querySelector('.u-field-h').textContent`), "Fill in the project ID first.");
    // The focus moves to the field at fault as the trouble is drawn (a frame after its words, `checkTrouble`).
    await app.until(`document.activeElement === ${project}`, 3_000).catch(async () => {
      assert.fail(`the focus on the field at fault: on ${await app.run(`(() => { const a = document.activeElement; return a ? a.tagName + '.' + String(a.className).slice(0, 40) + ' [' + (a.getAttribute('aria-label') ?? a.closest('.uw-field')?.querySelector('label')?.textContent ?? a.textContent.trim().slice(0, 30)) + ']' : null; })()`)}`);
    });
    await sleep(500);
    assert.equal(hubRows(app.hub, "channel").length, 0, "nothing added before the Project ID");
    await type(app, "pho_prj_1");
    await app.until(`${project}.value === 'pho_prj_1'`);
    await app.run(`${WZ}.querySelector('.uw-leave').click()`);
    // Keys typed and not saved: leaving asks once (7.7, ruling 19), and what was pasted is not kept.
    await app.until(`document.querySelector('.u-confirm .u-sheet-h')?.textContent.includes('Leave without connecting?')`);
    await app.run(`[...document.querySelectorAll('.u-confirm .u-sheet-f button')].find((b) => b.textContent.trim() === 'Leave').click()`);
    await app.until(`!${WZ}`, 15_000);
    assert.equal(hubRows(app.hub, "channel").length, 0, "nothing kept on leaving");

    step("a Photon channel's page: a cleared Project ID is not saved, and a new one is");
    // Added as the wizard adds it, with a closed local port for its API address: it never dials Photon's servers.
    const added = await app.run(`__pill.the().send("channel.add", ${J({ name: "iMessage", plugin: "dev.pill.photon", settings: { project_id: "pho_prj_1", base_url: "http://127.0.0.1:9" }, secrets: [{ name: "api_key", value: "pho_sk_test" }], assistant: true })}).answer.then((a) => ({ ok: a.ok, reason: a.reason ?? '' }))`);
    assert.ok(added.ok, J(added));
    await app.run(`__pill.go({ project: null, screen: { kind: "assistant", tab: "lines", sel: "line:iMessage" } })`);
    const PAGE = `document.querySelector('.asx .adp')`;
    const row = `[...${PAGE}.querySelectorAll('.lnr')].find((r) => r.querySelector('.lnk')?.textContent.trim() === 'Project ID')`;
    await app.until(`!!${row}`, 15_000);
    assert.equal(await app.run(`${row}.querySelector('.lnval').textContent`), "pho_prj_1");
    await app.run(`${row}.querySelector('button[aria-label="Change Project ID"]').click()`);
    const sheet = `document.querySelector('.u-sheet')`;
    const onPage = `${sheet}?.querySelector('.u-field input')`;
    await app.until(`${onPage}?.value === 'pho_prj_1'`);
    const save = `[...${sheet}.querySelectorAll('.u-sheet-f button')].find((b) => b.textContent.trim() === 'Save')`;
    await clear(app, onPage);
    await app.until(`${onPage}.value === ''`);
    await app.run(`${save}.click()`);
    await sleep(1500);
    assert.equal(hubRows(app.hub, "channel").find((c) => c.name === "iMessage").settings?.project_id, "pho_prj_1", "nothing saved while it was empty");
    assert.equal(await app.run(`!!${sheet}`), true, "the sheet stays, saying why");
    await focusOn(app, onPage);
    await type(app, "pho_prj_2");
    await app.until(`${onPage}.value === 'pho_prj_2'`);
    await app.run(`${save}.click()`);
    await app.until(`!document.querySelector('.u-sheet')`, 15_000);
    let now;
    for (let i = 0; i < 50 && now !== "pho_prj_2"; i++, await sleep(100)) now = hubRows(app.hub, "channel").find((c) => c.name === "iMessage").settings?.project_id;
    assert.equal(now, "pho_prj_2");
  } finally {
    await app.close();
  }
});
