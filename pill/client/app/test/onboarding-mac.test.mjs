// The setup guide's Permissions step (src/onboarding/flow/mac.ts): on which computer it is in the guide at all, its rows
// and how each stands, and the words for each macOS. The same step in a browser: onboarding-permissions-browser.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadMany } from "./ts.mjs";
import { macRow } from "./mac-layer.mjs";

const [M, P, S, A] = await loadMany(["onboarding/flow/mac", "kit/permission", "onboarding/state", "cua/access"]);
const facts = (more = {}, row = {}) => ({ offered: true, here: true, mac: true, localNode: "nod_1", node: macRow(row), push: "prompt", ...more });
const ids = (rows) => rows.map((r) => r.id);
const states = (rows) => Object.fromEntries(rows.map((r) => [r.id, r.state]));

test("a browser on a Mac: by its platform, and never one with a touch screen", () => {
  assert.equal(M.onMac({ platform: "MacIntel", maxTouchPoints: 0 }), true);
  assert.equal(M.onMac({ platform: "MacIntel" }), true, "one that does not say");
  assert.equal(M.onMac({ platform: "MacIntel", maxTouchPoints: 5 }), false, "an iPad says it is a Mac");
  for (const platform of ["iPhone", "iPad", "Linux x86_64", "Linux armv8l", "Win32", "", undefined]) assert.equal(M.onMac({ platform, maxTouchPoints: 0 }), false, String(platform));
  assert.equal(M.onMac(undefined), false);
});

test("where it is in the guide: every place, both ways", () => {
  assert.equal(M.listed(facts()), true, "Pill.app on the Mac Pill runs on");
  assert.equal(M.listed(facts({ push: null }, { app: "Pill Node", bundle: "dev.pill.node" })), true, "a browser there, with Pill Node");
  assert.equal(M.listed(facts({ offered: false })), false, "the older guide, or a hub that does not offer it");
  assert.equal(M.listed(facts({ here: false })), false, "another address, or paired from elsewhere");
  assert.equal(M.listed(facts({ mac: false })), false, "an iPad, a phone, Windows, Linux");
  assert.equal(M.listed(facts({ localNode: "" })), false, "nothing runs here: connected to another device");
  assert.equal(M.listed(facts({ node: null })), false);
  for (const os of ["Ubuntu 24.04", "Windows 11", ""]) assert.equal(M.listed(facts({}, { os })), false, `the hub's machine is ${os || "unsaid"}`);
  for (const bundle of ["com.apple.Terminal", "com.googlecode.iterm2", "", "devxpill.app"]) assert.equal(M.listed(facts({}, { bundle })), false, `started from ${bundle || "nothing it says"}`);
  // Fewer than two rows is no step.
  assert.equal(M.listed(facts({ push: null }, { enabled: false })), false, "a browser, computer use off: files alone");
  assert.equal(M.listed(facts({}, { enabled: false })), true, "in the app: notifications and files");
  assert.equal(M.listed(facts({ push: null }, { available: false })), false);
});

test("not known yet is not a no, and off a Mac nothing is waited for", () => {
  for (const more of [{ offered: undefined }, { localNode: undefined }, { node: undefined }, { push: undefined }]) assert.equal(M.listed(facts(more)), undefined, JSON.stringify(more));
  assert.equal(M.listed(facts({}, { checked: 0 })), undefined, "the Mac has not looked yet");
  assert.equal(M.listed(facts({ node: { os: "macOS 27" } })), undefined, "nor said anything");
  assert.equal(M.listed({ offered: undefined, here: true, mac: false, localNode: undefined, node: undefined, push: undefined }), false);
  assert.equal(M.listed({ offered: undefined, here: false, mac: true, localNode: undefined, node: undefined, push: undefined }), false);
});

test("a machine starting again says nothing of its permissions for a while: what it said before stands", () => {
  const full = macRow({ items: { screen_recording: "granted" } });
  const starting = macRow({ starting: true });
  assert.deepEqual(states(M.macRows(starting, "prompt")), { notifications: "off" }, "by itself it would leave one row");
  const held = M.lastSaid(full, starting);
  assert.deepEqual(M.macRows(held, "prompt"), M.macRows(full, "prompt"));
  assert.equal(M.allowedOf(M.macRows(held, "granted")).on, 2, "and no permission comes on again as its look ends");
  const next = macRow({ items: { screen_recording: "granted", accessibility: "granted" } });
  assert.equal(M.lastSaid(held, next), next, "its next look is what counts");
  // Its row gone for a moment, and the member's own switch, which is always as it is now.
  assert.equal(M.lastSaid(full, undefined), full);
  assert.equal(M.lastSaid(full, null), full);
  assert.deepEqual(ids(M.macRows(M.lastSaid(full, macRow({ starting: true, enabled: false })), "prompt")), ["notifications", "full_disk_access"]);
  // Nothing said yet, or another machine: as it is.
  assert.equal(M.lastSaid(undefined, starting), starting);
  assert.equal(M.lastSaid(starting, null), null);
  const other = { ...starting, id: "nod_other" };
  assert.equal(M.lastSaid(full, other), other);
  assert.equal(M.listed(facts({ node: starting })), undefined, "not known yet, never a no");
});

test("listed is kept as first told, and is a no once Connect is left without it", () => {
  assert.equal(M.latched(undefined, undefined, false), undefined);
  assert.equal(M.latched(undefined, true, false), true);
  assert.equal(M.latched(true, false, true), true, "it never goes");
  assert.equal(M.latched(false, true, false), false, "nor comes");
  assert.equal(M.latched(undefined, undefined, true), false, "too late");
  assert.equal(M.latched(undefined, true, true), true, "known in the same moment");
});

test("the rows: easiest first, each as the machine says it", () => {
  assert.deepEqual(ids(M.macRows(macRow(), "prompt")), ["notifications", "screen_recording", "accessibility", "full_disk_access"]);
  assert.deepEqual(ids(M.macRows(macRow(), null)), ["screen_recording", "accessibility", "full_disk_access"], "a browser's notifications are its own");
  assert.deepEqual(ids(M.macRows(macRow({ enabled: false }), "prompt")), ["notifications", "full_disk_access"], "computer use off");
  assert.deepEqual(ids(M.macRows(macRow({ available: false }), "prompt")), ["notifications", "full_disk_access"], "no driver");
  assert.deepEqual(M.macRows(null, null), []);
  assert.deepEqual(states(M.macRows(macRow({ items: { screen_recording: "restart_required", accessibility: "granted", full_disk_access: "unknown" } }), "granted")), { notifications: "on", screen_recording: "on", accessibility: "on", full_disk_access: "checking" });
  const some = M.macRows(macRow({ macos: "27.3", some: true, items: { accessibility: { state: "denied", asked: true, can_request: true, detail: "Allowed for some apps only" } } }), "denied");
  assert.deepEqual(states(some), { notifications: "refused", screen_recording: "off", accessibility: "some", full_disk_access: "off" });
  assert.equal(some.find((r) => r.id === "accessibility").hint, "", "said by its own words, not twice");
  assert.equal(M.macRows(macRow({ some: true, items: { accessibility: "granted" } }), null).find((r) => r.id === "accessibility").state, "on");
  const stale = M.macRows(macRow({ items: { accessibility: { state: "denied", detail: "Remove it and add it again" } } }), null);
  assert.equal(stale.find((r) => r.id === "accessibility").hint, "Remove it and add it again");
});

test("a press asks first, then opens; files have only a page, notifications only a question", () => {
  const press = (row, push = "prompt") => Object.fromEntries(M.macRows(row, push).map((r) => [r.id, r.press]));
  assert.deepEqual(press(macRow()), { notifications: "notify", screen_recording: "node.cua_permission_request", accessibility: "node.cua_permission_request", full_disk_access: "node.cua_permission_open" });
  const asked = { state: "denied", asked: true, can_request: true };
  assert.deepEqual(press(macRow({ items: { screen_recording: asked, accessibility: asked } }), "denied"), { notifications: null, screen_recording: "node.cua_permission_open", accessibility: "node.cua_permission_open", full_disk_access: "node.cua_permission_open" });
  assert.equal(press(macRow({ items: { accessibility: "granted" } })).accessibility, null);
  // A node from before it said whether it asked opens its page, denied or not known: never a press that shows nothing.
  for (const state of ["denied", "unknown"]) {
    const older = macRow({ items: { screen_recording: { state, can_request: true, asked: undefined }, accessibility: { state, can_request: true, asked: undefined } } });
    assert.ok(older.computer_use.permissions.items.slice(0, 2).every((p) => p.asked === undefined));
    assert.deepEqual([press(older).screen_recording, press(older).accessibility], Array(2).fill("node.cua_permission_open"), state);
  }
  assert.equal(press(macRow({ items: { accessibility: { state: "unknown", can_request: true, asked: false } } })).accessibility, "node.cua_permission_request", "not known: it can be asked all the same");
});

test("the counts: some apps alone is counted, and Ready says how many", () => {
  const rows = (row, push = "prompt") => M.macRows(row, push);
  assert.deepEqual(M.allowedOf(rows(macRow())), { on: 0, of: 4 });
  assert.equal(M.allowedWords(rows(macRow())), "");
  assert.equal(M.allowedWords(rows(macRow({ some: true }), "granted")), "2 of 4 allowed");
  const all = { screen_recording: "restart_required", accessibility: "granted", full_disk_access: "granted" };
  assert.equal(M.allowedWords(rows(macRow({ items: all }), "granted")), "All allowed");
  assert.equal(M.allowedWords(rows(macRow({ items: all }), null)), "All allowed");
  assert.equal(M.allowedWords([]), "");
});

test("the words, by macOS: a switch to turn on, and from 27.3 the steps; one not known has the older words", () => {
  for (const macos of ["", undefined, "26.4", "27.0", "27.2", "27.2.9", "nonsense", "27.x"]) {
    assert.equal(P.addedByHand(macos), false, String(macos));
    for (const id of ["screen_recording", "accessibility", "full_disk_access"]) assert.deepEqual(P.macHow(id, macos, "Pill"), ["In System Settings, turn on Pill."], `${id} on ${macos}`);
  }
  for (const macos of ["27.3", "27.3.1", "27.10", "28", "28.0"]) {
    assert.equal(P.addedByHand(macos), true, macos);
    assert.deepEqual(P.macHow("screen_recording", macos, "Pill"), ["In System Settings, turn on Pill."], "still a switch");
    assert.deepEqual(P.macHow("accessibility", macos, "Pill Node"), ["Click +, then Pill Node.", "Click Override System Protections.", "Click OK beside each item, then Allow."]);
    assert.deepEqual(P.macHow("full_disk_access", macos, "Pill"), ["Click Full Disk Access.", "Click +, then choose Pill in Applications.", "Click Bypass System Protections.", "Click OK beside each item, then Turn On."]);
  }
  assert.deepEqual(P.macHow("notifications", "27.3", "Pill"), ["Answer macOS at the top right of your screen."]);
  assert.deepEqual(P.macHow("notifications", "27.2", "Pill", "refused"), ["In System Settings, under Notifications, turn on Pill."]);
  assert.deepEqual(P.macHow("screen_recording", "", ""), ["In System Settings, turn on Pill."], "a machine that names no app");
  assert.deepEqual(P.macHow("accessibility", "27.3", "Pill Node", "some"), ["In System Settings, let Pill Node use all apps."], "in macOS's list already: never added again");
  // A few apps is macOS's own choice to offer: Pill never tells anyone to make it.
  for (const id of ["notifications", "screen_recording", "accessibility", "full_disk_access"]) for (const macos of ["27.2", "27.3"]) assert.doesNotMatch(P.macHow(id, macos, "Pill").join(" "), /Choose Apps/, id);
});

test("no name of a permission is macOS's own, and every macOS word is one the tests look for", () => {
  for (const { name, line } of Object.values(P.MAC_PERMISSIONS)) assert.doesNotMatch(`${name} ${line}`, P.MAC_WORDS, name);
  for (const words of ["System & App Protection Override", "Device Control and Data Access", "Override System Protections", "Bypass System Protections", "Choose Apps", "Full Disk Access", "System Settings", "macOS"]) assert.match(`Click ${words}.`, P.MAC_WORDS, words);
  const all = ["notifications", "screen_recording", "accessibility", "full_disk_access"].flatMap((id) => ["27.2", "27.3"].map((v) => P.macHow(id, v, "Pill").join(" ")));
  for (const how of all) assert.match(how, P.MAC_WORDS, how);
});

test("Places and an ask say the same steps on 27.3, and offer nothing to turn on there", () => {
  const at = (macos, asked) => {
    const n = macRow({ macos, items: { accessibility: { state: "denied", asked, can_request: true }, screen_recording: { state: "denied", asked, can_request: true } } });
    const m = { name: "Mac Studio", os: n.os, ...A.macOf(n) };
    return { rows: A.accessRows(n, ["full_disk_access"], m), m };
  };
  const old = at("27.2", true);
  assert.deepEqual(old.rows.map((r) => r.says.steps), [[], [], []]);
  assert.equal(A.accessLead(old.rows, old.m, "Pill"), "In System Settings on Mac Studio, turn on Pill.");
  const now = at("27.3", true);
  assert.deepEqual(now.rows.map((r) => r.says.steps), [P.macHow("accessibility", "27.3", "Pill"), [], P.macHow("full_disk_access", "27.3", "Pill")]);
  assert.equal(A.accessLead(now.rows, now.m, "Pill"), "In System Settings on Mac Studio, turn on Pill.", "Screen Recording is still a switch");
  assert.equal(A.accessLead(now.rows.filter((r) => r.id !== "screen_recording"), now.m, "Pill"), "");
  // For some apps alone: the one thing left, in place of the steps that add Pill.
  const few = macRow({ macos: "27.3", some: true, items: { accessibility: { state: "denied", asked: true, can_request: true } } });
  const of = (n) => A.accessRows(n, ["full_disk_access"], { name: "Mac Studio", os: n.os, ...A.macOf(n) });
  assert.deepEqual(of(few).map((r) => r.says.steps.length), [1, 0, 4]);
  assert.deepEqual(of(few)[0].says.steps, ["In System Settings, let Pill use all apps."]);
  assert.equal(A.accessLead(of(few).filter((r) => r.id === "accessibility"), { name: "Mac Studio", os: few.os }, "Pill"), "", "nothing to turn on");
  const granted = macRow({ macos: "27.3", items: { accessibility: "granted" } });
  assert.deepEqual(A.accessRows(granted, [], { name: "", os: granted.os, ...A.macOf(granted) })[0].says.steps, [], "nothing left to do");
});

test("where macOS quit Pill to apply one: the guide opens at the step again for half an hour", () => {
  const at = 1_800_000_000_000;
  const kept = S.readProgress(JSON.stringify({ v: 1, resume: { step: "permissions", at } }));
  assert.deepEqual(kept.resume, { step: "permissions", at });
  assert.equal(S.resumeStep(kept, at), "permissions");
  assert.equal(S.resumeStep(kept, at + S.RESUME_MS - 1), "permissions");
  assert.equal(S.resumeStep(kept, at + S.RESUME_MS), null);
  assert.equal(S.resumeStep(kept, at - 1), null, "a clock put back");
  assert.equal(S.resumeStep(S.freshProgress(), at), null);
  for (const resume of [null, 3, {}, { step: "devices", at }, { step: "permissions" }, { step: "permissions", at: "x" }]) assert.equal(S.readProgress(JSON.stringify({ v: 1, resume })).resume, undefined, JSON.stringify(resume));
  // The address, and the older guide's step for it.
  assert.deepEqual(S.onboardingFromParts(["permissions"]), { step: "permissions" });
  assert.equal(S.onboardingPath({ step: "permissions" }), "onboarding/permissions");
  assert.deepEqual(S.onboardingFromParts(["memory"]), { step: "memory" });
  assert.equal(S.onboardingPath({ step: "memory" }), "onboarding/memory");
  assert.equal(S.navStepOf("memory", { how: true, assistant: true, harnesses: false, devices: false, ready: false }), "devices");
  assert.equal(S.navStepOf("permissions", { how: true, assistant: true, harnesses: false, devices: false, ready: false }), "devices");
});

test("the machine is looked at by the access panel's own watch, the notifications on the same beat: one Mac is never asked twice as often", () => {
  const live = readFileSync(new URL("../src/onboarding/live.ts", import.meta.url), "utf8");
  assert.match(live, /look = useFresh\(\{ on, node: \(\) => localNode\(\) \?\? "", said: \(\) => !!row\(\)\?\.computer_use && rows\(\)\.some\(\(r\) => r\.id !== "notifications" && r\.state !== "on"\), also: readPush \}\)/);
  assert.doesNotMatch(live, /setInterval|cua_refresh/);
});
