// Settings → a harness's Models: no two rows read the same. Meta's list once named `muse-wonder-full-1.0-contributor`
// `muse-wonder-1.0-contributor`, the name of another model it lists, and two rows showed alike. A display name another
// row shows too, or that is another row's name or ID (trimmed, case aside), gives way to the row's own name; distinct
// display names stand, and hovering a row whose label is not its name says its name (and its ID, where that differs).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const A = await load("settings/authModel");
const AUTH = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../src/settings/Auth.tsx"), "utf8");

const labels = (models) => Object.fromEntries(A.modelLabels(models));

test("a display name that is another model's name falls back to each one's own name", () => {
  assert.deepEqual(
    labels([
      { name: "muse-wonder-1.0-contributor", display_name: null },
      { name: "muse-wonder-full-1.0-contributor", display_name: "muse-wonder-1.0-contributor" },
    ]),
    { "muse-wonder-1.0-contributor": "muse-wonder-1.0-contributor", "muse-wonder-full-1.0-contributor": "muse-wonder-full-1.0-contributor" },
  );
});

test("a display name two models share, case and spaces aside, names neither", () => {
  assert.deepEqual(
    labels([
      { name: "muse-spark-1.5", display_name: "Muse Spark" },
      { name: "muse-spark-1.5-preview", display_name: " muse spark " },
      { name: "muse-ember-2.0", display_name: "MUSE-WONDER-1.0" },
      { name: "muse-wonder-1.0" },
    ]),
    { "muse-spark-1.5": "muse-spark-1.5", "muse-spark-1.5-preview": "muse-spark-1.5-preview", "muse-ember-2.0": "muse-ember-2.0", "muse-wonder-1.0": "muse-wonder-1.0" },
  );
});

test("a display name that is another row's name or ID gives way, though that row shows a display name of its own", () => {
  assert.deepEqual(
    labels([
      { name: "x", display_name: "Shared" },
      { name: "y", display_name: "shared" },
      { name: "z", display_name: "x" },
    ]),
    { x: "x", y: "y", z: "z" },
  );
  assert.deepEqual(
    labels([
      { name: "a", display_name: "Pretty A" },
      { name: "b", display_name: "a" },
    ]),
    { a: "Pretty A", b: "b" },
  );
  assert.deepEqual(
    labels([
      { name: "muse-wonder-1.0-contributor", id: "muse-wonder-1.0-contributor", display_name: "Muse Wonder 1.0 Contributor" },
      { name: "muse-wonder-full-1.0-contributor", id: "muse-wonder-full-1.0-contributor", display_name: "muse-wonder-1.0-contributor" },
      { name: "mine", id: "vendor/my-model-x", display_name: "Mine" },
      { name: "theirs", display_name: "VENDOR/MY-MODEL-X" },
    ]),
    {
      "muse-wonder-1.0-contributor": "Muse Wonder 1.0 Contributor",
      "muse-wonder-full-1.0-contributor": "muse-wonder-full-1.0-contributor",
      mine: "Mine",
      theirs: "theirs",
    },
  );
});

test("distinct display names stand, and an empty one reads as the name", () => {
  assert.deepEqual(
    labels([
      { name: "claude-opus-5-5", display_name: "Claude Opus 5.5" },
      { name: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" },
      { name: "plain", display_name: "  " },
      { name: "none" },
    ]),
    { "claude-opus-5-5": "Claude Opus 5.5", "claude-haiku-5-5": "Claude Haiku 5.5", plain: "plain", none: "none" },
  );
  assert.equal(A.modelLabels([]).size, 0);
});

test("ModelsPanel labels its rows by modelLabels, and a row's title says its name (and ID) where the label is not it, else its ID", () => {
  assert.match(AUTH, /const labels = createMemo\(\(\) => modelLabels\(cat\(\)\.models\)\);/);
  assert.match(AUTH, /const label = \(\) => labels\(\)\.get\(m\(\)\.name\) \?\? m\(\)\.name;/);
  assert.ok(AUTH.includes("title={label() !== m().name ? (m().id !== m().name ? `${m().name} (${m().id})` : m().name) : m().id !== m().name ? m().id : undefined}"));
  assert.doesNotMatch(AUTH, /m\(\)\.display_name \|\| m\(\)\.name/, "no row reads its display name past the dedup");
});
