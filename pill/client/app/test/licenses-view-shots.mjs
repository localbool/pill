// Screenshots of Open Source Licenses on the real app over the demo's hub: About's row, the list, a font's text, the GPL,
// the third-party notices (a table, what they quote) and the filter, at desktop (1440x900, a mouse), tablet (834x1194) and phone (390x844, a finger), Dark and Light.
//   node test/licenses-view-shots.mjs [out dir] [desktop|tablet|phone]     (a release pill-hub built, CHROME set)
import { mkdirSync } from "node:fs";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const out = process.argv[2] ?? "/tmp/licenses-shots";
mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const FINGER = [["pointer", "coarse"], ["hover", "none"], ["any-pointer", "coarse"], ["any-hover", "none"]].map(([name, value]) => ({ name, value }));
const scroll = (sel, by = 0) => `(() => { const s = document.querySelector(${J(sel)}); let p = s.parentElement; while (p && !(p.scrollHeight > p.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement; p?.scrollTo(0, p.scrollTop + s.getBoundingClientRect().top - p.getBoundingClientRect().top - ${by}); return true; })()`;
for (const [frame, width, height, touch] of [["desktop", 1440, 900, false], ["tablet", 834, 1194, true], ["phone", 390, 844, true]]) {
  if (process.argv[3] && process.argv[3] !== frame) continue;
  const app = await openApp({ width, height, hover: !touch });
  try {
    if (touch) {
      await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await app.send("Emulation.setEmulatedMedia", { features: FINGER });
    }
    await app.until(`typeof __pill !== 'undefined' && __pill.the().status?.line === 'open'`, 30_000);
    const open = async (path, drawn) => {
      await app.run(`(location.hash = '#/settings', true)`);
      await wait(250);
      await app.run(`(location.hash = ${J(`#/settings/general${path}`)}, true)`);
      await app.until(`!!document.querySelector(${J(drawn)})`, 20_000);
      await app.run("(window.__pill.toasts?.dismissAll?.(), document.activeElement?.blur?.(), true)");
      await wait(500);
    };
    for (const theme of ["dark", "light"]) {
      await app.run(`(localStorage.setItem('pill.theme', ${J(theme)}), dispatchEvent(new StorageEvent('storage', { key: 'pill.theme', newValue: ${J(theme)}, storageArea: localStorage })), true)`);
      const shot = (name) => app.shot(`${out}/${frame}-${theme}-${name}.png`);
      await open("", "[data-detail-key='general:licenses']");
      await app.run(scroll(".us-sec[data-sec-name=About]", 160));
      await wait(300);
      await shot("1-about");
      await open("/licenses", ".lic-list .us-row");
      await shot("2-list");
      await open("/licenses/ofl-inter", ".lic-doc .lic-text");
      await shot("3-font");
      await open("/licenses/license-gpl-3.0", ".lic-doc .lic-text");
      await shot("4-gpl");
      await open("/licenses/third_party_notices", ".lic-md:not(.plain) .pz-tw");
      await shot("5-third-party");
      // Its first table, a license quoted line by line, a package's own Markdown notice with a table in it, and a licence quoted in full.
      for (const [name, sel] of [["6-table", ".lic-doc > .lic-md .pz-tw"], ["12-quoted-lines", ".lic-md [data-markdown=blockquote]"], ["7-quoted-notice", ".lic-quote:has(.pz-tw)"], ["8-quoted-license", ".lic-quote > .lic-text"]]) {
        // More than once: what is off the screen has only a guessed height until it is drawn.
        for (let i = 0; i < 3; i++) {
          await app.run(scroll(sel, 90));
          await wait(300);
        }
        await shot(name);
      }
      await open("/licenses/notice", ".lic-doc .lic-text");
      await shot("9-notice");
      await open("/licenses", ".lic-list .us-row");
      await app.run(scroll(".lic-list > .us-sec:nth-last-child(2)", 90));
      await wait(300);
      await shot("10-list-end");
      await open("/licenses", ".lic-list .us-row");
      await app.run(`(() => { const i = document.querySelector('.lic-list .u-search-in'); i.value = 'carlito'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
      await wait(300);
      await shot("11-filter");
    }
  } finally {
    await app.close();
  }
}
console.log("shots: done");
