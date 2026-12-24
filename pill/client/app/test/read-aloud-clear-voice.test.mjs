// Settings, Read aloud: choosing "Device default" lets a chosen voice go. The record (and the device's copy,
// `sync/src/predict.ts`) reads a `null` voice as "keep the one held" and a blank one as "let it go", so the page sends
// "" for "Device default" (`src/settings/readAloudArgs.ts`). Pure: no page, no hub. Every surface (desktop, iPad,
// PWA, the phone apps) draws this one Settings page, so this one path is the only voice-clear path.
//
//   node --test test/read-aloud-clear-voice.test.mjs      (in pill/client/app, after `npm ci`)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const A = await load("settings/readAloudArgs");
const PR = await load("../../sync/src/predict");

const AVA = { voice: "Ava", rate: 1.25, listen_after: false };
const DEFAULT = { voice: null, rate: 1, listen_after: true };

/** The workspace row once the device's copy has drawn `args` over `row`: the same row when it draws nothing. */
const drawn = (row, args) => {
  const ctx = { id: "cmd_1", member: "mem_1", now: 1_800_000_000_000, get: (k, key) => (k === "workspace" && key === "workspace" ? row : undefined), all: () => [] };
  const edits = PR.PREDICT["workspace.set_read_aloud"](args, ctx);
  return edits.length ? edits[0].row : row;
};

test('"Device default" is sent as an empty voice, never null', () => {
  assert.deepEqual(A.readAloudArgs(AVA, { voice: null }), { voice: "", rate: 1.25, listen_after: false });
  assert.deepEqual(A.readAloudArgs(AVA, { voice: "" }), { voice: "", rate: 1.25, listen_after: false });
});

test("a chosen voice is sent by name, and kept when the pace or listening changes", () => {
  assert.deepEqual(A.readAloudArgs(DEFAULT, { voice: "Samantha" }), { voice: "Samantha", rate: 1, listen_after: true });
  assert.deepEqual(A.readAloudArgs(AVA, { rate: 1.5 }), { voice: "Ava", rate: 1.5, listen_after: false });
  assert.deepEqual(A.readAloudArgs(AVA, { listen_after: true }), { voice: "Ava", rate: 1.25, listen_after: true });
  // With no voice held, a pace change sends "" and so leaves none.
  assert.deepEqual(A.readAloudArgs(DEFAULT, { rate: 0.8 }), { voice: "", rate: 0.8, listen_after: true });
});

test('choosing "Device default" after a voice lets the voice go, as the record reads it', () => {
  const held = { read_aloud: { voice: "Ava", rate: 1.25, listen_after: false } };
  const after = drawn(held, A.readAloudArgs(AVA, { voice: null }));
  assert.deepEqual(after.read_aloud, { rate: 1.25, listen_after: false }, "the voice is gone; pace and listening kept");
  // The bug: `null` keeps the voice held, so the old args drew nothing at all.
  assert.equal(drawn(held, { voice: null, rate: 1.25, listen_after: false }), held, "null keeps the voice: nothing drawn");
  // Choosing it again, with nothing held, draws nothing.
  assert.equal(drawn(after, A.readAloudArgs({ ...AVA, voice: null }, { voice: null })), after);
});

test("the Read aloud page saves through readAloudArgs, and never sends a null voice", () => {
  const page = readFileSync(resolve(SRC, "settings/ReadAloud.tsx"), "utf8");
  assert.match(page, /act\.act\("workspace\.set_read_aloud",\s*\{\s*\.\.\.readAloudArgs\(now\(\),\s*patch\)\s*\}\)/);
  assert.doesNotMatch(page, /voice:\s*next\.voice\s*\|\|\s*null/);
});
