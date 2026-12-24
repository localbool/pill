// Test 8a (P1-13): a command that times out takes its whole process group with it.
// Test 8b (P1-14): a CDP call the browser never answers rejects within its timeout.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Cdp } from "../lib/chrome.mjs";
import { liveProcesses, runCommand } from "../lib/proc.mjs";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("runCommand's timeout kills the grandchild too (process group)", async () => {
  const r = await runCommand("/bin/sh", ["-c", "sleep 60 & echo $!; wait"], { timeoutMs: 500, graceMs: 300 });
  assert.equal(r.timedOut, true);
  const pid = Number(r.stdout.trim().split("\n")[0]);
  assert.ok(pid > 0, `grandchild pid from ${JSON.stringify(r.stdout)}`);
  const end = Date.now() + 5_000;
  while (alive(pid) && Date.now() < end) await new Promise((res) => setTimeout(res, 50));
  assert.equal(alive(pid), false, `grandchild ${pid} still alive`);
  assert.deepEqual(liveProcesses(), []);
});

test("runCommand on an abort signal stops the group", async () => {
  const ac = new AbortController();
  const p = runCommand("/bin/sh", ["-c", "sleep 60 & echo $!; wait"], { timeoutMs: 60_000, graceMs: 200, signal: ac.signal });
  await new Promise((res) => setTimeout(res, 300));
  ac.abort();
  const r = await p;
  assert.equal(r.aborted, true);
  const pid = Number(r.stdout.trim().split("\n")[0]);
  const end = Date.now() + 5_000;
  while (alive(pid) && Date.now() < end) await new Promise((res) => setTimeout(res, 50));
  assert.equal(alive(pid), false);
});

test("a hung CDP call rejects within its configured timeout", async () => {
  const sent = [];
  const fake = { send: (m) => sent.push(JSON.parse(m)), set onmessage(_) {}, set onclose(_) {} };
  const cdp = new Cdp(fake, { timeoutMs: 200 });
  const t0 = Date.now();
  await assert.rejects(cdp.send("Runtime.evaluate", { expression: "while(true){}" }), /no answer from the browser in 200 ms/);
  const took = Date.now() - t0;
  assert.ok(took >= 180 && took < 2_000, `${took} ms`);
  assert.equal(sent[0].method, "Runtime.evaluate");
  await assert.rejects(cdp.send("Page.navigate", {}, undefined, { timeoutMs: 100 }), /100 ms/);
  assert.equal(cdp.waiting.size, 0);
});

test("a child that exits before reading its input never crashes the run (EPIPE)", async () => {
  const { runCommand } = await import("../lib/proc.mjs");
  const big = "x".repeat(4 * 1024 * 1024);
  const r = await runCommand(process.execPath, ["-e", "process.exit(3)"], { input: big, timeoutMs: 10_000 });
  assert.equal(r.code, 3);
});
