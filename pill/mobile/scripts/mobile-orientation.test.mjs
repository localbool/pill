// Phones stay in portrait; iPads and Android tablets turn with the device (waves/active #31074).
//
//   - iOS: Info.plist lists portrait alone for the iPhone and all four orientations for the iPad, and the app delegate
//     answers `supportedInterfaceOrientationsFor` itself, by idiom: `.portrait` on a phone, `.all` on anything else
//     (an `.unspecified` window idiom falls back to the device's). It answers directly rather than through Capacitor's
//     `ApplicationDelegateProxy`, so the policy never depends on the bridge's state. No setting in the XcodeGen spec
//     (`ios/project.yml`) overrides either list.
//   - Android: `applyOrientationLock()` leaves the orientation unspecified in split screen or freeform
//     (`isInMultiWindowMode`) and on a tablet-sized display, and sets portrait otherwise, writing only on a change. The
//     display is measured on its maximum window (`maximumWindowMetrics` from API 30, `getRealMetrics` before), so split
//     screen never makes a tablet a phone; `isTabletDisplay` (shorter side at least 600dp, false without a density) is
//     unit-tested on the JVM (`ActivityOrientationTest.kt`). `MainActivity` and `QrScanActivity` call it in `onCreate`
//     and `onConfigurationChanged`. The manifest never pins `android:screenOrientation`, and keeps the QR scanner's
//     orientation and size changes in place; its camera callback does nothing once the scanner is finishing or gone.
//
// Swift (`swiftCode`) and Kotlin (`kotlinCode`) are read with comments and string text blanked out, so a commented-out
// line never passes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { kotlinCode } from "./kotlin-source.mjs";
import { swiftCode } from "./swift-source.mjs";

const MOBILE = resolve(import.meta.dirname, "..");
const read = (rel) => readFileSync(join(MOBILE, rel), "utf8");
const KOTLIN = "android/app/src/main/java/dev/pill/app";
const ALL = [
  "UIInterfaceOrientationPortrait",
  "UIInterfaceOrientationPortraitUpsideDown",
  "UIInterfaceOrientationLandscapeLeft",
  "UIInterfaceOrientationLandscapeRight",
];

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

/** The strings of a plist `<array>` under `key`, or null when the key is missing. */
export function plistStrings(xml, key) {
  const noComments = xml.replace(/<!--[\s\S]*?-->/g, "");
  const escaped = key.replace(/[.*+?^${}()|[\]\\~]/g, "\\$&");
  const m = new RegExp(`<key>${escaped}</key>\\s*<array>([\\s\\S]*?)</array>`).exec(noComments);
  if (!m) return null;
  return [...m[1].matchAll(/<string>([^<]*)<\/string>/g)].map((s) => s[1].trim());
}

/** What is wrong with the app delegate's orientation answer: empty when it is right. */
export function appDelegateOrientationProblems(src) {
  const c = swiftCode(src);
  const problems = [];
  const answer = bodyAfter(c, /\bfunc\s+application\s*\(\s*_\s+\w+\s*:\s*UIApplication\s*,\s*supportedInterfaceOrientationsFor\s+\w+\s*:\s*UIWindow\?\s*\)\s*->\s*UIInterfaceOrientationMask/);
  if (answer === null) return ["no application(_:supportedInterfaceOrientationsFor:)"];
  if (/\bApplicationDelegateProxy\b/.test(answer)) problems.push("hands orientations to ApplicationDelegateProxy, whose bridge reads only the iPhone list");
  if (!/\bsupportedOrientations\s*\(\s*for\s*:\s*\w+\s*\)/.test(answer)) problems.push("does not answer with supportedOrientations(for:)");
  const decide = bodyAfter(c, /\bstatic\s+func\s+supportedOrientations\s*\(\s*for\s+\w+\s*:\s*UIWindow\?\s*\)\s*->\s*UIInterfaceOrientationMask/);
  if (decide === null) return [...problems, "no static func supportedOrientations(for:)"];
  if (!/\btraitCollection\s*\.\s*userInterfaceIdiom\b/.test(decide)) problems.push("does not read the window's idiom");
  if (!/==\s*\.unspecified\s*\{[^}]*\bUIDevice\s*\.\s*current\s*\.\s*userInterfaceIdiom\b/.test(decide)) problems.push("an .unspecified idiom does not fall back to the device's");
  if (!/==\s*\.phone\s*\?\s*\.portrait\s*:\s*\.all\b/.test(decide)) problems.push("does not answer .portrait on a phone and .all otherwise");
  return problems;
}

/** What is wrong with an activity's use of the lock: empty when `onCreate` and `onConfigurationChanged` both apply it. */
export function activityLockProblems(src) {
  const c = kotlinCode(src);
  const problems = [];
  const onCreate = bodyAfter(c, /\boverride\s+fun\s+onCreate\s*\(/);
  if (onCreate === null || !/\bapplyOrientationLock\s*\(\s*\)/.test(onCreate)) problems.push("onCreate does not apply the lock");
  const changed = bodyAfter(c, /\boverride\s+fun\s+onConfigurationChanged\s*\(\s*\w+\s*:\s*Configuration\s*\)/);
  if (changed === null) problems.push("no onConfigurationChanged");
  else {
    const sup = changed.search(/\bsuper\s*\.\s*onConfigurationChanged\s*\(/);
    const lock = changed.search(/\bapplyOrientationLock\s*\(\s*\)/);
    if (lock === -1) problems.push("onConfigurationChanged does not apply the lock");
    else if (sup === -1 || lock < sup) problems.push("onConfigurationChanged applies the lock before super, on stale resources");
  }
  return problems;
}

test("Info.plist: portrait alone on the iPhone, every orientation on the iPad", () => {
  const plist = read("ios/App/App/Info.plist");
  assert.deepEqual(plistStrings(plist, "UISupportedInterfaceOrientations"), ["UIInterfaceOrientationPortrait"]);
  assert.deepEqual([...plistStrings(plist, "UISupportedInterfaceOrientations~ipad")].sort(), [...ALL].sort());
  // iPad multitasking needs every orientation and no full-screen requirement.
  assert.doesNotMatch(plist, /<key>UIRequiresFullScreen<\/key>/);
  assert.equal(plistStrings(plist, "UISupportedInterfaceOrientations~iphone"), null, "no iPhone-only list to override the base one");
});

test("the plist reader finds each list and ignores a commented-out one", () => {
  const xml = `<dict>
<!-- <key>UISupportedInterfaceOrientations</key><array><string>UIInterfaceOrientationLandscapeLeft</string></array> -->
<key>UISupportedInterfaceOrientations</key>
<array>
  <string>UIInterfaceOrientationPortrait</string>
</array>
<key>UISupportedInterfaceOrientations~ipad</key>
<array><string>UIInterfaceOrientationPortrait</string><string>UIInterfaceOrientationLandscapeLeft</string></array>
</dict>`;
  assert.deepEqual(plistStrings(xml, "UISupportedInterfaceOrientations"), ["UIInterfaceOrientationPortrait"]);
  assert.deepEqual(plistStrings(xml, "UISupportedInterfaceOrientations~ipad"), ["UIInterfaceOrientationPortrait", "UIInterfaceOrientationLandscapeLeft"]);
  assert.equal(plistStrings(xml, "UISupportedInterfaceOrientations~iphone"), null);
});

test("the Xcode project sets no orientation build setting over Info.plist", () => {
  // The project is generated by XcodeGen from project.yml (no project.pbxproj is checked in), with Info.plist written
  // by hand: no generated plist, and no INFOPLIST_KEY_* setting that would stand in for its lists.
  const spec = read("ios/project.yml").replace(/#.*$/gm, "");
  assert.match(spec, /^\s*GENERATE_INFOPLIST_FILE:\s*NO\s*$/m);
  assert.doesNotMatch(spec, /GENERATE_INFOPLIST_FILE:\s*YES/);
  assert.doesNotMatch(spec, /INFOPLIST_KEY_UISupportedInterfaceOrientations|INFOPLIST_KEY_UIRequiresFullScreen/);
  assert.doesNotMatch(spec, /UISupportedInterfaceOrientations|UIRequiresFullScreen/, "no orientation list in the project spec's info: properties");
});

test("the app delegate answers portrait on a phone and every orientation elsewhere", () => {
  assert.deepEqual(appDelegateOrientationProblems(read("ios/App/App/AppDelegate.swift")), []);
});

test("the app delegate check refuses each way the phone lock or the iPad rotation is lost", () => {
  const good = `class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        Self.supportedOrientations(for: window)
    }
    static func supportedOrientations(for window: UIWindow?) -> UIInterfaceOrientationMask {
        var idiom = window?.traitCollection.userInterfaceIdiom ?? .unspecified
        if idiom == .unspecified { idiom = UIDevice.current.userInterfaceIdiom }
        return idiom == .phone ? .portrait : .all
    }
}`;
  assert.deepEqual(appDelegateOrientationProblems(good), []);
  const proxied = good.replace("Self.supportedOrientations(for: window)", "ApplicationDelegateProxy.shared.application(application, supportedInterfaceOrientationsFor: window)");
  assert.ok(appDelegateOrientationProblems(proxied).length >= 1, "handed to the proxy");
  assert.equal(appDelegateOrientationProblems(good.replace(".phone ? .portrait : .all", ".phone ? .allButUpsideDown : .all")).length, 1, "a phone that rotates");
  assert.equal(appDelegateOrientationProblems(good.replace(".phone ? .portrait : .all", ".phone ? .portrait : .portrait")).length, 1, "an iPad locked too");
  assert.equal(appDelegateOrientationProblems(good.replace(/\n.*\.unspecified \{.*\n/, "\n")).length, 1, "no .unspecified fallback");
  assert.equal(appDelegateOrientationProblems(good.replace("return idiom", "// return idiom")).length, 1, "commented out");
  assert.deepEqual(appDelegateOrientationProblems("class AppDelegate {}"), ["no application(_:supportedInterfaceOrientationsFor:)"]);
});

test("Android: the manifest never pins an orientation and MainActivity keeps size changes", () => {
  const manifest = read("android/app/src/main/AndroidManifest.xml").replace(/<!--[\s\S]*?-->/g, "");
  assert.doesNotMatch(manifest, /android:screenOrientation/);
  const main = /<activity\b[^>]*android:name="\.MainActivity"[^>]*>/.exec(manifest)?.[0] ?? "";
  const changes = (/android:configChanges="([^"]*)"/.exec(main)?.[1] ?? "").split("|");
  for (const c of ["orientation", "screenSize", "smallestScreenSize"]) assert.ok(changes.includes(c), `MainActivity configChanges has ${c}`);
  // Android 8.0 refuses an orientation request from a translucent activity: the QR scanner stays opaque.
  const qr = /<activity\b[^>]*android:name="\.QrScanActivity"[^>]*>/.exec(manifest)?.[0] ?? "";
  assert.match(qr, /android:theme="@style\/AppTheme\.QrScan"/);
  const styles = read("android/app/src/main/res/values/styles.xml");
  const qrStyle = /<style\s+name="AppTheme\.QrScan"[^>]*>([\s\S]*?)<\/style>/.exec(styles)?.[1] ?? "";
  assert.doesNotMatch(qrStyle, /windowIsTranslucent|windowIsFloating/);
});

/** What is wrong with `applyOrientationLock()` and its display check, as source: empty when it is right. */
export function orientationLockProblems(src) {
  const c = kotlinCode(src);
  const problems = [];
  if (/\bR\s*\.\s*bool\s*\.\s*is_tablet\b/.test(c)) problems.push("still reads R.bool.is_tablet, which shrinks in split screen");
  const lock = bodyAfter(c, /\bfun\s+Activity\s*\.\s*applyOrientationLock\s*\(\s*\)/);
  if (lock === null) return [...problems, "no fun Activity.applyOrientationLock()"];
  if (!/\bif\s*\(\s*isInMultiWindowMode\s*\|\|\s*isOnTabletDisplay\s*\(\s*\)\s*\)\s*\{\s*ActivityInfo\s*\.\s*SCREEN_ORIENTATION_UNSPECIFIED\s*\}\s*else\s*\{\s*ActivityInfo\s*\.\s*SCREEN_ORIENTATION_PORTRAIT\s*\}/.test(lock)) {
    problems.push("does not leave multi-window and tablets unspecified and lock the rest to portrait");
  }
  if (!/\bif\s*\(\s*requestedOrientation\s*!=\s*(\w+)\s*\)\s*requestedOrientation\s*=\s*\1\b/.test(lock)) problems.push("writes requestedOrientation even when it is unchanged");
  const display = bodyAfter(c, /\bfun\s+Activity\s*\.\s*isOnTabletDisplay\s*\(\s*\)\s*:\s*Boolean/);
  if (display === null) return [...problems, "no fun Activity.isOnTabletDisplay()"];
  const api30 = /\bif\s*\(\s*Build\s*\.\s*VERSION\s*\.\s*SDK_INT\s*>=\s*Build\s*\.\s*VERSION_CODES\s*\.\s*R\s*\)/;
  const modern = bodyAfter(display, api30);
  // The else block starts at the `}` that closes the API 30 one.
  const modernEnd = modern === null ? -1 : display.indexOf(modern, display.search(api30)) + modern.length;
  const legacy = modern === null ? null : bodyAfter(display.slice(modernEnd), /^\}\s*else\b/);
  if (modern === null || legacy === null) problems.push("does not branch on API 30 (Build.VERSION_CODES.R)");
  else {
    if (!/\bwindowManager\s*\.\s*maximumWindowMetrics\s*\.\s*bounds\b/.test(modern) || !/\bisTabletDisplay\s*\(\s*bounds\s*\.\s*width\s*\(\s*\)\s*,\s*bounds\s*\.\s*height\s*\(\s*\)\s*,/.test(modern)) {
      problems.push("API 30+ does not measure maximumWindowMetrics.bounds");
    }
    if (!/\bgetRealMetrics\s*\(/.test(legacy) || !/\bisTabletDisplay\s*\(\s*metrics\s*\.\s*widthPixels\s*,\s*metrics\s*\.\s*heightPixels\s*,/.test(legacy)) {
      problems.push("before API 30 does not measure the real display metrics");
    }
  }
  if (!/\binternal\s+fun\s+isTabletDisplay\s*\(\s*widthPx\s*:\s*Int\s*,\s*heightPx\s*:\s*Int\s*,\s*density\s*:\s*Float\s*\)\s*:\s*Boolean\s*=\s*density\s*>\s*0f\s*&&\s*minOf\s*\(\s*widthPx\s*,\s*heightPx\s*\)\s*\/\s*density\s*>=\s*600f/.test(c)) {
    problems.push("isTabletDisplay is not density > 0f && shorter side / density >= 600f");
  }
  return problems;
}

/** What is wrong with the QR scanner's camera callback: empty when a finishing or destroyed scanner does nothing. */
export function qrScanLifecycleProblems(src) {
  const c = kotlinCode(src);
  const listener = bodyAfter(c, /\.\s*addListener\s*\(/);
  if (listener === null) return ["no camera provider listener"];
  const problems = [];
  const bail = listener.search(/\bif\s*\(\s*isFinishing\s*\|\|\s*isDestroyed\s*\)\s*return@addListener\b/);
  const bind = listener.search(/\bbind\s*\(/);
  if (bail === -1 || (bind !== -1 && bail > bind)) problems.push("the listener binds without first bailing when finishing or destroyed");
  const failed = /\bcatch\s*\([^)]*\)\s*\{([^}]*)\}/.exec(listener)?.[1] ?? "";
  if (/\bfinish\s*\(\s*\)/.test(failed) && !/\bif\s*\(\s*!\s*isFinishing\s*&&\s*!\s*isDestroyed\s*\)\s*finish\s*\(\s*\)/.test(failed)) {
    problems.push("a failed bind calls finish() on a finishing or destroyed scanner");
  }
  return problems;
}

test("Android: the orientation lock measures the maximum window and leaves multi-window free", () => {
  assert.deepEqual(orientationLockProblems(read(`${KOTLIN}/ActivityOrientation.kt`)), []);
  // The size check is unit-tested on the JVM; the sw600dp resources it replaced are gone.
  assert.match(read("android/app/src/test/kotlin/dev/pill/app/ActivityOrientationTest.kt"), /\bisTabletDisplay\s*\(/);
  assert.ok(!existsSync(join(MOBILE, "android/app/src/main/res/values/bools.xml")), "values/bools.xml removed");
  assert.ok(!existsSync(join(MOBILE, "android/app/src/main/res/values-sw600dp/bools.xml")), "values-sw600dp/bools.xml removed");
});

test("the orientation lock check refuses each way the contract is lost", () => {
  const good = read(`${KOTLIN}/ActivityOrientation.kt`);
  const broken = (from, to) => {
    assert.ok(good.includes(from), `fixture holds ${from}`);
    return orientationLockProblems(good.replace(from, to)).length;
  };
  assert.equal(broken("isInMultiWindowMode || ", ""), 1, "multi-window locked");
  assert.equal(broken("if (requestedOrientation != wanted) ", ""), 1, "unguarded write");
  assert.equal(broken("maximumWindowMetrics", "currentWindowMetrics"), 1, "current window, not maximum");
  assert.equal(broken("getRealMetrics", "getMetrics"), 1, "app size, not real size");
  assert.equal(broken("density > 0f && ", ""), 1, "no density guard");
  assert.equal(broken(">= 600f", ">= 720f"), 1, "another threshold");
  assert.equal(broken("Build.VERSION_CODES.R", "Build.VERSION_CODES.S"), 1, "wrong API level");
  assert.equal(broken("    val wanted = if (isInMultiWindowMode || isOnTabletDisplay()) {", "    val wanted = if (resources.getBoolean(R.bool.is_tablet) || isInMultiWindowMode || isOnTabletDisplay()) {"), 2, "back on is_tablet");
});

test("Android: the QR scanner keeps turns and folds in place and ignores a camera that arrives late", () => {
  const manifest = read("android/app/src/main/AndroidManifest.xml").replace(/<!--[\s\S]*?-->/g, "");
  const qr = /<activity\b[^>]*android:name="\.QrScanActivity"[^>]*>/.exec(manifest)?.[0] ?? "";
  const changes = (/android:configChanges="([^"]*)"/.exec(qr)?.[1] ?? "").split("|");
  for (const c of ["orientation", "screenSize", "smallestScreenSize", "screenLayout"]) assert.ok(changes.includes(c), `QrScanActivity configChanges has ${c}`);
  assert.deepEqual(qrScanLifecycleProblems(read(`${KOTLIN}/QrScanActivity.kt`)), []);
});

test("the QR scanner check refuses a late bind or a second finish", () => {
  const good = `future.addListener({
            if (isFinishing || isDestroyed) return@addListener
            try {
                bind(future.get(), findViewById(R.id.qr_preview))
            } catch (_: Exception) {
                if (!isFinishing && !isDestroyed) finish()
            }
        }, ContextCompat.getMainExecutor(this))`;
  assert.deepEqual(qrScanLifecycleProblems(good), []);
  assert.equal(qrScanLifecycleProblems(good.replace("if (isFinishing || isDestroyed) return@addListener", "")).length, 1, "no bail");
  assert.equal(qrScanLifecycleProblems(good.replace("if (isFinishing || isDestroyed) return@addListener", "// if (isFinishing || isDestroyed) return@addListener")).length, 1, "commented out");
  assert.equal(qrScanLifecycleProblems(good.replace("if (!isFinishing && !isDestroyed) finish()", "finish()")).length, 1, "unguarded finish");
  assert.deepEqual(qrScanLifecycleProblems("class Q {}"), ["no camera provider listener"]);
});

test("Android: MainActivity, QrScanActivity and ShareTargetActivity apply the lock on create and on each configuration change", () => {
  for (const name of ["MainActivity", "QrScanActivity", "share/ShareTargetActivity"]) {
    assert.deepEqual(activityLockProblems(read(`${KOTLIN}/${name}.kt`)), [], name);
  }
});

test("Android: the share sheet keeps turns in place and never asks Android 8.0 to lock a translucent window", () => {
  const manifest = read("android/app/src/main/AndroidManifest.xml").replace(/<!--[\s\S]*?-->/g, "");
  const share = /<activity\b[^>]*android:name="\.share\.ShareTargetActivity"[^>]*>/.exec(manifest)?.[0] ?? "";
  assert.ok(share, "ShareTargetActivity is declared");
  const changes = (/android:configChanges="([^"]*)"/.exec(share)?.[1] ?? "").split("|");
  for (const c of ["orientation", "screenSize", "smallestScreenSize", "screenLayout", "uiMode"]) assert.ok(changes.includes(c), `ShareTargetActivity configChanges has ${c}`);
  // Translucent (it stands over the app shared from), so every lock it asks for skips Android 8.0 (API 26), which throws.
  const code = kotlinCode(read(`${KOTLIN}/share/ShareTargetActivity.kt`));
  const locks = [...code.matchAll(/(.{0,80})\bapplyOrientationLock\s*\(\s*\)/g)].map((m) => m[1]);
  assert.ok(locks.length >= 2);
  for (const before of locks) assert.match(before, /if\s*\(\s*Build\s*\.\s*VERSION\s*\.\s*SDK_INT\s*!=\s*Build\s*\.\s*VERSION_CODES\s*\.\s*O\s*\)\s*$/);
});

test("the activity check refuses a missing or misordered lock", () => {
  const good = `class A : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        applyOrientationLock()
        super.onCreate(savedInstanceState)
    }
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyOrientationLock()
    }
}`;
  assert.deepEqual(activityLockProblems(good), []);
  assert.equal(activityLockProblems(good.replace("        applyOrientationLock()\n        super.onCreate", "        // applyOrientationLock()\n        super.onCreate")).length, 1, "commented out in onCreate");
  const before = good.replace(
    "super.onConfigurationChanged(newConfig)\n        applyOrientationLock()",
    "applyOrientationLock()\n        super.onConfigurationChanged(newConfig)",
  );
  assert.equal(activityLockProblems(before).length, 1, "before super");
  assert.equal(activityLockProblems(good.replace(/\n    override fun onConfigurationChanged[\s\S]*?\n    \}/, "")).length, 1, "no onConfigurationChanged");
});
