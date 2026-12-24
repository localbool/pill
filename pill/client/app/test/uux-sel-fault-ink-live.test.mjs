// A select waiting on a choice says so in the fault ink (ruling 47), measured in a headless Chrome with every stylesheet
// the app loads: r5c-polish.css's `.sel.pd-sel.pd-sel > select { color: var(--text) }` (0,3,1) loads after unified.css
// and once tied the fault rule, so the fault ink never showed. Mounted as Select.tsx draws it, bare and in a page's
// `.scr .u-page` and in Runs' picker row (`.u-field.rt-pick[data-state=error] > .rt-ctl`, as Runs.tsx's PickField
// draws one waiting on a fault), in Dark and Light, on the desktop and the phone (a coarse pointer, `data-u-at`
// "phone"): a `[data-fault]` select's words are `--u-fault`'s, one without it is not. The stylesheets' own rules, read
// with no page, are `uux-sel-fault-ink.test.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openApp } from "./browser.mjs";

const J = JSON.stringify;
const SEL = (fault) => `<span class="sel pd-sel"${fault ? " data-fault" : ""}><select aria-label="Pick"><option value="">Choose…</option><option>One</option></select></span>`;

const MEASURE = `(() => {
  document.querySelector('[data-uux-selfault]')?.remove();
  const box = document.createElement('div');
  box.setAttribute('data-uux-selfault', '');
  box.innerHTML = '<div data-at="bare">${SEL(true)}${SEL(false)}</div><div class="scr" data-at="page"><div class="u-page">${SEL(true)}${SEL(false)}</div></div><div class="scr" data-at="runs"><div class="u-page"><div class="u-field rt-pick" data-state="error"><div class="rt-ctl">${SEL(true)}</div></div><div class="u-field rt-pick"><div class="rt-ctl">${SEL(false)}</div></div></div></div>';
  (document.querySelector('.main') ?? document.body).prepend(box);
  const probe = (host, decl) => { const i = document.createElement('i'); i.style.cssText = decl; host.append(i); const c = getComputedStyle(i).color; i.remove(); return c; };
  const out = [];
  for (const at of box.querySelectorAll('[data-at]')) {
    for (const span of at.querySelectorAll('.pd-sel')) {
      const sel = span.querySelector('select');
      out.push({ at: at.dataset.at, fault: span.hasAttribute('data-fault'), color: getComputedStyle(sel).color, want: probe(span, 'color: var(--u-fault)') });
    }
  }
  box.remove();
  return out;
})()`;

for (const view of [
  { name: "desktop", width: 1440, height: 900, finger: false },
  { name: "phone", width: 390, height: 844, finger: true },
]) {
  test(`${view.name} ${view.width}x${view.height}: a [data-fault] select says the fault ink over r5c-polish, Dark and Light`, async (t) => {
    const app = await openApp({ width: view.width, height: view.height, hover: !view.finger, signal: t.signal });
    try {
      if (view.finger) await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      const bad = [];
      for (const mode of ["ink", "paper"]) {
        const hash = "#/settings/general";
        await app.send("Page.navigate", { url: `http://127.0.0.1:${app.port}/?mode=${mode}${hash}` });
        await app.until(`document.documentElement.dataset.mode === ${J(mode)} && location.hash === ${J(hash)} && !!document.querySelector('.us-page')`, 30_000);
        // The emulation took: the phone is a finger on the kit's phone frame, the desktop a mouse on its desk.
        assert.equal(await app.run(`matchMedia('(pointer: coarse)').matches`), view.finger, `[${mode}] the pointer took`);
        assert.equal(await app.run(`document.documentElement.dataset.uAt`), view.finger ? "phone" : "desk", `[${mode}] the kit's frame`);
        // r5c-polish.css is in the page: its select ink is what the fault rule has to outrank.
        assert.ok(await app.run(`[...document.styleSheets].some((s) => { try { return [...s.cssRules].some((r) => r.selectorText?.replace(/\\s+/g, '') === '.sel.pd-sel.pd-sel>select' && r.style.color) } catch { return false } })`), `[${mode}] r5c-polish's select ink is loaded`);
        const rows = await app.run(MEASURE);
        // runs2.css (Runs.tsx's own sheet) is in the page too: its picker row is a context the ink must hold in.
        assert.ok(await app.run(`[...document.styleSheets].some((s) => { try { return [...s.cssRules].some((r) => r.selectorText === '.rt-ctl') } catch { return false } })`), `[${mode}] runs2.css is loaded`);
        assert.equal(rows.length, 6, `[${mode}] six selects measured`);
        for (const r of rows) {
          const where = `${view.name} ${mode} ${r.at} ${r.fault ? "[data-fault]" : "plain"}`;
          if (r.fault && r.color !== r.want) bad.push(`${where}: ink ${r.color}, want --u-fault ${r.want}`);
          if (!r.fault && r.color === r.want) bad.push(`${where}: a select with no fault says the fault ink`);
        }
      }
      assert.deepEqual(bad, [], bad.join("\n"));
    } finally {
      await app.close();
    }
  });
}
