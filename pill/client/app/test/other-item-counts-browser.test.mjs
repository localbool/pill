// The sidebar's "Other N" on a device that holds none of those tasks (waves/active #80674): a fresh copy opened at Home,
// then straight to one of a project's outcomes, or one of its threads, never by the project's page or Other's. The hub
// counts them (`other_item_counts`): the row is there, whole from its first drawing, follows a task filed, closed and
// moved elsewhere, and goes with the last. Its page lists them though the project's outcomes hold more tasks than the
// app reads on its own (`items_page_no_outcome`). On a real hub and a headless Chrome: a desktop, a tablet and a phone by
// touch, and as an installed app's window reads (`INSTALLED`), wide and narrow.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { cmd, openApp } from "./browser.mjs";
import { reloadCold } from "./cold-device.mjs";

const J = JSON.stringify;
const skip = !process.env.CHROME && "CHROME is not set";
/** More than the four pages of fifty a project's page and Other read by themselves. */
const IN_OUTCOME = 210;

const SURFACES = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 834, height: 1194, finger: true },
  { name: "phone", width: 390, height: 844, finger: true },
  { name: "installed, wide", width: 1440, height: 900, installed: true },
  { name: "installed, a phone", width: 390, height: 844, finger: true, installed: true },
];

/** The sidebar's (a phone's drawer's) "Other N" row. */
const sideOther = `[...document.querySelectorAll('.col .row .one')].find((e) => /^Other [0-9]+$/.test(e.textContent.trim()))`;
const says = (n) => `(${sideOther})?.textContent.trim() === ${J(`Other ${n}`)}`;
/** The tasks still owed on Other's page (a closed one's row, under Done, has no `hb`). */
const titles = `[...document.querySelectorAll('.main .ar.ot.hb .l1')].map((e) => e.textContent.trim())`;
const openGroups = `(() => { for (const b of document.querySelectorAll('.main .gp .fw[aria-expanded=false]')) b.click(); return true; })()`;

/**
 * An installed app's window, as the page reads it before any of its code runs: headless Chrome cannot emulate
 * `display-mode`, so its answer is stood in. A phone's Home Screen app also says `navigator.standalone`. The app asks for
 * the mode only in code, no style sheet does.
 */
const INSTALLED = (phone) => `(() => {
  const real = window.matchMedia.bind(window);
  window.matchMedia = (q) => {
    if (!/display-mode:\\s*standalone/.test(q)) return real(q);
    return { matches: true, media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false };
  };
  if (${!!phone}) Object.defineProperty(navigator, 'standalone', { get: () => true });
})();`;

let app;
let seeded;
/** The script that says so in each new page, while a surface is installed. */
let installedScript = null;
const stop = new AbortController();

const must = (name, args) => {
  const r = cmd(app.hub, name, args);
  assert.ok(r.ok !== false && !r.error, `${name}: ${J(r).slice(0, 400)}`);
  return r.result?.output ?? r.output;
};
const file = (title, more = {}) => must("item.file", { project: seeded.project, title, closes_on: { kind: "manual" }, ...more }).item;
const close = (item) => must("item.close", { item, proof: { kind: "manual", note: "done" } });

before(async () => {
  if (skip) return;
  app = await openApp({ quiet: true, width: 1440, height: 900, signal: stop.signal });
  const project = must("project.create", { name: "Counted" }).row.id;
  const outcome = must("outcome.create", { project, title: "Ship it" }).row.id;
  seeded = { project, outcome };
  for (let n = 0; n < IN_OUTCOME; n++) file(`In it ${n}`, { outcome });
  seeded.thread = must("thread.create", { project, title: "A thread of its own" }).row.id;
}, { timeout: 170_000 });
after(async () => {
  await app?.close();
  stop.abort();
});

/** The device as `surface`, its copy of the workspace gone (still paired), open at Home and caught up. */
async function freshAtHome({ width, height, finger, installed }) {
  await app.send("Emulation.setTouchEmulationEnabled", finger ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  const features = [];
  if (finger) for (const [name, value] of [["hover", "none"], ["pointer", "coarse"], ["any-hover", "none"], ["any-pointer", "coarse"]]) features.push({ name, value });
  await app.send("Emulation.setEmulatedMedia", { features });
  await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: width <= 600 });
  if (installedScript) await app.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: installedScript });
  installedScript = installed ? (await app.send("Page.addScriptToEvaluateOnNewDocument", { source: INSTALLED(finger) })).identifier : null;
  await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/#/` });
  await app.until(`typeof __pill !== 'undefined' && location.hash === '#/' && !!document.querySelector('.col')`, 30_000);
  await reloadCold(app);
  await app.until(`__pill.the().status.caughtUp === true && location.hash === '#/'`, 30_000);
  assert.equal(await app.run(`matchMedia('(display-mode: standalone)').matches`), !!installed, "the premise: installed, or in a tab");
  // Every "Other N" the sidebar draws from here on, in order (null: none).
  await app.run(`(() => {
    const seen = (window.__others = []);
    const look = () => { const t = (${sideOther})?.textContent.trim() ?? null; if (seen.at(-1) !== t) seen.push(t); };
    look();
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true });
    return true;
  })()`);
}

for (const surface of SURFACES) {
  for (const to of ["outcome", "thread"]) {
    test(`${surface.name} (${surface.width}x${surface.height}): from Home straight to ${to === "outcome" ? "an outcome" : "a thread"}, Other is counted whole, follows each change, and lists its tasks`, { skip }, async () => {
      const phone = surface.width <= 600;
      const [one, two] = [file("Loose one"), file("Loose two")];
      let left = [one, two];
      try {
        await freshAtHome(surface);
        await app.run(`__pill.go(${J({ project: seeded.project, screen: { kind: to, id: seeded[to] } })})`);
        await app.until(`location.hash.includes(${J(seeded[to])}) && !!document.querySelector('.main, .th')`, 15_000);
        // A phone's sidebar is its drawer: the project's own list, one step back. Never the project's page.
        if (phone) await app.run(`__pill.go(${J({ project: seeded.project, screen: { kind: "none" } })})`);
        await app.until(says(2), 10_000);

        const three = file("Loose three");
        left = [one, two, three];
        await app.until(says(3), 10_000);
        close(three);
        left = [one, two];
        await app.until(says(2), 10_000);

        // Its page: the two, whatever the outcome holds, and nothing of the outcome's.
        await app.run(`(${sideOther}).closest('button, a, [role=button]').click()`);
        await app.until(`location.hash === ${J(`#/p/${seeded.project}/o/other`)}`, 10_000);
        await app.until(`(${openGroups}, ${titles}.length >= 2)`, 15_000);
        assert.deepEqual((await app.run(titles)).sort(), ["Loose one", "Loose two"]);

        if (phone) await app.run(`__pill.go(${J({ project: seeded.project, screen: { kind: "none" } })})`);
        await app.until(says(2), 10_000);
        // One into the outcome, the last closed: the row goes.
        must("item.move", { item: one, outcome: seeded.outcome });
        await app.until(says(1), 10_000);
        close(two);
        left = [one];
        await app.until(`!(${sideOther})`, 10_000);
        close(one);
        left = [];

        const seen = await app.run(`window.__others`);
        const drawn = seen.filter((t) => t !== null).filter((t, i, all) => t !== all[i - 1]);
        assert.deepEqual(drawn, ["Other 2", "Other 3", "Other 2", "Other 1"], `never short on the way: ${J(seen)}`);
      } finally {
        // The next surface starts from none, whatever failed here.
        for (const item of left) cmd(app.hub, "item.drop", { item, note: "the test is over" });
      }
    });
  }
}

test("the project's page draws Other with the hub's count, its tasks past the project's first pages", { skip }, async () => {
  const loose = [file("Loose one"), file("Loose two")];
  try {
    await freshAtHome(SURFACES[0]);
    await app.run(`__pill.go(${J({ project: seeded.project, screen: { kind: "none" } })})`);
    const row = `[...document.querySelectorAll('.main .gl-ro > .gl-oc')].find((b) => b.querySelector('.gl-on')?.textContent.trim() === 'Other')`;
    await app.until(`(${row})?.querySelector('.gl-of')?.textContent.replace(/\\s+/g, ' ').trim() === '0 of 2 active'`, 15_000);
  } finally {
    for (const item of loose) close(item);
  }
});
