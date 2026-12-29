// Up one from a screen, as a person goes: its parent's crumb where the trail names it; where `…` stands alone (a crowded
// bar), `…` and then the last of the screens it lists. A file's bar has no trail: `outOf`.

const J = JSON.stringify;
const ROWS = `[...document.querySelectorAll(".u-cr-menu [role=menuitem]")].filter((e) => e.getClientRects().length)`;

/** The trail in `bar` (a selector) that is on screen, as an expression. */
const nav = (bar) => `[...document.querySelectorAll(${J(`${bar} nav.u-cr`)})].find((e) => e.getClientRects().length)`;

/** The words of the screen right above, or null with no trail: from its crumb, else from `…`'s own list, put away again. */
export async function aboveIn(app, bar) {
  const named = await app.run(`${nav(bar)}?.querySelector(".u-cr-it[data-parent] .u-cr-l")?.textContent.trim() ?? null`);
  if (named !== null || !(await app.run(`!!${nav(bar)}?.querySelector(".u-cr-more")`))) return named;
  await app.run(`(${nav(bar)}.querySelector(".u-cr-more").click(), true)`);
  await app.until(`${ROWS}.length > 0`, 5_000);
  const last = await app.run(`${ROWS}.at(-1).textContent.trim()`);
  await app.run(`(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`);
  await app.until(`${ROWS}.length === 0`, 5_000);
  return last;
}

/** Goes up one from the bar `bar`. `press`: how a test presses an element's expression; left out, a click. */
export async function upFrom(app, bar, press = (el) => app.run(`(${el}.click(), true)`)) {
  await app.until(`!!${nav(bar)}`, 15_000);
  if (await app.run(`!!${nav(bar)}.querySelector(".u-cr-it[data-parent]>.u-cr-a")`)) return press(`${nav(bar)}.querySelector(".u-cr-it[data-parent]>.u-cr-a")`);
  await press(`${nav(bar)}.querySelector(".u-cr-more")`);
  await app.until(`${ROWS}.length > 0`, 5_000);
  // The list is up before it is still: pressed where it stands.
  await app.run(`new Promise((r) => setTimeout(r, 300)).then(() => true)`);
  return press(`${ROWS}.at(-1)`);
}

/**
 * Out of a file's bar (`bar`), which has no trail (wiki ux/deliverable-navigation): back beside what it was opened from by
 * `i-beside` where that is drawn, else by its Close. `press` as `upFrom` takes it.
 */
export async function outOf(app, bar, press = (el) => app.run(`(${el}.click(), true)`)) {
  const drawn = (sel) => `[...document.querySelectorAll(${J(`${bar} ${sel}`)})].find((e) => e.getClientRects().length)`;
  await app.until(`!!${drawn(".dlv-close")}`, 15_000);
  return press((await app.run(`!!${drawn(".dlv-beside")}`)) ? drawn(".dlv-beside") : drawn(".dlv-close"));
}
