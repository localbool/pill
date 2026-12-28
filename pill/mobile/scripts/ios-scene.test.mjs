// The iOS app's scene delegate (owner report #30246, iPadOS 26 windowed mode): on iPadOS 26+ the window's default
// controls (close, minimise, the resize grip) float over the web view without adding to its safe area
// (ionic-team/capacitor#8172), so `env(safe-area-inset-top)` reads 0 and the page's top-left sits under them.
// `SceneDelegate.preferredWindowingControlStyle(for:)` asks for `.minimal`, which places them in the top safe-area
// strip, so the page's own `--u-safe-t` clears them.
//
//   - It only runs if the app's delegate hands each scene this class (`AppDelegate.configurationForConnecting`).
//   - SwiftUI keeps URL and Handoff delivery (`App.swift`'s `.onOpenURL` / `.onContinueUserActivity`) only while the
//     scene delegate implements neither `scene(_:openURLContexts:)` nor `scene(_:continue:)`.
//
// The Swift is read with its comments and string contents blanked out, so a commented-out line never passes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { swiftCode } from "./swift-source.mjs";

const APP = join(resolve(import.meta.dirname, ".."), "ios/App/App");
const code = (file) => swiftCode(readFileSync(join(APP, file), "utf8"));

/** What is wrong with a scene delegate's source, as blanked code: empty when it is right. */
export function sceneDelegateProblems(src) {
  const c = swiftCode(src);
  const problems = [];
  if (!/\bclass\s+SceneDelegate\s*:\s*UIResponder\s*,\s*UIWindowSceneDelegate\b/.test(c)) problems.push("SceneDelegate is not a UIWindowSceneDelegate");
  const style = /@available\s*\(\s*iOS\s+26(?:\.0)?\s*,\s*\*\s*\)\s*func\s+preferredWindowingControlStyle\s*\(\s*for\s+\w+\s*:\s*UIWindowScene\s*\)\s*->\s*UIWindowScene\.WindowingControlStyle\s*\{\s*(?:return\s+)?\.minimal\s*\}/.exec(c);
  if (!style) problems.push("preferredWindowingControlStyle(for:) does not return .minimal (behind @available(iOS 26.0, *))");
  if (/\bopenURLContexts\b/.test(c)) problems.push("implements scene(_:openURLContexts:), which takes URLs from SwiftUI's .onOpenURL");
  if (/\bfunc\s+scene\s*\([^)]*\bcontinue\s+userActivity\b/.test(c)) problems.push("implements scene(_:continue:), which takes Handoff from SwiftUI");
  return problems;
}

test("the scene check passes the .minimal controls and refuses each way they are lost", () => {
  const good = `class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    @available(iOS 26.0, *)
    func preferredWindowingControlStyle(for windowScene: UIWindowScene) -> UIWindowScene.WindowingControlStyle { .minimal }
}`;
  assert.deepEqual(sceneDelegateProblems(good), []);
  assert.equal(sceneDelegateProblems(good.replace(".minimal", ".automatic")).length, 1, "the default style");
  assert.equal(sceneDelegateProblems(good.replace(/    @available[\s\S]*\.minimal \}\n/, "")).length, 1, "no style at all");
  assert.equal(sceneDelegateProblems(good.replace("func preferred", "// func preferred")).length, 1, "commented out");
  assert.equal(sceneDelegateProblems(good.replace("}\n}", "}\n    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {}\n}")).length, 1, "URL delivery taken");
  assert.equal(sceneDelegateProblems(good.replace("}\n}", "}\n    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {}\n}")).length, 1, "Handoff taken");
});

test("SceneDelegate puts iPadOS 26's window controls in the top safe area, and leaves URLs and Handoff to SwiftUI", () => {
  assert.deepEqual(sceneDelegateProblems(readFileSync(join(APP, "SceneDelegate.swift"), "utf8")), []);
});

test("the app's delegate hands every scene to SceneDelegate, so its controls style is asked for", () => {
  const app = code("AppDelegate.swift");
  assert.match(app, /configurationForConnecting\s+\w+\s*:\s*UISceneSession/, "the app's delegate configures each scene");
  assert.match(app, /\.delegateClass\s*=\s*SceneDelegate\.self/, "with SceneDelegate as its delegate");
  assert.match(code("App.swift"), /\.onOpenURL\b/, "SwiftUI still delivers URLs");
});

test("behind the web view SwiftUI wears the page's ground, kept from the last launch, never the launch screen's", () => {
  const app = readFileSync(join(APP, "App.swift"), "utf8").replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(app, /LaunchBackground/, "Pill Default's Dark, past the page's edges on any other palette");
  assert.match(app, /@ObservedObject\s+private\s+var\s+ground\s*=\s*ChromeGround\.shared/);
  assert.match(app, /\.background\(Color\(uiColor: ground\.color\)\)/);
  const view = code("MainViewController.swift");
  const paint = view.slice(view.indexOf("private func paint(_ appearance: ChromeAppearance)"));
  for (const layer of ["view,", "view.window,", "view.window?.rootViewController?.view,", "webView,", "webView?.scrollView]"]) assert.ok(paint.slice(0, paint.indexOf("\n    }")).includes(layer), layer);
  assert.match(paint, /webView\?\.underPageBackgroundColor = bg/);
  assert.match(paint, /ChromeGround\.shared\.wear\(appearance\)/);
});
