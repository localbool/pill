// The iOS app hides WebKit's form bar above the keyboard (`^ v ✓`), as `@capacitor/keyboard`'s
// `hideFormAccessoryBar` does, without the plugin and without any private API. The plugin replaces the getter's
// implementation on WebKit's own class (`method_setImplementation`); Pill never changes WebKit's class:
//
//   - `MainViewController.swift` moves the web view's content view (`WKContent…`, found by its class's name) onto a
//     subclass registered once at runtime (`objc_allocateClassPair`, `object_setClass`) that overrides only the public
//     `UIResponder.inputAccessoryView` getter to return nil.
//   - A content view already on the subclass is left as it is (idempotent), and a key-value observing subclass
//     (`NSKVONotifying_…`) is never moved onto another class.
//   - It runs in `capacitorDidLoad()` after the document scroll lock, and again (a no-op once done) as the view appears.
//   - `inputAssistantItem` (iPad's shortcut strip: undo, paste, QuickType) is left alone.
//   - When the bar is not hidden, a debug build says why in its console (`missed`, under `#if DEBUG`) rather than
//     staying silent: a later WebKit renaming its content view's class shows up there first.
//
// The private-API and string checks read `enum KeyboardAccessoryBar` alone (the iPad strip check, the enum and the
// two functions that call it), so Swift added elsewhere in the file for other reasons cannot fail them.
//
// The Swift is read with its comments blanked out (and, for code checks, string contents too), so a commented-out
// line never passes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const APP_CONTROLLER = join(resolve(import.meta.dirname, ".."), "ios/App/App/MainViewController.swift");

/**
 * Swift source split two ways, both the source's length with newlines kept: `code` with comments (line and nested
 * block) and string text blanked, and `strings`, the text of each `"…"` literal (`spans`: the same, with where each
 * starts). Enough for this file, which has no multi-line or raw strings (`problems` refuses them, so a later one
 * cannot slip past).
 */
export function scan(src) {
  const out = src.split("");
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
  };
  const strings = [];
  const spans = [];
  let unsupported = false;
  let i = 0;
  while (i < src.length) {
    if (src.startsWith("//", i)) {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? src.length : end;
      blank(i, stop);
      i = stop;
    } else if (src.startsWith("/*", i)) {
      const start = i;
      let depth = 0;
      while (i < src.length) {
        if (src.startsWith("/*", i)) {
          depth++;
          i += 2;
        } else if (src.startsWith("*/", i)) {
          i += 2;
          if (--depth === 0) break;
        } else i++;
      }
      blank(start, i);
    } else if (src[i] === '"') {
      if (src.startsWith('"""', i) || src[i - 1] === "#") unsupported = true;
      const start = ++i;
      while (i < src.length && src[i] !== '"' && src[i] !== "\n") i += src[i] === "\\" ? 2 : 1;
      strings.push(src.slice(start, i));
      spans.push({ at: start, text: src.slice(start, i) });
      blank(start, i);
      i++;
    } else i++;
  }
  return { code: out.join(""), strings, spans, unsupported };
}

/**
 * The `{ … }` body of the first declaration matching `re` in blanked code, or null. With `within` (another body), only
 * inside it; `start` and `end` are indices into `code` either way.
 */
export function bodyOf(code, re, within = null) {
  const from = within ? within.start : 0;
  const to = within ? within.end : code.length;
  const m = re.exec(code.slice(from, to));
  if (!m) return null;
  const open = code.indexOf("{", from + m.index + m[0].length - 1);
  if (open === -1 || open >= to) return null;
  let depth = 0;
  for (let j = open; j < to; j++) {
    if (code[j] === "{") depth++;
    else if (code[j] === "}" && --depth === 0) return { start: open + 1, end: j, text: code.slice(open + 1, j) };
  }
  return null;
}

// Anything that names or reaches a selector WebKit keeps private, or swaps an implementation on a class it does not own.
const FORBIDDEN = [
  [/\bNSSelectorFromString\b/, "NSSelectorFromString"],
  [/\bsel_registerName\b|\bsel_getUid\b/, "sel_registerName / sel_getUid"],
  [/\bSelector\s*\(/, "Selector(\"…\") by name"],
  [/\bmethod_exchangeImplementations\b|\bmethod_setImplementation\b|\bclass_replaceMethod\b/, "swizzling a class's own method"],
  [/\.\s*perform\s*\(/, "perform(_:)"],
  [/\bvalue\s*\(\s*forKey\s*:|\bsetValue\s*\(/, "key-value coding"],
  [/\bdlsym\b|\bNSClassFromString\b/, "looking up a symbol or class by name"],
];

/** What is wrong with the controller's way of hiding the bar: an empty list when it is right. */
export function problems(src) {
  const { code, spans, unsupported } = scan(src);
  const found = [];
  if (unsupported) found.push("a multi-line or raw string: the scanner cannot read it");

  const hider = bodyOf(code, /\benum\s+KeyboardAccessoryBar\b[^{]*\{/);
  if (!hider) return [...found, "no enum KeyboardAccessoryBar"];
  const hide = bodyOf(code, /\bstatic\s+func\s+hide\s*\(\s*in\b[^{]*\{/, hider);
  if (!hide) return [...found, "no KeyboardAccessoryBar.hide(in:)"];
  const make = bodyOf(code, /\bstatic\s+func\s+subclass\s*\(\s*of\b[^{]*\{/, hider);
  if (!make) return [...found, "no KeyboardAccessoryBar.subclass(of:named:)"];
  // The enum's own string literals: what the rest of the file says is not this check's business.
  const strings = spans.filter((s) => s.at >= hider.start && s.at < hider.end).map((s) => s.text);

  // The override: the public getter's selector, a nil-returning block, `@@:`, registered once.
  if (!/#selector\s*\(\s*getter\s*:\s*UIResponder\s*\.\s*inputAccessoryView\s*\)/.test(make.text))
    found.push("the subclass does not override #selector(getter: UIResponder.inputAccessoryView)");
  if (!/@convention\s*\(\s*block\s*\)\s*\(\s*AnyObject\s*\)\s*->\s*AnyObject\?\s*=\s*\{\s*_\s+in\s+nil\s*\}/.test(make.text))
    found.push("the override is not a block returning nil");
  for (const fn of ["objc_getClass", "objc_allocateClassPair", "class_addMethod", "imp_implementationWithBlock", "objc_registerClassPair"]) {
    if (!new RegExp(String.raw`\b${fn}\s*\(`).test(make.text)) found.push(`subclass(of:named:) does not call ${fn}`);
  }
  const lookup = make.text.search(/\bobjc_getClass\s*\(/);
  const alloc = make.text.search(/\bobjc_allocateClassPair\s*\(/);
  if (lookup !== -1 && alloc !== -1 && lookup > alloc) found.push("the subclass is allocated before looking for one already registered");
  if (!strings.includes("@@:")) found.push('the override is not typed "@@:"');

  // Content view found by name; idempotent; KVO subclasses refused; moved only after both checks.
  for (const [s, what] of [["PillNoAccessory", "suffix"], ["NSKVONotifying_", "KVO prefix"], ["WKContent", "content view prefix"]]) {
    if (!strings.includes(s)) found.push(`no "${s}" ${what}`);
  }
  const at = (re) => hide.text.search(re);
  const already = at(/\bname\s*\.\s*hasSuffix\s*\(\s*suffix\s*\)\s*\{\s*return\s+true\b/);
  const kvo = at(/\bname\s*\.\s*hasPrefix\s*\(\s*kvoPrefix\s*\)\s*\{\s*return\s+(?:false\b|missed\s*\()/);
  const set = at(/\bobject_setClass\s*\(/);
  if (already === -1) found.push("hide(in:) does not stop at a content view already on the subclass");
  if (kvo === -1) found.push("hide(in:) does not refuse a KVO subclass");
  if (set === -1) found.push("hide(in:) does not move the content view (object_setClass)");
  if (set !== -1 && (already > set || kvo > set)) found.push("object_setClass runs before the idempotence and KVO checks");

  // A miss is said in a debug build: hide(in:) never returns a bare false, and `missed` logs under `#if DEBUG` alone.
  if (/\breturn\s+false\b/.test(hide.text)) found.push("hide(in:) returns false without saying why (use missed(_:))");
  if (!/\breturn\s+missed\s*\(/.test(hide.text)) found.push("hide(in:) never reports a miss through missed(_:)");
  const missed = bodyOf(code, /\bstatic\s+func\s+missed\s*\(\s*_\b[^{]*\{/, hider);
  if (!missed) found.push("no KeyboardAccessoryBar.missed(_:)");
  else if (!/#if\s+DEBUG\b[^#]*\bNSLog\s*\([^#]*#endif/.test(missed.text)) found.push("missed(_:) does not log under #if DEBUG");
  if (!/\bcontentPrefix\b/.test(hide.text)) found.push("hide(in:) does not find the content view by its class name prefix");
  const setCalls = [...code.matchAll(/\bobject_setClass\s*\(/g)];
  if (setCalls.some((m) => m.index < hide.start || m.index >= hide.end)) found.push("object_setClass is called outside hide(in:)");

  // No private API in the enum.
  for (const [re, what] of FORBIDDEN) if (re.test(hider.text)) found.push(`uses ${what}`);
  for (const s of strings) if (/^_[A-Za-z]/.test(s) || /^_?WK\w+:$/.test(s)) found.push(`names a private-looking selector "${s}"`);

  // Wired in: after the scroll lock in capacitorDidLoad, and again as the view appears.
  const didLoad = bodyOf(code, /\boverride\s+func\s+capacitorDidLoad\s*\(\s*\)\s*\{/);
  const appearing = bodyOf(code, /\boverride\s+func\s+viewIsAppearing\s*\([^)]*\)\s*\{/);
  // No reach into iPad's shortcut strip, by the enum or beside its calls.
  if ([hider, didLoad, appearing].some((b) => b && /\binputAssistantItem\b/.test(b.text))) found.push("touches inputAssistantItem");
  if (!didLoad) found.push("no capacitorDidLoad()");
  else {
    const lock = didLoad.text.search(/\.\s*install\s*\(\s*on\s*:/);
    const call = didLoad.text.search(/\bKeyboardAccessoryBar\s*\.\s*hide\s*\(\s*in\s*:\s*webView\s*\)/);
    if (call === -1) found.push("capacitorDidLoad() does not hide the bar");
    else if (lock === -1 || call < lock) found.push("capacitorDidLoad() hides the bar before the document scroll lock");
  }
  if (!appearing || !/\bKeyboardAccessoryBar\s*\.\s*hide\s*\(\s*in\s*:\s*webView\s*\)/.test(appearing.text))
    found.push("viewIsAppearing(_:) does not hide the bar again");
  return found;
}

// The checks themselves.

const GOOD = readFileSync(APP_CONTROLLER, "utf8");

test("scan blanks comments and string text and keeps each string's text", () => {
  const src = 'let a = "x // y" // "z"\n/* outer /* "inner" */ still */ let b = "q\\"r"';
  const { code, strings, unsupported } = scan(src);
  assert.equal(code.length, src.length);
  assert.deepEqual(strings, ["x // y", 'q\\"r']);
  assert.equal(unsupported, false);
  assert.doesNotMatch(code, /x|y|z|inner|outer|still|q/);
  assert.match(code, /let a = " {6}"/);
  assert.equal(scan('let m = """\nx\n"""').unsupported, true);
});

test("the check refuses each way the bar's hiding can be lost or made unsafe", () => {
  const fails = (src, re) => {
    const p = problems(src);
    assert.ok(p.some((x) => re.test(x)), `${re} not in ${JSON.stringify(p)}`);
  };
  const swap = (from, to) => {
    assert.ok(GOOD.includes(from), `fixture text missing: ${from}`);
    return GOOD.replace(from, to);
  };
  fails(swap("KeyboardAccessoryBar.hide(in: webView)\n\n", "// KeyboardAccessoryBar.hide(in: webView)\n\n"), /capacitorDidLoad\(\) does not hide/);
  fails(swap("getter: UIResponder.inputAccessoryView", "getter: UIResponder.inputView"), /does not override/);
  fails(swap("{ _ in nil }", "{ $0 }"), /not a block returning nil/);
  fails(swap('"@@:"', '"v@:"'), /typed "@@:"/);
  fails(swap('if name.hasPrefix(kvoPrefix) { return missed("the content view is a KVO subclass, left alone: \\(name)") }', ""), /does not refuse a KVO subclass/);
  fails(swap("if name.hasSuffix(suffix) { return true }", ""), /already on the subclass/);
  fails(swap("objc_registerClassPair(made)", "// objc_registerClassPair(made)"), /does not call objc_registerClassPair/);
  fails(swap("#selector(getter: UIResponder.inputAccessoryView)", 'NSSelectorFromString("inputAccessoryView")'), /NSSelectorFromString/);
  fails(swap("objc_registerClassPair(made)", 'objc_registerClassPair(made)\n        _ = sel_registerName("_setFormAccessoryHidden:")'), /sel_registerName/);
  fails(swap("objc_registerClassPair(made)", "objc_registerClassPair(made)\n        class_replaceMethod(original, sel, imp, nil)"), /swizzling/);
  fails(swap("KeyboardAccessoryBar.hide(in: webView)\n\n", "KeyboardAccessoryBar.hide(in: webView)\n        inputAssistantItem.leadingBarButtonGroups = []\n\n"), /inputAssistantItem/);
  const appearing = "        repaint()\n        // Normally done already in `capacitorDidLoad`; a no-op then. Catches a content view that was not there yet.\n        KeyboardAccessoryBar.hide(in: webView)\n";
  fails(swap(appearing, "        repaint()\n"), /viewIsAppearing/);
  const early = swap("        KeyboardAccessoryBar.hide(in: webView)\n\n", "\n");
  fails(early.replace("        if let scrollView = webView?.scrollView {", "        KeyboardAccessoryBar.hide(in: webView)\n        if let scrollView = webView?.scrollView {"), /before the document scroll lock/);
  fails(swap("        bridge?.registerPluginInstance", "        if let webView { object_setClass(webView, NSObject.self) }\n        bridge?.registerPluginInstance"), /object_setClass is called outside hide/);
  fails(swap('return missed("no web view")', "return false"), /returns false without saying why/);
  fails(swap('NSLog("KeyboardAccessoryBar: form bar not hidden: %@", why)', ""), /does not log under #if DEBUG/);
  fails(swap("        #if DEBUG\n        NSLog", "        NSLog"), /does not log under #if DEBUG/);
  fails(swap('"PillNoAccessory"', '"PillNoBar"\n    static let unused = 0'), /no "PillNoAccessory" suffix/);
});

test("Swift elsewhere in the file, outside the enum and its two callers, is not this check's business", () => {
  // Each of these would fail the check inside `enum KeyboardAccessoryBar`; outside it, they are another feature's.
  const elsewhere = [
    'let pick = NSSelectorFromString("_private:")',
    'let target = NSClassFromString("SomeClass")',
    'object.perform(#selector(NSObject.description))',
    'defaults.setValue(1, forKey: "k")',
    'let sel = Selector("x")',
    'let tag = "_WKSomething:"',
    'let tag = "PillNoAccessory"',
  ];
  const anchor = "final class BridgeMessageGuard: NSObject, WKScriptMessageHandler {\n";
  assert.ok(GOOD.includes(anchor), "fixture text missing: BridgeMessageGuard");
  for (const line of elsewhere) {
    const src = GOOD.replace(anchor, `${anchor}    private func unrelated() { ${line} }\n`);
    assert.deepEqual(problems(src), [], line);
  }
  // The same inside the enum still fails, scoped or not.
  const inside = GOOD.replace("    static let suffix =", '    static let probe = NSSelectorFromString("x")\n    static let suffix =');
  assert.ok(problems(inside).some((p) => /NSSelectorFromString/.test(p)));
  const named = GOOD.replace("    static let suffix =", '    static let probe = "_setHidden:"\n    static let suffix =');
  assert.ok(problems(named).some((p) => /private-looking selector "_setHidden:"/.test(p)));
});

// The real file.

test("MainViewController hides the keyboard's form bar with public API only, idempotently, sparing KVO classes", () => {
  assert.deepEqual(problems(GOOD), []);
});
