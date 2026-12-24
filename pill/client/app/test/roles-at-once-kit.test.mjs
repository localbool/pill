// The Roles page draws each role's At once with the shared kit stepper (kit/AtOnceStepper.tsx), the one New project
// uses, rather than a copy of its own. Structure only: what the stepper does (a held step, a tap, a click with no
// pointer, a role above 999) is tried against a real hub in roles.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const source = (p) => readFileSync(resolve(SRC, p), "utf8");

test("Roles draws its At once with the kit stepper, not a number input of its own", () => {
  const roles = source("roles/Roles.tsx");
  assert.match(roles, /import\s*\{[^}]*\bAtOnceStepper\b[^}]*\}\s*from\s*["']\.\.\/kit\/AtOnceStepper["']/);
  assert.match(roles, /<AtOnceStepper\b/);
  assert.doesNotMatch(roles, /@ui-sdk\/solid\/number-input/);
  assert.doesNotMatch(roles, /<NumberInput\w*\b/);
});

test("the layout lint measures the Roles steps by the kit's classes", () => {
  const lint = readFileSync(resolve(SRC, "../test/layout-lint.mjs"), "utf8");
  assert.ok(lint.includes(".rl-ao .nst-b"));
  assert.ok(!lint.includes("'.rl-st'"));
});
