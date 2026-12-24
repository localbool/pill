// A notice's project, one rule for the Inbox and an overview's Notices (`asks/noticeProject.ts`, Step 4 P2-3): the
// project it names, else that of its thread (who posted it, else the one it is about), else none (Home's). A notice
// posted without naming its project is listed in that project's overview as in its Inbox, and opens in it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const read = (rel) => readFileSync(resolve(SRC, rel), "utf8");
const N = await load("asks/noticeProject", { "../sync": "const useRowsOf = () => () => [];" });

test("the project it names, else its thread's, else Home's", () => {
  const threads = new Map([["thr_1", "prj_b"], ["thr_2", ""]]);
  assert.equal(N.noticeProjectOf({ id: "ntc_1", project: "prj_a", from: { kind: "thread", thread: "thr_1" } }, threads), "prj_a", "the one it names first");
  assert.equal(N.noticeProjectOf({ id: "ntc_2", from: { kind: "thread", thread: "thr_1" } }, threads), "prj_b", "its posting thread's");
  assert.equal(N.noticeProjectOf({ id: "ntc_3", from: { kind: "thread", thread: "thr_2" } }, threads), "", "a Home thread's: Home");
  assert.equal(N.noticeProjectOf({ id: "ntc_4", from: { kind: "thread", thread: "thr_9" } }, threads), "", "its thread not held yet");
  assert.equal(N.noticeProjectOf({ id: "ntc_5" }, threads), "");
  // The hub's and a member's: no thread posted it, so the one it is about.
  assert.equal(N.noticeProjectOf({ id: "ntc_6", from: { kind: "hub" }, thread: "thr_1" }, threads), "prj_b", "the hub's, about a project's thread");
  assert.equal(N.noticeProjectOf({ id: "ntc_7", from: { kind: "member", member: "mem_1" }, thread: "thr_1" }, threads), "prj_b", "a member's, about it");
  assert.equal(N.noticeProjectOf({ id: "ntc_8", from: { kind: "hub" }, thread: "thr_2" }, threads), "", "about a Home thread: Home");
  assert.equal(N.noticeProjectOf({ id: "ntc_9", project: "prj_a", from: { kind: "hub" }, thread: "thr_1" }, threads), "prj_a", "the one it names still first");
  // Who posted it comes before what it is about, as Notice Focus reads it (`fromThread`, NoticeView.tsx).
  assert.equal(N.noticeProjectOf({ id: "ntc_10", from: { kind: "thread", thread: "thr_2" }, thread: "thr_1" }, threads), "", "posted by a Home thread about a project's: Home");
  assert.deepEqual(N.noticeThreadsOf([{ from: { thread: "thr_1" } }, { from: { thread: "thr_1" } }, {}, { from: { kind: "hub" }, thread: "thr_3" }, { from: { thread: "thr_2" }, thread: "thr_1" }]), ["thr_1", "thr_3", "thr_2"], "every thread the rule reads, once");
});

test("the Inbox and the overview both file notices by it", () => {
  assert.match(read("asks/NeedsYou.tsx"), /const \{ projectOf: noticeProject, postersIn: postersHeld \} = useNoticeProject\(noticeRows\);/);
  const g = read("glance/Glance.tsx");
  assert.match(g, /const \{ projectOf \} = useNoticeProject\(rows\);/);
  assert.match(g, /\(!props\.project \|\| projectOf\(n\) === props\.project\)/);
  assert.match(g, /<NoticeLine notice=\{n\(\)\} project=\{projectOf\(n\(\)\)\}/, "its mark and where it opens follow the same project");
  assert.doesNotMatch(g, /str\(n\.project\) === props\.project/);
});
