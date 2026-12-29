#!/usr/bin/env node
// The mobile web UI ships in every release, and runs inside iOS and Android apps installed long before it. This holds the
// bridge between the two still: `PillNative`'s methods and events as both apps have them, as the web app uses them, and as
// `pill/mobile/bridge-contract.json` lists them, against the oldest app an update is offered to (`min_native_version` in
// `pill/mobile/ota-compat.json`, signed into every release's manifest).
//
//   node pill/scripts/check-mobile-ota-compat.mjs [--root <repository>] [--print-min-native-version | --ships <X.Y.Z>]
//
// Checks, each problem named by its file and its method or event:
//   1. the registries are of their schema, and no app is older than the oldest one an update is offered to. None says a
//      method or an event was in an app that is out (`pill/mobile/native-shells.json`, as each was built) and lacks it;
//   2. iOS (`pluginMethods`, the `@objc func`s, `notifyListeners`) has what the contract says it has, and nothing else;
//   3. Android (`@PluginMethod`, `notifyListeners`) likewise;
//   4. every method the web app calls and event it listens for is in the contract, and one the oldest app lacks (newer than
//      `min_native_version`, or one platform's alone) is `fallback_safe`: the web app does without it
//      (`client/app/src/platform/otaCompat.test.mjs` runs each against an app that has none);
//   5. the apps load the bundled web client from the origins they always did, with no other native plugin.
//
// --ships is asked by the app builds that go to phones, of the version they build: it must be `current_native_version`, and
// `native-shells.json` must have it with the bridge this checkout builds, so the next change to the bridge is held to it.
// It reads the registries and both apps (1 to 3), not the web client, which CI and every release check.
//
// What it cannot read (a method's name worked out as it runs, the plugin taken apart) is a problem too, never passed over.
// No packages needed: the release scripts run it with none installed. Exit 0 when all holds, 1 with the problems, 2 for a
// wrong argument.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { lex } from "../client/app/tools/list-unit-tests.mjs";
import { runDirectly } from "../client/app/tools/run-directly.mjs";
import { kotlinCode } from "../mobile/scripts/kotlin-source.mjs";
import { swiftCode } from "../mobile/scripts/swift-source.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export const COMPAT = "pill/mobile/ota-compat.json";
export const CONTRACT = "pill/mobile/bridge-contract.json";
export const SHELLS = "pill/mobile/native-shells.json";
export const PLUGIN = "PillNative";
export const PLATFORMS = ["ios", "android"];
const IOS_PLUGIN = "pill/mobile/ios/PillNativePlugin/PillNativePlugin.swift";
const ANDROID_PLUGIN = "pill/mobile/android/app/src/main/java/dev/pill/app/PillNativePlugin.kt";

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/** Below 0, 0 or above it as `X.Y.Z` a is below, the same as or above b. */
export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => v.split(".").map(BigInt));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

/**
 * The first app version that has a method or an event of the contract on `platform`: its `introduced_in`, which is one
 * version for both, or one for each (`{ "ios": "1.0.3", "android": "1.0.0" }`) where one app had it first.
 */
export const introducedIn = (entry, platform) => (isObj(entry.introduced_in) ? entry.introduced_in[platform] : entry.introduced_in);

const unknownKeys = (at, v, known) => Object.keys(v).filter((k) => !known.includes(k)).map((k) => `${at}: unknown field \`${k}\``);

/** What is wrong with `ota-compat.json`, parsed. */
export function compatProblems(compat) {
  if (!isObj(compat)) return [`${COMPAT}: not an object`];
  const out = unknownKeys(COMPAT, compat, ["schema_version", "min_native_version", "current_native_version", "notes"]);
  if (compat.schema_version !== 1) out.push(`${COMPAT}: schema_version is ${JSON.stringify(compat.schema_version)}, not 1`);
  if (compat.notes !== undefined && typeof compat.notes !== "string") out.push(`${COMPAT}: notes is not text`);
  const [min, current] = ["min_native_version", "current_native_version"].map((k) => {
    if (typeof compat[k] === "string" && VERSION.test(compat[k])) return compat[k];
    out.push(`${COMPAT}: ${k} is ${JSON.stringify(compat[k])}, not a version (X.Y.Z)`);
    return null;
  });
  if (min && current && compareVersions(current, min) < 0) out.push(`${COMPAT}: current_native_version ${current} is below min_native_version ${min}: no app could take an update`);
  return out;
}

/** What is wrong with `bridge-contract.json`, parsed; `compat` already found good. */
export function contractProblems(contract, compat) {
  if (!isObj(contract)) return [`${CONTRACT}: not an object`];
  const out = unknownKeys(CONTRACT, contract, ["schema_version", "plugin", "methods", "events"]);
  if (contract.schema_version !== 1) out.push(`${CONTRACT}: schema_version is ${JSON.stringify(contract.schema_version)}, not 1`);
  if (contract.plugin !== PLUGIN) out.push(`${CONTRACT}: plugin is ${JSON.stringify(contract.plugin)}, not "${PLUGIN}"`);
  for (const [kind, fields] of [["methods", ["platforms", "introduced_in", "fallback_safe", "required_args"]], ["events", ["platforms", "introduced_in", "fallback_safe"]]]) {
    const list = contract[kind];
    if (!isObj(list) || !Object.keys(list).length) {
      out.push(`${CONTRACT}: ${kind} lists none`);
      continue;
    }
    for (const [name, entry] of Object.entries(list)) {
      const at = `${CONTRACT}: ${kind}.${name}`;
      if (!isObj(entry)) {
        out.push(`${at} is not an object`);
        continue;
      }
      out.push(...unknownKeys(at, entry, fields));
      const { platforms, introduced_in: given } = entry;
      if (!Array.isArray(platforms) || !platforms.length || new Set(platforms).size !== platforms.length || platforms.some((p) => !PLATFORMS.includes(p))) out.push(`${at}: platforms is ${JSON.stringify(platforms)}, not "ios", "android" or both`);
      if (isObj(given) && !isDeepStrictEqual(Object.keys(given).sort(), [...(Array.isArray(platforms) ? platforms : [])].sort())) out.push(`${at}: introduced_in names ${Object.keys(given).join(", ") || "no platform"}, and platforms is ${JSON.stringify(platforms)}`);
      for (const since of isObj(given) ? Object.values(given) : [given]) if (typeof since !== "string" || !VERSION.test(since)) out.push(`${at}: introduced_in is ${JSON.stringify(since)}, not a version (X.Y.Z)`);
      else if (compareVersions(since, compat.current_native_version) > 0) out.push(`${at}: introduced_in ${since} is above current_native_version ${compat.current_native_version}: raise current_native_version in ${COMPAT} with it`);
      if (typeof entry.fallback_safe !== "boolean") out.push(`${at}: fallback_safe is neither true nor false`);
      if (kind === "methods" && !(Array.isArray(entry.required_args) && entry.required_args.every((a) => typeof a === "string" && /^\w+$/.test(a)))) out.push(`${at}: required_args is not a list of names`);
    }
  }
  return out;
}

/** What is wrong with `native-shells.json`, parsed: the bridge of each app version that is out, as it was built. */
export function shellsShape(shells, compat) {
  if (!isObj(shells)) return [`${SHELLS}: not an object`];
  const out = unknownKeys(SHELLS, shells, ["schema_version", "notes", "shells"]);
  if (shells.schema_version !== 1) out.push(`${SHELLS}: schema_version is ${JSON.stringify(shells.schema_version)}, not 1`);
  if (!isObj(shells.shells) || !Object.keys(shells.shells).length) return [...out, `${SHELLS}: shells lists none`];
  for (const [version, shell] of Object.entries(shells.shells)) {
    const at = `${SHELLS}: ${version}`;
    if (!VERSION.test(version)) out.push(`${at} is not a version (X.Y.Z)`);
    else if (compareVersions(version, compat.current_native_version) > 0) out.push(`${at} is above current_native_version ${compat.current_native_version} (${COMPAT})`);
    if (!isObj(shell)) {
      out.push(`${at} is not an object`);
      continue;
    }
    out.push(...unknownKeys(at, shell, ["commit", ...PLATFORMS]));
    if (!/^[0-9a-f]{40}$/.test(shell.commit ?? "")) out.push(`${at}: commit is not a whole commit: the one the apps were built from, or the last before it that changed native code`);
    for (const platform of PLATFORMS) {
      const has = shell[platform];
      if (isObj(has)) out.push(...unknownKeys(`${at}.${platform}`, has, ["methods", "events"]));
      for (const kind of ["methods", "events"]) {
        const list = isObj(has) ? has[kind] : null;
        if (!Array.isArray(list) || !list.length || new Set(list).size !== list.length || list.some((n) => typeof n !== "string" || !/^\w+$/.test(n))) out.push(`${at}.${platform}.${kind} is not a list of names`);
      }
    }
  }
  return out;
}

/**
 * What the contract says of the apps that are out that is not so: a method or an event said to be in one that went out
 * without it, which an update offered to that app would call. All three already found good.
 */
export function shellsProblems(shells, contract, compat) {
  const out = [];
  const versions = Object.keys(shells.shells).sort(compareVersions);
  if (compareVersions(compat.min_native_version, versions[0]) < 0) out.push(`${COMPAT}: min_native_version ${compat.min_native_version} is below ${versions[0]}, the oldest app ${SHELLS} lists: what an older one has is not known`);
  for (const kind of ["methods", "events"]) {
    for (const [name, entry] of Object.entries(contract[kind])) {
      for (const platform of entry.platforms) {
        const since = introducedIn(entry, platform);
        const lacks = versions.find((v) => compareVersions(since, v) <= 0 && !shells.shells[v][platform][kind].includes(name));
        if (lacks) out.push(`${CONTRACT}: ${kind}.${name} says introduced_in ${since} on ${platform}, but the ${platform} app ${lacks} went out without it (${SHELLS}): it is new in a version above ${versions.at(-1)}`);
      }
    }
  }
  return out;
}

/**
 * Why an app of `version` may not go to phones: it is not the version the apps are at, or `native-shells.json` does not have
 * it with the bridge the contract gives each app. Once out, that entry is all that says what the app has. All three already
 * found good.
 */
export function shipsProblems(version, shells, contract, compat) {
  const now = compat.current_native_version;
  if (version !== now) return [`${COMPAT}: current_native_version is ${now}, and the app being built is ${version}: raise it to the version that ships`];
  const shell = Object.hasOwn(shells.shells, version) ? shells.shells[version] : null;
  if (!shell) return [`${SHELLS}: no ${version}, the app being built: add its bridge, as ${CONTRACT} gives it for each platform, with the last commit that changed native code`];
  const out = [];
  for (const platform of PLATFORMS) {
    for (const kind of ["methods", "events"]) {
      const said = Object.entries(contract[kind]).filter(([, e]) => e.platforms.includes(platform)).map(([n]) => n);
      const has = shell[platform][kind];
      const [lacks, more] = [said.filter((n) => !has.includes(n)), has.filter((n) => !said.includes(n))];
      if (lacks.length) out.push(`${SHELLS}: ${version}.${platform}.${kind} lacks ${lacks.join(", ")}, which the app being built has (${CONTRACT})`);
      if (more.length) out.push(`${SHELLS}: ${version}.${platform}.${kind} has ${more.join(", ")}, which the app being built does not (${CONTRACT})`);
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------- the native side

const count = (code, re) => [...code.matchAll(re)].length;

/** The string literal that starts at or after `at` in `src`, only spaces before it; null when something else is there. */
function literalAt(src, at) {
  return /^\s*"([^"\\\n]*)"/.exec(src.slice(at))?.[1] ?? null;
}

/** The events a native source sends the page, by `notifyListeners`; a name that is no plain string is a problem. */
function nativeEvents(file, src, code) {
  const events = new Set();
  const problems = [];
  for (const m of code.matchAll(/\bnotifyListeners\s*\(/g)) {
    const name = literalAt(src, m.index + m[0].length);
    if (name) events.add(name);
    else problems.push(`${file}: notifyListeners sends an event whose name is not a plain string: it cannot be checked`);
  }
  if (/\bnotifyListeners\b(?!\s*\()/.test(code)) problems.push(`${file}: hands notifyListeners on: the events sent by it cannot be checked`);
  return { events, problems };
}

/** The bridge as Swift has it: `files` is `[path, source]`, the plugin's own first. */
export function iosBridge(files) {
  const methods = new Set();
  const events = new Set();
  const problems = [];
  const args = new Map();
  files.forEach(([file, src], at) => {
    const code = swiftCode(src);
    const said = nativeEvents(file, src, code);
    said.events.forEach((e) => events.add(e));
    problems.push(...said.problems);
    if (at > 0) {
      if (/\bCAPBridgedPlugin\b/.test(code)) problems.push(`${file}: another Capacitor plugin, which ${CONTRACT} does not cover`);
      return;
    }
    const name = /\bjsName\s*=/.exec(code);
    if (!name || literalAt(src, name.index + name[0].length) !== PLUGIN) problems.push(`${file}: its jsName is not "${PLUGIN}"`);
    const listed = [];
    for (const m of code.matchAll(/\bCAPPluginMethod\s*\(\s*name\s*:/g)) {
      const method = literalAt(src, m.index + m[0].length);
      if (method) listed.push(method);
    }
    if (listed.length !== count(code, /\bCAPPluginMethod\s*\(/g)) problems.push(`${file}: a CAPPluginMethod whose name is not a plain string: it cannot be checked`);
    for (const m of listed) {
      if (methods.has(m)) problems.push(`${file}: pluginMethods lists ${m} twice`);
      methods.add(m);
    }
    const funcs = [...code.matchAll(/@objc(?:\([^)]*\))?\s+(?:\w+\s+)*?func\s+(\w+)\s*\(\s*_\s+\w+\s*:\s*CAPPluginCall\b/g)];
    const written = new Set(funcs.map((m) => m[1]));
    for (const m of methods) if (!written.has(m)) problems.push(`${file}: pluginMethods lists ${m}, which has no \`@objc func ${m}(_: CAPPluginCall)\``);
    for (const m of written) if (!methods.has(m)) problems.push(`${file}: \`@objc func ${m}(_: CAPPluginCall)\` is not in pluginMethods: the page cannot call it`);
    quoted(src).forEach((a) => args.set(a, true));
  });
  return { methods, events, args, problems };
}

/** The bridge as Kotlin has it: `files` is `[path, source]`, the plugin's own first. */
export function androidBridge(files) {
  const methods = new Set();
  const events = new Set();
  const problems = [];
  const args = new Map();
  files.forEach(([file, src], at) => {
    const code = kotlinCode(src);
    const said = nativeEvents(file, src, code);
    said.events.forEach((e) => events.add(e));
    problems.push(...said.problems);
    if (at > 0) {
      if (/@[\w.]*CapacitorPlugin\b/.test(code)) problems.push(`${file}: another Capacitor plugin, which ${CONTRACT} does not cover`);
      return;
    }
    const name = /@CapacitorPlugin\s*\(\s*name\s*=/.exec(code);
    if (!name || literalAt(src, name.index + name[0].length) !== PLUGIN) problems.push(`${file}: its @CapacitorPlugin name is not "${PLUGIN}"`);
    const found = [...code.matchAll(/@PluginMethod\b(?:\s*\([^)]*\))?(?:\s*@[\w.]+(?:\([^)]*\))?)*\s+(?:(?:public|open|override|final)\s+)*fun\s+(\w+)\s*\(/g)].map((m) => m[1]);
    if (found.length !== count(code, /@[\w.]*PluginMethod\b/g)) problems.push(`${file}: a @PluginMethod whose function cannot be read: it cannot be checked`);
    for (const m of found) {
      if (methods.has(m)) problems.push(`${file}: two @PluginMethod functions are named ${m}`);
      methods.add(m);
    }
    quoted(src).forEach((a) => args.set(a, true));
  });
  return { methods, events, args, problems };
}

/** Every plain word in quotes in a source: an argument's name is among them wherever the method reads it. */
const quoted = (src) => new Set([...src.matchAll(/"(\w+)"/g)].map((m) => m[1]));

/** One platform's bridge against the contract. */
export function platformProblems(platform, file, bridge, contract) {
  const out = [...bridge.problems];
  for (const [kind, one, has] of [["methods", "method", bridge.methods], ["events", "event", bridge.events]]) {
    const said = Object.entries(contract[kind]).filter(([, e]) => e.platforms.includes(platform)).map(([n]) => n);
    for (const n of said) if (!has.has(n)) out.push(`${file}: no ${one} ${n}, which ${CONTRACT} says ${platform} has`);
    for (const n of has) {
      if (said.includes(n)) continue;
      out.push(contract[kind][n] ? `${CONTRACT}: ${kind}.${n} leaves out ${platform}, which has it (${file})` : `${CONTRACT}: no ${one} ${n}, which ${file} has: add it, with introduced_in the app version it first ships in`);
    }
  }
  for (const n of bridge.methods) {
    for (const a of contract.methods[n]?.required_args ?? []) if (!bridge.args.has(a)) out.push(`${file}: reads no "${a}", which ${CONTRACT} says ${n} needs`);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------- the web side

/** The end of the bracket that opens at `at` in lexed code (the index of its partner), or -1. */
function closing(code, at) {
  let depth = 0;
  for (let i = at; i < code.length; i++) {
    if ("([{".includes(code[i])) depth++;
    else if (")]}".includes(code[i]) && --depth === 0) return i;
  }
  return -1;
}

/** The bracket left open before `at` in lexed code, or -1: `at` just inside a closing one gives its partner. */
function opening(code, at) {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    if (")]}".includes(code[i])) depth++;
    else if ("([{".includes(code[i]) && depth-- === 0) return i;
  }
  return -1;
}

/** The innermost `{ … }` around `at` in lexed code, as `[from, to]`; all of it at the top. */
function block(code, at) {
  let i = opening(code, at);
  while (i >= 0 && code[i] !== "{") i = opening(code, i);
  const end = i < 0 ? -1 : closing(code, i);
  return i < 0 ? [0, code.length] : [i, end < 0 ? code.length : end];
}

/** The first character at or after `i` that is no space. */
function ahead(code, i) {
  while (i < code.length && /\s/.test(code[i])) i++;
  return i;
}

/** The last character before `i` that is no space, or -1. */
function behind(code, i) {
  for (i--; i >= 0 && /\s/.test(code[i]); i--);
  return i;
}

/** The word that ends at `i` (its last character), or "". */
const wordAt = (code, i) => /[\w$]*$/.exec(code.slice(Math.max(0, i - 80), i + 1))[0];

/** Where the type that starts at or after `at` in lexed code ends; -1 when it cannot be told. */
function typeEnd(code, at) {
  let i = ahead(code, at);
  if (code[i] === "|" || code[i] === "&") i = ahead(code, i + 1);
  for (;;) {
    for (let m; (m = /^(?:typeof|keyof|readonly)\s+/.exec(code.slice(i, i + 40))); ) i += m[0].length;
    const m = /^(?:"@L\d+@"|-?[\w$]+(?:\s*\.\s*[\w$]+)*)/.exec(code.slice(i, i + 200));
    if ("([{".includes(code[i] ?? " ")) {
      const paren = code[i] === "(";
      i = closing(code, i) + 1;
      if (!i) return -1;
      const next = ahead(code, i);
      if (paren && code.startsWith("=>", next)) {
        i = ahead(code, next + 2);
        continue;
      }
    } else if (m) {
      i += m[0].length;
      if (code[i] === "<") {
        let depth = 0;
        for (; i < code.length; i++) {
          if (code[i] === "<") depth++;
          else if (code[i] === ">" && code[i - 1] !== "=" && --depth === 0) break;
          else if (";".includes(code[i])) return -1;
        }
        i++;
      }
    } else return -1;
    while (code[i] === "[") {
      i = closing(code, i) + 1;
      if (!i) return -1;
    }
    const next = ahead(code, i);
    if (!"|&".includes(code[next] ?? " ") || code[next + 1] === code[next]) return i;
    i = ahead(code, next + 1);
  }
}

/** Where the member chain (`a.b?.c(…)[d]!`) that a member written at `at` belongs to begins. */
function chainStart(code, at) {
  let i = at;
  for (;;) {
    let b = behind(code, i);
    if (code[b] === ".") {
      b = behind(code, code[b - 1] === "?" ? b - 1 : b);
      if (code[b] === "!") b = behind(code, b);
    } else {
      // `a![b]` and `a!(b)`: what comes before the `!`.
      if (i !== at && code[b] === "!" && /[\w$)\]]/.test(code[behind(code, b)] ?? " ")) b = behind(code, b);
      if (i === at || !/[([]/.test(code[i]) || !/[\w$)\]]/.test(code[b] ?? " ") || /^(?:return|typeof|await|if|while|in|of|case)$/.test(wordAt(code, b))) return i;
    }
    if (b < 0) return i;
    if (")]".includes(code[b])) {
      i = opening(code, b);
      if (i < 0) return at;
    } else {
      const word = wordAt(code, b);
      if (!word) return i;
      i = b - word.length + 1;
    }
  }
}

/** Where the expression with `at` in it ends: before the bracket, comma, colon or statement's end that closes it. */
function expressionEnd(code, at) {
  for (let i = at; i < code.length; i++) {
    if (",;:)]}".includes(code[i])) return i;
    if (code[i] === "?" && code[i + 1] !== "." && code[i + 1] !== "?" && code[i - 1] !== "?") return i;
    if ("([{".includes(code[i])) {
      i = closing(code, i);
      if (i < 0) return code.length;
    } else if (code[i] === "\n" && ended(code, i)) return i;
  }
  return code.length;
}

/** Where the expression with `at` in it begins, after what opens it. */
function expressionStart(code, at) {
  let i = at;
  for (; i > 0; i--) {
    const c = code[i - 1];
    if (",;:([{".includes(c)) break;
    if (c === "=" && !"=!".includes(code[i - 2]) && code[i] !== "=") break;
    if (c === ">" && code[i - 2] === "=") break;
    if (c === "?" && code[i] !== "." && code[i] !== "?" && code[i - 2] !== "?") break;
    if (")]}".includes(c)) {
      i = opening(code, i - 1) + 1;
      if (!i) return at;
    } else if (/\breturn$/.test(code.slice(Math.max(0, i - 7), i))) break;
    else if (c === "\n" && ended(code, i - 1)) break;
  }
  return ahead(code, i);
}

/** Whether a statement ends at the line break at `i`: neither side of it carries on. */
function ended(code, i) {
  const [b, n] = [behind(code, i), ahead(code, i)];
  if (n >= code.length) return true;
  return b >= 0 && !/[([{,;:?=+\-*/%&|<>.!~]/.test(code[b]) && !/[.?:=+\-*/%&|<>,()[\]]/.test(code[n]) && !/^(?:as|satisfies|in|instanceof)\b/.test(code.slice(n, n + 12));
}

/** Where the body of the function whose parameters end at `end` (their `)`) is, as `[from, to]`; null when it cannot be told. */
function body(code, end, arrow) {
  let i = end + 1;
  // Past a return type, to the arrow or the brace: a brace after a colon or a bar is the type's own.
  for (let last = ")"; i < code.length; i++) {
    const c = code[i];
    if (/\s/.test(c)) continue;
    if (arrow ? c === "=" && code[i + 1] === ">" : c === "{" && !":|&<,".includes(last)) break;
    if (c === ";" || ")]}".includes(c)) return null;
    if ("([{".includes(c)) {
      i = closing(code, i);
      if (i < 0) return null;
    }
    last = code[i];
  }
  if (arrow) i += 2 + /^\s*/.exec(code.slice(i + 2))[0].length;
  if (code[i] === "{") return [i, closing(code, i)];
  if (!arrow || i >= code.length) return null;
  // An expression: to where the statement, the list or the call it is in ends.
  const from = i;
  for (; i < code.length && !";,)]}".includes(code[i]); i++) if ("([{".includes(code[i]) && (i = closing(code, i)) < 0) return null;
  return [from, i];
}

/** What is between brackets, split at its own commas. Generics (`Record<string, unknown>`) are dropped first. */
function split(inside) {
  let text = inside;
  for (let was = null; was !== text; ) {
    was = text;
    text = text.replace(/(\w)<[^<>()]*>/g, "$1");
  }
  const parts = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length || (text[i] === "," && depth === 0)) {
      parts.push(text.slice(from, i).trim());
      from = i + 1;
    } else if ("([{".includes(text[i])) depth++;
    else if (")]}".includes(text[i])) depth--;
  }
  return parts;
}

/** What gives the web app the plugin, and what takes it from there: each is read here, in `platform/native.ts`. */
const TAKER = "pillNativeOf";
const BRIDGE = "createNativeBridge";

/**
 * What a web source asks of the plugin: `{ methods, events, problems }`.
 *
 * The plugin comes from `registerPlugin("PillNative")`, `Plugins.PillNative` or `pillNativeOf(…)`, or is a parameter or a
 * variable of type `PillNativePlugin`. From there every mention of it is looked at, and is one of these: a method called or
 * asked for on it, another name given to it (looked at in turn), a question whether it is there, or an argument to a
 * function of this file whose parameter is the plugin too. Any other mention is a problem: a use that is not understood is
 * never taken for none. A method's name handed on as a parameter is followed to the calls of that function, and one from a
 * list to the list.
 */
export function webBridge(file, src) {
  const methods = new Set();
  const events = new Set();
  const problems = new Set();
  const done = () => ({ methods, events, problems: [...problems] });
  if (!/pillNative|registerPlugin|Capacitor|\bPlugins\b/i.test(src)) return done();
  const { code, literals } = lex(src);
  const text = (arg) => {
    const m = /^"@L(\d+)@"$/.exec(arg ?? "");
    return m && literals[m[1]].kind === "string" ? literals[m[1]].value : null;
  };
  const unread = (what) => void problems.add(`${file}: ${what}: it cannot be checked`);
  const words = (word) => [...code.matchAll(new RegExp(`(?<![\\w$])${word.replace(/\$/g, "\\$")}(?![\\w$])`, "g"))].map((m) => m.index);
  const isMember = (at) => {
    const b = behind(code, at);
    return code[b] === "." && code.slice(b - 2, b + 1) !== "...";
  };
  /** Whether the word at `at` is one an import names (or, with `out`, an export). */
  const specifier = (at, out = false) => {
    const open = opening(code, at);
    const words = out ? "(?:import|export)" : "import";
    return code[open] === "{" && new RegExp(`\\b${words}(?:\\s+type)?(?:\\s+[\\w$]+\\s*,)?\\s*$`).test(code.slice(Math.max(0, open - 120), open));
  };

  /** Records what a name in `into` is, as `arg` says it: a plain string, or a parameter followed to where it is given. */
  const follow = (arg, at, into, what, seen = new Set()) => {
    const name = text(arg);
    if (name !== null) return void into.add(name);
    if (!/^\w+$/.test(arg ?? "")) return unread(`${what} by a name that is not a plain string`);
    const before = code.slice(0, at);
    // The innermost function it is in with a parameter of that name.
    let found = null;
    for (const m of before.matchAll(/(?:\bfunction\s+(\w+)\s*(?:<[^<>()]*>\s*)?|\b(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?|\b(\w+)\s*\.\s*(?:every|some|map|filter|forEach|flatMap)\s*\(\s*(?:async\s*)?)\(/g)) {
      const open = m.index + m[0].length - 1;
      const end = closing(code, open);
      if (end < 0 || end > at) continue;
      const index = split(code.slice(open + 1, end)).findIndex((p) => new RegExp(`^${arg}\\s*(?:\\?|:|=|$)`).test(p));
      const inside = index < 0 ? null : body(code, end, !m[1]);
      if (inside && inside[0] <= at && at < inside[1]) found = { fn: m[1] ?? m[2], list: m[3], index, open, exported: /\bexport\s+(?:async\s+)?$/.test(before.slice(0, m.index)) };
    }
    if (!found) return unread(`${what} by \`${arg}\`, which is worked out as it runs`);
    if (found.list) {
      const list = new RegExp(`\\b(?:const|let)\\s+${found.list}\\s*(?::[^=;]+)?=\\s*\\[`).exec(code);
      if (!list || found.index !== 0) return unread(`${what} by a list, \`${found.list}\`, that is not written out`);
      const open = list.index + list[0].length - 1;
      for (const item of split(code.slice(open + 1, closing(code, open))).filter(Boolean)) {
        const one = text(item);
        if (one === null) unread(`${what} by \`${found.list}\`, not all plain strings`);
        else into.add(one);
      }
      return;
    }
    if (seen.has(found.fn)) return;
    seen.add(found.fn);
    if (found.exported) unread(`${what} by a name other files give \`${found.fn}\``);
    for (const use of code.matchAll(new RegExp(`(?<![.\\w$])${found.fn}\\b`, "g"))) {
      const rest = /^\s*(?:<[^<>()]*>\s*)?\(/.exec(code.slice(use.index + found.fn.length));
      const open = rest && use.index + found.fn.length + rest[0].length - 1;
      if (open === found.open || /(?:const|let|function)\s+$/.test(code.slice(0, use.index))) continue;
      // An object's key of the same name is no use of it.
      if (!rest && /^\s*:/.test(code.slice(use.index + found.fn.length))) continue;
      if (!rest) unread(`${what} through \`${found.fn}\`, which is handed on`);
      else follow(split(code.slice(open + 1, closing(code, open)))[found.index], use.index, into, what, seen);
    }
  };

  // Each name the plugin is known by, with where; the functions here that take it, by which parameter; the variables
  // declared with a value, by where their `=` is; and the casts whose value was looked at.
  const names = [];
  const takes = new Map(words(BRIDGE).some((at) => specifier(at)) ? [[BRIDGE, new Set([1])]] : []);
  const variables = new Map();
  const casts = [];
  for (const m of code.matchAll(/\b(const|let|var)\s+([\w$]+)\s*/g)) {
    let i = m.index + m[0].length;
    if (code[i] === ":") i = ahead(code, typeEnd(code, i + 1));
    if (code[i] === "=" && code[i + 1] !== "=") variables.set(i, { name: m[2], at: m.index, fixed: m[1] === "const" && code[opening(code, m.index)] !== "(", scope: m[1] === "var" ? [0, code.length] : block(code, m.index), exported: wordAt(code, behind(code, m.index)) === "export" });
  }
  const taker = (() => {
    const m = new RegExp(`\\bfunction\\s+${TAKER}\\s*\\(`).exec(code);
    return (m && body(code, closing(code, m.index + m[0].length - 1), false)) ?? [0, 0];
  })();
  const know = (name, from, to) => {
    if (!names.some((n) => n.name === name && n.from <= from && n.to >= to)) names.push({ name, from, to });
  };

  /** Whether what is at `[s, e)` is only asked for its truth or its type there. */
  const asked = (s, e) => {
    const [b, n] = [behind(code, s), ahead(code, e)];
    if (wordAt(code, b) === "typeof" || code[b] === "!" || /[=!]==?$/.test(code.slice(Math.max(0, b - 2), b + 1))) return true;
    // `name?:`, `name?,` and `name?)` are a parameter that may be left out, not a question.
    if (/^(?:&&|[=!]==?)/.test(code.slice(n, n + 3)) || (code[n] === "?" && code[n + 1] !== "." && code[n + 1] !== "?" && !":,)=".includes(code[ahead(code, n + 1)] ?? ")"))) return true;
    return code[b] === "(" && code[n] === ")" && /^(?:if|while)$/.test(wordAt(code, behind(code, b)));
  };

  /** Whether the word at `[s, e)` is only read there, or asked for: never a name given to something else, which may be what is meant by it nearby. */
  const read = (s, e) => {
    if (isMember(s) || asked(s, e)) return true;
    const n = ahead(code, e);
    return /^!?\s*(?:\?\.|\.|(?:as|satisfies)\s)/.test(code.slice(n, n + 40)) || (code[behind(code, s)] === "=" && code[n] !== "=");
  };

  /**
   * Whether `[from, to)` is a method of the plugin and nothing else: `plugin.name` or `plugin[name]`, or a `const` that was
   * given one, in brackets or under another type. What it names is read where the plugin is mentioned there.
   */
  const isMethod = (from, to) => {
    let i = ahead(code, from);
    if (code[i] === "(") {
      const end = closing(code, i);
      if (end < 0 || end >= to || !isMethod(i + 1, end)) return false;
      i = end + 1;
    } else {
      const at = i;
      const name = /^[\w$]+/.exec(code.slice(at, at + 80))?.[0];
      if (!name) return false;
      i = ahead(code, at + name.length);
      if (names.some((n) => n.name === name && n.from <= at && at < n.to)) {
        if (code[i] === "!") i = ahead(code, i + 1);
        if (i >= to) return false; // the plugin itself
        const dot = code.startsWith("?.", i) ? 2 : code[i] === "." ? 1 : 0;
        i = ahead(code, i + dot);
        const member = dot ? /^[\w$]+/.exec(code.slice(i, i + 80)) : null;
        if (member) i += member[0].length;
        else if (code[i] === "[") i = closing(code, i) + 1;
        else return false;
        if (!i) return false;
      } else {
        const given = [...variables].filter(([, v]) => v.name === name && v.at < at && v.scope[0] <= at && at < v.scope[1]).sort(([, a], [, b]) => b.scope[0] - a.scope[0])[0];
        if (!given || !given[1].fixed) return false;
        // All of what it was given: an expression cut short, at a `?` say, goes on to something else.
        const end = expressionEnd(code, given[0] + 1);
        if (end < code.length && !",;}\n".includes(code[end])) return false;
        if (!isMethod(given[0] + 1, end)) return false;
        // Its name, anywhere it may be used, is this one's alone: a function or a `var` further down is one from the start.
        const named = given[1].at + /^\w+\s+/.exec(code.slice(given[1].at))[0].length;
        const [first, last] = given[1].scope;
        if (words(name).some((w) => w >= first && w < last && w !== named && w !== at && !read(w, w + name.length))) return false;
      }
    }
    for (;;) {
      i = ahead(code, i);
      if (i >= to) return true;
      const cast = /^(?:as|satisfies)\s+/.exec(code.slice(i, i + 24));
      if (cast) i = typeEnd(code, i + cast[0].length);
      else if (code[i] === "!") i++;
      else return false;
      if (i < 0) return false;
    }
  };

  /** Follows the plugin, at `[s, e)` in the code and called `as`, to what is done with it there. */
  const use = (s, e, as) => {
    const at = s;
    for (;;) {
      const n = ahead(code, e);
      const next = code.slice(n, n + 2);
      if (next[0] === "!" && next[1] !== "=") {
        e = n + 1;
        continue;
      }
      const cast = /^(?:as|satisfies)\s+/.exec(code.slice(n, n + 24));
      if (cast) {
        e = typeEnd(code, n + cast[0].length);
        if (e < 0) return unread(`gives ${as} a type that cannot be read`);
        casts.push([n, e]);
        continue;
      }
      const dot = next === "?." ? 2 : next[0] === "." ? 1 : 0;
      const member = dot ? ahead(code, n + dot) : n;
      if (code[member] === "[") return follow(code.slice(member + 1, closing(code, member)).trim(), at, methods, "calls a method");
      if (dot) {
        const name = /^[\w$]+/.exec(code.slice(member, member + 80))?.[0];
        if (!name) return unread(`calls ${as}`);
        if (name !== "addListener") return void methods.add(name);
        const call = /^\s*(?:\?\.\s*)?\(/.exec(code.slice(member + name.length));
        if (!call) return asked(s, member + name.length) ? undefined : unread(`hands on ${as}'s addListener`);
        const open = member + name.length + call[0].length - 1;
        return follow(split(code.slice(open + 1, closing(code, open)))[0], at, events, "listens for an event");
      }
      if (code[n] === "(") return unread(`calls ${as}`);
      if (asked(s, e)) return;
      const b = behind(code, s);
      const before = wordAt(code, b);
      if (next === "??" || next === "||") {
        e = expressionEnd(code, n + 2);
        continue;
      }
      if (/(?:\?\?|\|\||&&)$/.test(code.slice(Math.max(0, b - 1), b + 1))) {
        s = expressionStart(code, b - 1);
        continue;
      }
      const inTaker = taker[0] < s && s < taker[1];
      if (inTaker && (before === "return" || code[b] === "?" || code[b] === ":")) return;
      if (before === "return" || code.slice(b - 1, b + 1) === "=>") return unread(`gives ${as} out of a function`);

      if ("(,".includes(code[b] ?? ";") && "),".includes(code[n] ?? ";")) {
        const open = opening(code, s);
        const c = behind(code, open);
        const callee = wordAt(code, c);
        const isCall = code[open] === "(" && (callee ? !/^(?:return|typeof|await|in|of|case|if|while|void)$/.test(callee) : ")].".includes(code[c] ?? ";") || (code[c] === ">" && code[c - 1] !== "=") || (code[c] === "!" && /[\w$)\]]/.test(code[c - 1] ?? " ")));
        if (!isCall && code[open] === "(" && code[b] === "(" && code[n] === ")") {
          [s, e] = [open, n + 1];
          continue;
        }
        const index = split(code.slice(open + 1, s)).length - 1;
        if (isCall && callee && !isMember(c - callee.length + 1) && takes.get(callee)?.has(index)) return;
        // The `this` of its own method; any other function given it that way is handed the plugin.
        const word = c - callee.length + 1;
        if (isCall && callee === "call" && isMember(word) && index === 0) {
          const period = behind(code, word);
          if (isMethod(chainStart(code, word), code[period - 1] === "?" ? period - 1 : period)) return;
        }
        return unread(isCall ? `hands ${as} to ${callee ? `\`${callee}\`` : "a function"}` : `puts ${as} in a list or an object`);
      }

      if (code[b] === "=" && !/[=!<>]/.test(code[b - 1])) {
        const variable = variables.get(b);
        const over = n >= code.length || ";,)}".includes(code[n]) || (code.slice(e, n).includes("\n") && ended(code, e + code.slice(e, n).indexOf("\n")));
        if (variable && over && !variable.exported) return know(variable.name, ...variable.scope);
        if (variable?.exported) return unread(`gives ${as} to other files as \`${variable.name}\``);
        return unread("}]".includes(code[behind(code, b)]) ? `takes ${as} apart` : `keeps ${as} where it is not followed`);
      }
      return unread(`uses ${as} in a way this does not know`);
    }
  };

  // The types that are the plugin's: its own, and any made of it. Each mention says what is the plugin, or is a problem.
  const types = [`${PLUGIN}Plugin`];
  const later = [];
  for (let t = 0; t < types.length; t++) {
    const type = (name) => types.includes(name) || types.push(name);
    for (const at of words(types[t])) {
      const what = `the plugin's type \`${types[t]}\``;
      const end = at + types[t].length;
      if (specifier(at, true)) {
        const renamed = /^\s+as\s+(\w+)/.exec(code.slice(end));
        if (renamed) type(renamed[1]);
        continue;
      }
      // Past the rest of a union, back to what the type is for.
      let from = at;
      for (let b; "|&".includes(code[(b = behind(code, from))] ?? " ") && !"|&".includes(code[b - 1]); ) {
        const last = behind(code, b);
        const literal = /"@L\d+@"$/.exec(code.slice(Math.max(0, last - 12), last + 1))?.[0];
        from = ")]}".includes(code[last]) ? opening(code, last) : last + 1 - (literal ?? wordAt(code, last)).length;
        if (from > last) {
          from = b;
          break;
        }
      }
      const b = behind(code, from);
      const before = wordAt(code, b);
      const head = code.slice(Math.max(0, from - 300), from);
      if (/^(?:interface|class|type|import)$/.test(before)) continue; // its own declaration
      if (before === "as" || before === "satisfies") later.push([at, what]);
      else if (before === "extends" && /\binterface\s+(\w+)[^{};]*$/.test(head)) type(/\binterface\s+(\w+)[^{};]*$/.exec(head)[1]);
      else if (code[b] === "=" && /\btype\s+(\w+)\s*(?:<[^=;]*>)?\s*=\s*$/.test(head)) type(/\btype\s+(\w+)\s*(?:<[^=;]*>)?\s*=\s*$/.exec(head)[1]);
      else if (code[b] === "<" && wordAt(code, behind(code, b)) === "registerPlugin") continue;
      else if (code[b] === ":") {
        let q = behind(code, b);
        if (code[q] === "?" || code[q] === "!") q = behind(code, q);
        const name = wordAt(code, q);
        const start = q - name.length + 1;
        const open = opening(code, start);
        const kind = wordAt(code, behind(code, start));
        if (code[q] === ")") {
          const call = opening(code, q);
          if (wordAt(code, behind(code, call)) !== TAKER) unread(`has a function other than ${TAKER} that gives the plugin`);
        } else if (!name) unread(`takes a parameter of ${what} apart`);
        else if (/^(?:const|let|var)$/.test(kind)) know(name, ...block(code, start));
        else if (code[open] !== "(" || /^(?:private|public|protected|readonly)$/.test(kind)) unread(`keeps the plugin in a field, \`${name}\``);
        else {
          const close = closing(code, open);
          const fn = /\bfunction\s*(\w*)\s*(?:<[^()]*>)?\s*$/.exec(head.slice(0, head.length - (from - open)));
          const named = fn ?? /\b(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?$/.exec(head.slice(0, head.length - (from - open)));
          const inside = fn ? body(code, close, false) : body(code, close, true) ?? body(code, close, false);
          know(name, open, inside ? inside[1] : code.length);
          if (named?.[1]) takes.set(named[1], (takes.get(named[1]) ?? new Set()).add(split(code.slice(open + 1, start)).length - 1));
        }
      } else unread(`uses ${what} where what it is of is not known`);
    }
  }

  // Where the plugin comes from.
  const taken = new Set();
  for (const at of words("registerPlugin")) {
    const call = /^registerPlugin\s*(?:\?\.\s*)?(?:<[^()]*>\s*)?\(/.exec(code.slice(at, at + 400));
    if (!call) {
      // Its type, or asked whether it is there.
      if (/^registerPlugin\s*(?:\?\s*[(:<]|:\s*(?:\(|<|typeof\b))/.test(code.slice(at, at + 60)) || asked(chainStart(code, at), at + "registerPlugin".length)) continue;
      unread("hands on registerPlugin");
      continue;
    }
    const open = at + call[0].length - 1;
    const end = closing(code, open);
    const arg = split(code.slice(open + 1, end))[0];
    if (/^\w+\s*\??\s*:/.test(arg)) continue; // its type
    const name = text(arg);
    if (name === null) unread("registers a native plugin whose name is not a plain string");
    else if (name !== PLUGIN) problems.add(`${file}: registers the native plugin ${name}, which ${CONTRACT} does not cover`);
    else {
      taken.add(arg);
      use(chainStart(code, at), end + 1, "the plugin");
    }
  }
  for (const at of words(TAKER)) {
    const open = ahead(code, at + TAKER.length);
    if (wordAt(code, behind(code, at)) === "function" || (specifier(at) && !/^\s+as\b/.test(code.slice(at + TAKER.length)))) continue;
    if (code[open] === "(" && !isMember(at)) use(at, closing(code, open) + 1, "the plugin");
    else unread(`hands on ${TAKER}`);
  }
  for (const at of words(PLUGIN)) {
    if (isMember(at)) use(chainStart(code, at), at + PLUGIN.length, "the plugin");
    else unread(`names ${PLUGIN} other than by registerPlugin or Plugins`);
  }
  for (const at of words("Plugins")) {
    const n = ahead(code, at + "Plugins".length);
    if (isMember(at)) {
      const name = /^!?\s*(?:\?\.|\.)\s*([\w$]+)/.exec(code.slice(n, n + 80))?.[1];
      const by = /^!?\s*(?:\?\.\s*)?\[\s*("@L\d+@")\s*\]/.exec(code.slice(n, n + 40))?.[1];
      const other = name ?? text(by);
      if (other === PLUGIN || asked(chainStart(code, at), at + "Plugins".length)) continue; // read above, or below
      if (other) problems.add(`${file}: uses the native plugin ${other}, which ${CONTRACT} does not cover`);
      else unread("takes the native plugins by another name than their own");
      continue;
    }
    const open = opening(code, at);
    const after = code[open] === "{" ? ahead(code, closing(code, open) + 1) : -1;
    const apart = after > 0 && ((code[after] === "=" && !"=>".includes(code[after + 1])) || code[after] === ":" || /^(?:const|let|var)$/.test(wordAt(code, behind(code, open))));
    if (apart && code[n] !== "?") unread("takes the native plugins apart");
  }
  literals.forEach((l, n) => {
    if (l.kind === "string" && l.value === PLUGIN && !taken.has(`"@L${n}@"`)) unread(`takes "${PLUGIN}" other than by registerPlugin`);
    if (l.kind === "string" && /^(?:registerPlugin|Plugins)$/.test(l.value) && code[behind(code, code.indexOf(`"@L${n}@"`))] === "[") unread(`takes "${l.value}" by a name in quotes`);
  });

  // Every other mention of it, under each name it has: more are found on the way.
  for (let i = 0; i < names.length; i++) {
    const { name, from, to } = names[i];
    for (const at of words(name)) {
      if (at < from || at >= to || isMember(at) || specifier(at)) continue;
      const [b, n] = [behind(code, at), ahead(code, at + name.length)];
      if (/^(?:const|let|var)$/.test(wordAt(code, b))) continue; // where it is declared
      // A parameter, a field or a key of that name.
      if (/^\??\s*:/.test(code.slice(n, n + 8)) && "{(,;".includes(code[b] ?? ";")) continue;
      use(at, at + name.length, `the plugin \`${name}\``);
    }
  }
  if (methods.delete("addListener")) unread("calls addListener by a name in quotes");
  for (const [at, what] of later) if (!casts.some(([s, e]) => s <= at && at < e)) unread(`says something it does not know the origin of is ${what}`);
  return done();
}

/** What the web app uses against the contract and the oldest app: `uses` is `[file, webBridge(…)]`. */
export function webProblems(uses, contract, compat) {
  const out = [];
  const min = compat.min_native_version;
  for (const [file, { methods, events, problems }] of uses) {
    out.push(...problems);
    for (const [kind, one, verb, used] of [["methods", "method", "calls", methods], ["events", "event", "listens for", events]]) {
      for (const n of used) {
        const entry = Object.hasOwn(contract[kind], n) ? contract[kind][n] : null;
        if (!entry) {
          out.push(`${file}: ${verb} ${n}, a native ${one} ${CONTRACT} does not list`);
          continue;
        }
        if (entry.fallback_safe) continue;
        const late = entry.platforms.filter((p) => compareVersions(introducedIn(entry, p), min) > 0);
        if (late.length) {
          const since = late.map((p) => introducedIn(entry, p)).sort(compareVersions).at(-1);
          out.push(`${file}: ${verb} ${n}, which ${late.length < entry.platforms.length ? `${late.join()} ` : ""}apps before ${since} lack, and updates are offered from ${min}. Either let the web app do without it (fallback_safe: true in ${CONTRACT}, and a case in pill/client/app/src/platform/otaCompat.test.mjs), or raise min_native_version in ${COMPAT} to ${since}`);
        }
        if (entry.platforms.length < PLATFORMS.length) out.push(`${file}: ${verb} ${n}, which only ${entry.platforms.join()} has: the web app must do without it (fallback_safe: true in ${CONTRACT})`);
      }
    }
  }
  return out;
}

/** The shell around the web client: where it is loaded from, and no native plugin the contract does not cover. */
export function shellProblems(config, manifest) {
  const file = "pill/mobile/capacitor.config.ts";
  const out = [];
  const { code: lexed, literals } = lex(config);
  // A key in quotes, or in brackets and quotes, is that key.
  const code = lexed.replace(/([{,]\s*)(?:\[\s*"@L(\d+)@"\s*\]|"@L(\d+)@")(?=\s*:)/g, (_, before, a, b) => before + literals[a ?? b].value);
  const value = (key) => literals[new RegExp(`(?<![\\w$])${key}\\s*:\\s*"@L(\\d+)@"`).exec(code)?.[1]]?.value;
  // The page's origin, which its storage is kept under, and the folder an update stands in for.
  for (const [key, want] of [["webDir", "../client/app/dist"], ["hostname", "localhost"], ["iosScheme", "capacitor"], ["androidScheme", "https"]]) {
    if (value(key) !== want) out.push(`${file}: ${key} is ${JSON.stringify(value(key)) ?? "not said"}, not "${want}": an update would not load as the app's own web client does`);
  }
  // Set as a key, by its shorthand, or on the object after.
  const sets = (key) => new RegExp(`(?<![\\w$])(?:${key})\\s*(?:[:,}]|=(?!=))`).test(code);
  if (/\.\.\.|[{,]\s*\[/.test(code)) out.push(`${file}: takes settings from elsewhere, or by a name worked out: it cannot be checked`);
  if (sets("url")) out.push(`${file}: server.url loads the web client from elsewhere, never an update`);
  if (sets("plugins|includePlugins")) out.push(`${file}: sets up a native plugin ${CONTRACT} does not cover`);
  const deps = manifest.dependencies ?? {};
  const capacitor = ["@capacitor/android", "@capacitor/core", "@capacitor/ios"];
  if (new Set(capacitor.map((n) => deps[n])).size !== 1 || !deps[capacitor[0]]) out.push(`pill/mobile/package.json: ${capacitor.join(", ")} are not one version`);
  const installed = ["dependencies", "optionalDependencies", "peerDependencies"].flatMap((k) => Object.keys(manifest[k] ?? {}));
  // `cap sync` takes a plugin from devDependencies too. The build's own tools are there.
  installed.push(...Object.keys(manifest.devDependencies ?? {}).filter((n) => /capacitor|cordova/i.test(n) && n !== "@capacitor/cli"));
  for (const n of new Set(installed)) if (!capacitor.includes(n)) out.push(`pill/mobile/package.json: ${n} is a native dependency ${CONTRACT} does not cover`);
  return out;
}

// ------------------------------------------------------------------------------------------------- the repository

/** Files under `dir` (posix paths from `root`) that `keep` takes, `skip` folders left out. */
function walk(root, dir, keep, skip) {
  const out = [];
  const into = (at) => {
    for (const e of readdirSync(join(root, at), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = `${at}/${e.name}`;
      if (e.isDirectory()) {
        if (!skip.test(e.name)) into(path);
      } else if (e.isFile() && keep.test(e.name)) out.push(path);
    }
  };
  if (existsSync(join(root, dir))) into(dir);
  return out;
}

/**
 * Everything wrong in the checkout at `root`, in words; and the versions `ota-compat.json` says. With `ships`, the version of
 * an app being built to go to phones, whether it may, and not what the web client does.
 */
export function check(root = ROOT, { ships = null } = {}) {
  const read = (path) => readFileSync(join(root, path), "utf8");
  const parsed = {};
  for (const path of [COMPAT, CONTRACT, SHELLS]) {
    try {
      parsed[path] = JSON.parse(read(path));
    } catch (e) {
      return { problems: [`${path}: ${e.code === "ENOENT" ? "not there" : `not JSON (${e.message})`}`] };
    }
  }
  const [compat, contract] = [parsed[COMPAT], parsed[CONTRACT]];
  let problems = compatProblems(compat);
  if (!problems.length) problems = contractProblems(contract, compat);
  // The rest reads both.
  if (problems.length) return { problems };
  const shells = parsed[SHELLS];
  problems.push(...shellsShape(shells, compat));
  if (!problems.length) problems.push(...(ships === null ? [] : shipsProblems(ships, shells, contract, compat)), ...shellsProblems(shells, contract, compat));

  const sources = (first, dir, keep, skip) => {
    if (!existsSync(join(root, first))) return null;
    return [first, ...walk(root, dir, keep, skip).filter((p) => p !== first)].map((p) => [p, read(p)]);
  };
  const ios = sources(IOS_PLUGIN, "pill/mobile/ios", /\.swift$/, /^(?:Tests|build|public|DerivedData|node_modules|\..*)$/);
  const android = sources(ANDROID_PLUGIN, "pill/mobile/android/app/src", /\.(?:kt|java)$/, /^(?:test.*|androidTest.*|assets|res)$/);
  if (ios) problems.push(...platformProblems("ios", IOS_PLUGIN, iosBridge(ios), contract));
  else problems.push(`${IOS_PLUGIN}: not there`);
  if (android) problems.push(...platformProblems("android", ANDROID_PLUGIN, androidBridge(android), contract));
  else problems.push(`${ANDROID_PLUGIN}: not there`);
  problems.push(...shellProblems(read("pill/mobile/capacitor.config.ts"), JSON.parse(read("pill/mobile/package.json"))));
  if (ships !== null) return { problems, compat, contract };

  const web = ["pill/client/app/src", "pill/client/sync/src"].flatMap((d) => walk(root, d, /(?<!\.d)(?<!\.test)\.[cm]?[jt]sx?$/, /^node_modules$/));
  const uses = web.map((p) => [p, webBridge(p, read(p))]);
  // The bridge itself, read as using nothing, is a reader that no longer reads it.
  if (!uses.some(([p, u]) => p === "pill/client/app/src/platform/native.ts" && u.methods.size && u.events.size)) problems.push("pill/client/app/src/platform/native.ts: no call of the plugin found in it: this check no longer reads it");
  problems.push(...webProblems(uses, contract, compat));

  const used = (kind) => new Set(uses.flatMap(([, u]) => [...u[kind]])).size;
  return { problems, compat, contract, used: { methods: used("methods"), events: used("events") } };
}

if (runDirectly(import.meta.url)) {
  const usage = "usage: check-mobile-ota-compat.mjs [--root <repository>] [--print-min-native-version | --ships <X.Y.Z>]";
  let root = ROOT;
  let print = false;
  let ships = null;
  for (let argv = process.argv.slice(2); argv.length; argv = argv.slice(1)) {
    if (argv[0] === "--print-min-native-version") print = true;
    else if (argv[0] === "--root" && argv[1]) {
      root = resolve(argv[1]);
      argv = argv.slice(1);
    } else if (argv[0] === "--ships" && argv[1]) {
      ships = argv[1];
      argv = argv.slice(1);
    } else {
      console.error(usage);
      process.exit(2);
    }
  }
  if (print && ships !== null) {
    console.error(usage);
    process.exit(2);
  }
  const { problems, compat, contract, used } = check(root, { ships });
  if (problems.length) {
    for (const p of problems) console.error(`check-mobile-ota-compat: ${p}`);
    process.exit(1);
  }
  if (print) console.log(compat.min_native_version);
  else if (ships !== null) console.log(`mobile app ${ships}: ${SHELLS} has its bridge as this checkout builds it`);
  else {
    const n = (o) => Object.keys(o).length;
    console.log(`mobile OTA: ${n(contract.methods)} native methods and ${n(contract.events)} events as iOS, Android and the web app have them (${used.methods} and ${used.events} used); updates run in apps from ${compat.min_native_version} (now ${compat.current_native_version})`);
  }
}
