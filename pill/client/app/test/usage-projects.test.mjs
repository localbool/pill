// The usage screen's project keys, with no page: a deleted project is named
// as one, never by its id, and a share card shows real projects alone, never
// a compartment's work outside projects (which would name the compartment).

import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./ts.mjs";

const { isProjectKey, projectWords } = await load("usage/projects");

const projects = [{ id: "prj_01JD0000000000000000000001", name: "Spring launch" }];
const compartments = [{ id: "cmp_01JD0000000000000000000001", name: "Client A" }];

test("a project key is named in words, never by its id", () => {
  assert.equal(projectWords("prj_01JD0000000000000000000001", projects, compartments), "Spring launch");
  assert.equal(projectWords("prj_01JD0000000000000000000009", projects, compartments), "Deleted project");
  assert.equal(projectWords("compartment:cmp_01JD0000000000000000000001", projects, compartments), "Client A, Personal & Home");
  assert.equal(projectWords("compartment:cmp_01JD0000000000000000000009", projects, compartments), "Personal & Home");
  assert.equal(projectWords("", projects, compartments), "No project");
});

test("a share card's projects are real projects alone", () => {
  const keys = ["prj_01JD0000000000000000000001", "", "compartment:cmp_01JD0000000000000000000001", "prj_01JD0000000000000000000009", "Hub"];
  const shown = keys.filter(isProjectKey).map((k) => projectWords(k, projects, compartments));
  assert.deepEqual(shown, ["Spring launch", "Deleted project", "Hub"]);
  assert.ok(!shown.some((s) => s.includes("Client A")), "a compartment's name on a share card");
});
