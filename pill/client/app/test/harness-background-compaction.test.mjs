// Background auto-compact on a harness's page (Settings > Models > a harness, Slice B of the harness background
// compaction wave): whether it is on, read as the hub reads it (`HarnessSettings::effective_background_compaction`,
// pill/crates/hub/src/settings.rs), and the page's Behavior section, read from the file itself with no page and no
// hub. Behavior stands between the harness's Models and Installation, only where the hub's `harness.versions` says Pill
// can switch it; its one switch sends `harness.set` with `background_compaction` "true" or "false"; the page reads
// `harness.versions` once for Behavior and Installation alike, and never lays one harness's answer on another.
// Code mode (Wave CM-2, wiki architecture/harness-code-mode) is Behavior's second switch, read the same way
// (`codeModeOn`, `HarnessSettings::effective_code_mode`) and sent as `harness.set` with `code_mode` "true" or "false".

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const H = asEnglish(readFileSync(resolve(SRC, "settings/Harnesses.tsx"), "utf8"));
const M = asEnglish(readFileSync(resolve(SRC, "settings/authModel.ts"), "utf8"));
const A = await load("settings/authModel");

const ON = { supported: true, default: true };
const OFF_BY_DEFAULT = { supported: true, default: false };
const CANNOT = { supported: false, default: false };

// ---- backgroundCompactionOn: the hub's reading ---------------------------------------------------------------------

test("a harness that can: its default where the member said nothing", () => {
  assert.equal(A.backgroundCompactionOn({}, ON), true);
  assert.equal(A.backgroundCompactionOn({}, OFF_BY_DEFAULT), false);
  assert.equal(A.backgroundCompactionOn(undefined, ON), true);
  assert.equal(A.backgroundCompactionOn(null, OFF_BY_DEFAULT), false);
  assert.equal(A.backgroundCompactionOn({ "models.default": "claude-opus-5-5" }, ON), true);
});

test("the member's word wins, trimmed as the hub trims it", () => {
  assert.equal(A.backgroundCompactionOn({ background_compaction: "false" }, ON), false);
  assert.equal(A.backgroundCompactionOn({ background_compaction: "true" }, OFF_BY_DEFAULT), true);
  assert.equal(A.backgroundCompactionOn({ background_compaction: " true " }, OFF_BY_DEFAULT), true);
  assert.equal(A.backgroundCompactionOn({ background_compaction: "\tfalse\n" }, ON), false);
});

test("anything else is no word: the default stands (empty, other words, other cases, not a string)", () => {
  for (const said of ["", "   ", "maybe", "TRUE", "False", "1", "0", "yes", "on"]) {
    assert.equal(A.backgroundCompactionOn({ background_compaction: said }, ON), true, JSON.stringify(said));
    assert.equal(A.backgroundCompactionOn({ background_compaction: said }, OFF_BY_DEFAULT), false, JSON.stringify(said));
  }
  for (const said of [true, false, 1, 0, null, {}, ["false"]]) {
    assert.equal(A.backgroundCompactionOn({ background_compaction: said }, ON), true, JSON.stringify(said));
    assert.equal(A.backgroundCompactionOn({ background_compaction: said }, OFF_BY_DEFAULT), false, JSON.stringify(said));
  }
  assert.equal(A.backgroundCompactionOn("background_compaction=false", ON), true, "settings not an object");
});

test("never on where it cannot, whatever the row says; an older hub (no capability) is never on", () => {
  assert.equal(A.backgroundCompactionOn({ background_compaction: "true" }, CANNOT), false);
  assert.equal(A.backgroundCompactionOn({}, { supported: false, default: true }), false);
  assert.equal(A.backgroundCompactionOn({ background_compaction: "true" }, undefined), false);
  assert.equal(A.backgroundCompactionOn({}, undefined), false);
  assert.equal(A.backgroundCompactionOn({ background_compaction: "true" }, null), false);
});

test("the types: the capability is harness.versions' own, optional for an older hub", () => {
  assert.match(M, /export interface BackgroundCompactionCapability \{\s*supported: boolean;\s*default: boolean;\s*\}/);
  assert.match(M, /export interface HarnessVersions \{[^}]*background_compaction\?: BackgroundCompactionCapability;[^}]*\}/);
  assert.match(M, /export function backgroundCompactionOn\(settings: unknown, capability: BackgroundCompactionCapability \| undefined\): boolean/);
});

// ---- codeModeOn: Code Mode, read as the hub reads it (`HarnessSettings::effective_code_mode`) -----------------------

test("Code mode: a harness that can runs it by its default where the member said nothing", () => {
  assert.equal(A.codeModeOn({}, ON), true);
  assert.equal(A.codeModeOn(undefined, ON), true);
  assert.equal(A.codeModeOn(null, OFF_BY_DEFAULT), false);
  assert.equal(A.codeModeOn({ background_compaction: "false" }, ON), true, "the other switch's word is not this one's");
});

test("Code mode: the member's word wins, trimmed; anything else is no word", () => {
  assert.equal(A.codeModeOn({ code_mode: "false" }, ON), false);
  assert.equal(A.codeModeOn({ code_mode: "true" }, OFF_BY_DEFAULT), true);
  assert.equal(A.codeModeOn({ code_mode: " false\n" }, ON), false);
  for (const said of ["", "TRUE", "off", "0", true, false, 1, null, {}]) {
    assert.equal(A.codeModeOn({ code_mode: said }, ON), true, JSON.stringify(said));
    assert.equal(A.codeModeOn({ code_mode: said }, OFF_BY_DEFAULT), false, JSON.stringify(said));
  }
  assert.equal(A.backgroundCompactionOn({ code_mode: "false" }, ON), true, "Code mode's word is not background compaction's");
});

test("Code mode: never on where it cannot (Antigravity, Muse Code) or on an older hub", () => {
  assert.equal(A.codeModeOn({ code_mode: "true" }, CANNOT), false);
  assert.equal(A.codeModeOn({}, { supported: false, default: true }), false);
  assert.equal(A.codeModeOn({ code_mode: "true" }, undefined), false);
});

test("Code mode's types: harness.versions' own capability, beside background_compaction", () => {
  assert.match(M, /export interface CodeModeCapability \{\s*supported: boolean;\s*default: boolean;\s*\}/);
  assert.match(M, /export interface HarnessVersions \{[^}]*background_compaction\?: BackgroundCompactionCapability;\s*code_mode\?: CodeModeCapability;[^}]*\}/);
  assert.match(M, /export function codeModeOn\(settings: unknown, capability: CodeModeCapability \| undefined\): boolean/);
});

// ---- the page --------------------------------------------------------------------------------------------------------

/** The file from `from` up to `to`, each found once and in that order: a marker renamed or moved fails here, never
 * falls back to `slice(x, -1)` (the rest of the file) and lets an assertion pass on code outside the part it names. */
const cut = (from, to) => {
  const a = H.indexOf(from);
  const b = H.indexOf(to);
  assert.ok(a >= 0 && H.indexOf(from, a + 1) < 0, `start marker not found once: ${from}`);
  assert.ok(b > a && H.indexOf(to, b + 1) < 0, `end marker not found once after its start: ${to}`);
  return H.slice(a, b);
};
const page = cut("export function HarnessPage", "// ---- Behavior: the harness's own switches");
const behavior = cut("function BehaviorSection", "// ---- Installation, and a harness on each machine");
const installation = cut("function InstallationSection", "function MachineRow");
const head = cut("const [picked, setPicked]", "export function HarnessPage");

test("the page's order: Source, Usage, Models, Behavior, Installation, then Remove", () => {
  assert.ok(page && behavior && installation);
  assert.match(page, /<Sec title="Source"[\s\S]*?<Sec title="Usage"[\s\S]*?\{props\.models\}[\s\S]*?<Show when=\{installed\(\)\}>[\s\S]*?<BehaviorSection[\s\S]*?<InstallationSection[\s\S]*?<RemoveSection/);
});

test("Behavior only where the hub says Pill can switch one of its switches: nothing at all for Antigravity, Muse Code, or an older hub", () => {
  // Background auto-compact is an unfinished part of the app: the hub's own word on it (`features.ts`) comes first.
  assert.match(H, /const offersBackgroundCompaction = \(known: KnownVersions \| undefined\): boolean =>\s*hasFeature\("background_compaction"\) && known\?\.background_compaction\?\.supported === true;/);
  assert.match(page, /<Show when=\{offersBackgroundCompaction\(known\(\)\) \|\| known\(\)\?\.code_mode\?\.supported === true\}>\s*<BehaviorSection harness=\{runName\(\)\} row=\{props\.row!\} known=\{known\(\)\} \/>\s*<\/Show>/);
  // Inside Installed: a harness not added has no Behavior either.
  assert.match(page, /<Show when=\{installed\(\)\}>\s*\{\/\*[^*]*\*\/\}\s*<Show when=\{offersBackgroundCompaction\(known\(\)\) \|\| known\(\)\?\.code_mode\?\.supported === true\}>/);
  // Its one switch reads the capability too: unsupported never reads as on.
  assert.match(behavior, /backgroundCompactionOn\(props\.row\.settings, props\.known\?\.background_compaction\)/);
});

test("Behavior is the ledger's section: a row for each switch the hub says Pill can turn, each with its refusal; no card", () => {
  assert.match(behavior, /<Sec title="Behavior" id=\{id\} class="u-set-sec hx-beh">\s*<ul class="u-list" aria-labelledby=\{id\}>\s*<Show when=\{offersBackgroundCompaction\(props\.known\)\}>\s*<BehaviorSwitch[\s\S]*?\/>\s*<\/Show>\s*<Show when=\{props\.known\?\.code_mode\?\.supported === true\}>\s*<BehaviorSwitch[\s\S]*?\/>\s*<\/Show>\s*<\/ul>\s*<\/Sec>/);
  // One Toggle, drawn by each row: its label, its hint (where it has one), its refusal under it.
  assert.match(behavior, /<li>\s*<Toggle label=\{props\.label\} hint=\{props\.hint\} checked=\{checked\(\)\} disabled=\{busy\(\)\} busy=\{busy\(\)\} onChange=\{\(v\) => void toggle\(v\)\} \/>\s*<Why why=\{why\(\)\} \/>\s*<\/li>/);
  assert.equal((behavior.match(/<Toggle [\s\S]*?\/>/g) ?? []).length, 1);
  assert.equal((behavior.match(/<BehaviorSwitch\b/g) ?? []).length, 2);
  assert.doesNotMatch(behavior, /u-panel|class="card|acx-card|u-set-note|u-set-lead/);
});

test("Background auto-compact: its label, no hint under it, read as the hub reads it", () => {
  const row = behavior.match(/<BehaviorSwitch[^>]*?setting="background_compaction"[\s\S]*?\/>/)?.[0] ?? "";
  assert.ok(row, "the background compaction row");
  assert.match(row, /label="Background auto-compact"/);
  assert.doesNotMatch(row, /\bhint=/);
  assert.match(row, /on=\{\(\) => backgroundCompactionOn\(props\.row\.settings, props\.known\?\.background_compaction\)\}/);
});

test("Code mode: its label and its one line, read as the hub reads it, only where the hub says Pill can switch it", () => {
  const row = behavior.match(/<BehaviorSwitch[^>]*?setting="code_mode"[\s\S]*?\/>/)?.[0] ?? "";
  assert.ok(row, "the code mode row");
  assert.match(row, /label="Code mode"/);
  assert.match(row, /hint="Runs several actions in one go\."/);
  assert.match(row, /on=\{\(\) => codeModeOn\(props\.row\.settings, props\.known\?\.code_mode\)\}/);
  assert.match(H, /import \{ backgroundCompactionOn, codeModeOn \} from "\.\/authModel";/);
});

test("each switch sends harness.set with its own setting \"true\" or \"false\", on the harness's own name", () => {
  assert.match(behavior, /act\("harness\.set", \{ harness, settings: \{ \[setting\]: next \? "true" : "false" \} \}\)/);
  assert.match(behavior, /setting: "background_compaction" \| "code_mode";/);
  assert.match(behavior, /const setting = props\.setting;/);
  assert.match(behavior, /const harness = props\.harness;/);
  assert.match(page, /const runName = \(\) => str\(props\.row\?\.name\) \|\| props\.harness;/);
});

test("the tap shows at once and is safe to race: one change at a time, and the row's word back on agreement, its own word moving, a refusal or another harness", () => {
  assert.match(behavior, /const \[pending, setPending\] = createSignal<boolean \| null>\(null/);
  assert.match(behavior, /const checked = \(\) => pending\(\) \?\? serverOn\(\);/);
  assert.match(behavior, /if \(sending \|\| busy\(\) \|\| next === checked\(\)\) return;\s*sending = true;\s*setPending\(next\);/);
  assert.match(behavior, /if \(!ok \|\| harness !== props\.harness\) return void setPending\(null\);/);
  assert.match(behavior, /\(\) => pending\(\) !== null && serverOn\(\) === pending\(\),/);
  // Each switch keys on its own word (never the row's rev, which the other switch moves too) and on the harness, both
  // memos, so a row update for the other switch never takes this one's tap back (Review 1 M3).
  assert.match(behavior, /const word = createMemo\(\(\) => settingWord\(props\.row\.settings, props\.setting\)\);/);
  assert.match(behavior, /createEffect\(word, \(w\) => \{\s*if \(tookWord === null \|\| w === tookWord\) return;/);
  assert.match(behavior, /const harnessKey = createMemo\(\(\) => props\.harness\);\s*createEffect\(harnessKey, \(\) => \{\s*tookWord = null;\s*setPending\(null\);/);
  assert.match(behavior, /const sentWord = word\(\);/);
  assert.match(behavior, /if \(word\(\) !== sentWord\) return void setPending\(null\);\s*tookWord = sentWord;/);
  assert.doesNotMatch(behavior, /props\.row\.rev/);
  assert.match(behavior, /finally \{\s*sending = false;\s*\}/);
});

test("harness.versions is read once, by the page, only while installed, in the order asked and for the harness asked", () => {
  assert.equal((H.match(/"harness\.versions"/g) ?? []).length, 1);
  assert.match(page, /\.read<\{ harnesses\?: KnownVersions\[\] \}>\("harness\.versions", \{\}\)/);
  assert.match(page, /\(\) => \(installed\(\) \? `\$\{runName\(\)\}:\$\{str\(props\.row\?\.version\)\}:\$\{str\(props\.row\?\.state\)\}:\$\{str\(props\.row\?\.rev\)\}` : ""\)/);
  assert.match(page, /const seq = \+\+versionsAsked;/);
  assert.match(page, /if \(seq !== versionsAsked\) return;/);
  // An answer for one harness is never shown on another's page.
  assert.match(page, /const name = runName\(\)\.toLowerCase\(\);\s*const k = versionsSeen\(\)\[name\];\s*return k && str\(k\.harness\)\.toLowerCase\(\) === name \? k : undefined;/);
  assert.match(page, /<InstallationSection harness=\{runName\(\)\} label=\{props\.label\} go=\{props\.go\} known=\{known\(\)\} \/>/);
});

test("the last answer is kept by harness at module scope, as `picked` is: a page opened again draws Behavior at once", () => {
  // Beside `picked`, outside the page: it outlives the page, so a visit again starts from the last answer.
  assert.match(head, /const \[versionsSeen, setVersionsSeen\] = createSignal<Record<string, KnownVersions>>\(\{\}, \{ ownedWrite: true \}\);/);
  assert.doesNotMatch(page, /createSignal<KnownVersions/, "a page-local answer would start empty on every visit");
  // This visit's answer takes the last one's place, under the harness asked for; no entry for it any more, none kept.
  assert.match(page, /const entry = \(got\.harnesses \?\? \[\]\)\.find\(\(h\) => str\(h\.harness\)\.toLowerCase\(\) === harness\);\s*setVersionsSeen\(\(all\) => \{\s*const next = \{ \.\.\.all \};\s*if \(entry\) next\[harness\] = entry;\s*else delete next\[harness\];\s*return next;\s*\}\);/);
  // Still read on every visit: the effect runs on mount, the cache only draws until it answers.
  assert.match(page, /if \(seq !== versionsAsked\) return;\s*const entry =/);
});

test("Installation reads the page's answer and keeps everything it did", () => {
  assert.doesNotMatch(installation, /"harness\.versions"|setKnown|\.read</);
  assert.match(installation, /known: KnownVersions \| undefined \}\): JSX\.Element/);
  assert.match(installation, /const known = \(\) => props\.known;/);
  assert.match(installation, /const n = known\(\)\?\.nodes;/);
  // #25848: no Version select above the machines.
  assert.doesNotMatch(installation, /versionOptions|harness\.set_version|<Select/);
});

test("Settings' search finds a harness's page by background auto-compact, compaction and code mode", () => {
  const idx = cut("export function modelsIndex", "export function harnessFault");
  const words = idx.match(/harnessLabels\(\)\.map\(\(h\) => \(\{ name: h\.label, path: \[h\.name\], words: `([^`]+)` \}\)\)/)?.[1] ?? "";
  for (const w of ["background", "auto-compact", "compaction", "code", "mode", "script", "behavior", "version", "remove"]) assert.ok(words.split(" ").includes(w), w);
});
