// The setup guide's Phone step and its last screen with real screens paired (pair-as.mjs), for looking at: with another
// computer's browser alone, one that comes in by the code on screen, then with a phone too, its row alone and under a
// code. Desktop, tablet (upright and on its side) and phone, Dark and Light.
//
//   CHROME=… node test/onboarding-phone-device-shots.mjs <folder>
//
// The app must be a review build, as onboarding-flow-shots.mjs says (FLOW_DIST); every device in the pictures is the hub's.

import { studio } from "./onboarding-flow-shots.mjs";
import { AS, pairAs, showCode } from "./pair-as.mjs";

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** What each screen must say before it is pictured. */
const LISTED = `[...document.querySelectorAll('.ofl .ofl-devs .onb-dev > span')].map((d) => d.textContent.trim()).join()`;
const PHONE_ROW = `[...document.querySelectorAll('.ofl-kv > div')].find((d) => d.querySelector('dt').textContent.trim() === 'Phone')?.querySelector('dd').textContent.trim()`;
/** The room over the phones listed: from what stands before them. */
const OVER = `(() => { const d = document.querySelector('.ofl .ofl-devs'); return Math.round(d.getBoundingClientRect().top - d.previousElementSibling.getBoundingClientRect().bottom); })()`;
const PHONE = "Maya's iPhone";

for (const device of ["desktop", "tablet", "tablet-wide", "phone"]) {
  const s = await studio(device, device === "tablet-wide" ? { size: { width: 1024, height: 768 }, finger: true } : {});
  const { app, load, pass, picture } = s;
  /** The Phone step, opened afresh, once it lists `phones`. */
  const step = async (theme, phones) => {
    await load(theme, "#/onboarding/devices");
    await app.run(`(__film.sampleSignIn('claude-code'), true)`);
    await app.until(`document.querySelector('.ofl-main')?.dataset.step === 'devices' && ${LISTED} === ${J(phones)}`, 15_000);
    await pass(4200);
  };
  const shoot = async (name) => {
    await pass(2600);
    await wait(150);
    await picture(name);
    console.log(`shot ${name}`);
  };
  const over = async (want) => {
    const got = await app.run(OVER);
    if (got !== want) throw new Error(`${got}px over the phones listed, not ${want}`);
  };
  try {
    for (const [what, as, name, phones] of [["mac-only", AS.mac, undefined, ""], ["mac-and-iphone", AS.iphone, PHONE, PHONE]]) {
      await (await pairAs(app, as, name)).page.close();
      for (const theme of ["dark", "light"]) {
        const at = `${device}-${theme}-${what}`;
        await step(theme, phones);
        if (phones) await over(device === "phone" ? 22 : 28);
        await picture(`${at}-devices`);
        console.log(`shot ${at}-devices`);
        // Its code up: another computer comes in by it, or it stands over the phone already in. The other ways are folded again.
        const link = await showCode(app);
        await app.run(`(document.querySelector('.ofl .ofl-more .onb-lk').click(), document.activeElement?.blur?.(), true)`);
        if (!phones) {
          await (await pairAs(app, AS.mac, undefined, link)).page.close();
          await app.until(`document.querySelector('.ofl .ofl-pair .ppj b')?.textContent.trim() === 'Mac' && !document.querySelector('.ofl-st[aria-current] .onb-vh') && ${LISTED} === '' && document.querySelector('.ofl-acts .onb-btn').textContent.trim() === 'Skip for now'`, 15_000);
          await wait(1500);
        }
        await pass(600);
        await wait(600);
        if (phones) await over(8);
        await shoot(`${at}-${phones ? "code" : "by-code"}`);
        await app.run(`(__film.openOnboarding('ready'), true)`);
        await app.until(`${PHONE_ROW} === ${J(phones || "Not yet")}`, 15_000);
        await wait(250);
        await shoot(`${at}-ready`);
      }
    }
  } catch (e) {
    console.error(`FAIL ${device}: ${e?.stack ?? e}`);
    process.exitCode = 1;
    await picture(`FAIL-${device}`).catch(() => {});
  } finally {
    await app.close();
  }
}
