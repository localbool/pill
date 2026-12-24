// Pictures for the UI quality gate (engineering/ui-quality-gate, Layer 3) of a connection made before its built-in was
// held back from the catalog, and of what a confirm says stops: the Connected tab with its Unlisted row, that row found
// by the search, its confirm, and a shipped built-in's confirm (GitHub's page), each naming the routines its triggers
// set off. On the real app and a real hub (demo/run.mjs, target/release/pill-hub), Desktop 1440x900 (a mouse), Tablet
// 834x1194 and Phone 390x844 (a finger), Dark and Light. Not a test: what it could not reach, or what does not measure
// as it should, is among the missed (notes.json), and it goes on.
//
//   CHROME=… node test/integrations-unlisted-row-shots.mjs <folder>

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { openApp } from "./browser.mjs";
import { offerSentry, seedUnlisted } from "./integrations-unlisted-seed.mjs";

const out = resolve(process.argv[2] ?? "integrations-unlisted-row-shots");
mkdirSync(out, { recursive: true });
const J = JSON.stringify;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const missed = [];
const taken = [];
const measured = {};
const BTN = `document.querySelector('button[aria-label="Disconnect Sentry"]')`;
const DIALOG = `document.querySelector('[role="alertdialog"]')`;
const goTo = (path) => `(__pill.go({ project: null, screen: ${J({ kind: "settings-page", area: "integrations", ...(path ? { path } : {}) })} }), true)`;
const type = (q) => `(() => { const i = document.querySelector('.um-int-top input'); i.value = ${J(q)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;

/** The Unlisted row beside a shipped one and the retired one: heights, the button, and whether anything is cut. */
const MEASURE = `(() => {
  const b = ${BTN}, row = b.closest('tr, li'), r = b.getBoundingClientRect(), name = row.querySelector('.um-int-name');
  const h = (el) => el?.closest('tr, li')?.offsetHeight ?? null;
  return { row: row.offsetHeight, shipped: h(document.querySelector('[data-detail-key="int:github"]')), retired: h(document.querySelector('button[aria-label="Disconnect Docusign"]')), button: [Math.round(r.width), Math.round(r.height)], nameCut: name.scrollWidth > name.clientWidth, overflowX: document.scrollingElement.scrollWidth > innerWidth };
})()`;

for (const [view, width, height, finger] of [["desktop", 1440, 900, false], ["tablet", 834, 1194, true], ["phone", 390, 844, true]]) {
  offerSentry();
  const app = await openApp({ width, height, plugins: true, hover: !finger });
  try {
    if (finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    seedUnlisted(app.hub);
    for (const mode of ["ink", "paper"]) {
      const tag = `${view}-${mode === "ink" ? "dark" : "light"}`;
      const check = (what, is, should) => is === should || missed.push(`${tag}: ${what} is ${J(is)}, not ${J(should)}`);
      const shot = async (name) => {
        await wait(700);
        await app.shot(join(out, `${name}-${tag}.png`));
        taken.push(`${name}-${tag}.png`);
      };
      const cancel = async () => {
        await app.run(`([...${DIALOG}.querySelectorAll('button')].find((b) => b.textContent.trim() === "Cancel").click(), true)`);
        await app.until(`!${DIALOG}`, 10_000);
      };
      try {
        await app.send("Page.navigate", { url: "about:blank" });
        await wait(300);
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/${mode === "paper" ? "?mode=paper" : ""}#/` });
        await app.until(`typeof __pill !== 'undefined' && !!document.querySelector('.col') && document.documentElement.dataset.mode === ${J(mode)}`, 30_000);
        if (finger) check("a coarse pointer", await app.run(`matchMedia('(pointer: coarse)').matches`), true);
        await app.run(goTo());
        await app.until(`!!${BTN}`, 15_000);
        await wait(700);
        const m = (measured[tag] = await app.run(MEASURE));
        check("the Unlisted row as tall as a shipped one", m.row, m.shipped);
        check("the Unlisted row as tall as a retired one", m.row, m.retired);
        if (finger) check("the button's height", m.button[1], 44);
        check("its name cut", m.nameCut, false);
        check("a sideways scroll", m.overflowX, false);
        await shot("connected");
        await app.run(`(${BTN}.click(), true)`);
        await app.until(`${DIALOG}?.innerText.includes("Triage new errors")`, 10_000);
        await shot("confirm-unlisted");
        await cancel();
        await app.run(type("sentry"));
        await app.until(`!!document.querySelector('.um-int-found button[aria-label="Disconnect Sentry"]')`, 5_000);
        await shot("search");
        await app.run(type(""));
        await app.run(goTo(["github"]));
        const leave = `[...document.querySelectorAll('.us-danger button')].find((b) => b.textContent.trim() === 'Disconnect GitHub')`;
        await app.until(`!!${leave}`, 15_000);
        // What its triggers wake is a section of its page too, now that they are found.
        await app.run(`(document.querySelector('#int-wakes')?.scrollIntoView({ block: "center" }), true)`);
        check("What they wake", await app.run(`!!document.querySelector('#int-wakes')`), true);
        await shot("github-wakes");
        await app.run(`(${leave}.click(), true)`);
        await app.until(`${DIALOG}?.innerText.includes("Review pull requests")`, 10_000);
        await shot("confirm-github");
        await cancel();
      } catch (e) {
        missed.push(`${tag}: ${String(e.message ?? e).slice(0, 300)}`);
      }
    }
  } catch (e) {
    missed.push(`${view}: ${String(e.message ?? e).slice(0, 300)}`);
  } finally {
    await app.close();
  }
}

writeFileSync(join(out, "notes.json"), J({ taken, missed, measured }, null, 1));
console.log(`shots: ${taken.length} taken, ${missed.length} missed`);
for (const [k, v] of Object.entries(measured)) console.log(`measured ${k}: ${J(v)}`);
if (missed.length) console.log(missed.join("\n"));
