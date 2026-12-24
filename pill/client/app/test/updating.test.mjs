// The hub swaps its binary (spec 19, decision 6), as demo/run.mjs does one
// (`/__demo/update`: `bye` with why `updating`, away a moment, back): the
// app stays as it was under a quiet "Updating the hub…", the composer keeps
// its draft and sends nothing, and the overlay goes when the hub is back.
// Back serving the same app, nothing reloads; serving another, the page
// reloads to it by itself and the draft comes back, unless words typed
// elsewhere would be lost: then it stays, and "Update ready" offers the
// reload. A plain restart, with no such goodbye, puts up no overlay.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const DRAFT = "A draft the hub's update must not lose";
const type = (text) =>
  `(() => { const t = document.querySelector('#msg'); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new InputEvent('input', { bubbles: true })); return true; })()`;
const step = (what) => console.log(`step: ${what}`);

async function update(app, body) {
  const r = await fetch(`http://127.0.0.1:${app.port}/__demo/update`, { method: "POST", body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`no update: ${r.status}`);
}

test("Updating the hub: the app stays, the draft stays, nothing is sent, and it carries on when the hub is back", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await app.until(`!!document.querySelector('#msg')`, 20_000);
    // The live region is there before anything is said in it.
    assert.deepEqual(await app.run(`(() => { const r = document.querySelector('.uphr'); return r && [r.getAttribute('role'), r.getAttribute('aria-live')]; })()`), ["status", "polite"]);
    await app.run(type(DRAFT));
    await app.run(`window.__before = true; document.querySelector('#msg').focus(); true`);

    step("the hub says it updates: the overlay, the app under it as it was");
    await update(app, { hold_ms: 2500 });
    await app.until(`!!document.querySelector('.uphr .uph')`, 10_000);
    // The demo's goodbye names the release it updates to (`to`, 0.3.0 unless said), as a hub's does.
    assert.equal(await app.run(`document.querySelector('.uph .upht').textContent`), "Updating the hub to 0.3.0…");
    // Beside it, the phase and how long the hub has been away: a clock, never a mid-dot.
    assert.equal(await app.run(`document.querySelector('.uph [data-phase]').textContent`), "Restarting");
    assert.match(await app.run(`document.querySelector('.uph [data-away]').textContent`), /^0:0\d$/);
    assert.doesNotMatch(await app.run(`document.querySelector('.uph').textContent`), /·/);
    assert.equal(await app.run(`document.querySelector('#msg').value`), DRAFT);
    assert.equal(await app.run(`!!document.querySelector('.col')`), true, "the app was taken down");
    assert.equal(await app.run(`document.querySelector('.snd').disabled`), true, "Send works while the hub is away");
    // Enter sends nothing either: the draft is where it was.
    await app.run(`document.querySelector('#msg').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
    assert.equal(await app.run(`document.querySelector('#msg').value`), DRAFT, "Enter sent the draft while the hub was away");

    step("back with the same app: the overlay goes, nothing reloads, Send works again");
    await app.until(`!document.querySelector('.uph')`, 30_000);
    assert.equal(await app.run(`window.__before === true`), true, "the page reloaded for the same app");
    assert.equal(await app.run(`document.querySelector('#msg').value`), DRAFT);
    assert.equal(await app.run(`document.querySelector('.snd').disabled`), false);
    assert.equal(await app.run(`!!document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update]')`), false, "an update offered for the same app");

    step("a plain restart, with no goodbye: no overlay");
    await app.restartHub();
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(await app.run(`!!document.querySelector('.uph')`), false);
  } finally {
    await app.close();
  }
});

test("Updating the hub on a phone: a long version and the later phase on two lines, never cut", async (t) => {
  const app = await openApp({ width: 390, height: 844, signal: t.signal });
  try {
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await app.until(`!!document.querySelector('.uphr')`, 20_000);
    await app.run(`__pill.showUpdating("0.1.1-redpill.18")`);
    await app.until(`!!document.querySelector('.uph .uphc')`);
    const whole = `(() => {
      const c = document.querySelector('.uphc'), t = c.querySelector('.upht'), d = c.querySelector('.uphd');
      const r = c.getBoundingClientRect(), dr = d.getBoundingClientRect();
      return { title: t.textContent, phase: c.querySelector('[data-phase]').textContent, titleWhole: t.scrollWidth <= t.clientWidth + 1,
        inWindow: r.left >= 0 && r.right <= innerWidth, phaseInside: dr.right <= r.right + 0.5 && dr.bottom <= r.bottom + 0.5 };
    })()`;
    const first = await app.run(whole);
    assert.deepEqual(first, { title: "Updating the hub to 0.1.1-redpill.18…", phase: "Restarting", titleWhole: true, inWindow: true, phaseInside: true });
    step("past 5 s: the longer phase, still whole");
    await app.until(`document.querySelector('.uphc [data-phase]')?.textContent === 'Waiting for the hub'`, 8_000);
    const later = await app.run(whole);
    assert.deepEqual(later, { title: "Updating the hub to 0.1.1-redpill.18…", phase: "Waiting for the hub", titleWhole: true, inWindow: true, phaseInside: true });
    assert.doesNotMatch(await app.run(`document.querySelector('.uphc').textContent`), /·/);
    await app.run(`__pill.showUpdating(null)`);
  } finally {
    await app.close();
  }
});

test("Updating the hub, back serving another app: the page reloads to it by itself, and the draft comes back", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await app.until(`!!document.querySelector('#msg')`, 20_000);
    await app.run(type(DRAFT));
    await app.run(`window.__before = true; true`);
    await update(app, { app_version: "9.9.9-updated", to: "9.9.9", hold_ms: 1000 });
    await app.until(`!!document.querySelector('.uph') || !window.__before`, 10_000);
    // The page that comes back is a new one: marked pages are gone.
    await app.until(`!window.__before && typeof __pill !== 'undefined' && !!document.querySelector('.col')`, 40_000);
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await app.until(`document.querySelector('#msg')?.value === ${JSON.stringify(DRAFT)}`, 10_000);
    assert.equal(await app.run(`!!document.querySelector('.uph')`), false);
  } finally {
    await app.close();
  }
});

test("Updating the hub, back serving another app with words typed outside the composer: no reload, Update ready offers it", async (t) => {
  const app = await openApp({ restartable: true, signal: t.signal });
  try {
    await app.run(`__pill.go({ project: null, screen: { kind: "none" } })`);
    await app.until(`!!document.querySelector('#msg')`, 20_000);
    await app.run(type(DRAFT));
    // A field whose words the page does not keep (a page being written, a setting being typed): words in it.
    const WORDS = "Half a page nobody saved yet";
    await app.run(`(() => {
      const t = document.createElement('textarea');
      t.id = 'unkept';
      document.querySelector('.col').append(t);
      t.focus();
      t.value = ${JSON.stringify(WORDS)};
      t.dispatchEvent(new InputEvent('input', { bubbles: true }));
      return true;
    })()`);
    await app.run(`window.__before = true; true`);

    step("the hub updates and comes back serving another app: the page stays, the banner offers the reload");
    await update(app, { app_version: "9.9.9-updated", to: "9.9.9", hold_ms: 1000 });
    await app.until(`!!document.querySelector('.uph')`, 10_000);
    await app.until(`!document.querySelector('.uph') && document.querySelector('.u-toast-item:not([data-leaving]) .u-toast-card[data-update] .u-toast-t')?.textContent === 'Update ready'`, 40_000);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(await app.run(`window.__before === true`), true, "the page reloaded over words nobody saved");
    assert.equal(await app.run(`document.querySelector('#unkept').value`), WORDS);
    assert.equal(await app.run(`document.querySelector('#msg').value`), DRAFT);
  } finally {
    await app.close();
  }
});
