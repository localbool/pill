// itm_01MAHVRTAR0Q0ZHPH2RQSDXEXJ: only the hub runs channels, and it skips one set to any place, so "Runs on" offers no
// other machine, and a channel already set to one says it is stopped, with the way back. The rules and the channel
// page's wiring, with no page; the page itself is channel-runs-on-shots.mjs's, the hub's side pill-hub's
// tests/channels.rs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "./ts.mjs";
import { asEnglish } from "./i18n-english.mjs";

const C = await load("settings/channelPlugins", { "../ui": 'const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v));' });
const W = await load("settings/placesWords", {});
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const lines = asEnglish(readFileSync(resolve(SRC, "assistant/Lines.tsx"), "utf8"));
const page = lines.slice(lines.indexOf("\nfunction ChannelPage("), lines.indexOf("\nfunction PluginPage("));

const HERE = { name: "iMessage", plugin: "dev.example.channel" };
const AWAY = { ...HERE, place: "plc_1" };
const FAULT = { word: "Needs attention", stands: true, fault: true };

test("a channel set to a place needs attention, even with a good check or none", () => {
  for (const check of [undefined, null, { state: "good" }, { state: "ok" }, { state: "down" }]) assert.deepEqual(C.channelState(AWAY, check), FAULT, JSON.stringify(check));
  assert.equal(C.channelState(HERE, { state: "good" }).word, "Connected", "on the hub, its check says");
  assert.equal(C.channelState({ ...HERE, place: null }).word, "Connected");
});

test("one switched off or still being set up says that, not its place", () => {
  assert.equal(C.channelState({ ...AWAY, line: { paused: true } }).word, "Off");
  assert.equal(C.channelState({ ...AWAY, setting_up: true }).word, "Finish setting up");
  assert.equal(C.placedAway(AWAY), true);
  for (const c of [HERE, { ...AWAY, line: { paused: true } }, { ...AWAY, setting_up: true }]) assert.equal(C.placedAway(c), false);
});

test("the channel page: a passed check never reads Connected over it, and its one button moves it to the hub", () => {
  assert.match(page, /const away = \(\) => placedAway\(props\.c\);/);
  assert.match(page, /const atFault = \(\) => away\(\) \|\| /);
  assert.match(page, /const stateWord = \(\) => \(checked\(\)\?\.ok && !away\(\) && /);
  assert.match(page, /if \(!plugin \|\| checking\(\) \|\| away\(\)\) return;/, "no check is sent for one the hub does not run");
  assert.match(page, /away\(\) \? \{ label: "Run on the hub", field: null, which: null \} : faultAction\(/);
  assert.match(page, /if \(away\(\)\) return void toHub\(\);/);
  assert.match(page, /away\(\) \? stoppedWords\(places\(\), ctx\.d\.nodes\(\), str\(ctx\.d\.workspace\(\)\?\.local_node\), str\(props\.c\.place\)\) : /);
});

test("Run on the hub is off while it is asked and with no line to the hub, and comes back either way", () => {
  assert.match(page, /setMoving\(true\);\s*try \{\s*await run\("channel\.update", \{ channel: name\(\), clear_place: true \}\);\s*\} finally \{\s*setMoving\(false\);\s*\}/);
  assert.match(page, /const mendOff = \(\) => checking\(\) \|\| \(away\(\) && \(offline\(\) \|\| moving\(\)\)\);/);
});

test("stoppedWords: names the other machine, and never says the hub is not the hub", () => {
  const nodes = [{ id: "hub", name: "box-node-04518fd945048e5b" }, { id: "studio", name: "Studio server" }];
  const places = [
    { id: "p1", name: "Studio server", kind: "node", node: "studio" },
    { id: "p2", name: "This machine", kind: "node", node: "hub" },
    { id: "p3", name: "Hub", kind: "hub" },
  ];
  const says = (chosen, local = "hub", rows = places) => W.stoppedWords(rows, nodes, local, chosen);
  assert.equal(says("p1"), "Stopped: set to Studio server. Channels run only on the hub.");
  assert.equal(says("p1", ""), "Stopped: set to Studio server. Channels run only on the hub.", "on a hub that runs no machine");
  assert.equal(says("gone"), "Stopped: set to another machine. Channels run only on the hub.");
  assert.equal(says("p1", "hub", []), "Stopped: set to another machine. Channels run only on the hub.", "places not read yet");
  assert.equal(says("p2"), "Stopped by its Runs on setting.", "the hub's own machine");
  assert.equal(says("p3"), "Stopped by its Runs on setting.", "the hub itself");
  assert.equal(says("p3", ""), "Stopped by its Runs on setting.");
});
