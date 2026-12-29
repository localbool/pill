#!/usr/bin/env node
// What a release's changes need of the mobile apps: the signed web UI alone, which installed apps update themselves to, or
// a new native app as well (a dogfood build beside a Redpill release, the stores beside a stable one).
//
//   node pill/scripts/classify-mobile-release.mjs --base <ref> --head <ref> [--json] [--repo <repository>]
//   git diff --no-renames --name-only <base> <head> | node pill/scripts/classify-mobile-release.mjs --files-stdin [--json]
//
// `classification`:
//   native_required    something compiled into the apps changed: `pill/mobile/ios`, `pill/mobile/android`, the Capacitor
//                      config and packages, the brand sources and what draws from them, a pinned release root, the
//                      oldest app in `ota-compat.json`, the bridge in `bridge-contract.json`, an app in
//                      `native-shells.json` that is out, or a new one there with another bridge than the last, or any
//                      file under `pill/mobile` this does not know: when in doubt, a new app
//   ota_only           the web UI changed, or a new version of the apps was begun with the bridge they had, and nothing
//                      native did: the stores get a fresh build of a stable release now and then, for its web UI alone,
//                      and that needs no new dogfood app
//   no_mobile_changes  neither
//
// The web UI's bundle goes out with every release whatever this says (`recommended_actions`); `ota_bundle_required` is
// whether it holds anything new. foss (F-Droid) takes no in-app updates, so it needs a new app for either.
//
// --files-stdin sees names alone, so a change to `ota-compat.json`, `bridge-contract.json` or `native-shells.json` counts as
// native. Exit 0 with the answer, 2 when it cannot be worked out (a wrong argument, a commit that is not there, a path Git
// put in quotes or outside the repository): never an answer guessed.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { runDirectly } from "../client/app/tools/run-directly.mjs";
import { COMPAT, CONTRACT, PLATFORMS, SHELLS, compareVersions, compatProblems, introducedIn, shellsShape } from "./check-mobile-ota-compat.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Compiled or packed into an app, first match first: the folder or file (a `/` at its end: all under it), and why. */
const NATIVE = [
  ["pill/crates/release/keys/root.json", "a pinned release root"],
  ["pill/crates/release/keys/redpill-root.json", "a pinned release root"],
  ["pill/mobile/ios/", "the iOS app"],
  ["pill/mobile/android/", "the Android app"],
  ["pill/mobile/capacitor.config.ts", "the Capacitor shell"],
  ["pill/mobile/package.json", "the native packages"],
  ["pill/mobile/package-lock.json", "the native packages"],
  ["pill/mobile/share-brand/", "the share sheet's art"],
  ["pill/mobile/widgets-brand/", "the widgets' art"],
  ["pill/mobile/scripts/gen-icons.py", "what draws the apps' icons"],
  ["pill/mobile/scripts/gen-share-assets.mjs", "what draws the share sheet's art"],
  ["pill/mobile/scripts/gen-widget-assets.mjs", "what draws the widgets' art"],
  ["pill/mobile/scripts/sprite-glyph.mjs", "what draws the apps' glyphs"],
];

/**
 * Under `pill/mobile` and in no app: words, tests and what writes or reads for them alone, the checks run on an app already
 * built, and the F-Droid repository's site and tools, which take a built app as it is.
 */
const NOT_NATIVE = [
  /^[^/]+\.md$/,
  /^\.gitignore$/,
  /^docs\//,
  /^test-vectors\//,
  /^fdroid\//,
  /^scripts\/[^/]+\.test\.mjs$/,
  /^scripts\/(?:swift-source|kotlin-source|gradle-libraries|transport-rules|gen-push-vectors)\.mjs$/,
  /^scripts\/gen-ota-zip-vectors\.py$/,
  /^scripts\/(?:boat-mobile-check|check-elf-alignment|check-foss-apk|check-ota-channel|check-play-notices|check-release-dex|publish-fdroid-repo)\.sh$/,
];

/** What the web UI is built from: the client, and the few files outside it that it takes in. */
const WEB = [/^pill\/client\/(?:app|sync)\//, /^pill\/changelog\//, /^pill\/docs\/plugins\/(?:channel\.md|pill-plugin\.schema\.json)$/, /^pill\/docs\/pill-sandbox-plugin-spec\.md$/];

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/**
 * What `ota-compat.json`'s change comes to: `why` it needs a new app, or that a version was `begun`, which alone needs none;
 * neither for its words. Either text may be null: not there.
 */
function compatChange(before, after) {
  const [was, now] = [parse(before), parse(after)];
  if (!now || compatProblems(now).length) return { why: "is not there, or not valid, in head" };
  if (!was || compatProblems(was).length) return { why: "is new, with nothing to compare it to" };
  const moves = (k) => compareVersions(now[k], was[k]);
  const said = (k) => `${k} ${moves(k) > 0 ? "rises" : "goes back"} from ${was[k]} to ${now[k]}`;
  const [min, current] = ["min_native_version", "current_native_version"];
  // The apps that are out are told apart by the oldest one, and no version is ever taken back.
  if (moves(min) || moves(current) < 0) return { why: [min, current].filter(moves).map(said).join(", ") };
  return moves(current) ? { begun: said(current) } : {};
}

/**
 * The same of `native-shells.json`, read by `before(path)` and `after(path)`: an app that is out changed or taken away, or one written down with another bridge than the
 * last before it, needs a new app; one with the very same bridge is a version `begun`.
 */
function shellsChange(before, after) {
  const [old, now] = [before, after].map((at) => {
    const [shells, compat] = [parse(at(SHELLS)), parse(at(COMPAT))];
    return shells && compat && !compatProblems(compat).length && !shellsShape(shells, compat).length ? shells.shells : null;
  });
  if (!now) return { why: "is not there, or not valid, in head" };
  if (!old) return { why: "is new, with nothing to compare it to" };
  const out = Object.keys(old).filter((v) => !isDeepStrictEqual(old[v], now[v])).map((v) => `${v}, an app that is out, ${now[v] ? "changed" : "removed"}`);
  const last = Object.keys(old).sort(compareVersions).at(-1);
  const bridge = (shell) => PLATFORMS.map((p) => ["methods", "events"].map((kind) => [...(shell[p][kind])].sort()));
  const added = Object.keys(now).filter((v) => !Object.hasOwn(old, v)).sort(compareVersions);
  for (const v of added) {
    if (compareVersions(v, last) < 0) out.push(`${v} added below ${last}, the last one there`);
    else if (!isDeepStrictEqual(bridge(now[v]), bridge(old[last]))) out.push(`${v} added with another bridge than ${last}'s`);
  }
  if (out.length) return { why: out.join(", ") };
  return added.length ? { begun: `${added.join(", ")} added with ${last}'s bridge` } : {};
}

/** What of the bridge changed, in words, and what looks wrong with how it was written down. */
function contractReasons(before, after, wasCurrent) {
  const [was, now] = [parse(before), parse(after)];
  if (!now?.methods || !now.events) return { why: ["is not there, or not valid, in head"], notes: [] };
  if (!was?.methods || !was.events) return { why: ["is new, with nothing to compare it to"], notes: [] };
  // What is said of the whole bridge, `plugin` and `schema_version`: the name the apps register it by, and how it is read.
  const why = [...new Set([...Object.keys(was), ...Object.keys(now)])]
    .filter((k) => k !== "methods" && k !== "events" && !isDeepStrictEqual(was[k], now[k]))
    .map((k) => `${k} ${!Object.hasOwn(was, k) ? "added" : !Object.hasOwn(now, k) ? "removed" : `changed from ${JSON.stringify(was[k])} to ${JSON.stringify(now[k])}`}`);
  const notes = [];
  for (const [kind, one] of [["methods", "method"], ["events", "event"]]) {
    for (const n of new Set([...Object.keys(was[kind]), ...Object.keys(now[kind])])) {
      if (isDeepStrictEqual(was[kind][n], now[kind][n])) continue;
      why.push(`${one} ${n} ${!was[kind][n] ? "added" : !now[kind][n] ? "removed" : "changed"}`);
      for (const platform of PLATFORMS) {
        if (!now[kind][n]?.platforms?.includes(platform) || was[kind][n]?.platforms?.includes(platform)) continue;
        const since = introducedIn(now[kind][n], platform);
        if (wasCurrent && typeof since === "string" && /^\d+\.\d+\.\d+$/.test(since) && compareVersions(since, wasCurrent) <= 0) {
          notes.push(`${CONTRACT}: ${n} is new since base on ${platform}, yet says introduced_in ${since}, a version base's app already had (${wasCurrent}): unless no ${since} app went out without it, raise it, or older apps are offered a UI that calls what they lack`);
        }
      }
    }
  }
  return { why, notes };
}

/** What looks wrong with how the apps that are out were written down: one of them changed, or the last one not kept. */
function shellNotes(before, after, was, now) {
  const [old, kept] = [parse(before)?.shells ?? {}, parse(after)?.shells ?? {}];
  const notes = Object.keys(old).filter((v) => !isDeepStrictEqual(old[v], kept[v])).map((v) => `${SHELLS}: ${v} is not as base has it: an app that is out never changes, so put it back`);
  if (was && now && compareVersions(now, was) > 0 && !kept[was]) notes.push(`${SHELLS}: no ${was}, which base's app was at: if it went out, add its bridge, or nothing holds the contract to it`);
  return notes;
}

/** A path from the repository's root, as Git names one: `./` and `..` worked out. Throws for one outside it. */
function plainPath(path) {
  const plain = posix.normalize(path);
  if (posix.isAbsolute(plain) || plain === "." || plain === ".." || plain.startsWith("../")) throw new Error(`${path} is no path in the repository`);
  return plain;
}

/**
 * The classification of `files` (paths from the repository's root). `before(path)` and `after(path)` give a file's text at
 * the base and the head, or null; left out, the names are all there is.
 */
export function classify(files, { before = null, after = null, base = null, head = null } = {}) {
  const changed = [...new Set(files.map(plainPath))].sort();
  const reasons = [];
  const native = [];
  const begun = [];
  const notes = [];
  if (before && after) {
    const at = (text) => {
      const v = parse(text);
      return v && !compatProblems(v).length ? v.current_native_version : null;
    };
    notes.push(...shellNotes(before(SHELLS), after(SHELLS), at(before(COMPAT)), at(after(COMPAT))));
  }
  for (const path of changed) {
    const known = NATIVE.find(([at]) => (at.endsWith("/") ? path.startsWith(at) : path === at));
    let why = known?.[1] ?? null;
    if (!why && (path === COMPAT || path === SHELLS)) {
      const said = !before || !after ? { why: "changed, and only its name is known" } : path === COMPAT ? compatChange(before(path), after(path)) : shellsChange(before, after);
      why = said.why ?? null;
      if (!why && said.begun) begun.push(`${path}: ${said.begun}: a version begun, which alone needs no new app`);
    } else if (!why && path === CONTRACT) {
      if (!before || !after) why = "changed, and only its name is known";
      else {
        const said = contractReasons(before(path), after(path), parse(before(COMPAT))?.current_native_version ?? null);
        why = said.why.join(", ") || null;
        notes.push(...said.notes);
      }
    } else if (!why && path.startsWith("pill/mobile/") && !NOT_NATIVE.some((re) => re.test(path.slice("pill/mobile/".length)))) why = "under pill/mobile and not known to stay out of the apps";
    if (!why) continue;
    native.push(path);
    reasons.push(`${path}: ${why}`);
  }
  const web = changed.filter((p) => WEB.some((re) => re.test(p)));
  if (web.length) reasons.push(`the web UI changed (${web.length} ${web.length === 1 ? "file" : "files"})`);
  reasons.push(...begun);
  if (!reasons.length) reasons.push("nothing of the apps or their web UI changed");
  const compat = parse(after?.(COMPAT) ?? null) ?? {};
  const [isNative, any] = [native.length > 0, native.length + web.length > 0];
  return {
    base,
    head,
    classification: isNative ? "native_required" : web.length || begun.length ? "ota_only" : "no_mobile_changes",
    native_required: isNative,
    ota_bundle_required: any,
    foss_store_update_required: any,
    min_native_version: compat.min_native_version ?? null,
    current_native_version: compat.current_native_version ?? null,
    // What to look at first: a log shows the first of them alone.
    reasons: [...notes, ...reasons],
    changed_native_paths: native,
    changed_web_paths: web,
    recommended_actions: {
      // With every release: what a phone is offered is always the release its hub is on.
      redpill_ota_bundle: true,
      redpill_dogfood_native_binary: isNative,
      stable_ota_bundle: true,
      stable_store_native_binary: isNative,
      stable_foss_apk: any,
    },
  };
}

const git = (repo, args) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });

/** The classification of what changed between two commits of `repo`. Throws, in words, when it cannot be read. */
export function classifyRange(repo, base, head) {
  const [from, to] = [base, head].map((ref) => {
    const r = git(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
    if (r.status !== 0) throw new Error(`${ref} is no commit of ${repo} (a shallow checkout lacks older ones: fetch it)`);
    return r.stdout.trim();
  });
  // Renames not followed: a file moved out of an app shows its old path too.
  const names = git(repo, ["diff", "--no-renames", "--no-ext-diff", "--name-only", "-z", from, to]);
  if (names.status !== 0) throw new Error(`git diff ${from} ${to} failed: ${names.stderr.trim()}`);
  const at = (commit) => (path) => {
    const r = git(repo, ["show", `${commit}:${path}`]);
    return r.status === 0 ? r.stdout : null;
  };
  return classify(names.stdout.split("\0").filter(Boolean), { before: at(from), after: at(to), base: from, head: to });
}

/** In words, for a release's log: `mobile_native_changed=` first, as `ops/deploys` records it. */
export function summary(c) {
  const doing = { native_required: "a new native app is needed", ota_only: "the web UI update is enough", no_mobile_changes: "nothing changed for the apps" }[c.classification];
  const shown = c.reasons.slice(0, 20);
  const more = c.reasons.length - shown.length;
  return [`mobile_native_changed=${c.native_required}: ${doing}`, ...shown.map((r) => `  - ${r}`), ...(more ? [`  - and ${more} more (--json lists them all)`] : [])].join("\n");
}

if (runDirectly(import.meta.url)) {
  const stop = (why) => {
    console.error(`classify-mobile-release: ${why}`);
    process.exit(2);
  };
  const opts = { repo: ROOT };
  const flags = { "--json": "json", "--files-stdin": "stdin" };
  const values = { "--base": "base", "--head": "head", "--repo": "repo" };
  const argv = process.argv.slice(2);
  while (argv.length) {
    const a = argv.shift();
    if (flags[a]) opts[flags[a]] = true;
    else if (values[a]) {
      if (!argv.length || !argv[0] || argv[0].startsWith("-")) stop(`${a} needs a value`);
      opts[values[a]] = argv.shift();
    } else stop(`unknown argument ${a} (--base <ref> --head <ref> [--json], or --files-stdin)`);
  }
  let out;
  if (opts.stdin) {
    const compat = join(opts.repo, COMPAT);
    const names = readFileSync(0, "utf8").split("\n").map((l) => l.replace(/\r$/, "")).filter(Boolean);
    // Git's own quotes, around a name with an accent, a tab or a quote in it.
    const quoted = names.find((n) => n.startsWith('"'));
    if (quoted) stop(`${quoted} is in quotes: name the paths with \`git -c core.quotePath=false diff\`, or give --base and --head`);
    try {
      out = classify(names, { base: opts.base, head: opts.head });
    } catch (e) {
      stop(e.message);
    }
    // The versions as this checkout has them.
    const now = existsSync(compat) ? parse(readFileSync(compat, "utf8")) : null;
    Object.assign(out, { min_native_version: now?.min_native_version ?? null, current_native_version: now?.current_native_version ?? null });
  } else {
    if (!opts.base || !opts.head) stop("--base and --head, or --files-stdin");
    try {
      out = classifyRange(opts.repo, opts.base, opts.head);
    } catch (e) {
      stop(e.message);
    }
  }
  console.log(opts.json ? JSON.stringify(out, null, 2) : summary(out));
}
