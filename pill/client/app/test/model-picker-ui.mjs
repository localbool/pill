// The unified model picker (spec 5.4; kit/ModelPicker.tsx) as the browser tests drive it: its chip, its box, a search,
// a row by its model (and harness), a pick with or without an effort, and a close. One harness's rows show at a
// time (or Favourites), so a row is found through the search, which looks across every harness.

const J = JSON.stringify;

/** The open picker's box (desktop popover or phone sheet). */
export const MP = ".u-mp";
/** A model chip, inside `scope` (a CSS selector) when given. */
export const chipSel = (scope = "") => `${scope ? `${scope} ` : ""}.u-mp-chip`;
/** An expression for the first model chip in `scope`. */
export const chipOf = (scope = "") => `document.querySelector(${J(chipSel(scope))})`;
/** Whether a picker is open. */
export const isOpen = `!!document.querySelector(${J(MP)})`;
/** The chip's words: the model's name (or the screen's word for none). */
export const chipName = (chip) => `${chip}?.querySelector('.u-mp-chip-n')?.textContent`;
/** The chip's effort word ("" when none). */
export const chipEffort = (chip) => `(${chip}?.querySelector('.u-mp-chip-e')?.textContent ?? '')`;

/**
 * In the page: a row's model as the hub names it, from the row's key (`favKey`: harness, \u0001, model). Never from
 * its words: a model named by its slug alone is said in words (`gpt-6-sol` is GPT 6 Sol). A first row that picks no
 * model has no key, and is its words.
 */
const MODEL_OF = `((r) => r.dataset.k ? r.dataset.k.split(${J("\u0001")})[1] : (r.querySelector('.u-mp-n')?.textContent ?? ''))`;

/** Every shown row's `[model, harness]`: the model as the hub names it, the harness from the row's accessible label. */
export const shownRows = `[...document.querySelectorAll('${MP} .u-mp-row')].map((r) => [${MODEL_OF}(r), (r.querySelector('.u-mp-pick')?.getAttribute('aria-label') ?? '').split(', ')[1] ?? ''])`;

/** A shown row by its model as the hub names it, and its harness's name when given (`Codex`, `Claude Code`). */
export const rowOf = (name, harness) =>
  `[...document.querySelectorAll('${MP} .u-mp-row')].find((r) => ${MODEL_OF}(r) === ${J(name)}${harness ? ` && (r.querySelector('.u-mp-pick')?.getAttribute('aria-label') ?? '').split(', ')[1] === ${J(harness)}` : ""})`;

/** What a shown row (`rowOf`) says: its model's name in words, as the chip and the dock's labels say it too. */
export const rowWords = (name, harness) => `${rowOf(name, harness)}?.querySelector('.u-mp-n')?.textContent`;

/** Opens the picker from a chip expression, and waits for its box and search field. */
export async function openPicker(app, chip, ms = 15_000) {
  await app.until(`!!${chip}`, ms);
  await app.run(`${chip}.click()`);
  await app.until(`!!document.querySelector('${MP} .u-mp-q')`, ms);
}

/** Types into the search field as a person does (one input event), so every harness's rows are looked at. */
export async function search(app, text) {
  await app.run(`(() => { const q = document.querySelector('${MP} .u-mp-q'); q.value = ${J(text)}; q.dispatchEvent(new Event('input', { bubbles: true })); })()`);
}

/** Shows one view of the strip: a harness by its name, or Favourites. */
export async function showView(app, name) {
  await search(app, "");
  await app.run(`[...document.querySelectorAll('${MP} .u-mp-view')].find((b) => b.getAttribute('aria-label') === ${J(name)})?.click()`);
}

/** Finds a row by searching its model, and presses it: a model with no effort closes the picker, one with efforts keeps it open on its dock. */
export async function pickRow(app, name, harness, ms = 15_000) {
  await search(app, name);
  await app.until(`!!${rowOf(name, harness)}`, ms);
  await app.run(`${rowOf(name, harness)}.querySelector('.u-mp-pick').click()`);
}

/** Desktop: a press on a row's effort bar chooses the model with that effort, and closes. */
export async function pickWithEffort(app, name, harness, effortWord, ms = 15_000) {
  await search(app, name);
  await app.until(`!!${rowOf(name, harness)}`, ms);
  await app.run(`${rowOf(name, harness)}.querySelector(${J(`.u-mp-bar[aria-label$=": ${effortWord}"]`)}).click()`);
}

/** Sets the chosen model's effort on the dock's slider by its stop's name (phone and desktop). */
export async function setEffort(app, effortWord) {
  await app.until(`!!document.querySelector('${MP} .u-mp-stop')`);
  await app.run(`[...document.querySelectorAll('${MP} .u-mp-stop')].find((s) => s.textContent === ${J(effortWord)})?.click()`);
}

/** Closes it as Escape does. */
export async function closePicker(app) {
  if (!(await app.run(isOpen))) return;
  await app.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await app.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await app.until(`!${isOpen}`, 5_000);
}

/** Every row of every harness's view, `[model, harness]` (`shownRows`), walked view by view (the search set aside). */
export async function allRows(app) {
  await search(app, "");
  const views = await app.run(`[...document.querySelectorAll('${MP} .u-mp-view')].map((b) => b.getAttribute('aria-label')).filter((n) => n !== 'Favourites')`);
  const out = [];
  for (const v of views) {
    await showView(app, v);
    out.push(...(await app.run(shownRows)));
  }
  return out;
}

/** The words where the rows start when none show ("No model called …", "No model to run"). */
export const emptyWords = `document.querySelector('${MP} .u-mp-none')?.textContent ?? ''`;

/**
 * Waits until what `sel` matches stops moving (a sheet springs up from the foot: ui-sdk animates its translate), up to
 * `ms`. A sheet sampled before its spring starts reads still, so it first waits for it to have moved at least once, or
 * to rest on the window's foot already (its bottom at `innerHeight`); then for three equal samples, each 50ms and two of
 * the page's own frames after the last. One that
 * never moves (a popover, a centred dialog) is at rest once `STILL_GRACE` samples in a row are equal, so it costs
 * 600ms rather than all of `ms`; a spring starts well before that. One with no box yet, or whole under the window's foot
 * (a finger's sheet is placed there and held until its first frame is painted, however long that takes), is still to
 * come: never at rest, and leaving there is no move. Gives
 * back the samples, `[top, bottom]` each, so a test can say where it came to rest and how it got there.
 */
const STILL_GRACE = 12;
export async function settle(app, sel, ms = 20_000) {
  // Read once the page has drawn since the last reading: a busy machine draws a sliding sheet a few times a second, and
  // readings 50ms apart inside one of its frames are all the same.
  const rect = `(async () => { for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r)); const e = document.querySelector(${J(sel)}); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom), Math.round(window.innerHeight)]; })()`;
  const seen = [];
  const end = Date.now() + ms;
  let started = false;
  let still = 0;
  let waited = false;
  while (Date.now() < end) {
    const s = await app.run(rect);
    const at = s ? [s[0], s[1]] : null;
    const prev = seen.at(-1);
    // Its first rect (from nothing) is not a move: a sheet mounted late whose spring starts later still waits for it.
    const toCome = !s || s[0] === s[1] || s[0] >= s[2];
    if (!toCome && !waited && prev != null && J(at) !== J(prev)) started = true;
    if (!toCome && s[1] === s[2]) started = true;
    waited = toCome;
    seen.push(at);
    still = toCome ? 0 : seen.length > 1 && J(at) === J(prev) ? still + 1 : 1;
    if ((started && still >= 3) || still >= STILL_GRACE) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return seen;
}
