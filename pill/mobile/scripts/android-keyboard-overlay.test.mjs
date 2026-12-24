// Android's keyboard over the web view, as iOS's is (waves/active #34672, UX audit Wave C2).
//
//   - The manifest declares `.MainActivity` `adjustNothing`. Capacitor 9.1.1's SystemBars reads the window's adjust mode
//     on every insets pass: under `adjustNothing` it never pads the decor view's foot for the IME and hands the WebView
//     no IME insets (so WebView 139+ never shrinks its visual viewport for them). The WebView stays full height, and
//     the plugin's IME animation callback sees the keys move instead of a window already resized above them.
//   - Android 8-10 keeps `adjustResize` (`softInputModeFor`, set in `MainActivity.onCreate` before SystemBars reads it):
//     there the compat animation reads the IME from the insets the WebView is handed, which SystemBars empties.
//   - `PillNativePlugin.watchKeyboard` follows `WindowInsetsAnimationCompat`: `onStart` tells the page the keys' end
//     with their length (`imeDurationMs`), `onEnd` where they came to rest (0). The latch (`ImeAnimationLatch`, every
//     step unit-tested in `AppearanceAndKeyboardTest.kt`) holds one fallback runnable, taken off at prepare, start and
//     end, so an earlier animation's fallback never fires between a later one's prepare and start.
//   - `@capacitor/android` stays pinned to the release whose SystemBars this relies on, and nothing in the Capacitor
//     config turns its insets handling off or asks for `Keyboard.resizeOnFullScreen`.
//
// Kotlin is read with comments and string text blanked out (`swiftCode` covers both), so a commented-out line never
// passes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { swiftCode } from "./swift-source.mjs";

const MOBILE = resolve(import.meta.dirname, "..");
const read = (rel) => readFileSync(join(MOBILE, rel), "utf8");
const KOTLIN = "android/app/src/main/java/dev/pill/app";

/** The `{ … }` body after the first match of `decl` in blanked code, or null. */
function bodyAfter(code, decl) {
  const m = decl.exec(code);
  if (!m) return null;
  const open = code.indexOf("{", m.index + m[0].length);
  if (open === -1) return null;
  let depth = 0;
  for (let j = open; j < code.length; j++) {
    if (code[j] === "{") depth++;
    else if (code[j] === "}" && --depth === 0) return code.slice(open + 1, j);
  }
  return null;
}

/** The opening tag of the `<activity>` named `name`, comments left out, or null. */
function activityTag(xml, name) {
  const noComments = xml.replace(/<!--[\s\S]*?-->/g, "");
  for (const m of noComments.matchAll(/<activity\b[^>]*>/g)) {
    if (new RegExp(`android:name="${name.replace(/\./g, "\\.")}"`).test(m[0])) return m[0];
  }
  return null;
}

test("the manifest: MainActivity's keyboard overlays the web view (adjustNothing); no other activity is changed", () => {
  const xml = read("android/app/src/main/AndroidManifest.xml");
  const main = activityTag(xml, ".MainActivity");
  assert.ok(main, "MainActivity declared");
  assert.match(main, /android:windowSoftInputMode="adjustNothing"/);
  for (const other of [".QrScanActivity", ".QuickApproveUnlockActivity"]) {
    const tag = activityTag(xml, other);
    assert.ok(tag, `${other} declared`);
    assert.doesNotMatch(tag, /windowSoftInputMode/, `${other} keeps its default`);
  }
});

test("MainActivity: adjustResize kept before Android 11, set before super.onCreate (SystemBars reads it there)", () => {
  const c = swiftCode(read(`${KOTLIN}/MainActivity.kt`));
  // Expression bodies: read from the `=` on.
  const overlaysLine = /\binternal\s+fun\s+keyboardOverlaysWebView\s*\(\s*sdk\s*:\s*Int\s*\)\s*:\s*Boolean\s*=\s*([^\n]+)/.exec(c);
  assert.ok(overlaysLine, "keyboardOverlaysWebView(sdk)");
  assert.match(overlaysLine[1], /\bsdk\s*>=\s*Build\s*\.\s*VERSION_CODES\s*\.\s*R\b/, "from Android 11 (API 30) on");
  const modeFor = /\binternal\s+fun\s+softInputModeFor\s*\(\s*sdk\s*:\s*Int\s*,\s*declared\s*:\s*Int\s*\)\s*:\s*Int\s*=([\s\S]*?)\n\n/.exec(c);
  assert.ok(modeFor, "softInputModeFor(sdk, declared)");
  assert.match(modeFor[1], /\bSOFT_INPUT_MASK_ADJUST\s*\.\s*inv\s*\(\s*\)/, "only the adjust part replaced");
  assert.match(modeFor[1], /\bSOFT_INPUT_ADJUST_RESIZE\b/);
  const onCreate = bodyAfter(c, /\boverride\s+fun\s+onCreate\s*\(/);
  assert.ok(onCreate, "onCreate");
  const set = onCreate.search(/\bwindow\s*\.\s*setSoftInputMode\s*\(\s*softInputModeFor\s*\(\s*Build\s*\.\s*VERSION\s*\.\s*SDK_INT\s*,\s*window\s*\.\s*attributes\s*\.\s*softInputMode\s*\)\s*\)/);
  const sup = onCreate.search(/\bsuper\s*\.\s*onCreate\s*\(/);
  assert.ok(set !== -1, "the mode set for this release");
  assert.ok(sup !== -1 && set < sup, "before super.onCreate");
});

test("the plugin follows WindowInsetsAnimationCompat through the latch, telling the length at onStart and 0 at onEnd", () => {
  const c = swiftCode(read(`${KOTLIN}/PillNativePlugin.kt`));
  const watch = bodyAfter(c, /\bprivate\s+fun\s+watchKeyboard\s*\(\s*\)/);
  assert.ok(watch, "watchKeyboard()");
  assert.match(watch, /\bViewCompat\s*\.\s*setWindowInsetsAnimationCallback\s*\(/);
  assert.match(watch, /\bWindowInsetsAnimationCompat\s*\.\s*Callback\s*\(/);
  assert.match(watch, /\bImeAnimationLatch\s*\(/, "one latch for the keyboard's animations");
  assert.match(watch, /\bpostDelayed\s*\(/, "its fallback posted on the WebView");
  assert.match(watch, /\bremoveCallbacks\s*\(/, "and taken off it");
  assert.match(watch, /\blatch\s*\.\s*prepare\s*\(\s*animation\s*\)/);
  assert.match(watch, /\blatch\s*\.\s*start\s*\(\s*animation\s*\)\s*\)\s*\{\s*updateKeyboardInset\s*\(\s*imeDurationMs\s*\(\s*animation\s*\.\s*durationMillis\s*\)\s*\)/);
  assert.match(watch, /\bif\s*\(\s*latch\s*\.\s*end\s*\(\s*animation\s*\)\s*\)\s*updateKeyboardInset\s*\(\s*0\s*\)/);
  assert.doesNotMatch(watch, /\bIME_START_GRACE_MS\b/, "the grace is the latch's alone (no second, uncancellable post)");
  assert.doesNotMatch(c, /\bimeAnimating\b|\bimeStarted\b/, "no state outside the latch");
  // The listener is muted only while an animation runs.
  assert.match(watch, /!\s*latch\s*\.\s*animating\b/);
});

test("ImeAnimationLatch: one fallback runnable, taken off at prepare, start and end", () => {
  const c = swiftCode(read(`${KOTLIN}/PillNativePlugin.kt`));
  // The constructor's parameters hold no brace: the first one after it opens the class body.
  const latch = bodyAfter(c, /\binternal\s+class\s+ImeAnimationLatch\s*\(/);
  assert.ok(latch, "internal class ImeAnimationLatch");
  assert.equal((latch.match(/\bRunnable\s*\{/g) ?? []).length, 1, "a single fallback runnable");
  assert.match(latch, /\bprivate\s+val\s+fallback\s*=\s*Runnable\s*\{/);
  for (const step of ["prepare", "start", "end"]) {
    const body = bodyAfter(latch, new RegExp(`\\bfun\\s+${step}\\s*\\(\\s*animation\\s*:\\s*Any\\s*\\)`));
    assert.ok(body, `${step}(animation)`);
    assert.match(body, /\bunpost\s*\(\s*fallback\s*\)/, `${step} takes the fallback off`);
  }
  const prepare = bodyAfter(latch, /\bfun\s+prepare\s*\(\s*animation\s*:\s*Any\s*\)/);
  assert.ok(prepare.search(/\bunpost\s*\(\s*fallback\s*\)/) < prepare.search(/\bpost\s*\(\s*fallback\s*,\s*IME_START_GRACE_MS\s*\)/), "taken off before posted again");
});

test("the JVM tests cover every step of the latch and the release split", () => {
  const t = swiftCode(read("android/app/src/test/kotlin/dev/pill/app/AppearanceAndKeyboardTest.kt"));
  for (const name of [
    "aShowStartsWithItsLengthAndSettlesAtItsEnd",
    "aHideRightAfterAShowKeepsItsOwnLength",
    "anEarlierFallbackNeverFiresBetweenALaterPrepareAndStart",
    "anAnimationCancelledBeforeItStartsIsLetGoAfterTheGrace",
    "aStaleFallbackNeverFiresAfterStartOrEnd",
    "aStartAfterTheGraceLapsedIsStillTold",
    "theKeysOverlayFromAndroid11AndResizeBefore",
  ]) {
    assert.match(t, new RegExp(`@Test\\s+fun\\s+${name}\\s*\\(`), name);
  }
});

test("Capacitor: SystemBars' release pinned, its insets handling left on, no Keyboard.resizeOnFullScreen", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.dependencies["@capacitor/android"], "9.1.1", "the SystemBars whose adjustNothing handling this relies on");
  const config = read("capacitor.config.ts").replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(config, /\binsetsHandling\s*:\s*["']disable["']/);
  assert.doesNotMatch(config, /\bresizeOnFullScreen\b/);
});

test("the README says Android's keyboard length as it is", () => {
  const md = read("README.md");
  assert.doesNotMatch(md, /Android sends `height` alone/);
  assert.match(md, /`keyboardInset` `\{ height, duration\?(?:, bar\?)? \}`[^\n]*Android 11\+ from `WindowInsetsAnimationCompat`/);
});
