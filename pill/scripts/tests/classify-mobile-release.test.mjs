// What of a release's changes needs a new mobile app (pill/scripts/classify-mobile-release.mjs), over names alone and over
// commits of a repository made here.
//
//   node --test pill/scripts/tests/classify-mobile-release.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { classify } from "../classify-mobile-release.mjs";

const ROOT = resolve(import.meta.dirname, "../../..");
const TOOL = join(ROOT, "pill/scripts/classify-mobile-release.mjs");
const COMPAT = "pill/mobile/ota-compat.json";
const CONTRACT = "pill/mobile/bridge-contract.json";
const SHELLS = "pill/mobile/native-shells.json";
const cli = (args, input = "") => spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8", input });

const NATIVE = [
  "pill/mobile/ios/PillNativePlugin/PillNativePlugin.swift",
  "pill/mobile/ios/project.yml",
  "pill/mobile/ios/App/App/Info.plist",
  "pill/mobile/ios/README.md",
  "pill/mobile/android/app/build.gradle.kts",
  "pill/mobile/android/app/src/main/AndroidManifest.xml",
  "pill/mobile/capacitor.config.ts",
  "pill/mobile/package.json",
  "pill/mobile/package-lock.json",
  "pill/mobile/share-brand/pill-dev-mascot.svg",
  "pill/mobile/widgets-brand/pill-dev-mascot.svg",
  // What draws an app's art, though what it drew is counted too.
  "pill/mobile/scripts/gen-icons.py",
  "pill/mobile/scripts/gen-share-assets.mjs",
  "pill/mobile/scripts/gen-widget-assets.mjs",
  "pill/mobile/scripts/sprite-glyph.mjs",
  "pill/crates/release/keys/root.json",
  "pill/crates/release/keys/redpill-root.json",
  // How an app is built, and what is not known.
  "pill/mobile/scripts/build-ios-ipa.sh",
  "pill/mobile/scripts/build-android.sh",
  "pill/mobile/scripts/android-version.sh",
  "pill/mobile/scripts/sync-web.mjs",
  "pill/mobile/something-new/file.bin",
  "pill/mobile/something-new.json",
  "pill/mobile/scripts/tool.py",
  "pill/mobile/docs.sh",
];
const STAYS_OUT = [
  "pill/mobile/README.md",
  "pill/mobile/.gitignore",
  "pill/mobile/docs/fdroid.md",
  "pill/mobile/test-vectors/ota-verify-vectors.json",
  "pill/mobile/scripts/ota-contract.test.mjs",
  "pill/mobile/scripts/gen-push-vectors.mjs",
  "pill/mobile/scripts/gen-ota-zip-vectors.py",
  "pill/mobile/scripts/boat-mobile-check.sh",
  "pill/mobile/scripts/swift-source.mjs",
  "pill/mobile/scripts/kotlin-source.mjs",
  // The F-Droid repository's site and tools, which take a built app as it is.
  "pill/mobile/fdroid/index.html.tmpl",
  "pill/mobile/fdroid/render-site.mjs",
  "pill/mobile/fdroid/repo.py",
  "pill/mobile/scripts/publish-fdroid-repo.sh",
  "pill/crates/release/src/manifest.rs",
  "pill/crates/release/keys/README.md",
  "pill/crates/hub/src/main.rs",
  "pill/scripts/pill-redpill-release",
  "assets/brand/icon-system/README.md",
  "README.md",
];

test("each native path needs a new app, one by one and among the rest", () => {
  for (const path of NATIVE) {
    for (const files of [[path], [...STAYS_OUT, "pill/client/app/src/main.tsx", path]]) {
      const c = classify(files);
      assert.equal(c.classification, "native_required", path);
      assert.deepEqual(c.changed_native_paths, [path]);
      assert.deepEqual([c.native_required, c.ota_bundle_required, c.foss_store_update_required], [true, true, true], path);
      assert.deepEqual(c.recommended_actions, { redpill_ota_bundle: true, redpill_dogfood_native_binary: true, stable_ota_bundle: true, stable_store_native_binary: true, stable_foss_apk: true });
      assert.ok(c.reasons.some((r) => r.startsWith(`${path}: `)));
    }
  }
});

test("the web UI alone is an update, and a new app for foss alone", () => {
  for (const path of ["pill/client/app/src/main.tsx", "pill/client/app/index.html", "pill/client/sync/src/client.ts", "pill/changelog/redpill.json", "pill/docs/plugins/channel.md"]) {
    const c = classify([path, ...STAYS_OUT]);
    assert.equal(c.classification, "ota_only", path);
    assert.deepEqual(c.changed_web_paths, [path]);
    assert.deepEqual(c.changed_native_paths, []);
    assert.deepEqual([c.native_required, c.ota_bundle_required, c.foss_store_update_required], [false, true, true]);
    assert.deepEqual(c.recommended_actions, { redpill_ota_bundle: true, redpill_dogfood_native_binary: false, stable_ota_bundle: true, stable_store_native_binary: false, stable_foss_apk: true });
  }
});

test("the web client's own inputs outside its folder are the ones it takes in", () => {
  // One more `?raw` import or changelog read in the client, and the list here is short of it.
  const read = (p) => readFileSync(join(ROOT, p), "utf8");
  const src = join(ROOT, "pill/client/app/src");
  const taken = readdirSync(src, { recursive: true }).filter((f) => /\.tsx?$/.test(f)).flatMap((f) =>
    [...readFileSync(join(src, f), "utf8").matchAll(/from "((?:\.\.\/)+(?:docs|changelog|plugins|providers|harnesses|packaging|crates)\/[^"?]+)/g)].map((m) => relative(ROOT, resolve(src, dirname(f), m[1]))));
  const inputs = [...new Set(taken)].filter((p) => !p.startsWith("pill/client/"));
  assert.ok(inputs.length >= 3, inputs.join());
  assert.match(read("pill/client/app/vite.config.ts"), /\.\.\/\.\.\/changelog\/\$\{channel\}\.json/);
  for (const path of [...inputs, "pill/changelog/stable.json"]) assert.equal(classify([path]).classification, "ota_only", path);
});

test("neither is no change for the apps", () => {
  for (const files of [STAYS_OUT, []]) {
    const c = classify(files);
    assert.equal(c.classification, "no_mobile_changes");
    assert.deepEqual([c.native_required, c.ota_bundle_required, c.foss_store_update_required], [false, false, false]);
    assert.deepEqual([c.changed_native_paths, c.changed_web_paths], [[], []]);
    assert.equal(c.recommended_actions.redpill_ota_bundle, true, "the bundle goes with every release");
    assert.equal(c.recommended_actions.stable_foss_apk, false);
  }
});

test("a registry known by its name alone counts as native", () => {
  for (const path of [COMPAT, CONTRACT, SHELLS]) assert.equal(classify([path]).classification, "native_required", path);
});

test("--files-stdin reads names, and prints the schema", () => {
  const r = cli(["--files-stdin", "--json"], "pill/client/app/src/main.tsx\r\n\npill/crates/hub/src/main.rs\n");
  assert.equal(r.status, 0, r.stderr);
  const c = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(c), ["base", "head", "classification", "native_required", "ota_bundle_required", "foss_store_update_required", "min_native_version", "current_native_version", "reasons", "changed_native_paths", "changed_web_paths", "recommended_actions"]);
  const said = JSON.parse(readFileSync(join(ROOT, COMPAT), "utf8"));
  assert.deepEqual([c.base, c.head, c.classification, c.min_native_version, c.current_native_version], [null, null, "ota_only", said.min_native_version, said.current_native_version]);
  assert.match(cli(["--files-stdin"], "pill/mobile/ios/project.yml\n").stdout, /^mobile_native_changed=true: a new native app is needed\n  - pill\/mobile\/ios\/project\.yml: the iOS app\n/);
  assert.match(cli(["--files-stdin"], "README.md\n").stdout, /^mobile_native_changed=false: nothing changed/);
  assert.match(cli(["--files-stdin"], Array.from({ length: 30 }, (_, i) => `pill/mobile/ios/${i}.swift\n`).join("")).stdout, /  - and 10 more \(--json lists them all\)\n$/);
});

test("a path is the same however it is written, and one that is none is no answer", (t) => {
  for (const path of ["./pill/mobile/ios/a.swift", "pill/client/../mobile/ios/a.swift", "pill//mobile/./ios/a.swift"]) {
    assert.deepEqual(classify([path, "pill/mobile/ios/a.swift"]).changed_native_paths, ["pill/mobile/ios/a.swift"], path);
    assert.equal(JSON.parse(cli(["--files-stdin", "--json"], `${path}\n`).stdout).classification, "native_required", path);
  }
  for (const [path, why] of [["../pill/mobile/ios/a.swift", /is no path in the repository/], ["/pill/mobile/ios/a.swift", /is no path/], ["pill/../..", /is no path/], ['"pill/mobile/ios/\\303\\251.swift"', /is in quotes/]]) {
    const r = cli(["--files-stdin", "--json"], `README.md\n${path}\n`);
    assert.deepEqual([r.status, r.stdout], [2, ""], path);
    assert.match(r.stderr, why);
  }
  // A checkout that does not say its versions: null, never left out.
  const root = mkdtempSync(join(tmpdir(), "pill-classify-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const text of [null, "{}", "{"]) {
    if (text !== null) {
      mkdirSync(join(root, "pill/mobile"), { recursive: true });
      writeFileSync(join(root, COMPAT), text);
    }
    const c = JSON.parse(cli(["--repo", root, "--files-stdin", "--json"], "README.md\n").stdout);
    assert.deepEqual([c.min_native_version, c.current_native_version], [null, null], text);
  }
});

const METHOD = { platforms: ["ios", "android"], introduced_in: "1.0.2", fallback_safe: true, required_args: [] };
const compat = (min = "1.0.2", current = min, notes = "") => JSON.stringify({ schema_version: 1, min_native_version: min, current_native_version: current, notes });
const contract = (methods = {}, events = {}) => JSON.stringify({ schema_version: 1, plugin: "PillNative", methods: { vaultGet: METHOD, ...methods }, events: { resume: { platforms: ["ios"], introduced_in: "1.0.2", fallback_safe: true }, ...events } });

/** A repository with both registries; `commit(files)` writes them (null deletes one) and gives the commit. */
function repo(t) {
  const root = mkdtempSync(join(tmpdir(), "pill-classify-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", root, "-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  const commit = (files = {}) => {
    for (const [path, text] of Object.entries(files)) {
      if (text === null) rmSync(join(root, path));
      else {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      }
    }
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "x");
    return git("rev-parse", "HEAD");
  };
  const base = commit({ [COMPAT]: compat(), [CONTRACT]: contract(), "pill/mobile/ios/a.swift": "a\n", "pill/client/app/src/main.tsx": "a\n" });
  const between = (from, to) => {
    const r = cli(["--repo", root, "--base", from, "--head", to, "--json"]);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  return { root, git, commit, base, between, since: (files) => between(base, commit(files)) };
}

test("between commits: the paths that differ, whole hashes, and head's versions", (t) => {
  const r = repo(t);
  const head = r.commit({ "pill/client/app/src/main.tsx": "b\n" });
  const c = r.between("HEAD~1", "HEAD");
  assert.deepEqual([c.base, c.head, c.classification, c.min_native_version], [r.base, head, "ota_only", "1.0.2"]);
  assert.equal(r.between(r.base, r.base).classification, "no_mobile_changes");
  // There and back between the two is no change.
  r.commit({ "pill/mobile/ios/a.swift": "b\n" });
  assert.equal(r.between(r.base, "HEAD").classification, "native_required");
  r.commit({ "pill/mobile/ios/a.swift": "a\n" });
  assert.equal(r.between(r.base, "HEAD").classification, "ota_only");
});

test("a file moved out of an app, deleted from it, or oddly named still counts", (t) => {
  const moved = repo(t);
  mkdirSync(join(moved.root, "pill/crates"), { recursive: true });
  renameSync(join(moved.root, "pill/mobile/ios/a.swift"), join(moved.root, "pill/crates/a.swift"));
  assert.deepEqual(moved.since({}).changed_native_paths, ["pill/mobile/ios/a.swift"]);
  assert.equal(repo(t).since({ "pill/mobile/ios/a.swift": null }).classification, "native_required");
  const odd = 'pill/mobile/ios/é "q"\n.swift';
  assert.deepEqual(repo(t).since({ [odd]: "x" }).changed_native_paths, [odd]);
});

test("ota-compat.json: a version that rises needs a new app; words, or a floor let down, do not", (t) => {
  for (const [text, want, why] of [
    [compat("1.0.3"), "native_required", /min_native_version rises from 1\.0\.2 to 1\.0\.3, current_native_version rises from 1\.0\.2 to 1\.0\.3/],
    [compat("1.0.2", "1.0.10"), "native_required", /: current_native_version rises from 1\.0\.2 to 1\.0\.10/],
    [compat("1.0.2", "1.0.2", "other words"), "no_mobile_changes", /nothing/],
    [compat("1.0.1", "1.0.2"), "no_mobile_changes", /nothing/],
    ["{", "native_required", /not valid, in head/],
    [compat("1.0"), "native_required", /not valid, in head/],
    [null, "native_required", /not there, or not valid, in head/],
  ]) {
    const c = repo(t).since({ [COMPAT]: text });
    assert.equal(c.classification, want, text);
    assert.match(c.reasons.join("\n"), why);
  }
  const r = repo(t);
  const without = r.commit({ [COMPAT]: null, [CONTRACT]: null });
  const c = r.between(without, r.commit({ [COMPAT]: compat(), [CONTRACT]: contract() }));
  assert.deepEqual(c.changed_native_paths, [CONTRACT, COMPAT], "nothing to compare it to");
});

test("bridge-contract.json: a method or an event added, changed or removed needs a new app; its layout does not", (t) => {
  const later = { ...METHOD, introduced_in: "1.0.3" };
  for (const [text, want, why] of [
    [contract({ newThing: later }), "native_required", /: method newThing added/],
    [contract({}, { newEvent: { platforms: ["ios"], introduced_in: "1.0.3", fallback_safe: true } }), "native_required", /: event newEvent added/],
    [contract({ vaultGet: { ...METHOD, required_args: ["key"] } }), "native_required", /: method vaultGet changed/],
    [JSON.stringify({ ...JSON.parse(contract()), methods: { other: later } }), "native_required", /method vaultGet removed, method other added/],
    [JSON.stringify(JSON.parse(contract()), null, 4), "no_mobile_changes", /nothing/],
    ["[]", "native_required", /not valid, in head/],
  ]) {
    const c = repo(t).since({ [CONTRACT]: text });
    assert.equal(c.classification, want, text);
    assert.match(c.reasons.join("\n"), why);
    assert.doesNotMatch(c.reasons.join("\n"), /is new since base/);
  }
});

test("a new method said to be in an app already out is pointed at", (t) => {
  const c = repo(t).since({ [CONTRACT]: contract({ newThing: METHOD }) });
  assert.match(c.reasons.join("\n"), /newThing is new since base on ios, yet says introduced_in 1\.0\.2, a version base's app already had \(1\.0\.2\)/);
  // One the other app has had, and one with a version for each.
  const r = repo(t);
  const one = r.commit({ [CONTRACT]: contract({ one: { ...METHOD, platforms: ["android"] } }) });
  const both = (introduced_in) => r.between(one, r.commit({ [CONTRACT]: contract({ one: { ...METHOD, introduced_in } }) })).reasons.join("\n");
  assert.match(both("1.0.2"), /one is new since base on ios, yet says introduced_in 1\.0\.2/);
  assert.doesNotMatch(both("1.0.2"), /on android/);
  assert.doesNotMatch(both({ ios: "1.0.3", android: "1.0.2" }), /is new since base/);
  assert.match(both({ ios: "1.0.1", android: "1.0.2" }), /on ios, yet says introduced_in 1\.0\.1/);
});

test("what looks wrong is said first, however much else changed", (t) => {
  const r = repo(t);
  const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`pill/mobile/android/${i}.kt`, "x"]));
  const head = r.commit({ ...many, [CONTRACT]: contract({ newThing: METHOD }) });
  const said = cli(["--repo", r.root, "--base", r.base, "--head", head]).stdout.split("\n");
  assert.match(said[0], /^mobile_native_changed=true/);
  assert.match(said[1], /newThing is new since base on ios/);
  assert.match(said[2], /newThing is new since base on android/);
  assert.match(said.at(-2), /and \d+ more/);
});

test("the apps that are out are held to what base says of them", (t) => {
  const shells = (list) => JSON.stringify({ schema_version: 1, shells: list });
  const r = repo(t);
  const base = r.commit({ [SHELLS]: shells({ "1.0.2": { ios: 1 } }) });
  const added = r.between(r.base, base);
  assert.deepEqual([added.classification, added.reasons], ["no_mobile_changes", ["nothing of the apps or their web UI changed"]], "written down, and no app changed");
  const since = (files) => r.between(base, r.commit(files)).reasons.join("\n");
  assert.match(since({ [SHELLS]: shells({ "1.0.2": { ios: 2 } }) }), /native-shells\.json: 1\.0\.2 is not as base has it/);
  assert.match(since({ [SHELLS]: shells({}) }), /1\.0\.2 is not as base has it/);
  // The next version begun: the last is kept, or said not to be.
  assert.doesNotMatch(since({ [SHELLS]: shells({ "1.0.2": { ios: 1 } }), [COMPAT]: compat("1.0.2", "1.0.3") }), /native-shells/);
  assert.match(repo(t).since({ [COMPAT]: compat("1.0.2", "1.0.3") }).reasons[0], /native-shells\.json: no 1\.0\.2, which base's app was at/);
});

test("what cannot be worked out is no answer", (t) => {
  const r = repo(t);
  for (const [args, why] of [
    [["--repo", r.root, "--base", "nope", "--head", "HEAD"], /nope is no commit/],
    [["--repo", r.root, "--base", "0".repeat(40), "--head", "HEAD"], /is no commit/],
    [["--repo", r.root, "--base", "--output=x", "--head", "HEAD"], /--base needs a value/],
    [["--base", "HEAD"], /--base and --head, or --files-stdin/],
    [["--base"], /--base needs a value/],
    [["--base", "", "--head", "HEAD"], /--base needs a value/],
    [["--what"], /unknown argument --what/],
  ]) {
    const got = cli([...args, "--json"]);
    assert.deepEqual([got.status, got.stdout], [2, ""], args.join(" "));
    assert.match(got.stderr, why);
  }
});
