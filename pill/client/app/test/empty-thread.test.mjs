// A thread made with no first message (a project's task thread Hive made with `thread_create`, read here, not
// messaged): once its window is read in, empty, it shows its owner and role like any new thread, never a bare page
// that reads as loading forever. While it is still read in, the wait says so in words, though it has no last line.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const { deskState, emptyThread } = await load("thread/deskState", { "../shell/refusals": "const plainWords = (r, f) => String(r || f);" });

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const READ = { loading: false, more: false };
const facts = (over = {}) => ({ row: true, running: false, queued: false, turns: 0, ask: false, window: READ, ...over });

test("a never-run thread, read in and empty, is new: the Desk draws its intro", () => {
  assert.equal(emptyThread(facts()), true);
  // The probe's case: asleep, last_seq 0, a task thread that takes no messages. Nothing about taking messages enters.
  assert.equal(deskState("idle", emptyThread(facts())), "new");
  assert.equal(deskState("spawn", emptyThread(facts())), "new");
});

test("not new while anything says otherwise", () => {
  assert.equal(emptyThread(facts({ row: false })), false, "no row yet");
  assert.equal(emptyThread(facts({ running: true })), false, "its first turn runs");
  assert.equal(emptyThread(facts({ queued: true })), false, "its first turn waits for a slot");
  assert.equal(emptyThread(facts({ turns: 1 })), false, "something was said");
  assert.equal(emptyThread(facts({ ask: true })), false, "the ask it was opened from stands there");
  assert.equal(emptyThread(facts({ window: undefined })), false, "no window yet");
  assert.equal(emptyThread(facts({ window: { loading: true } })), false, "still read in");
  assert.equal(emptyThread(facts({ window: { loading: false, failed: "the node is down" } })), false, "could not be read");
  assert.equal(emptyThread(facts({ window: { loading: false, more: true } })), false, "older pieces not read yet");
});

test("the pane's empty state is not held to the composer, and the wait has words with no last line", () => {
  const src = readFileSync(resolve(SRC, "thread/Thread.tsx"), "utf8");
  const fresh = src.match(/const fresh = \(\) =>([^\n]*)/)?.[1] ?? "";
  assert.match(fresh, /emptyThread\(/, "fresh() reads emptyThread");
  assert.doesNotMatch(fresh, /messageable\(\)/, "a thread that takes no messages is new all the same");
  assert.match(src, /class="th-wait-line">\{str\(row\(\)\?\.last_line\) \|\| "Loading…"\}/, "a never-run thread's wait is not a blank line");
});

test("with no composer under it, the intro stands clear of the pane's bottom edge and the safe area", () => {
  const css = readFileSync(resolve(SRC, "design/r5d-pals-desk.css"), "utf8");
  assert.match(
    css,
    /\.th>\.desk\[data-desk=new\]:is\(:last-child,:has\(\+\.th-foot\)\)\{padding-bottom:calc\(16px \+ var\(--u-safe-b,0px\)\)\}/,
    "the last-child intro Desk pads the pane's floor and the home indicator",
  );
  assert.match(css, /\.th>\.desk\[data-desk=new\]:is\(:last-child,:has\(\+\.th-foot\)\)>\.desk-intro\{margin-bottom:0\}/, "and does not hang past it");
  assert.doesNotMatch(css, /\.desk-band[^{]*:last-child/, "the band at rest is left where it was");
});
