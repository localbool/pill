// The setup guide's Phone step on a real hub, with real screens paired: another computer's browser is never the phone it
// asks for, on any of its screens, and a phone or a tablet is, on the computer and on the phone itself.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";
import { AS, pairAs, showCode } from "./pair-as.mjs";

const J = JSON.stringify;
async function open(t, features) {
  const had = process.env.PILL_DEMO_HUB_ENV;
  process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: features });
  try {
    return await openApp({ bare: true, dist: process.env.FLOW_DIST ?? "", signal: t.signal });
  } finally {
    if (had === undefined) delete process.env.PILL_DEMO_HUB_ENV;
    else process.env.PILL_DEMO_HUB_ENV = had;
  }
}
const FLOW = "none,capsules,onboarding_flow";
const go = async (page, step) => {
  await page.run(`(__pill.onboarding.open(${J(step)}), true)`);
  await page.until(`document.querySelector('.ofl-main')?.dataset.step === ${J(step)} && !!document.querySelector('.ofl #onb-h')`, 20_000);
};
/** The Phone step: whether the bar has it done, the devices it lists, and its first button. */
const PHONE = `({
  done: !!document.querySelector('.ofl-st[aria-current] .onb-vh'),
  devices: [...document.querySelectorAll('.ofl .ofl-devs .onb-dev')].map((d) => [d.querySelector('span').textContent.trim(), d.querySelector('small').textContent.trim()]),
  button: document.querySelector('.ofl-acts .onb-btn').textContent.trim(),
})`;
const READY = `(() => { const row = [...document.querySelectorAll('.ofl-kv > div')].find((d) => d.querySelector('dt').textContent.trim() === 'Phone'); return [...row.querySelectorAll('dd')].map((d) => d.textContent.trim()); })()`;
const PAIR = `(() => { const r = document.querySelector('.ofl [data-check=pair]'); return { done: r.hasAttribute('data-done'), says: r.querySelector('small, .onb-lk')?.textContent.trim() }; })()`;
/** Read again until it is `want`: rows come to the page a moment after the hub has them. */
async function comes(page, look, want, what) {
  let got;
  for (let i = 0; i < 100; i++) {
    got = await page.run(look);
    try {
      return assert.deepEqual(got, want);
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.deepEqual(got, want, what);
}
/** The page has this device's row, so what a screen says of it is no longer to come. */
const knows = (page, id) => page.until(`!!__pill.the().row('device', ${J(id)})`, 15_000);

test("another computer's browser is not the phone; a phone is, and it alone is listed", async (t) => {
  const app = await open(t, FLOW);
  try {
    await go(app, "devices");
    const mac = await pairAs(app, AS.mac);
    assert.deepEqual([mac.device.name, mac.device.os], ["Mac", "macOS"]);
    await mac.page.close();
    await knows(app, mac.device.id);
    // The way in is still to be turned on, as with nothing paired.
    assert.deepEqual(await app.run(PHONE), { done: false, devices: [], button: "Turn on pill.link" });
    await go(app, "ready");
    assert.deepEqual(await app.run(READY), ["Not yet", "Add"]);
    await go(app, "agent");
    const { done, says } = await app.run(PAIR);
    assert.equal(done, false);
    assert.doesNotMatch(says, /Mac/);

    await go(app, "devices");
    const phone = await pairAs(app, AS.iphone, "Maya's iPhone");
    assert.equal(phone.device.os, "iOS 27");
    await comes(app, PHONE, { done: true, devices: [["Maya's iPhone", "iOS 27"]], button: "Continue" }, "the phone is in");
    await go(app, "ready");
    await comes(app, READY, ["Maya's iPhone", "Change"], "Ready");
    await go(app, "agent");
    await comes(app, PAIR, { done: true, says: "Maya's iPhone" }, "Agent");

    // On the phone itself: it is the phone, and the two computers beside it are not.
    await go(phone.page, "devices");
    await knows(phone.page, mac.device.id);
    await comes(phone.page, PHONE, { done: true, devices: [["Maya's iPhone", "iOS 27"]], button: "Continue" }, "on the phone");
    await go(phone.page, "ready");
    await comes(phone.page, READY, ["Maya's iPhone", "Change"], "Ready on the phone");
    await phone.page.close();
  } finally {
    await app.close();
  }
});

test("an iPad whose browser says it is a Mac's is let in as an iPad, and counts", async (t) => {
  const app = await open(t, FLOW);
  try {
    await go(app, "devices");
    const { device, page } = await pairAs(app, AS.ipad);
    await page.close();
    assert.deepEqual([device.name, device.os], ["iPad", "iPadOS"]);
    await knows(app, device.id);
    await comes(app, PHONE, { done: true, devices: [["iPad", "iPadOS"]], button: "Continue" }, "the iPad is in");
  } finally {
    await app.close();
  }
});

test("a computer that comes in by the code on screen is said where the code was, and is still not the phone", async (t) => {
  const app = await open(t, FLOW);
  const code = `document.querySelector('.ofl .ofl-pair .pplk code')?.textContent.trim()`;
  const seal = `document.querySelector('.ofl .ofl-pair .ppj .ppj-w')`;
  const quiet = `!document.querySelector('.ofl-acts .onb-btn').classList.contains('pri')`;
  try {
    await go(app, "devices");
    const used = await showCode(app);
    const mac = await pairAs(app, AS.mac, undefined, used);
    await mac.page.close();
    await knows(app, mac.device.id);
    await app.until(`!!${seal}`, 15_000);
    assert.deepEqual(await app.run(`[${seal}.querySelector('b').textContent.trim(), ${seal}.querySelector('span').textContent.trim()]`), ["Mac", "Paired · macOS"]);
    assert.deepEqual(await app.run(PHONE), { done: false, devices: [], button: "Skip for now" });
    assert.equal(await app.run(quiet), true, "the step is not done, so its button stays quiet");

    // The next code is a phone's: the step is done, and its row waits while it is said where the code was.
    await app.run(`(${seal}.querySelector('.btn').click(), true)`);
    await app.until(`/#k=/.test(${code}) && ${code} !== ${J(used)}`, 20_000);
    const phone = await pairAs(app, AS.iphone, undefined, await app.run(code));
    await phone.page.close();
    await comes(app, PHONE, { done: true, devices: [["iPhone", "iOS 27"]], button: "Continue" }, "the phone is in");
    assert.equal(await app.run(quiet), false);
    await app.until(`${seal}?.querySelector('b').textContent.trim() === 'iPhone'`, 15_000);
    assert.equal(await app.run(`document.querySelector('.ofl .ofl-devs .onb-dev').checkVisibility()`), false, "said once");
  } finally {
    await app.close();
  }
});

test("the guide from before it: every device is listed, and only a phone is one added", async (t) => {
  const app = await open(t, "none,capsules");
  const step = async (id) => {
    await app.run(`(__pill.onboarding.open(${J(id)}), true)`);
    await app.until(`document.querySelector('.onb .onb-stage')?.dataset.step === ${J(id)} && !!document.querySelector('.onb #onb-h')`, 20_000);
  };
  const names = `[...document.querySelectorAll('.onb .onb-grp .onb-dev > span')].map((d) => d.textContent.trim())`;
  const add = `[...document.querySelectorAll('.onb .onb-kv > div')].find((d) => d.querySelector('dt').textContent.trim() === 'Devices').querySelector('.onb-lk').textContent.trim()`;
  try {
    await step("devices");
    const mac = await pairAs(app, AS.mac);
    await mac.page.close();
    await comes(app, names, ["This computer", "Mac"], "listed");
    // The phone beside the window still waits for one.
    assert.equal(await app.run(`!!document.querySelector('.onb .onb-phone .onb-finder')`), true);
    await step("ready");
    assert.equal(await app.run(add), "Add a phone");
    const phone = await pairAs(app, AS.iphone, "Maya's iPhone");
    await phone.page.close();
    await comes(app, add, "Change", "a phone is in");
    await step("devices");
    await comes(app, names, ["This computer", "Mac", "Maya's iPhone"], "listed too");
    assert.equal(await app.run(`!!document.querySelector('.onb .onb-phone .onb-finder')`), false);
  } finally {
    await app.close();
  }
});
