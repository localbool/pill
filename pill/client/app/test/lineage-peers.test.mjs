// The lineage's questions to other threads (`peer_ask`, outgoing): each named by the asked thread's title and leading
// to that thread in its own project, read from the rows the lineage itself watches (`useRowsOf`), never from whatever
// another screen happens to hold. Search once held every thread row for the whole session; it no longer does
// (`usePicks`), so a lookup that leaned on it would name the label and send a press to Home.
//
// The rules are run (`thread/lineage.ts`); `thread/Lineage.tsx`, a component, is read for its wiring.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const lineageTsx = readFileSync(resolve(SRC, "thread/Lineage.tsx"), "utf8");
const { peerThreadsOf, peerNode } = await load("thread/lineage");

const ask = (over = {}) => ({ kind: "peer_ask", direction: "outgoing", key: "q:1", at: 10, peerThread: "thr_b", peerLabel: "Builder", question: "Is the build green?", state: "waiting", answeredAt: null, ...over });

test("the threads asked are each listed once, in the order asked: outgoing questions in the agent's turns only", () => {
  const turns = [
    { kind: "ag", blocks: [ask({ peerThread: "thr_b" }), { kind: "consult" }, ask({ key: "q:2", peerThread: "thr_c" })] },
    { kind: "me", blocks: [ask({ peerThread: "thr_x" })] },
    { kind: "ag", blocks: [ask({ key: "q:3", peerThread: "thr_b" }), ask({ key: "q:4", direction: "incoming", peerThread: "thr_in" }), ask({ key: "q:5", peerThread: "" })] },
    { kind: "ag" },
  ];
  assert.deepEqual(peerThreadsOf(turns), ["thr_b", "thr_c"]);
  assert.deepEqual(peerThreadsOf([]), []);
});

test("a question is named by the asked thread's title and leads to its own project once the watched row is in", () => {
  const before = peerNode(ask(), undefined);
  assert.equal(before.who, "Question to Builder", "the label the ask said, until the row is read");
  assert.deepEqual(before.target, { kind: "thread", thread: "thr_b", project: null });
  const after = peerNode(ask(), { id: "thr_b", title: "Payout retries", project: "prj_cobalt" });
  assert.equal(after.who, "Question to Payout retries");
  assert.deepEqual(after.target, { kind: "thread", thread: "thr_b", project: "prj_cobalt" }, "never Home for a project's thread");
  assert.equal(after.name, "Is the build green?");
  assert.equal(after.question, true);
  assert.equal(after.key, "peer:q:1");
  assert.deepEqual(peerNode(ask(), { id: "thr_b", title: "", project: null }).target.project, null, "a Home thread leads to Home");
  assert.equal(peerNode(ask({ peerLabel: "" }), null).who, "Question to another thread");
});

test("a question's state and times are the ask's; one with no thread to open opens in place", () => {
  assert.equal(peerNode(ask({ state: "answered", answeredAt: 99 }), null).state, "answered");
  assert.equal(peerNode(ask({ state: "answered", answeredAt: 99 }), null).end, 99);
  assert.equal(peerNode(ask({ state: "odd" }), null).state, "sent");
  assert.deepEqual(peerNode(ask({ peerThread: "" }), null).target, { kind: "block", block: "q:1" });
});

test("the lineage watches the asked threads itself (useRowsOf) and reads each question's row from them, keyed on the ids", () => {
  assert.match(lineageTsx, /import \{[^}]*\buseRowsOf\b[^}]*\} from "\.\.\/sync";/);
  assert.match(lineageTsx, /const peerKey = createMemo\(\(\) => peerThreadsOf\(i\.turns\(\)\)\.join\("\\u0001"\)\);/);
  assert.match(lineageTsx, /const peerRows = useRowsOf\("thread", \(\) => \(peerKey\(\) \? peerKey\(\)\.split\("\\u0001"\) : \[\]\)\);/);
  assert.match(lineageTsx, /out\.push\(peerNode\(b, b\.peerThread \? peers\(\)\.get\(b\.peerThread\) : undefined\)\)/);
  assert.doesNotMatch(lineageTsx, /the\(\)\.row\("thread"/, "no thread row read from whatever the device holds");
});
