// The device's clipboard by the app itself: the web side (`platform/native.ts`), iOS and Android (`PillNativePlugin`) and
// the method table (`README.md`) kept in step. Neither native side can be built here, so their sources are read.
//
//   node --test scripts/clipboard-contract.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const MOBILE = resolve(import.meta.dirname, "..");
const read = (p) => readFileSync(join(MOBILE, p), "utf8");
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"\\])\/\/[^\n]*/g, "$1");
const SWIFT = code(read("ios/PillNativePlugin/PillNativePlugin.swift"));
const KT = code(read("android/app/src/main/java/dev/pill/app/PillNativePlugin.kt"));
const WEB = readFileSync(resolve(MOBILE, "../client/app/src/platform/native.ts"), "utf8");
const README = read("README.md");
const part = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));

test("the web, both apps and the table name the same two methods", () => {
  for (const m of ["clipboardWrite", "clipboardRead"]) {
    assert.match(WEB, new RegExp(`call\\("${m}"`));
    assert.match(SWIFT, new RegExp(`CAPPluginMethod\\(name: "${m}", returnType: CAPPluginReturnPromise\\)`));
    assert.match(SWIFT, new RegExp(`@objc func ${m}\\(_ call: CAPPluginCall\\)`));
    assert.match(KT, new RegExp(`@PluginMethod\\s+fun ${m}\\(call: PluginCall\\)`));
    assert.match(README, new RegExp(`^\\| \`${m}\` \\|`, "m"));
  }
  assert.match(SWIFT, /UIPasteboard\.general\.string/);
  assert.match(KT, /ClipboardManager::class\.java/);
});

test("what is copied is in no log, and a sensitive copy stays off the screen and off other devices", () => {
  const swift = part(SWIFT, "@objc func clipboardWrite", "@objc func setSelectionActions");
  const kt = part(KT, "fun clipboardWrite", "fun setSelectionActions");
  for (const src of [swift, kt]) assert.doesNotMatch(src, /\b(print|NSLog|os_log|Log\.[a-z]|Logger|println)\b/);
  assert.match(swift, /\.localOnly: true/);
  assert.match(kt, /EXTRA_IS_SENSITIVE, true/);
  // The page says which copies are: every one of a program's, and every one of another machine's clipboard.
  assert.match(WEB, /call\("clipboardWrite", \{ text, sensitive \}\)/);
});

test("a read says how it went: the words, none there, or refused, never one for another", () => {
  const swift = part(SWIFT, "@objc func clipboardRead", "@objc func setSelectionActions");
  const kt = part(KT, "fun clipboardRead", "private fun clipboard()");
  for (const [side, src] of [["iOS", swift], ["Android", kt]]) {
    for (const s of ["ok", "empty", "blocked"]) assert.ok(src.includes(`"${s}"`), `${side} says ${s}`);
    assert.doesNotMatch(src, /call\.reject/, `${side}: refused is an answer`);
  }
  // Asked before the words are: iOS says so without asking the member.
  assert.ok(swift.indexOf(".hasStrings") > 0 && swift.indexOf(".hasStrings") < swift.indexOf(".string else"));
  // A copied picture is neither opened nor pasted as its `content://` address.
  assert.doesNotMatch(kt, /coerceTo/);
  assert.match(kt, /getItemAt\(0\)\?\.text\?\.toString\(\)/);
});
