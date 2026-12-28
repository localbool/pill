// Back on a page of Settings, as the browser tests drive it (harnesses, pill-router): the app's one Back, the history's,
// going to the page the shown one was opened from. No header draws one: a page's trail says what stands above it.

import assert from "node:assert/strict";

const J = JSON.stringify;
/** A page of Settings is `.us-page`, its bar's name `#us-t`. */
const title = `document.querySelector('.us-page #us-t')?.textContent.trim()`;
/** The crumbs drawn in the page's bar, by name. */
const crumbs = `[...document.querySelectorAll('.us-page > .u-bar .u-cr-a')].map((e) => e.textContent.trim())`;

/** Steps back as a browser, Android, an edge swipe and Cmd+[ do, and waits for the page it should land on. */
export async function back(app, to) {
  await app.run(`history.back()`);
  await app.until(`${title} === ${J(to)}`, 15_000);
}

/** Up to the page above by its trail, in the same document: after a reload, history's Back may load the page again. */
export async function up(app, to) {
  await app.until(`(() => { const a = [...document.querySelectorAll('.us-page > .u-bar .u-cr-a')].find((e) => e.textContent.trim() === ${J(to)}); a?.click(); return !!a; })()`, 15_000);
  await app.until(`${title} === ${J(to)}`, 15_000);
}

/**
 * From Models after the page it was on went (pill-router disconnected, an API provider removed), Back leaves Models
 * for the screen before it: the gone page was written over, never left behind to send Back on to Models once more.
 * History's Back is the one a browser, Android, an edge swipe and Cmd+[ all take.
 */
export async function backLeavesModels(app) {
  assert.equal(await app.run(title), "Models");
  assert.doesNotMatch((await app.run(crumbs)).join(), /router/i, "no crumb names the page that went");
  await app.run(`history.back()`);
  await app.until(`!location.hash.startsWith('#/settings')`, 10_000);
  // Stays there: a gone page landed on would send it on to Models again.
  await new Promise((r) => setTimeout(r, 800));
  assert.ok(!(await app.run(`location.hash`)).startsWith("#/settings"), "Back stayed out of Settings");
}
