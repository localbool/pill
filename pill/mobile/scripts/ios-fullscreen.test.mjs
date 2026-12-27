// WebKit Element Fullscreen stays off in the iOS app. With it on, Video.js asks for `requestFullscreen()` and WebKit
// takes the web view out of `MainViewController`, which SwiftUI's hosting controller holds as a child: UIKit aborts
// the app (`UIViewControllerHierarchyInconsistency`, waves/active #25398). With it off, Video.js uses the native
// player's fullscreen instead.
//
//   - `MainViewController.swift` overrides `webViewConfiguration(for:)`, calls `super`, and then sets
//     `preferences.isElementFullscreenEnabled = false` on what `super` gave.
//   - `@capacitor/ios`'s `CAPBridgeViewController.swift` turns it on only inside `webViewConfiguration(for:)`, which
//     the override runs after. If a later Capacitor turns it on anywhere else (in `loadView()`, after the
//     configuration is made), the override would no longer win, and this test fails.
//
// Both files are read with their comments and string contents blanked out, so a commented-out line never passes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { swiftCode } from "./swift-source.mjs";

const MOBILE = resolve(import.meta.dirname, "..");
const APP_CONTROLLER = join(MOBILE, "ios/App/App/MainViewController.swift");
const CAPACITOR_IOS = join(MOBILE, "node_modules/@capacitor/ios");

export { swiftCode };

/** The `{ … }` body (from just after `{` to its `}`) of every `func <name>(for …` in blanked code. */
export function funcBodies(code, name) {
  const bodies = [];
  const re = new RegExp(String.raw`\bfunc\s+${name}\s*\(\s*for\b`, "g");
  for (const m of code.matchAll(re)) {
    // Past the parameter list's own parentheses, then the first `{` opens the body.
    let i = code.indexOf("(", m.index);
    let parens = 0;
    for (; i < code.length; i++) {
      if (code[i] === "(") parens++;
      else if (code[i] === ")" && --parens === 0) break;
    }
    const open = code.indexOf("{", i);
    if (open === -1) continue;
    let depth = 0;
    let j = open;
    for (; j < code.length; j++) {
      if (code[j] === "{") depth++;
      else if (code[j] === "}" && --depth === 0) break;
    }
    bodies.push({ decl: m.index, start: open + 1, end: j });
  }
  return bodies;
}

/** Every assignment (not comparison) to `isElementFullscreenEnabled` in blanked code, with its target and value. */
export function fullscreenAssignments(code) {
  const re = /([\w.?!]*)\bisElementFullscreenEnabled\s*=(?!=)\s*([A-Za-z_]\w*)?/g;
  return [...code.matchAll(re)].map((m) => ({ index: m.index, target: m[1], value: m[2] ?? "" }));
}

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/** What is wrong with the app's own controller: an empty list when its override keeps Element Fullscreen off. */
export function appOverrideProblems(src) {
  const code = swiftCode(src);
  const problems = [];
  const overrides = funcBodies(code, "webViewConfiguration").filter((b) =>
    /\boverride\b[\w\s@]*$/.test(code.slice(Math.max(0, b.decl - 80), b.decl)),
  );
  if (overrides.length !== 1) return [`expected one override of webViewConfiguration(for:), found ${overrides.length}`];
  const [{ start, end }] = overrides;
  const body = code.slice(start, end);
  const sup = /\bsuper\s*\.\s*webViewConfiguration\s*\(\s*for\s*:/.exec(body);
  if (!sup) problems.push("webViewConfiguration(for:) does not call super.webViewConfiguration(for:)");
  const sets = fullscreenAssignments(body);
  const off = sets.filter((a) => /\.preferences\s*\.$/.test(a.target) && a.value === "false");
  if (off.length === 0) problems.push("webViewConfiguration(for:) does not set .preferences.isElementFullscreenEnabled = false");
  else if (sup && off.every((a) => a.index < sup.index)) problems.push("isElementFullscreenEnabled = false is set before super runs, which sets it again");
  for (const a of sets) {
    if (a.value !== "false") problems.push(`webViewConfiguration(for:) sets isElementFullscreenEnabled = ${a.value || "?"} (line ${lineOf(src, start + a.index)})`);
  }
  for (const a of fullscreenAssignments(code)) {
    if (a.index < start || a.index >= end) problems.push(`isElementFullscreenEnabled is set outside webViewConfiguration(for:) (line ${lineOf(src, a.index)})`);
  }
  return problems;
}

/** What keeps a live stream's frame from playing in place with no tap: an empty list when the override sets both, on what
 *  `super` gave. */
export function inlineMediaProblems(src) {
  const code = swiftCode(src);
  const [b] = funcBodies(code, "webViewConfiguration");
  if (!b) return ["no webViewConfiguration(for:)"];
  const body = code.slice(b.start, b.end);
  const sup = body.search(/\bsuper\s*\.\s*webViewConfiguration\b/);
  const problems = [];
  for (const [name, value] of [["allowsInlineMediaPlayback", "true\\b"], ["mediaTypesRequiringUserActionForPlayback", "\\[\\s*\\]"]]) {
    const sets = [...body.matchAll(new RegExp(`\\.${name}\\s*=(?!=)\\s*(${value})?`, "g"))];
    if (!sets.length || sets.some((m) => !m[1])) problems.push(`webViewConfiguration(for:) does not set ${name} so a stream plays in place by itself`);
    else if (sup < 0 || sets[0].index < sup) problems.push(`${name} is set before super runs`);
  }
  return problems;
}

/** What is wrong with Capacitor's bridge controller: an empty list when it turns Element Fullscreen on only in
 *  `webViewConfiguration(for:)`, which the app's override runs after. */
export function capacitorProblems(src) {
  const code = swiftCode(src);
  const bodies = funcBodies(code, "webViewConfiguration");
  if (bodies.length !== 1) return [`expected one webViewConfiguration(for:) in CAPBridgeViewController, found ${bodies.length}`];
  const [{ decl, start, end }] = bodies;
  const problems = [];
  if (!/\bopen\b[\w\s@]*$/.test(code.slice(Math.max(0, decl - 80), decl))) problems.push("webViewConfiguration(for:) is no longer open, so the app cannot override it");
  for (const a of fullscreenAssignments(code)) {
    if (a.value !== "false" && (a.index < start || a.index >= end)) {
      problems.push(`isElementFullscreenEnabled = ${a.value || "?"} outside webViewConfiguration(for:) (line ${lineOf(src, a.index)}): it would undo the app's override`);
    }
  }
  return problems;
}

/** `CAPBridgeViewController.swift` in the installed `@capacitor/ios`, wherever the package keeps its sources. */
function capacitorBridgeSource() {
  assert.ok(existsSync(CAPACITOR_IOS), `${CAPACITOR_IOS} is missing: run npm ci in pill/mobile first`);
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (name === "node_modules") continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (name === "CAPBridgeViewController.swift") found.push(p);
    }
  };
  walk(CAPACITOR_IOS);
  assert.equal(found.length, 1, `expected one CAPBridgeViewController.swift under @capacitor/ios, found: ${found.join(", ") || "none"}`);
  return readFileSync(found[0], "utf8");
}

// The scanner itself.

test("swiftCode blanks comments and string text, keeping code, newlines and length", () => {
  const src = [
    'let a = 1 // a.isElementFullscreenEnabled = true',
    '/* outer /* nested */ still a comment */ let b = 2',
    'let s = "x.isElementFullscreenEnabled = true // not a comment"; let t = 3',
    'let r = #"raw "quoted" \\(x) = true"#; let u = 4',
    'let i = "at \\(f("inner = true")) end"; let v = 5',
    'let m = """',
    '  isElementFullscreenEnabled = true',
    '  """; let w = 6',
  ].join("\n");
  const code = swiftCode(src);
  assert.equal(code.length, src.length);
  assert.equal(code.split("\n").length, src.split("\n").length);
  assert.doesNotMatch(code, /true|comment|nested|quoted|inner/);
  for (const kept of ["let a = 1", "let b = 2", "let t = 3", "let u = 4", "let v = 5", "let w = 6", "f("]) assert.ok(code.includes(kept), kept);
});

test("funcBodies finds a body past nested braces and a multi-line signature", () => {
  const code = swiftCode(`override func webViewConfiguration(
    for c: InstanceConfiguration
  ) -> WKWebViewConfiguration {
    if x { y() }
    return z // }
  }
  func other() { isElementFullscreenEnabled = true }`);
  const [b, ...rest] = funcBodies(code, "webViewConfiguration");
  assert.equal(rest.length, 0);
  const body = code.slice(b.start, b.end);
  assert.match(body, /if x \{ y\(\) \}\s+return z\s+$/);
  assert.doesNotMatch(body, /other/);
});

const OVERRIDE = (body, extra = "") => `final class MainViewController: CAPBridgeViewController {
    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
${body}
    }
${extra}
}`;
const GOOD_BODY = `        let config = super.webViewConfiguration(for: instanceConfiguration)
        config.preferences.isElementFullscreenEnabled = false
        return config`;

test("the app check passes the override and refuses each way it can be lost", () => {
  assert.deepEqual(appOverrideProblems(OVERRIDE(GOOD_BODY)), []);
  const fails = (src, re) => assert.ok(appOverrideProblems(src).some((p) => re.test(p)), `${re} for:\n${src}`);
  // Commented out, line or block.
  fails(OVERRIDE(GOOD_BODY.replace("config.preferences", "// config.preferences")), /does not set/);
  fails(OVERRIDE(GOOD_BODY.replace("config.preferences.isElementFullscreenEnabled = false", "/* config.preferences.isElementFullscreenEnabled = false */")), /does not set/);
  // Only in a string.
  fails(OVERRIDE(GOOD_BODY.replace("config.preferences.isElementFullscreenEnabled = false", 'print("config.preferences.isElementFullscreenEnabled = false")')), /does not set/);
  // The whole override commented out, or not an override.
  fails(`/*${OVERRIDE(GOOD_BODY)}*/`, /found 0/);
  fails(OVERRIDE(GOOD_BODY).replace("override func", "func"), /found 0/);
  // No super, or false set before super.
  fails(OVERRIDE(GOOD_BODY.replace("super.webViewConfiguration(for: instanceConfiguration)", "WKWebViewConfiguration()")), /does not call super/);
  fails(OVERRIDE(`        let pre = WKWebViewConfiguration()
        pre.preferences.isElementFullscreenEnabled = false
        return super.webViewConfiguration(for: instanceConfiguration)`), /before super/);
  // On, or compared rather than set.
  fails(OVERRIDE(GOOD_BODY.replace("= false", "= true")), /does not set|sets isElementFullscreenEnabled = true/);
  fails(OVERRIDE(GOOD_BODY.replace("= false", "== false")), /does not set/);
  // Turned back on elsewhere in the controller.
  fails(OVERRIDE(GOOD_BODY, "    override func viewDidLoad() { webView?.configuration.preferences.isElementFullscreenEnabled = true }"), /outside webViewConfiguration/);
});

const BRIDGE = (configBody, loadViewBody = "        view = webView") => `open class CAPBridgeViewController: UIViewController {
    open func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let webViewConfiguration = WKWebViewConfiguration()
${configBody}
        return webViewConfiguration
    }
    override public final func loadView() {
${loadViewBody}
    }
}`;

test("the Capacitor check allows it on only inside webViewConfiguration(for:)", () => {
  const on = "        webViewConfiguration.preferences.isElementFullscreenEnabled = true";
  assert.deepEqual(capacitorProblems(BRIDGE(on)), []);
  assert.deepEqual(capacitorProblems(BRIDGE("")), []);
  // Commented out or in a string outside it: still fine.
  assert.deepEqual(capacitorProblems(BRIDGE(on, "        // webView.configuration.preferences.isElementFullscreenEnabled = true\n        view = webView")), []);
  assert.deepEqual(capacitorProblems(BRIDGE(on, '        CAPLog.print("isElementFullscreenEnabled = true")\n        view = webView')), []);
  // Turned on in loadView, after the override has run: refused.
  const late = capacitorProblems(BRIDGE("", "        webView.configuration.preferences.isElementFullscreenEnabled = true\n        view = webView"));
  assert.equal(late.length, 1);
  assert.match(late[0], /outside webViewConfiguration\(for:\) \(line 8\)/);
  // Set from a variable, not a literal false: refused too.
  assert.equal(capacitorProblems(BRIDGE("", "        prefs.isElementFullscreenEnabled = allowFullscreen")).length, 1);
  // Moved, renamed or closed to overriding.
  assert.match(capacitorProblems(BRIDGE(on).replace("func webViewConfiguration", "func makeConfiguration"))[0], /found 0/);
  assert.match(capacitorProblems(BRIDGE(on).replace("open func", "public func"))[0], /no longer open/);
});

// The real files.

test("MainViewController plays a live stream's media in place, with no tap first", () => {
  const real = readFileSync(APP_CONTROLLER, "utf8");
  assert.deepEqual(inlineMediaProblems(real), []);
  // Each lost, commented out or turned the other way is found.
  for (const [from, to] of [
    ["config.allowsInlineMediaPlayback = true", ""],
    ["config.allowsInlineMediaPlayback = true", "// config.allowsInlineMediaPlayback = true"],
    ["config.allowsInlineMediaPlayback = true", "config.allowsInlineMediaPlayback = false"],
    ["config.mediaTypesRequiringUserActionForPlayback = []", ""],
    ["config.mediaTypesRequiringUserActionForPlayback = []", "config.mediaTypesRequiringUserActionForPlayback = .all"],
  ]) {
    assert.ok(real.includes(from), from);
    assert.equal(inlineMediaProblems(real.replace(from, to)).length, 1, `${from} -> ${to}`);
  }
});

test("MainViewController keeps WebKit Element Fullscreen off", () => {
  assert.deepEqual(appOverrideProblems(readFileSync(APP_CONTROLLER, "utf8")), []);
});

test("@capacitor/ios turns Element Fullscreen on only where the app's override follows it", () => {
  assert.deepEqual(capacitorProblems(capacitorBridgeSource()), []);
});
