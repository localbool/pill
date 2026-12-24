// A notice's project, one rule for the Inbox and an overview's Notices (`asks/noticeProject.ts`, Step 4 P2-3): the
// project it names, else that of the thread that posted it, else none (Home's). A notice a thread posted without naming
// its project is listed in that project's overview as in its Inbox.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const read = (rel) => readFileSync(resolve(SRC, rel), "utf8");
const N = await load("asks/noticeProject", { "../sync": "const useRowsOf = () => () => [];" });

test("the project it names, else its posting thread's, else Home's", () => {
  const threads = new Map([["thr_1", "prj_b"], ["thr_2", ""]]);
  assert.equal(N.noticeProjectOf({ id: "ntc_1", project: "prj_a", from: { kind: "thread", thread: "thr_1" } }, threads), "prj_a", "the one it names first");
  assert.equal(N.noticeProjectOf({ id: "ntc_2", from: { kind: "thread", thread: "thr_1" } }, threads), "prj_b", "its posting thread's");
  assert.equal(N.noticeProjectOf({ id: "ntc_3", from: { kind: "thread", thread: "thr_2" } }, threads), "", "a Home thread's: Home");
  assert.equal(N.noticeProjectOf({ id: "ntc_4", from: { kind: "thread", thread: "thr_9" } }, threads), "", "its thread not held yet");
  assert.equal(N.noticeProjectOf({ id: "ntc_5" }, threads), "");
  assert.deepEqual(N.postersOf([{ from: { thread: "thr_1" } }, { from: { thread: "thr_1" } }, {}, { from: { thread: "thr_2" } }]), ["thr_1", "thr_2"]);
});

test("the Inbox and the overview both file notices by it", () => {
  assert.match(read("asks/NeedsYou.tsx"), /const \{ projectOf: noticeProject, postersIn: postersHeld \} = useNoticeProject\(noticeRows\);/);
  const g = read("glance/Glance.tsx");
  assert.match(g, /const \{ projectOf \} = useNoticeProject\(rows\);/);
  assert.match(g, /\(!props\.project \|\| projectOf\(n\) === props\.project\)/);
  assert.match(g, /<NoticeLine notice=\{n\(\)\} project=\{projectOf\(n\(\)\)\}/, "its mark and where it opens follow the same project");
  assert.doesNotMatch(g, /str\(n\.project\) === props\.project/);
});
