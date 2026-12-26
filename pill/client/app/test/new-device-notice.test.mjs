// Which notices are about a new device (`asks/newDevice.ts`), and a refused dismissal saying why.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const read = (rel) => readFileSync(resolve(SRC, rel), "utf8");

test("only the hub's own notice names a new device", async () => {
  const { newDeviceOf } = await load("asks/newDevice");
  const key = "new-device:dev_01JD0000000000000000000001";
  assert.equal(newDeviceOf({ from: { kind: "hub" }, key }), "dev_01JD0000000000000000000001");
  assert.equal(newDeviceOf({ from: { kind: "thread", thread: "thr_1" }, key }), null);
  assert.equal(newDeviceOf({ from: { kind: "hub" }, key: "vault-password:on:1:1" }), null);
  assert.equal(newDeviceOf({ from: { kind: "hub" } }), null);
  assert.equal(newDeviceOf(null), null);
});

test("both of a notice's screens offer the sign-out, and only while it is active", () => {
  assert.match(read("asks/NoticeDetailSheet.tsx"), /<Show when=\{!past\(\)\}>\s*<SignOutNewDevice /);
  assert.match(read("asks/NoticeView.tsx"), /<SignOutNewDevice /);
});

test("a dismissal the hub refuses is not blamed on the connection", () => {
  const dismiss = read("asks/noticeDismiss.ts");
  assert.match(dismiss, /res\.rejected\?\.why === "not_allowed"\) refused = true;/);
  assert.match(dismiss, /if \(refused\) toast\(\{ text: NOTICE_OF_THIS_DEVICE\(\),/);
});
