// What the boot benchmark does when Chrome dies or a page crashes: it fails, and never waits for an answer that cannot come.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Chrome } from "../lib/cdp.mjs";

/** A process in Chrome's place, and a debugging socket that answers only what `answer` says: gone with test `t`. */
function standIn(t, { code = "setInterval(() => {}, 1000)", answer = () => {}, commandMost } = {}) {
  const child = spawn(process.execPath, ["-e", code], { stdio: "ignore" });
  const ws = { readyState: WebSocket.OPEN, send: (text) => answer(JSON.parse(text), (m) => ws.onmessage({ data: JSON.stringify(m) })) };
  const profile = mkdtempSync(join(tmpdir(), "cdp-test-"));
  t.after(() => {
    child.kill("SIGKILL");
    rmSync(profile, { recursive: true, force: true });
  });
  const chrome = new Chrome(child, profile, ws, commandMost);
  const close = () => {
    ws.readyState = WebSocket.CLOSED;
    ws.onclose();
  };
  return { chrome, child, close };
}

const soon = { timeout: 5_000 };

test("a command gets its answer, or the error Chrome gives", soon, async (t) => {
  const answer = ({ id, method }, say) => say(method === "Good" ? { id, result: { yes: 1 } } : { id, error: { message: "no such thing" } });
  const { chrome } = standIn(t, { answer });
  assert.deepEqual(await chrome.send("Good"), { yes: 1 });
  await assert.rejects(chrome.send("Bad"), /Bad: no such thing/);
  assert.equal(chrome.waiting.size, 0);
  await chrome.stop();
});

test("once Chrome is gone, what waited for it fails, and so does all that is asked later", soon, async (t) => {
  const { chrome, close } = standIn(t);
  const waiting = chrome.send("Page.enable");
  close();
  await assert.rejects(waiting, /Page\.enable: Chrome is gone/);
  await assert.rejects(chrome.send("Page.navigate"), /Page\.navigate: Chrome is gone/);
  await chrome.stop();
});

test("a command nobody answers, as a crashed page's, fails in time", soon, async (t) => {
  const { chrome } = standIn(t, { commandMost: 50 });
  await assert.rejects(chrome.send("Runtime.evaluate"), /Runtime\.evaluate: no answer in 50 ms/);
  assert.equal(chrome.waiting.size, 0);
  await chrome.stop();
});

test("stopping a Chrome that already ended returns, however it ended", soon, async (t) => {
  const left = standIn(t, { code: "" });
  await once(left.child, "exit");
  await left.chrome.stop();
  const killed = standIn(t);
  killed.child.kill("SIGKILL");
  await once(killed.child, "exit");
  await killed.chrome.stop();
});
