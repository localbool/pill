// Back on a page of Settings, as the browser tests drive it (harnesses, pill-router): the app's one Back (Unified Back
// Navigation, #31374), named for the page it goes to by that page's own title ("Back to Claude Code", never the
// address's words), and going there.

import assert from "node:assert/strict";

const J = JSON.stringify;
/** A page of Settings is `.us-page`, its bar's name `#us-t`. */
const title = `document.querySelector('.us-page #us-t')?.textContent.trim()`;
/** The Back drawn: the page's bar's own (a phone, opened cold, the sidebar folded), else the sidebar header's beside it (#38479). */
const backBtn = `(document.querySelector('.us-page .u-bar-back') ?? document.querySelector('.app.r27 > .sh > .sh-back'))`;
/** Its name. */
export const backName = `${backBtn}?.getAttribute('aria-label')`;

/** Checks Back's name exactly, presses it, and waits for the page it names. */
export async function back(app, to) {
  assert.equal(await app.run(backName), `Back to ${to}`, `Back goes to ${to}`);
  await app.run(`${backBtn}.click()`);
  await app.until(`${title} === ${J(to)}`, 15_000);
}

/**
 * From Models after the page it was on went (pill-router disconnected, an API provider removed), Back leaves Models
 * for the screen before it: the gone page was written over, never left behind to send Back on to Models once more.
 * History's Back is the one a browser, Android, an edge swipe and Cmd+[ all take.
 */
export async function backLeavesModels(app) {
  assert.equal(await app.run(title), "Models");
  const named = await app.run(backName);
  if (named) assert.doesNotMatch(named, /router/i, "Back names the page that went");
  await app.run(`history.back()`);
  await app.until(`!location.hash.startsWith('#/settings')`, 10_000);
  // Stays there: a gone page landed on would send it on to Models again.
  await new Promise((r) => setTimeout(r, 800));
  assert.ok(!(await app.run(`location.hash`)).startsWith("#/settings"), "Back stayed out of Settings");
}
