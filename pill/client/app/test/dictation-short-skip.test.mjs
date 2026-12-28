// Settings > Voice > Cleanup: short dictations skip cleanup (waves/active #37041, owner-approved Option A). Under
// "Clean up dictated text", a "Skip short dictations" switch (on unless the member turns it off) and, while it is on,
// "Short under", a count of words (1 to 500, 40 unless set) beside its unit; Model and Prompt as before. The hub keeps
// both in the dictation row whether cleanup is on or off; Settings search finds Cleanup by "skip", "short", "words"
// and "threshold".
//
//   node --test test/dictation-short-skip.test.mjs     (the browser part: a release pill-hub built, CHROME set)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openApp } from "./browser.mjs";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const J = JSON.stringify;
const source = (path) => asEnglish(readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8"));

test("Cleanup's rows: the switch under Clean up, Short under only while it is on, then Model; no caption on either", () => {
  const d = source("settings/Dictation.tsx");
  const cleanup = d.slice(d.indexOf("function Cleanup("), d.indexOf("function Vocabulary("));
  const at = (s) => cleanup.indexOf(s);
  assert.ok(at('name="Clean up dictated text"') > 0);
  assert.ok(at('name="Clean up dictated text"') < at("<Show when={shortShown()}>"), "Skip short under Clean up");
  assert.ok(at("<Show when={shortShown()}>") < at('name="Skip short dictations"'), "drawn only where the hub keeps it");
  assert.ok(at('name="Skip short dictations"') < at("<Show when={skipShort()}>"), "Short under shown only while skipping");
  assert.ok(at("<Show when={skipShort()}>") < at('name="Short under"'));
  assert.ok(at('name="Short under"') < at('name="Model"'), "Model after them");
  // No second line under either: their names say it (clean-copy).
  const skipRow = cleanup.slice(at('name="Skip short dictations"'), at('name="Model"'));
  assert.doesNotMatch(skipRow, /second=/);
  assert.match(skipRow, /<Toggle class="u-switch" checked=\{skipShort\(\)\} aria-label="Skip short dictations"/);
  // The count is Form's held count, bare in the row's end, its unit (as many as shown) quiet beside it.
  assert.match(skipRow, /<HeldCount bare name="Short under, words" saved=\{savedShort\(\)\} min=\{SHORT_WORDS_LEAST\} max=\{SHORT_WORDS_MOST\} refused="Not saved" unit=\{wordsUnit\}/);
  // Each write sends its own field alone, so a change never carries the cleanup model's pick with it.
  assert.match(cleanup, /shortAct\.act\("dictation\.set_cleanup", \{ skip_short: v \}\)/);
  assert.match(cleanup, /shortAct\.act\("dictation\.set_cleanup", \{ short_max_words: n \}\)/);
  // The switch's echo is its own value moving, never any change of the row (Solid 2 runs an effect again for each).
  assert.match(cleanup, /createEffect\(savedSkip, \(saved, was\) => \{\s*if \(was !== undefined && saved !== was\) setSkipChosen\(null\);\s*\}\);/);
  assert.match(cleanup, /if \(ok\) \{\s*\/\/[^\n]*\n\s*if \(savedSkip\(\) === v\) setSkipChosen\(null\);\s*return;\s*\}\s*setSkipChosen\(null\);\s*toast\(\{ text: shortAct\.why\(\) \|\| "Not saved", tone: "fault" \}\);/);
  assert.match(cleanup, /const shortShown = \(\) => shortSupported\(props\.c, props\.status\?\.cleanup\);/);
});

test("the setting's rules: on at 40 for a row from before it, drawn only where the hub keeps it, one word or many", async () => {
  const m = await load("dictation/shortSkip");
  assert.deepEqual([m.SHORT_WORDS_DEFAULT, m.SHORT_WORDS_LEAST, m.SHORT_WORDS_MOST], [40, 1, 500]);
  // An older hub: neither its row nor its status says the setting, so neither row is drawn.
  assert.equal(m.shortSupported({ enabled: true, harness: "claude-code", model: "m", prompt: "" }, { enabled: true, harness: "claude-code", model: "m", prompt: "" }), false);
  assert.equal(m.shortSupported({}, undefined), false);
  assert.equal(m.shortSupported(undefined, null), false);
  // A hub that keeps it: its status says it, even of a row written before it; a row that says it is enough too.
  assert.equal(m.shortSupported({}, { skip_short: true, short_max_words: 40 }), true);
  assert.equal(m.shortSupported({ skip_short: false, short_max_words: 12 }, null), true);
  assert.equal(m.shortSupported({ skip_short: "yes" }, {}), false, "only a switch's own value");
  // What is kept, or the default.
  assert.deepEqual([m.skipsShort({}), m.skipsShort({ skip_short: false }), m.skipsShort(null)], [true, false, true]);
  assert.deepEqual([m.shortWords({}), m.shortWords({ short_max_words: 12 }), m.shortWords({ short_max_words: 0 }), m.shortWords({ short_max_words: "x" })], [40, 12, 40, 40]);
  assert.deepEqual([1, 2, 40, 500].map(m.wordsUnit), ["word", "words", "words", "words"]);
});

test("Settings search finds Cleanup by skip, short, words and threshold", () => {
  const d = source("settings/Dictation.tsx");
  const entry = d.match(/\{ name: "Cleanup", path: \[\], words: "([^"]*)" \}/);
  assert.ok(entry, "Cleanup's search entry");
  for (const w of ["skip", "short", "words", "threshold", "tidy", "prompt"]) assert.ok(entry[1].split(" ").includes(w), w);
});

test("LCount bare: the stepper alone, named by its label; a row's count still named by its row", () => {
  const form = source("settings/Form.tsx");
  const count = form.slice(form.indexOf("export function LCount("), form.indexOf("export function HeldCount("));
  assert.match(count, /<span class="us-step" role="group" aria-labelledby=\{props\.bare \? undefined : id\} aria-label=\{props\.bare \? props\.name : undefined\}>/);
  assert.match(count, /<span class="us-step-u" aria-hidden="true">\s*\{props\.unit\(props\.value\)\}\s*<\/span>/);
  assert.match(count, /if \(props\.bare\) return unit \? \[step, unit\] : step;/);
  assert.match(count, /<span class="us-row-e">\{step\}<\/span>/);
  const held = form.slice(form.indexOf("export function HeldCount("), form.indexOf("export const countCeiling"));
  assert.match(held, /bare=\{props\.bare\} unit=\{props\.unit\}/);
});

test("the count and its unit: one end control that never wraps, the unit quiet", () => {
  const css = readFileSync(new URL("../src/design/dictation.css", import.meta.url), "utf8");
  assert.match(css, /\.u-set-voice \.u-set-short-ctrl \{\s*display: inline-flex;\s*align-items: center;\s*gap: 8px;\s*flex: none;\s*\}/);
  assert.match(css, /\.u-set-voice \.u-set-short-ctrl > \.us-step-u \{\s*color: var\(--u-text-2\);\s*font: var\(--u-t-ui\);\s*white-space: nowrap;\s*\}/);
});

const part = `document.querySelector('.us-page .u-set-voice')`;
const cleanup = `[...${part}.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === 'Cleanup')`;
const rowNamed = (name) => `[...${cleanup}.querySelectorAll('.u-row')].find((r) => r.querySelector('.u-row-n')?.textContent.trim() === ${J(name)})`;
const skipSwitch = `${rowNamed("Skip short dictations")}?.querySelector('[role=switch]')`;
const shortBox = `${rowNamed("Short under")}?.querySelector('input.us-step-n')`;
const voiceAt = `__pill.go({ project: null, screen: { kind: "settings-page", area: "voice" } })`;
const kept = `(async () => { const s = await __pill.the().dictationStatus(); const c = (s.status ?? s).cleanup; return { skip: c.skip_short, words: c.short_max_words, on: c.enabled }; })()`;
const typeInto = (sel, value) => `(() => { const el = ${sel}; const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set; set.call(el, ${J(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`;
const names = `[...${cleanup}.querySelectorAll('ul.u-list > li .u-row-n')].map((n) => n.textContent.trim())`;

for (const [width, height, finger] of [[1440, 900, false], [390, 844, true]]) {
  test(`Skip short dictations and Short under at ${width}px: on at 40 words, kept by the hub, hidden while off`, async (t) => {
    const app = await openApp({ width, height, threads: 1, signal: t.signal });
    try {
      if (finger) {
        await app.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 0, mobile: true });
        await app.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      }
      await app.until(`typeof __pill !== 'undefined' && !!__pill.the().status?.device`, 30_000);
      await app.run(voiceAt);
      await app.until(`!!${cleanup} && !!${skipSwitch}`, 15_000);
      // As it comes: on, 40 words, in the order the owner chose.
      assert.deepEqual(await app.run(names), ["Clean up dictated text", "Skip short dictations", "Short under", "Model"]);
      assert.equal(await app.run(`${skipSwitch}.getAttribute('aria-checked')`), "true");
      assert.equal(await app.run(`${shortBox}.value`), "40");
      assert.equal(await app.run(`${rowNamed("Short under")}.querySelector('.us-step-u').textContent.trim()`), "words");
      assert.equal(await app.run(`${rowNamed("Short under")}.querySelector('.us-step').getAttribute('aria-label')`), "Short under, words");
      const first = await app.run(kept);
      assert.deepEqual([first.skip, first.words], [true, 40], J(first));
      // Nothing wider than the screen, the count and its unit inside the column, on one line.
      assert.ok(await app.run(`document.scrollingElement.scrollWidth <= document.scrollingElement.clientWidth + 1`), "Voice scrolls sideways");
      const fit = await app.run(`(() => { const ctl = ${rowNamed("Short under")}.querySelector('.u-set-short-ctrl'), col = ${part}; const c = ctl.getBoundingClientRect(), k = col.getBoundingClientRect(), u = ctl.querySelector('.us-step-u').getBoundingClientRect(), s = ctl.querySelector('.us-step').getBoundingClientRect(); return { inside: c.right <= k.right + 0.5 && c.left >= k.left - 0.5, oneLine: Math.abs((u.top + u.bottom) / 2 - (s.top + s.bottom) / 2) <= 2, stepH: Math.round(s.height) }; })()`);
      assert.ok(fit.inside && fit.oneLine, `the count and its unit: ${J(fit)}`);
      if (finger) {
        assert.equal(fit.stepH, 44, "a finger's count is 44 tall");
        const small = await app.run(`[...${rowNamed("Short under")}.querySelectorAll('button, input')].map((e) => e.getBoundingClientRect()).filter((r) => r.height < 43.5 || r.width < 43.5).length`);
        assert.equal(small, 0, "every press and the box at least 44 square");
      }

      // Stepped: shown at once, kept by the hub, with cleanup still off.
      await app.run(`${rowNamed("Short under")}.querySelector('button[aria-label="One more"]').click()`);
      await app.until(`${shortBox}.value === '41'`, 5_000);
      await app.until(`(${kept}).then((k) => k.words === 41)`, 10_000);
      // Typed past the most: the most. Typed below the least: the least.
      await app.run(typeInto(shortBox, "9000"));
      await app.until(`(${kept}).then((k) => k.words === 500)`, 10_000);
      assert.equal(await app.run(`${shortBox}.value`), "500");
      assert.ok(await app.run(`${rowNamed("Short under")}.querySelector('button[aria-label="One more"]').disabled`), "One more held at 500");
      await app.run(typeInto(shortBox, "0"));
      await app.until(`(${kept}).then((k) => k.words === 1)`, 10_000);
      // One: "1 word"; stepped up, "2 words" at once.
      assert.equal(await app.run(`${rowNamed("Short under")}.querySelector('.us-step-u').textContent.trim()`), "word");
      await app.run(`${rowNamed("Short under")}.querySelector('button[aria-label="One more"]').click()`);
      await app.until(`${rowNamed("Short under")}.querySelector('.us-step-u').textContent.trim() === 'words'`, 2_000);
      await app.run(typeInto(shortBox, "40"));
      await app.until(`(${kept}).then((k) => k.words === 40)`, 10_000);
      // The arrow keys step it.
      await app.run(`${shortBox}.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))`);
      await app.until(`(${kept}).then((k) => k.words === 39)`, 10_000);

      // Off: Short under goes at once, and the hub keeps the count for when it is on again.
      await app.run(`${skipSwitch}.click()`);
      await app.until(`${skipSwitch}.getAttribute('aria-checked') === 'false' && !${rowNamed("Short under")}`, 5_000);
      await app.until(`(${kept}).then((k) => k.skip === false && k.words === 39)`, 10_000);
      assert.deepEqual(await app.run(names), ["Clean up dictated text", "Skip short dictations", "Model"]);
      await app.run(`${skipSwitch}.click()`);
      await app.until(`${skipSwitch}.getAttribute('aria-checked') === 'true' && ${shortBox}?.value === '39'`, 5_000);
      await app.until(`(${kept}).then((k) => k.skip === true)`, 10_000);

      // Refused: the switch goes back to what is kept, and a fault toast says so in plain words.
      await app.run(`(() => { const p = __pill.the(); if (!p.__shortRefuse) { const send = p.send.bind(p); p.__shortRefuse = true; p.send = (n, a, x) => window.__refuseSkip && n === 'dictation.set_cleanup' && a && 'skip_short' in a ? { answer: Promise.resolve({ ok: false, rejected: { why: 'invalid' }, reason: 'the hub is busy' }) } : send(n, a, x); } window.__refuseSkip = true; return true; })()`);
      await app.run(`${skipSwitch}.click()`);
      await app.until(`[...document.querySelectorAll('.u-toasts .u-toast-item:not([data-leaving])')].some((t) => t.textContent.trim().length > 0)`, 5_000);
      await app.until(`${skipSwitch}.getAttribute('aria-checked') === 'true' && !!${shortBox}`, 5_000);
      const toastSaid = await app.run(`[...document.querySelectorAll('.u-toasts .u-toast-item:not([data-leaving])')].map((t) => t.textContent.trim()).join(' | ')`);
      assert.doesNotMatch(toastSaid, /skip_short|set_cleanup|dictation\./, toastSaid);
      assert.deepEqual([(await app.run(kept)).skip], [true], "nothing was changed");
      await app.run(`(window.__refuseSkip = false, true)`);

      // Cleanup on: the two rows stay, and the cleanup model's pick never moves the count.
      if (!first.on) await app.run(`${rowNamed("Clean up dictated text")}.querySelector('[role=switch]').click()`);
      await app.until(`${rowNamed("Clean up dictated text")}.querySelector('[role=switch]').getAttribute('aria-checked') === 'true'`, 10_000);
      await app.until(`(${kept}).then((k) => k.on === true && k.skip === true && k.words === 39)`, 10_000);

      // The hub refuses a count out of bounds, and keeps the one it had; the page says nothing raw.
      const refused = await app.run(`__pill.the().send('dictation.set_cleanup', { short_max_words: 501 }).answer`);
      assert.equal(refused.ok, false, J(refused));
      assert.deepEqual(await app.run(kept), { skip: true, words: 39, on: true });
      const shown = await app.run(`${cleanup}.textContent`);
      assert.doesNotMatch(shown, /skip_short|short_max_words|set_cleanup|·/);
    } finally {
      await app.close();
    }
  });
}
