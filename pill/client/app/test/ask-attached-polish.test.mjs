// Ask Attached residuals (Review 2 of #20664): the Attached label on a captionless first row's line, a picture row's
// keyboard focus tinted as every other row's, and why media is not shown in a row's two words. The geometry itself is
// measured in a real browser by test/ask-attached-shots.mjs (its `captionless` state); this holds the rules in place.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const css = (p) => readFileSync(resolve(SRC, p), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
/** A multi-line sheet (secret.css) as one line: no space around its punctuation, as the dense sheets are written. */
const squash = (s) => s.replace(/\s+/g, " ").replace(/\s*([{};,>])\s*/g, "$1").replace(/:\s+/g, ":");
/** The body of the at-rule that starts with `head`, to its own closing brace (never past it, never to the file's end). */
const block = (src, head) => {
  const at = src.indexOf(head);
  assert.ok(at >= 0, `${head} is in the sheet`);
  const open = src.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  assert.fail(`${head} is never closed`);
};

test("N1: the Attached label 18px in beside a captionless first row, 12px beside a captioned one or a picture", () => {
  const focus = css("design/asks-focus.css");
  const capt = ".bd .akl>.akl-r:has(>dd>.akl-at>.lge-item:first-child>.q,>dd>.akl-at>.lge-media:first-child)>dt.akl-atk";
  const wide = focus.slice(0, focus.indexOf("@container akask (max-width:620px)"));
  assert.ok(wide.includes(".bd .akl>.akl-r:has(>dd>.akl-at)>dt.akl-atk{padding-top:18px}"), "18px by default");
  assert.ok(wide.includes(`${capt}{padding-top:12px}`), "12px for a caption or a picture");
  assert.ok(!wide.includes(".bd .akl>.akl-r:has(>dd>.akl-at)>dt.akl-atk{padding-top:12px}"), "no fixed 12px left over");
  // Under 620px the label stands above its rows: both rules, at their own specificity, set back to 0 there.
  const narrow = block(focus, "@container akask (max-width:620px)");
  assert.ok(narrow.includes(".bd .akl>.akl-r:has(>dd>.akl-at)>dt.akl-atk{padding-top:0}"));
  assert.ok(narrow.includes(`${capt}{padding-top:0}`));
});

test("N2: a picture row's keyboard focus tints the row as every other row's does, never an outline", () => {
  const blocks = css("design/asks-blocks.css");
  const tint = "background:color-mix(in srgb,var(--u-text) 10%,var(--lge-bg))";
  assert.ok(blocks.includes(`.lge>.lge-item:has(>.lge-open:focus-visible){${tint}}`), "the other rows' tint");
  assert.ok(blocks.includes(`.lge>.lge-media:has(>.lge-pic:focus-visible){${tint}}`), "the picture row's, the same");
  // A picture that could not be read leaves its bare row holding the focus (AskAttached.tsx): tinted the same.
  assert.ok(blocks.includes(`.lge>.lge-item:focus-visible{${tint}}`), "a failed picture's bare row, the same");
});

test("N3: askMedia says why in two words, never a sentence", () => {
  const src = readFileSync(resolve(SRC, "asks/askMedia.ts"), "utf8");
  assert.ok(!src.includes('"Not available."') && !src.includes("can't be shown here"), "no sentence left");
  assert.ok(src.includes('export const NOT_SHOWN = "Preview unsupported";'));
  assert.ok(src.includes('"Playback unavailable" : "Preview unavailable"'));
});

test("#24147 + #24394 P2-1: the ask's answer bar docks on the pane's very foot past its padding and an iPad's safe area, Tab never under it", () => {
  const app = css("design/app.css");
  const focus = css("design/asks-focus.css");
  const safe = "var(--u-safe-b,0px)";
  // The pane's padding the sticky bar is measured inside (24px, and an iPad's home indicator on the wide frame): the
  // rules move together.
  assert.ok(app.includes(".app.r27>.main{overflow-y:auto;overscroll-behavior:contain;padding-bottom:24px}"), "the pane keeps 24px under its last line");
  assert.ok(app.includes(`.app.r27:where(:not(.phn))>.main{padding-bottom:calc(24px + ${safe})}`), "and the wide frame's pane an iPad's safe area too");
  assert.ok(focus.includes(".bd .akb{position:sticky;bottom:0;"), "the bar is sticky at the foot");
  const dock = ".bd .app.r27:not(.phn,.phn *)>.main.akv .akb";
  assert.ok(
    focus.includes(`${dock}{bottom:calc(-24px - ${safe});margin-bottom:calc(-24px - ${safe});padding-bottom:calc(16px + ${safe})}`),
    "docked on the edge past the safe area, the ask ends there, and its buttons stand clear of the home indicator",
  );
  assert.ok(!focus.includes(`${dock}{bottom:-24px;margin-bottom:-24px}`), "no fixed 24px left over");
  // #32141: every control in the ask reached by Tab clears the bar and the safe area under it, an Attached row's and
  // any other (a question's option or field, a link, a block's button, a summary, a player, a file question's chip),
  // only while a bar is docked (an answered ask, a pinned file's single verdict: none); never the docked bars' own
  // controls (a margin there scrolls the pane to its end), nor a sheet's over the pane, nor a pinned file Expanded or in
  // Compare (fixed over the window), nor one in a box that scrolls of its own (a margin scrolls every box it is in): a
  // diff, a page shown, a preview, a change, and a pinned file's own scrollers, the very list ask-view.css hands a
  // wheel on from. Measured in a browser by test/ask-tab-clearance.test.mjs.
  const bars = ":is(.akb,.akn-foot,.um-secret-stick>.um-secret-bar)";
  const ctl = ":is(a[href],button,input,select,textarea,summary,audio[controls],video[controls])";
  const over = '.akp-file:is([data-placement="compare"],[data-placement="fullpage"])';
  const pinScrollers = ":is(.dlv-canvas,.dlv-office-docwrap,.dla-long-scroll,.dla-media-v,.dlv-notes-scroll,.pdfe-thumbs,.dla-grid,.dla-md,.dla-code-host,.dla-diff,.dla-raw,.dla-plain)";
  const docked = `:not(:is(.akb,.akn-foot,.um-secret-stick>.um-secret-bar,dialog,[role$=dialog],.pz-d,.vpw,.pgr-c,.chg,${over.replace(/"/g, "")},.akp-file ${pinScrollers}) *)`;
  // The pane says whether a bar is docked (its own `:has()`); the controls read it, no `:has()` left of their tags
  // (css-has-perf.test.mjs), and are 0 undocked.
  assert.ok(
    focus.includes(`.bd .app.r27:not(.phn,.phn *)>.main.akv:has(${bars}){--akv-tab-mb:calc(200px + ${safe})}`) &&
      focus.includes(`.bd .app.r27:not(.phn,.phn *)>.main.akv ${ctl}${docked}{scroll-margin-bottom:var(--akv-tab-mb,0px)}`),
    "any control reached by Tab clears the bar and the safe area under it, while a bar is docked",
  );
  // The pin's scrollers are the ones ask-view.css hands a wheel on from: one list, kept in step.
  const view = squash(css("asks/ask-view.css"));
  assert.ok(view.includes(`.akp-file:not([data-placement="compare"]):not([data-placement="fullpage"]) ${pinScrollers}{overscroll-behavior-y:auto}`), "the pin's own scrollers, as ask-view.css lists them");
  // A file question's chips clear the bar: its list is a plain grid, never a scroller of its own.
  assert.ok(!/\.akfu-l[,)]/.test(focus.match(/\.main\.akv :is\(a\[href\][^{]*\{scroll-margin-bottom/)?.[0] ?? "x"), "a file question's chips are not left out");
  assert.doesNotMatch(squash(css("design/asks-files.css")), /\.akfu-l\{[^}]*overflow-y/, "the file list never scrolls itself");
  assert.ok(!focus.includes(".main.akv .akl-at>li :is(a[href],button){scroll-margin-bottom"), "no Attached-only rule left beside it");
  assert.equal(focus.match(/--akv-tab-mb:calc\(200px/g)?.length, 1, "one clearance, never two to keep in step");
  assert.equal(focus.match(/scroll-margin-bottom:/g)?.length, 1, "one clearance rule");
  // Nor a second in another sheet: Note on the whole deliverable (asks-pages.css) clears the bar by this rule.
  assert.ok(!/scroll-margin/.test(css("design/asks-pages.css")), "no clearance of its own in asks-pages.css");
  // The phone's bar ends the ask (static) and is pinned to the viewport's foot (b22e1c37eb), untouched.
  assert.ok(focus.includes(".bd .phn .akv .akb{position:static;margin-bottom:-16px;padding-bottom:calc(12px + var(--u-safe-b,0px))}"), "the phone's bar ends the ask over the one safe area (12px, the keys up: --u-safe-b is 0)");
  assert.ok(focus.includes(".bd .app.r27.phn>.main.akv>.akv-a>:is(.akb,.akn-foot){order:2}"), "the bar (and Notice Focus's foot) after the spacer, on the pane's foot");
});

test("#32045: a secret part's docked bar stays within its own part (no ask-wide hoist), its reasons beside it", () => {
  // The words-mode field lives in the bar and is found beside the part: an ask-wide hoist would break that.
  assert.match(readFileSync(resolve(SRC, "asks/SecretPart.tsx"), "utf8"), /parentElement\?\.querySelector[^\n]*\.um-secret-bar textarea/, "focusSecretIn finds the words field beside its part");
  const raw = readFileSync(resolve(SRC, "design/secret.css"), "utf8");
  assert.ok(raw.replace(/\s+/g, " ").includes("waves 32045 and 32062"), "the decision is written beside the rule");
  assert.doesNotMatch(raw, /#[0-9a-f]{3,8}\b/i, "no item number written as #nnnnn: secret-ask.test.mjs reads it as a colour");
  const secret = squash(css("design/secret.css"));
  assert.ok(!/um-secret-bar\{[^}]*position:fixed/.test(secret), "never fixed to the pane, out of its part");
});

test("#24394 P2-2: a secret ask's own sticky bar docks as the page's bar does, never over what follows it", () => {
  const secret = squash(css("design/secret.css"));
  const safe = "var(--u-safe-b,0px)";
  const wide = ".bd .app.r27:not(.phn,.phn *)>.main.akv";
  assert.ok(secret.includes(".bd .akv .um-secret-stick>.um-secret-bar{position:sticky;bottom:0;z-index:3;}"), "sticky as the page's one bar");
  assert.ok(
    secret.includes(`${wide} .um-secret-stick>.um-secret-bar{bottom:calc(-24px - ${safe});padding-bottom:calc(16px + ${safe});}`),
    "on the desktop frame: on the pane's very foot, its buttons clear of the home indicator",
  );
  // The ask ends at the bar only when the bar is its last box: "What it rests on" (an ask with blocks) keeps its place.
  assert.ok(
    secret.includes(`${wide}>.akv-a>.akv-b:last-child>.akv-parts:last-child>.akv-pt:last-child>.akq-b>.um-secret-stick:last-child>.um-secret-bar{margin-bottom:calc(-24px - ${safe});}`),
    "the end margin only when nothing follows the bar",
  );
  assert.ok(!/\.um-secret-stick>\.um-secret-bar\{[^}]*margin-bottom/.test(secret.replace(/\.akv-b:last-child[^{]*\{[^}]*\}/g, "")), "never a bare end margin over a following box");
  assert.ok(secret.includes(".bd .phn .akv .um-secret-stick>.um-secret-bar{position:static;}"), "the phone's bar stays in flow");
  // Light keeps Dark's three steps, as the page's own bar does (ask-view.css): the panel tray, its field the control.
  assert.ok(
    secret.includes(':is(html[data-mode="paper"] .bd,.pd[data-mode="paper"]) .akv .um-secret-wrap:not(.um-secret-inl)>.um-secret-bar{background:var(--u-panel);--step:var(--u-control);}'),
    "the Light tray stands off the ground",
  );
  assert.ok(css("asks/ask-view.css").includes(':is(html[data-mode="paper"] .bd,.pd[data-mode="paper"]) .akv .akb{background:var(--u-panel);--step:var(--u-control)}'), "the page's own bar, the same");
});

test("#47112 Note-G: a picture and a recording or clip each ask again whether it plays once read again, never stuck on why", () => {
  const src = readFileSync(resolve(SRC, "asks/AskAttached.tsx"), "utf8");
  /** The body of the component `name`, to the next top-level function. */
  const body = (name) => {
    const at = src.indexOf(`function ${name}(`);
    assert.ok(at >= 0, `${name} is in AskAttached.tsx`);
    const next = src.slice(at + 1).search(/\n(export )?function /);
    return next < 0 ? src.slice(at) : src.slice(at, at + 1 + next);
  };
  for (const name of ["PictureEvidence", "PlayedEvidence"]) {
    const b = body(name);
    assert.ok(b.includes("const [broken, setBroken] = createSignal(false"), `${name} keeps whether it plays`);
    assert.ok(b.includes("createEffect(url, () => void setBroken(false));"), `${name} asks again of each one read`);
  }
});

test("#47112 Minor-1: each focus the row moves itself is read from the page, and waits for its return while it is away", () => {
  const src = readFileSync(resolve(SRC, "asks/AskAttached.tsx"), "utf8");
  const helper = src.slice(src.indexOf("const moveTo = "), src.indexOf("const rowLeft = "));
  assert.ok(helper.includes("el.focus({ preventScroll: true });"), "it moves the focus");
  assert.ok(helper.includes("if (document.activeElement !== el) return false;"), "it reads where the focus landed");
  assert.ok(helper.includes("if (!document.hasFocus()) switchedAway(el, left);"), "it waits for the page's return while away");
  assert.ok(src.includes("picFocused = moveTo(pic, picLeft);"), "the picture's focus, taken back, is known");
  assert.ok(src.includes("openFocused = moveTo(to, openLeft);"), "its name's focus, taken, is known");
  assert.ok(src.includes("if (!moveTo(row, letRowGo)) letRowGo();"), "the bare row, taken while away, lets its tabindex go on return");
  // No bare `.focus()` left in the row's moves: each goes through the one reading.
  const moves = src.slice(src.indexOf("// Whether a press waited is read with the fault"), src.indexOf("  return (\n    <li ref={row}"));
  assert.equal([...moves.matchAll(/\.focus\(/g)].length, 0, "every move goes through moveTo");
});
