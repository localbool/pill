// Screenshots of Settings, General and the Interface typefaces in each Chinese on the real app over the demo's hub, for the Step 3 visual audit:
// desktop (1440x900, a mouse), tablet (834x1194) and phone (390x844, a finger), Dark and Light.
//   node test/i18n-language-shots.mjs [out dir]     (a release pill-hub built, CHROME set, a Chinese font installed)
//
// With I18N_BASE_DIST, another build of the app: English on a hub that does not offer the languages, drawn by both, and
// any screen that differs by a pixel is named and fails the run.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { cmd, openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = process.argv[2] ?? "/tmp/i18n-shots";
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FRAMES = { desk: [1440, 900, false], tablet: [834, 1194, true], phone: [390, 844, true] };
const FINGER = [["pointer", "coarse"], ["hover", "none"], ["any-pointer", "coarse"], ["any-hover", "none"]].map(([name, value]) => ({ name, value }));
const INTERFACE = "[...document.querySelectorAll('.ap-page .us-row')].find((r) => r.querySelector('.us-row-n')?.textContent.trim() === 'Interface')";
const missed = [];
const mode = (m) => `(localStorage.setItem('pill.theme', ${J(m)}), dispatchEvent(new StorageEvent('storage', { key: 'pill.theme', newValue: ${J(m)}, storageArea: localStorage })), true)`;

async function each(features, dist, f) {
  if (features) process.env.PILL_DEMO_HUB_ENV = J({ PILL_HUB_FEATURES: features });
  else delete process.env.PILL_DEMO_HUB_ENV;
  for (const [frame, [width, height, touch]] of Object.entries(FRAMES)) {
    const app = await openApp({ width, height, hover: !touch, ...(dist ? { dist } : {}) });
    try {
      if (touch) {
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        await app.send("Emulation.setEmulatedMedia", { features: FINGER });
      }
      await f(app, frame);
    } finally {
      await app.close();
    }
  }
}
const open = async (app, hash, ready) => {
  await app.run(`(location.hash = ${J(hash)}, true)`);
  await app.until(ready, 30_000);
  await app.run("(document.fonts.ready.then(() => 0), window.__pill?.toasts?.dismissAll(), document.activeElement?.blur?.(), true)");
  await wait(700);
};

if (!process.env.I18N_BASE_DIST)
  await each("i18n_chinese,appearance_customization", "", async (app, frame) => {
    for (const [locale, name] of [["zh-CN", "语言"], ["zh-TW", "語言"]]) {
      cmd(app.hub, "member.set_ui_prefs", { locale });
      for (const m of ["dark", "light"]) {
        await app.run(mode(m));
        await open(app, "#/settings/general", `document.querySelector('.us-page li[data-find=Language] .us-row-n')?.textContent.trim() === ${J(name)}`);
        // Settings keeps its scroll from one area to the next: the row is brought back, and said if it is not on the screen.
        const seen = await app.run("(() => { const r = document.querySelector('.us-page li[data-find=Language]'); r.scrollIntoView({ block: 'center' }); const b = r.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; })()");
        if (!seen) missed.push(`${frame} ${locale} ${m}: the Language row is off the screen`);
        await wait(300);
        await app.shot(`${out}/${frame}-${locale}-${m}-general.png`);
        // No label of a control stands as a column of single characters.
        const thin = await app.run(`[...document.querySelectorAll('.us-page :is(.us-row-n, .us-row-v, .u-btn, .u-sel)')].filter((e) => /\\p{Script=Han}{2}/u.test(e.textContent) && e.getClientRects().length && e.getBoundingClientRect().width < 20).map((e) => e.textContent)`);
        if (thin.length) missed.push(`${frame} ${locale}: one character a line: ${thin}`);
        await open(app, "#/settings/appearance", `!!${INTERFACE}`);
        await app.run(`(${INTERFACE}.scrollIntoView({ block: 'center' }), ${INTERFACE}.click(), true)`);
        await app.until("document.querySelectorAll('.ap-face').length === 4", 8_000);
        await wait(900);
        await app.shot(`${out}/${frame}-${locale}-${m}-typefaces.png`);
        await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
        await app.until("!document.querySelector('.ap-face')", 8_000);
      }
    }
  });
else {
  const drawn = [];
  // What stands still from one run to the next: no times, no names the demo draws anew.
  const SCREENS = [["#/settings/general", "document.querySelectorAll('.us-page .us-row').length > 8"], ["#/settings/appearance", `!!${INTERFACE}`], ["#/settings/notifications", "document.querySelectorAll('.us-page .us-row').length > 5"]];
  for (const dist of ["", process.env.I18N_BASE_DIST]) {
    const took = {};
    await each("appearance_customization", dist, async (app, frame) => {
      for (const m of ["dark", "light"]) {
        await app.run(mode(m));
        for (const [hash, ready] of SCREENS) {
          await open(app, hash, ready);
          const file = `${out}/${dist ? "base" : "head"}-${frame}-${m}-${hash.split("/").pop()}.png`;
          // Twice the same: a screen still moving is taken again.
          let last = "";
          for (let i = 0; i < 12; i++) {
            await app.send("Page.bringToFront").catch(() => {});
            const png = Buffer.from((await app.send("Page.captureScreenshot", { format: "png" })).data, "base64");
            const now = createHash("sha256").update(png).digest("hex");
            if (now === last) {
              writeFileSync(file, png);
              break;
            }
            last = now;
            await wait(300);
          }
          took[`${frame} ${m} ${hash}`] = last;
        }
      }
    });
    drawn.push(took);
  }
  const [head, base] = drawn;
  const differ = Object.keys(head).filter((k) => head[k] !== base[k]);
  console.log(`${Object.keys(head).length - differ.length} of ${Object.keys(head).length} screens the same to the pixel`);
  for (const k of differ) missed.push(`not the same as before: ${k}`);
}
if (missed.length) {
  console.error(`missed:\n${missed.join("\n")}`);
  process.exitCode = 1;
}
