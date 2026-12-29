// The setup guide's Phone step and its last screen with real screens paired (pair-as.mjs), for looking at: with another
// computer's browser alone, then with a phone too. Desktop, tablet and phone, Dark and Light.
//
//   CHROME=… node test/onboarding-phone-device-shots.mjs <folder>
//
// The app must be a review build, as onboarding-flow-shots.mjs says (FLOW_DIST); every device in the pictures is the hub's.

import { studio } from "./onboarding-flow-shots.mjs";
import { AS, pairAs } from "./pair-as.mjs";

const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** What each screen must say before it is pictured. */
const LISTED = `[...document.querySelectorAll('.ofl .ofl-devs .onb-dev > span')].map((d) => d.textContent.trim()).join()`;
const PHONE_ROW = `[...document.querySelectorAll('.ofl-kv > div')].find((d) => d.querySelector('dt').textContent.trim() === 'Phone')?.querySelector('dd').textContent.trim()`;

for (const device of ["desktop", "tablet", "phone"]) {
  const s = await studio(device);
  const { app, load, pass, picture } = s;
  try {
    for (const [what, as, name, phones] of [["mac-only", AS.mac, undefined, ""], ["mac-and-iphone", AS.iphone, "Maya's iPhone", "Maya's iPhone"]]) {
      await (await pairAs(app, as, name)).page.close();
      for (const theme of ["dark", "light"]) {
        await load(theme, "#/onboarding/devices");
        await app.run(`(__film.sampleSignIn('claude-code'), true)`);
        await app.until(`document.querySelector('.ofl-main')?.dataset.step === 'devices' && ${LISTED} === ${J(phones)}`, 15_000);
        await pass(4200);
        await picture(`${device}-${theme}-${what}-devices`);
        await app.run(`(__film.openOnboarding('ready'), true)`);
        await app.until(`${PHONE_ROW} === ${J(phones || "Not yet")}`, 15_000);
        await wait(250);
        await pass(2600);
        await wait(150);
        await picture(`${device}-${theme}-${what}-ready`);
        console.log(`shots ${device} ${theme} ${what}`);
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
